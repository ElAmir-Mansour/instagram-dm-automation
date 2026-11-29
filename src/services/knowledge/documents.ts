/**
 * What the knowledge routes do, one function each (K1): sign an upload, confirm it, paste text, make a document public, clear a review, delete, open the original, search.
 * The routes only read the request, check the role and send the answer; the rules live here so a test can call them without a server.
 *
 * Every function takes the workspace (`creatorId`) from the caller, which got it from `getTenantId(req)`. A document id from a request is looked up WITH the workspace:
 * another workspace's id is "not found", never "forbidden" (it must not confirm that the id exists).
 */
import { createHash, randomUUID } from 'node:crypto';
import { getJobQueue } from '../../jobs/queue.js';
import { log } from '../../utils/log.js';
import type { ErrorCode, ErrorParams } from '../errorCodes.js';
import { withTransaction } from '../studio/common.js';
import { chunkText } from './chunk.js';
import { queryTerms, tsQueryText } from './fold.js';
import { normalizeText } from './normalize.js';
import { readPlatformSettings } from './settings.js';
import {
    clearPassages, deleteDocumentRow, findDuplicate, getDocumentRow, getDocumentView, getPassage, insertDocument, kbTablesBytes, listFlaggedPassages, queueObjectDeletion,
    refreshAudience, searchWords, setStatus, type KbPassage,
} from './store.js';
import { drainDeletions, headFile, KbStorageError, putFile, signDownload, signUpload } from './storage.js';
import {
    kbFileType, kbStorageKey, KB_MAX_PASTE_CHARS, KB_TITLE_MAX, type KbDocumentView, type KbVisibility,
} from './types.js';

/** A refusal the routes send as it is: an HTTP status, a registered code, its params and the English sentence behind Details. */
export class KbError extends Error {
    constructor(readonly status: number, readonly code: ErrorCode, readonly params: ErrorParams, message: string) {
        super(message);
        this.name = 'KbError';
    }
}

const notFound = () => new KbError(404, 'KB_DOCUMENT_NOT_FOUND', {}, 'That document does not exist in this workspace.');

/** A storage failure as the refusal the person reads: the free allowance and an unconfigured bucket are 503 `KB_STORAGE_UNAVAILABLE`. */
function storageRefusal(err: unknown): never {
    if (err instanceof KbStorageError) {
        throw new KbError(503, 'KB_STORAGE_UNAVAILABLE', {}, err.reason === 'limit' ? 'The free storage allowance is used up for now.' : 'Private storage for documents is not available right now.');
    }
    throw err;
}

/** A title from what the person typed, or from a file name without its extension: one line, cut to the column's limit. Null when nothing is left. */
export function cleanTitle(input: unknown, fallbackFileName?: string): string | null {
    const pick = (v: unknown): string => (typeof v === 'string' ? normalizeText(v).replace(/\s+/g, ' ').trim() : '');
    let title = pick(input);
    if (title === '' && fallbackFileName) title = pick(fallbackFileName.replace(/\.[A-Za-z0-9]{1,10}$/, '').replace(/[_]+/g, ' '));
    title = [...title].slice(0, KB_TITLE_MAX).join('').trim();
    return /[\p{L}\p{N}]/u.test(title) ? title : null;
}

/** The ids and numbers of one document's ingest job. The dedupe key names the version and the round, so a retry or a later round is never swallowed by an old key. */
async function queueIngest(creatorId: string, docId: string, version: number): Promise<void> {
    await getJobQueue().enqueue({
        kind: 'kb.ingest',
        payload: { creatorId, docId, version, round: 0 },
        creatorId,
        dedupeKey: `kb:ingest:${docId}:v${version}:r0`,
    });
}

async function assertBudgetFor(addBytes: number): Promise<void> {
    const platform = await readPlatformSettings();
    if ((await kbTablesBytes()) + addBytes > platform.budgetMb * 1024 * 1024) {
        log('warn', 'kb.budget_full', { budget_mb: platform.budgetMb });
        throw new KbError(409, 'KB_BUDGET_FULL', {}, 'The knowledge base has used the space it is allowed.');
    }
}

// ─── Upload ──────────────────────────────────────────────────────────────────────────────────

export interface SignInput { filename: unknown; mime: unknown; size: unknown; title?: unknown }
export interface SignedDocument { document: KbDocumentView; upload: { url: string; method: 'PUT'; headers: Record<string, string>; expiresAt: string } }

/**
 * Step 1: check the file (type, size) BEFORE anything is stored, write the document row as `uploading`, and return a link the browser PUTs the file to. The row exists from
 * here so the PUT's declared size counts against R2's free storage while it is on its way (`kb_documents.bytes`).
 */
export async function signDocumentUpload(creatorId: string, userId: string | null, input: SignInput): Promise<SignedDocument> {
    const type = kbFileType(input.filename, input.mime);
    if (!type) throw new KbError(400, 'KB_FILE_TYPE', {}, 'Only .txt and .md files, or pasted text, can be added for now.');
    const size = typeof input.size === 'number' && Number.isFinite(input.size) ? Math.floor(input.size) : NaN;
    if (!Number.isFinite(size) || size < 1) throw new KbError(400, 'KB_TEXT_EMPTY', {}, 'That file is empty.');
    const platform = await readPlatformSettings();
    if (size > platform.uploadCapMb * 1024 * 1024) throw new KbError(400, 'KB_FILE_TOO_LARGE', { maxMb: platform.uploadCapMb }, `Files can be up to ${platform.uploadCapMb} MB.`);
    const title = cleanTitle(input.title, typeof input.filename === 'string' ? input.filename : undefined);
    if (!title) throw new KbError(400, 'KB_TEXT_EMPTY', {}, 'Give the document a title.');
    await assertBudgetFor(size * 2);

    const id = randomUUID();
    const key = kbStorageKey(creatorId, id, 1);
    let upload;
    try {
        upload = await signUpload(key, type.mime, size);
    } catch (err) { storageRefusal(err); }
    await withTransaction((tx) => insertDocument(tx, {
        id, creatorId, title, sourceKind: 'file', sourceRef: null, mime: type.mime, bytes: size, storageKey: key, uploadedBy: userId, status: 'uploading',
    }));
    const document = (await getDocumentView(creatorId, id))!;
    log('info', 'kb.upload_signed', { creator_id: creatorId, doc_id: id, size_est: size });
    return { document, upload: { url: upload.url, method: 'PUT', headers: upload.headers, expiresAt: upload.expiresAt } };
}

/**
 * Step 3: the browser says the PUT finished. The object is HEADed (the signed PUT does not bind the size): nothing there is 409 `KB_NOT_UPLOADED`; over the cap is refused
 * and the object queued for removal; otherwise the document is `queued` and `kb.ingest` is enqueued. Confirming twice is harmless: only an `uploading` row moves.
 */
export async function confirmUpload(creatorId: string, docId: string): Promise<KbDocumentView> {
    const doc = await getDocumentRow(creatorId, docId);
    if (!doc) throw notFound();
    if (doc.status === 'queued') {
        // Confirmed before, but its job may never have been written (a failed enqueue): write it again. The dedupe key makes a second one a no-op.
        await queueIngest(creatorId, docId, doc.version);
        return (await getDocumentView(creatorId, docId))!;
    }
    if (doc.status !== 'uploading') return (await getDocumentView(creatorId, docId))!;
    if (!doc.storage_key) throw new KbError(409, 'KB_NOT_UPLOADED', {}, 'The file did not arrive.');
    let found;
    try { found = await headFile(doc.storage_key); } catch (err) { storageRefusal(err); }
    if (!found) throw new KbError(409, 'KB_NOT_UPLOADED', {}, 'The file did not arrive. Choose it again.');
    const platform = await readPlatformSettings();
    const size = found.size ?? doc.bytes;
    if (size > platform.uploadCapMb * 1024 * 1024) {
        await withTransaction(async (tx) => {
            await queueObjectDeletion(tx, doc.storage_key!);
            await tx.query(`UPDATE kb_documents SET storage_key = NULL, bytes = $3, status = 'failed', status_reason = 'too_large', status_at = NOW(), updated_at = NOW() WHERE creator_id = $1 AND id = $2`, [creatorId, docId, size]);
        });
        await drainDeletions(10);
        throw new KbError(400, 'KB_FILE_TOO_LARGE', { maxMb: platform.uploadCapMb }, `Files can be up to ${platform.uploadCapMb} MB.`);
    }
    await withTransaction(async (tx) => {
        await tx.query('UPDATE kb_documents SET bytes = $3, updated_at = NOW() WHERE creator_id = $1 AND id = $2', [creatorId, docId, size]);
        await setStatus(creatorId, docId, 'queued', null, ['uploading'], tx);
    });
    try {
        await queueIngest(creatorId, docId, doc.version);
    } catch (err) {
        // No job: put the document back where a second confirm can move it (it is also safe to confirm again once `queued`).
        await setStatus(creatorId, docId, 'uploading', null, ['queued']);
        throw err;
    }
    return (await getDocumentView(creatorId, docId))!;
}

/**
 * Pasted text: the same pipeline as a file. The text is stored as an object like any file (never in `jobs.payload`, never in a log), the SHA-256 is taken here so the same text
 * pasted twice is 409 `KB_DUPLICATE` at once, and `kb.ingest` does the rest.
 */
export async function pasteText(creatorId: string, userId: string | null, input: { title?: unknown; text?: unknown }): Promise<KbDocumentView> {
    const text = normalizeText(typeof input.text === 'string' ? input.text.slice(0, KB_MAX_PASTE_CHARS + 1) : '');
    if (text === '' || chunkText(text).length === 0) throw new KbError(400, 'KB_TEXT_EMPTY', {}, 'There is no text to add.');
    if (text.length > KB_MAX_PASTE_CHARS) throw new KbError(400, 'KB_FILE_TOO_LARGE', { maxMb: 1 }, 'Pasted text can be up to 1,000,000 characters. Add a file for more.');
    const title = cleanTitle(input.title);
    if (!title) throw new KbError(400, 'KB_TEXT_EMPTY', {}, 'Give the document a title.');
    const bytes = Buffer.from(text, 'utf8');
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (await findDuplicate(creatorId, sha, null)) throw new KbError(409, 'KB_DUPLICATE', {}, 'This text is already in the knowledge base.');
    await assertBudgetFor(bytes.length * 2);

    const id = randomUUID();
    const key = kbStorageKey(creatorId, id, 1);
    await withTransaction((tx) => insertDocument(tx, {
        id, creatorId, title, sourceKind: 'text', sourceRef: null, mime: 'text/plain', bytes: bytes.length, storageKey: key, uploadedBy: userId, status: 'uploading',
    }));
    try {
        await putFile(key, bytes, 'text/plain');
    } catch (err) {
        // Nothing arrived: the row goes (no file to queue), and the person is told storage is not available.
        await withTransaction((tx) => tx.query('DELETE FROM kb_documents WHERE creator_id = $1 AND id = $2', [creatorId, id]));
        storageRefusal(err);
    }
    await setStatus(creatorId, id, 'queued', null, ['uploading']);
    try {
        await queueIngest(creatorId, id, 1);
    } catch (err) {
        // Nothing will ever read this text: take the row and the file back, so the person is told and can try again.
        await withTransaction((tx) => deleteDocumentRow(tx, creatorId, id));
        await drainDeletions(10);
        throw err;
    }
    log('info', 'kb.text_added', { creator_id: creatorId, doc_id: id, size_est: bytes.length });
    return (await getDocumentView(creatorId, id))!;
}

// ─── Who may see a document ──────────────────────────────────────────────────────────────────

/**
 * Make a document public or staff-only (the workspace OWNER's act; the route checks the role). Public needs the document `ready`, and personal data found in it confirmed
 * first (409 `KB_PII_UNCONFIRMED`). The passages' `public_ok` is rewritten in the same transaction. Returns the document, or throws 404.
 */
export async function setVisibility(creatorId: string, docId: string, visibility: KbVisibility): Promise<{ before: KbVisibility; document: KbDocumentView }> {
    const before = await withTransaction(async (tx) => {
        const r = await tx.query<{ visibility: KbVisibility; status: string; pii: Record<string, number> | null; pii_confirmed_at: Date | null }>(
            'SELECT visibility, status, pii, pii_confirmed_at FROM kb_documents WHERE creator_id = $1 AND id = $2 FOR UPDATE', [creatorId, docId]
        );
        const row = r.rows[0];
        if (!row) throw notFound();
        if (visibility === 'public') {
            if (row.status !== 'ready') throw new KbError(409, 'KB_NOT_READY', {}, 'The document is not ready yet.');
            if (Object.keys(row.pii ?? {}).length > 0 && !row.pii_confirmed_at) throw new KbError(409, 'KB_PII_UNCONFIRMED', {}, 'Confirm the personal data found in this document first.');
        }
        await tx.query('UPDATE kb_documents SET visibility = $3, updated_at = NOW() WHERE creator_id = $1 AND id = $2', [creatorId, docId, visibility]);
        await refreshAudience(tx, creatorId, docId);
        return row.visibility;
    });
    return { before, document: (await getDocumentView(creatorId, docId))! };
}

/**
 * The owner's review of a document: confirm that the personal data found in it may stay (`pii: 'confirm'`), and/or clear flagged passages (`chunks`: ids, or 'all'). Only this
 * workspace's own passages of this document move. `public_ok` is rewritten in the same transaction.
 */
export async function reviewDocument(
    creatorId: string, docId: string, userId: string | null, input: { pii?: unknown; chunks?: unknown }
): Promise<{ document: KbDocumentView; confirmed: boolean; cleared: number }> {
    const confirm = input.pii === 'confirm';
    let ids: string[] | 'all' | null = null;
    if (input.chunks === 'all') ids = 'all';
    else if (Array.isArray(input.chunks)) ids = input.chunks.filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)).slice(0, 1000);
    const result = await withTransaction(async (tx) => {
        const doc = await getDocumentRow(creatorId, docId, tx);
        if (!doc) throw notFound();
        let confirmed = false;
        if (confirm && Object.keys(doc.pii ?? {}).length > 0) {
            await tx.query('UPDATE kb_documents SET pii_confirmed_at = NOW(), pii_confirmed_by = $3, updated_at = NOW() WHERE creator_id = $1 AND id = $2', [creatorId, docId, userId]);
            confirmed = true;
        }
        const cleared = ids === null || (Array.isArray(ids) && ids.length === 0) ? 0 : await clearPassages(tx, creatorId, docId, ids);
        await refreshAudience(tx, creatorId, docId);
        return { confirmed, cleared };
    });
    return { document: (await getDocumentView(creatorId, docId))!, ...result };
}

/** The flagged passages of a document, for the owner's review. */
export async function flaggedPassages(creatorId: string, docId: string): Promise<KbPassage[]> {
    if (!(await getDocumentRow(creatorId, docId))) throw notFound();
    return listFlaggedPassages(creatorId, docId, 50);
}

// ─── Delete, and the original ────────────────────────────────────────────────────────────────

/**
 * Delete a document: its row and passages in ONE transaction (so no answer or search can use it after the commit), its file queued, then one attempt to remove the file at
 * once. A file that is not removed now is removed by the daily sweep. Returns what was removed (counts only), or throws 404.
 */
export async function deleteDocument(creatorId: string, docId: string): Promise<{ passages: number; fileQueued: boolean }> {
    const gone = await withTransaction((tx) => deleteDocumentRow(tx, creatorId, docId));
    if (!gone) throw notFound();
    // One try now, so "deleted" is true in storage within seconds in the common case; failures wait for the sweep (never thrown at the person: the delete itself succeeded).
    if (gone.storageKey) {
        try { await drainDeletions(10); } catch (err) { log('warn', 'kb.delete_drain_failed', { creator_id: creatorId, doc_id: docId, reason: (err as Error)?.name }); }
    }
    return { passages: gone.chunks, fileQueued: gone.storageKey !== null };
}

/** A link to the original that works five minutes. The route has just checked the membership and writes the audit row. */
export async function originalLink(creatorId: string, docId: string): Promise<{ url: string; expiresInSeconds: number }> {
    const doc = await getDocumentRow(creatorId, docId);
    if (!doc) throw notFound();
    if (!doc.storage_key) throw new KbError(409, 'KB_NOT_UPLOADED', {}, 'The original file is no longer stored.');
    try { return await signDownload(doc.storage_key); } catch (err) { storageRefusal(err); }
}

// ─── Search ──────────────────────────────────────────────────────────────────────────────────

/** How many passages a words search returns, and how much of each is sent (the person opens a passage for the rest). */
export const SEARCH_LIMIT = 10;
export const SNIPPET_CHARS = 700;

export interface SearchHit extends Omit<KbPassage, 'text'> { snippet: string; truncated: boolean }

/**
 * Words search over the workspace's live passages, for staff (both audiences). A question with no content word (letters only in stopwords, an emoji, a link alone) is an
 * empty answer with no query. Logs counts and time, never the question (FR-036).
 */
export async function searchDocuments(creatorId: string, question: unknown): Promise<{ hits: SearchHit[]; terms: number }> {
    const terms = queryTerms(question);
    if (terms.length === 0) return { hits: [], terms: 0 };
    const started = Date.now();
    const passages = await searchWords(creatorId, 'staff', tsQueryText(terms), SEARCH_LIMIT);
    const hits = passages.map(({ text, ...rest }) => ({ ...rest, snippet: [...text].slice(0, SNIPPET_CHARS).join(''), truncated: [...text].length > SNIPPET_CHARS }));
    log('info', 'kb.search', { creator_id: creatorId, words: terms.length, results: hits.length, ms: Date.now() - started });
    return { hits, terms: terms.length };
}

/** One passage of this workspace, whole (opening a source): viewers may. 404 when it is not this workspace's. */
export async function openPassage(creatorId: string, passageId: string): Promise<KbPassage> {
    if (!/^[0-9a-f-]{36}$/i.test(passageId)) throw new KbError(404, 'KB_DOCUMENT_NOT_FOUND', {}, 'That passage does not exist in this workspace.');
    const passage = await getPassage(creatorId, passageId);
    if (!passage) throw new KbError(404, 'KB_DOCUMENT_NOT_FOUND', {}, 'That passage does not exist in this workspace.');
    return passage;
}
