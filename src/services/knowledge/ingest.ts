/**
 * `kb.ingest` (plan §3, K1): one document's original is read from private storage, cleaned, cut into passages, scanned, and swapped in as the live version.
 *
 * What it does, in order, and the status each step leaves:
 *   queued → reading     the file is downloaded (it was HEADed at confirm: under the cap), its SHA-256 is taken
 *   duplicate?           the same bytes are already another document of this workspace → `failed` ("already uploaded"), the file queued for removal (FR-009)
 *   not text?            a NUL byte, bytes that are not UTF-8, or nothing at all → `failed` with the plain reason
 *   budget?              the knowledge tables would pass their share of the database → `failed` ("storage full"), the file kept (FR-045)
 *   chunk + scan         `chunkText`, the instruction scan per passage, the personal-data scan over the document
 *   ONE transaction      the new passages are written live, the older version's are deleted, the document is `ready` with its counts, and `refreshAudience` runs
 *
 * Answers therefore use the old passages until the new ones commit, never both (FR-008). K1 has one version per document; K2's replace and re-index bump `version`.
 *
 * The job is idempotent: a document no longer in `queued` or `reading` (done, deleted, moved on) is left alone, and a retry deletes this version's half-written passages
 * first. An outcome a retry cannot fix is written as `failed` with a reason and the job ends; a transient failure (storage or database down) throws so the runner retries,
 * and on the LAST attempt it is written as `failed` too, never left at `reading` for ever (a failure that is invisible looks like a library that is current).
 *
 * Nothing here logs text, a title, a file name or a personal value: ids, counts and reasons.
 */
import { createHash } from 'node:crypto';
import type { KbIngestPayload } from '../../jobs/types.js';
import { describeError, log } from '../../utils/log.js';
import { withTransaction, type Exec } from '../studio/common.js';
import { chunkText, type KbChunkDraft } from './chunk.js';
import { chunkFlags, scanInstructions } from './injection.js';
import { decodeText, detectLang, normalizeText, NotTextError } from './normalize.js';
import { mergeScans, scanPii, type PiiKind } from './pii.js';
import { readPlatformSettings } from './settings.js';
import { findDuplicate, getDocumentRow, kbTablesBytes, queueObjectDeletion, refreshAudience, setStatus } from './store.js';
import { KbStorageError, readFile } from './storage.js';

export type { KbIngestPayload };

/** The plain reasons a document is `failed`: a short key the dashboard translates (`kb.reason.<key>`), never free text. */
export const KB_FAIL_REASONS = ['duplicate', 'not_text', 'encoding', 'empty', 'budget_full', 'file_missing', 'storage_unreachable', 'unexpected'] as const;
export type KbFailReason = (typeof KB_FAIL_REASONS)[number];

export type IngestOutcome = 'ready' | 'skipped' | 'failed' | 'gone';

/** What the knowledge tables would grow by for these passages: both texts, their keyword index, the row overhead, and a margin for the GIN index. Deliberately generous. */
export function estimateBytes(chunks: readonly KbChunkDraft[]): number {
    let n = 0;
    for (const c of chunks) n += (Buffer.byteLength(c.text) + Buffer.byteLength(c.searchText)) * 2 + 800;
    return n;
}

const BATCH = 200;

async function insertChunks(exec: Exec, creatorId: string, docId: string, version: number, chunks: readonly KbChunkDraft[], flags: ReadonlyArray<Record<string, unknown>>): Promise<void> {
    for (let i = 0; i < chunks.length; i += BATCH) {
        const slice = chunks.slice(i, i + BATCH);
        await exec.query(
            `INSERT INTO kb_chunks (doc_id, creator_id, doc_version, live, ord, heading_path, lang, tokens, text, search_text, flags)
             SELECT $1::uuid, $2::uuid, $3::int, TRUE, t.ord, t.heading_path, t.lang, t.tokens, t.text, t.search_text, t.flags::jsonb
               FROM UNNEST($4::int[], $5::text[], $6::text[], $7::int[], $8::text[], $9::text[], $10::text[]) AS t(ord, heading_path, lang, tokens, text, search_text, flags)`,
            [
                docId, creatorId, version,
                slice.map((c) => c.ord), slice.map((c) => c.headingPath), slice.map((c) => c.lang), slice.map((c) => c.tokens),
                slice.map((c) => c.text), slice.map((c) => c.searchText), flags.slice(i, i + BATCH).map((f) => JSON.stringify(f)),
            ]
        );
    }
}

async function fail(creatorId: string, docId: string, reason: KbFailReason, extra: Record<string, unknown> = {}): Promise<IngestOutcome> {
    const moved = await setStatus(creatorId, docId, 'failed', reason, ['queued', 'reading', 'indexing']);
    log('warn', 'kb.ingest_failed', { creator_id: creatorId, doc_id: docId, reason, moved, ...extra });
    return moved ? 'failed' : 'skipped';
}

/** Run the job. Throws only for a failure the runner should retry (and not on the last attempt, which is written down instead). */
export async function runIngest(payload: KbIngestPayload, opts: { lastAttempt: boolean }): Promise<IngestOutcome> {
    const { creatorId, docId, version } = payload;
    const started = Date.now();
    const doc = await getDocumentRow(creatorId, docId);
    if (!doc) { log('info', 'kb.ingest_skipped', { creator_id: creatorId, doc_id: docId, reason: 'document_gone' }); return 'gone'; }
    if (doc.version !== version || (doc.status !== 'queued' && doc.status !== 'reading')) {
        log('info', 'kb.ingest_skipped', { creator_id: creatorId, doc_id: docId, reason: doc.version !== version ? 'stale_version' : 'not_waiting', doc_status: doc.status });
        return 'skipped';
    }
    if (!doc.storage_key) return fail(creatorId, docId, 'file_missing');

    try {
        await setStatus(creatorId, docId, 'reading', null, ['queued', 'reading']);

        const bytes = await readFile(doc.storage_key);
        if (!bytes) return await fail(creatorId, docId, 'file_missing');
        const sha = createHash('sha256').update(bytes).digest('hex');

        const duplicate = await findDuplicate(creatorId, sha, docId);
        if (duplicate) {
            await withTransaction(async (tx) => {
                await queueObjectDeletion(tx, doc.storage_key!);
                await tx.query(
                    `UPDATE kb_documents SET storage_key = NULL, flags = flags || jsonb_build_object('duplicate_of', $3::text), updated_at = NOW()
                      WHERE creator_id = $1 AND id = $2`,
                    [creatorId, docId, duplicate.id]
                );
            });
            return await fail(creatorId, docId, 'duplicate', { duplicate_of: duplicate.id });
        }

        let text: string;
        try {
            text = normalizeText(decodeText(bytes));
        } catch (err) {
            if (err instanceof NotTextError) return await fail(creatorId, docId, err.reason === 'binary' ? 'not_text' : err.reason === 'encoding' ? 'encoding' : 'empty');
            throw err;
        }
        if (text === '') return await fail(creatorId, docId, 'empty');

        const chunks = chunkText(text);
        if (chunks.length === 0) return await fail(creatorId, docId, 'empty');

        const platform = await readPlatformSettings();
        const used = await kbTablesBytes();
        const need = estimateBytes(chunks);
        if (used + need > platform.budgetMb * 1024 * 1024) {
            return await fail(creatorId, docId, 'budget_full', { used_mb: Math.round(used / 1048576), need_mb: Math.round(need / 1048576), budget_mb: platform.budgetMb });
        }

        // Scans. Personal values are counted and keyed here and go nowhere else.
        const pii = { counts: {} as Partial<Record<PiiKind, number>>, keys: new Set<string>() };
        const flags: Array<Record<string, unknown>> = [];
        let flagged = 0;
        let instruction = 0;
        let links = 0;
        for (const c of chunks) {
            mergeScans(pii, scanPii(c.text));
            const scan = scanInstructions(c.text);
            flags.push(chunkFlags(scan));
            if (scan.flagged) flagged++;
            if (scan.instruction) instruction++;
            links += scan.links;
        }
        const tokens = chunks.reduce((n, c) => n + c.tokens, 0);
        const lang = detectLang(text);

        const landed = await withTransaction(async (tx) => {
            // The row may have been deleted, or replaced, while this ran: it is read again under a lock, and nothing is written for a row that moved on.
            const locked = await tx.query<{ status: string; version: number }>('SELECT status, version FROM kb_documents WHERE creator_id = $1 AND id = $2 FOR UPDATE', [creatorId, docId]);
            const row = locked.rows[0];
            if (!row || row.version !== version || (row.status !== 'reading' && row.status !== 'queued')) return false;
            await tx.query('DELETE FROM kb_chunks WHERE creator_id = $1 AND doc_id = $2', [creatorId, docId]);
            await insertChunks(tx, creatorId, docId, version, chunks, flags);
            await tx.query(
                `UPDATE kb_documents SET content_sha256 = $3, bytes = $4, lang = $5, tokens = $6, chunk_count = $7, pii = $8::jsonb, pii_keys = $9::text[],
                        flags = flags || $10::jsonb, live_version = version, status = 'ready', status_reason = NULL, status_at = NOW(), ready_at = NOW(), updated_at = NOW()
                  WHERE creator_id = $1 AND id = $2`,
                [creatorId, docId, sha, bytes.length, lang, tokens, chunks.length, JSON.stringify(pii.counts), [...pii.keys],
                    JSON.stringify({ flagged_passages: flagged, instruction_passages: instruction, links })]
            );
            await refreshAudience(tx, creatorId, docId);
            return true;
        });
        if (!landed) { log('info', 'kb.ingest_skipped', { creator_id: creatorId, doc_id: docId, reason: 'moved_on' }); return 'skipped'; }
        log('info', 'kb.ingest_done', {
            creator_id: creatorId, doc_id: docId, passages: chunks.length, size_est: tokens, flagged_passages: flagged, pii_kinds: Object.keys(pii.counts).length, ms: Date.now() - started,
        });
        return 'ready';
    } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        // Another document got the same bytes first (the unique index is the net under `findDuplicate`).
        if (code === '23505') return fail(creatorId, docId, 'duplicate');
        // The document was deleted while the transaction was open: nothing to write, and the delete already queued its file.
        if (code === '23503') { log('info', 'kb.ingest_skipped', { creator_id: creatorId, doc_id: docId, reason: 'document_gone' }); return 'gone'; }
        if (opts.lastAttempt) {
            log('error', 'kb.ingest_gave_up', { creator_id: creatorId, doc_id: docId, ...describeError(err) });
            return fail(creatorId, docId, err instanceof KbStorageError ? 'storage_unreachable' : 'unexpected');
        }
        throw err;
    }
}
