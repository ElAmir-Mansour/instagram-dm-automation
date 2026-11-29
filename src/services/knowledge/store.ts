/**
 * The knowledge base's SQL (K1): documents, passages, the deletion queue, the audience rule and the size budget. Every statement on a `kb_*` table names `creator_id`
 * (`isolation.test.ts` scans the whole source for that): a workspace's id comes from the caller, which got it from `getTenantId(req)` or from a job's own payload, never
 * from anything a client chose. The two statements that cannot name one say why where they stand (`kbTablesBytes`, and the deletion queue in `storage.ts`).
 */
import type { QueryResultRow } from 'pg';
import { queryOne, queryRows } from '../../db/query.js';
import { pool } from '../../config/db.js';
import type { Exec } from '../studio/common.js';
import type { KbDocumentView, KbSourceKind, KbStatus, KbVisibility } from './types.js';

/** The columns a list or a detail read returns: everything a person may see, and never the storage key, the keyed hashes or the passages' text. */
const VIEW_COLUMNS = `d.id, d.title, d.source_kind, d.mime, d.bytes::float8 AS bytes, d.visibility, d.status, d.status_reason, d.status_at, d.lang, d.pages, d.tokens,
    d.chunk_count, d.pii, (d.pii_confirmed_at IS NOT NULL) AS pii_confirmed, d.expires_on, d.version, d.live_version, d.uploaded_by, d.created_at, d.updated_at, d.ready_at,
    (SELECT COUNT(*) FROM kb_chunks c WHERE c.doc_id = d.id AND c.creator_id = d.creator_id AND c.live
        AND COALESCE((c.flags->>'flagged')::boolean, false) AND NOT COALESCE((c.flags->>'cleared')::boolean, false))::int AS flagged_passages`;

interface ViewRow extends QueryResultRow {
    id: string; title: string; source_kind: string; mime: string | null; bytes: number; visibility: KbVisibility; status: KbStatus; status_reason: string | null;
    status_at: Date | string; lang: string | null; pages: number | null; tokens: number | null; chunk_count: number; pii: Record<string, number> | null;
    pii_confirmed: boolean; expires_on: Date | string | null; version: number; live_version: number; uploaded_by: string | null;
    created_at: Date | string; updated_at: Date | string; ready_at: Date | string | null; flagged_passages: number;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const day = (v: Date | string | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export function toView(row: ViewRow): KbDocumentView {
    return {
        id: row.id, title: row.title, source_kind: row.source_kind, mime: row.mime, bytes: Number(row.bytes) || 0, visibility: row.visibility, status: row.status,
        status_reason: row.status_reason, status_at: iso(row.status_at)!, lang: row.lang, pages: row.pages, tokens: row.tokens, chunk_count: row.chunk_count,
        pii: row.pii ?? {}, pii_confirmed: row.pii_confirmed, flagged_passages: row.flagged_passages, expires_on: day(row.expires_on),
        version: row.version, live_version: row.live_version, uploaded_by: row.uploaded_by, created_at: iso(row.created_at)!, updated_at: iso(row.updated_at)!, ready_at: iso(row.ready_at),
    };
}

/** The most documents a list answers with. A workspace holding more than this is a platform decision (the size budget stops it long before). */
export const LIST_LIMIT = 500;

export async function listDocuments(creatorId: string): Promise<KbDocumentView[]> {
    const rows = await queryRows<ViewRow>(`SELECT ${VIEW_COLUMNS} FROM kb_documents d WHERE d.creator_id = $1 ORDER BY d.created_at DESC LIMIT ${LIST_LIMIT}`, [creatorId]);
    return rows.map(toView);
}

export async function getDocumentView(creatorId: string, id: string): Promise<KbDocumentView | null> {
    const row = await queryOne<ViewRow>(`SELECT ${VIEW_COLUMNS} FROM kb_documents d WHERE d.creator_id = $1 AND d.id = $2`, [creatorId, id]);
    return row ? toView(row) : null;
}

/** The row the server itself works from: the storage key and the version, which no answer to a browser carries. */
export interface KbDocumentRow extends QueryResultRow {
    id: string; creator_id: string; title: string; source_kind: KbSourceKind; mime: string | null; bytes: number; storage_key: string | null; content_sha256: string | null;
    visibility: KbVisibility; status: KbStatus; version: number; live_version: number; pii: Record<string, number> | null; pii_confirmed_at: Date | string | null;
    uploaded_by: string | null;
}

export async function getDocumentRow(creatorId: string, id: string, exec: Exec = pool as unknown as Exec): Promise<KbDocumentRow | null> {
    const r = await exec.query<KbDocumentRow>(
        `SELECT id, creator_id, title, source_kind, mime, bytes::float8 AS bytes, storage_key, content_sha256, visibility, status, version, live_version, pii, pii_confirmed_at, uploaded_by
           FROM kb_documents WHERE creator_id = $1 AND id = $2`,
        [creatorId, id]
    );
    return r.rows[0] ?? null;
}

export interface NewDocument {
    id: string;
    creatorId: string;
    title: string;
    sourceKind: KbSourceKind;
    sourceRef: string | null;
    mime: string;
    bytes: number;
    storageKey: string;
    contentSha256?: string | null;
    uploadedBy: string | null;
    status: KbStatus;
}

export async function insertDocument(exec: Exec, doc: NewDocument): Promise<void> {
    await exec.query(
        `INSERT INTO kb_documents (id, creator_id, title, source_kind, source_ref, mime, bytes, storage_key, content_sha256, uploaded_by, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [doc.id, doc.creatorId, doc.title, doc.sourceKind, doc.sourceRef, doc.mime, doc.bytes, doc.storageKey, doc.contentSha256 ?? null, doc.uploadedBy, doc.status]
    );
}

/** Another document of this workspace holding exactly these bytes (FR-009), or null. */
export async function findDuplicate(creatorId: string, sha256: string, exceptId: string | null, exec: Exec = pool as unknown as Exec): Promise<{ id: string; title: string } | null> {
    const r = await exec.query<{ id: string; title: string }>(
        'SELECT id, title FROM kb_documents WHERE creator_id = $1 AND content_sha256 = $2 AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1',
        [creatorId, sha256, exceptId]
    );
    return r.rows[0] ?? null;
}

/**
 * Move a document's status, only from one of `from` (a stale job or a double click cannot move it backwards). Returns whether a row moved. `reason` is a short code or
 * sentence key, never a person's text.
 */
export async function setStatus(
    creatorId: string, id: string, to: KbStatus, reason: string | null, from: readonly KbStatus[], exec: Exec = pool as unknown as Exec
): Promise<boolean> {
    const r = await exec.query(
        `UPDATE kb_documents SET status = $3, status_reason = $4, status_at = NOW(), updated_at = NOW()
          WHERE creator_id = $1 AND id = $2 AND status = ANY($5::text[])`,
        [creatorId, id, to, reason, [...from]]
    );
    return (r.rowCount ?? 0) > 0;
}

/**
 * The ONE writer of `kb_chunks.public_ok` (plan §1): a passage may be used for a customer-facing answer only when its document is public, any personal data in the document was
 * confirmed by the owner, the document has not expired, and the passage is not flagged (an instruction, a link, an address) unless the owner cleared it. Called in the same
 * transaction as every change that can move any of the four.
 */
export async function refreshAudience(exec: Exec, creatorId: string, docId: string): Promise<void> {
    await exec.query(
        `UPDATE kb_chunks c SET public_ok = (
                d.visibility = 'public'
            AND (d.pii = '{}'::jsonb OR d.pii_confirmed_at IS NOT NULL)
            AND (d.expires_on IS NULL OR d.expires_on >= CURRENT_DATE)
            AND (NOT COALESCE((c.flags->>'flagged')::boolean, false) OR COALESCE((c.flags->>'cleared')::boolean, false)))
           FROM kb_documents d
          WHERE c.creator_id = $1 AND c.doc_id = $2 AND d.creator_id = $1 AND d.id = c.doc_id`,
        [creatorId, docId]
    );
}

/** Delete a document and queue its file in ONE transaction: the passages go with the row (cascade), so they are out of every answer the moment it commits. */
export async function deleteDocumentRow(exec: Exec, creatorId: string, id: string): Promise<{ storageKey: string | null; chunks: number } | null> {
    const chunks = await exec.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM kb_chunks WHERE creator_id = $1 AND doc_id = $2', [creatorId, id]);
    const gone = await exec.query<{ storage_key: string | null }>('DELETE FROM kb_documents WHERE creator_id = $1 AND id = $2 RETURNING storage_key', [creatorId, id]);
    const row = gone.rows[0];
    if (!row) return null;
    if (row.storage_key) await queueObjectDeletion(exec, row.storage_key);
    return { storageKey: row.storage_key, chunks: chunks.rows[0]?.n ?? 0 };
}

/** Queue a storage key for removal. `kb_object_deletions` holds keys (which name their workspace) and nothing else, so it carries no `creator_id` of its own. */
export async function queueObjectDeletion(exec: Exec, key: string): Promise<void> {
    await exec.query('INSERT INTO kb_object_deletions (storage_key) VALUES ($1) ON CONFLICT (storage_key) DO NOTHING', [key]);
}

/**
 * Bytes the knowledge tables hold in the database, indexes and TOAST included: the size budget's measure (FR-045). Platform-wide by nature (a table's size is not a workspace's),
 * so it names no workspace; it reads a size and no row.
 */
export async function kbTablesBytes(): Promise<number> {
    const row = await queryOne<{ bytes: string | number }>("SELECT (pg_total_relation_size('kb_documents') + pg_total_relation_size('kb_chunks'))::float8 AS bytes");
    return Number(row?.bytes ?? 0) || 0;
}

/** One passage as the search and the review list show it. */
export interface KbPassage {
    id: string;
    doc_id: string;
    title: string;
    heading_path: string;
    page_from: number | null;
    text: string;
    visibility: KbVisibility;
    score: number | null;
    flagged: boolean;
    cleared: boolean;
    updated_at: string;
}

interface PassageRow extends QueryResultRow {
    id: string; doc_id: string; title: string; heading_path: string; page_from: number | null; text: string; visibility: KbVisibility; score: number | null;
    flags: Record<string, unknown> | null; updated_at: Date | string;
}

const toPassage = (r: PassageRow): KbPassage => ({
    id: r.id, doc_id: r.doc_id, title: r.title, heading_path: r.heading_path, page_from: r.page_from, text: r.text, visibility: r.visibility,
    score: r.score === null ? null : Number(r.score), flagged: r.flags?.['flagged'] === true, cleared: r.flags?.['cleared'] === true, updated_at: iso(r.updated_at)!,
});

/** One live passage of this workspace by id, whole. */
export async function getPassage(creatorId: string, id: string): Promise<KbPassage | null> {
    const r = await queryOne<PassageRow>(
        `SELECT c.id, c.doc_id, d.title, c.heading_path, c.page_from, c.text, d.visibility, NULL::float8 AS score, c.flags, d.updated_at
           FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id AND d.creator_id = $1
          WHERE c.creator_id = $1 AND c.id = $2`,
        [creatorId, id]
    );
    return r ? toPassage(r) : null;
}

/** The passages of one document that are flagged and not cleared, in order: what the owner reviews. */
export async function listFlaggedPassages(creatorId: string, docId: string, limit: number): Promise<KbPassage[]> {
    const rows = await queryRows<PassageRow>(
        `SELECT c.id, c.doc_id, d.title, c.heading_path, c.page_from, c.text, d.visibility, NULL::float8 AS score, c.flags, d.updated_at
           FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id AND d.creator_id = $1
          WHERE c.creator_id = $1 AND c.doc_id = $2 AND c.live
            AND COALESCE((c.flags->>'flagged')::boolean, false) AND NOT COALESCE((c.flags->>'cleared')::boolean, false)
          ORDER BY c.ord LIMIT $3`,
        [creatorId, docId, limit]
    );
    return rows.map(toPassage);
}

/** Mark passages of one document as cleared by the owner. Only this workspace's own passages of this document move. Returns how many. */
export async function clearPassages(exec: Exec, creatorId: string, docId: string, ids: readonly string[] | 'all'): Promise<number> {
    const r = await exec.query(
        `UPDATE kb_chunks SET flags = flags || '{"cleared": true}'::jsonb
          WHERE creator_id = $1 AND doc_id = $2 AND COALESCE((flags->>'flagged')::boolean, false)
            AND NOT COALESCE((flags->>'cleared')::boolean, false) AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`,
        [creatorId, docId, ids === 'all' ? null : [...ids]]
    );
    return r.rowCount ?? 0;
}

/**
 * Words search over the live passages of ONE workspace (K1: the keyword leg only; K3 adds the vector leg and fuses them). `audience` is the literal 'staff' on the Documents
 * tab's route; a customer-facing caller would pass the literal 'public' (K6) and get only `public_ok` passages. `tsQuery` is `websearch_to_tsquery` text built by `fold.ts`.
 */
export async function searchWords(creatorId: string, audience: 'staff' | 'public', tsQuery: string, limit: number, exec: Exec = pool as unknown as Exec): Promise<KbPassage[]> {
    const r = await exec.query<PassageRow>(
        `SELECT c.id, c.doc_id, d.title, c.heading_path, c.page_from, c.text, d.visibility, ts_rank_cd(c.tsv, q.query, 32)::float8 AS score, c.flags, d.updated_at
           FROM kb_chunks c
           JOIN kb_documents d ON d.id = c.doc_id AND d.creator_id = $1
           CROSS JOIN websearch_to_tsquery('kb_ar', $3) AS q(query)
          WHERE c.creator_id = $1 AND c.live AND ($2::text = 'staff' OR c.public_ok) AND c.tsv @@ q.query
          ORDER BY score DESC, c.ord
          LIMIT $4`,
        [creatorId, audience, tsQuery, limit]
    );
    return r.rows.map(toPassage);
}

/** The counts the Documents tab's header shows: documents by status, passages, and bytes of originals. */
export async function workspaceTotals(creatorId: string): Promise<{ documents: number; ready: number; passages: number; bytes: number }> {
    const row = await queryOne<{ documents: number; ready: number; passages: number; bytes: number }>(
        `SELECT COUNT(*)::int AS documents, COUNT(*) FILTER (WHERE status = 'ready')::int AS ready, COALESCE(SUM(chunk_count), 0)::int AS passages, COALESCE(SUM(bytes), 0)::float8 AS bytes
           FROM kb_documents WHERE creator_id = $1`,
        [creatorId]
    );
    return row ?? { documents: 0, ready: 0, passages: 0, bytes: 0 };
}
