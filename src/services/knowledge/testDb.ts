/**
 * Tests only: an in-memory stand-in for the knowledge tables, driven through `pool.query` and `pool.connect` like the other fakes in this repo (`monteur/testDb.ts`). It
 * ANSWERS the statements `store.ts`, `documents.ts`, `ingest.ts` and `storage.ts` run, by their beginning, and does what the real SQL does for each: it keeps documents,
 * passages and the deletion queue, applies the unique-content rule, cascades a delete, rolls a transaction back, and computes `public_ok` the way `refreshAudience` does.
 * A statement it does not know throws, so a new statement cannot slip past the tests unanswered. The keyword leg is approximated by the words of the folded text (the real one
 * is `kb_ar` in Postgres: `knowledge.pg.test.ts` runs it for real when `KB_TEST_DATABASE_URL` is set).
 *
 * It also holds the pieces a service test needs around the tables: `app_settings`, the `jobs` the routes enqueue, the audit rows, and a fake private storage
 * (`FakeStorage`, installed with `setKbStorage`) that records every key and every call.
 */
import type { ObjectStorageClient, ObjectStream, SignedUpload } from '../supabaseStorage.js';
import { StorageApiError } from '../supabaseStorage.js';
import { pool } from '../../config/db.js';
import { invalidateTenantCache } from '../tenant.js';
import { foldForSearch } from './fold.js';
import { setKbStorage } from './storage.js';

export interface DocRow {
    id: string; creator_id: string; title: string; source_kind: string; source_ref: string | null; mime: string | null; bytes: number; storage_key: string | null;
    content_sha256: string | null; visibility: 'staff' | 'public'; status: string; status_reason: string | null; status_at: Date; lang: string | null; pages: number | null;
    tokens: number | null; chunk_count: number; pii: Record<string, number>; pii_keys: string[]; pii_confirmed_at: Date | null; pii_confirmed_by: string | null;
    flags: Record<string, unknown>; expires_on: string | null; version: number; live_version: number; uploaded_by: string | null;
    created_at: Date; updated_at: Date; ready_at: Date | null;
}
export interface ChunkRow {
    id: string; doc_id: string; creator_id: string; doc_version: number; live: boolean; public_ok: boolean; ord: number; heading_path: string; lang: string; tokens: number;
    text: string; search_text: string; flags: Record<string, unknown>;
}
export interface JobRow { kind: string; payload: any; dedupe_key: string | null; creator_id: string | null }

export interface KbFakeDb {
    docs: Map<string, DocRow>;
    chunks: ChunkRow[];
    deletions: string[];
    settings: Map<string, string>;
    jobs: JobRow[];
    audits: Array<{ action: string; targetId: string | null; detail: any }>;
    statements: string[];
    /** What `pg_total_relation_size` says: the size budget's measure. */
    tableBytes: number;
    /** Make the next statement matching this pattern throw (once). */
    failNext(pattern: RegExp, error?: Error): void;
    ran(pattern: RegExp): string[];
    restore(): void;
}

const unique = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function installKbDb(opts: { platformTenant?: string } = {}): KbFakeDb {
    const original = { query: pool.query, connect: pool.connect };
    if (opts.platformTenant) invalidateTenantCache();
    let seq = 1;
    const db: KbFakeDb = {
        docs: new Map(), chunks: [], deletions: [], settings: new Map(), jobs: [], audits: [], statements: [], tableBytes: 1_000_000,
        failNext: (pattern, error = new Error('connection terminated')) => { failures.push({ pattern, error }); },
        ran: (pattern) => db.statements.filter((s) => pattern.test(s)),
        restore: () => {
            (pool as unknown as { query: unknown }).query = original.query;
            (pool as unknown as { connect: unknown }).connect = original.connect;
            if (opts.platformTenant) invalidateTenantCache();
        },
    };
    const failures: Array<{ pattern: RegExp; error: Error }> = [];
    let snapshot: { docs: Map<string, DocRow>; chunks: ChunkRow[]; deletions: string[] } | null = null;
    const clone = <T,>(v: T): T => structuredClone(v);

    const viewRow = (d: DocRow) => ({
        ...d, bytes: d.bytes, pii_confirmed: d.pii_confirmed_at !== null,
        flagged_passages: db.chunks.filter((c) => c.doc_id === d.id && c.creator_id === d.creator_id && c.live && c.flags['flagged'] === true && c.flags['cleared'] !== true).length,
    });
    const publicOk = (d: DocRow, c: ChunkRow): boolean => d.visibility === 'public'
        && (Object.keys(d.pii).length === 0 || d.pii_confirmed_at !== null)
        && (d.expires_on === null || d.expires_on >= new Date().toISOString().slice(0, 10))
        && (c.flags['flagged'] !== true || c.flags['cleared'] === true);
    const fail = (message: string): never => { throw Object.assign(new Error(message), {}); };

    const run = async (sql: string, p: any[] = []): Promise<{ rows: any[]; rowCount: number }> => {
        const flat = sql.replace(/\s+/g, ' ').trim();
        db.statements.push(flat);
        const hit = failures.findIndex((f) => f.pattern.test(flat));
        if (hit >= 0) throw failures.splice(hit, 1)[0]!.error;
        // Rows are copies, as a real database's are: a later write must not change a row somebody already read.
        const out = (rows: any[], rowCount = rows.length) => ({ rows: structuredClone(rows), rowCount });

        if (flat === 'BEGIN') { snapshot = { docs: clone(db.docs), chunks: clone(db.chunks), deletions: clone(db.deletions) }; return out([]); }
        if (flat === 'COMMIT') { snapshot = null; return out([]); }
        if (flat === 'ROLLBACK') { if (snapshot) { db.docs = snapshot.docs; db.chunks = snapshot.chunks; db.deletions = snapshot.deletions; snapshot = null; } return out([]); }

        // ── app_settings, the platform owner, audit, jobs ──
        if (/^SELECT value, is_secret FROM app_settings WHERE key = \$1$/.test(flat)) return out(db.settings.has(p[0]) ? [{ value: db.settings.get(p[0]), is_secret: false }] : []);
        if (/^SELECT id FROM creators ORDER BY created_at, id LIMIT 1$/.test(flat)) return out(opts.platformTenant ? [{ id: opts.platformTenant }] : []);
        if (/^SELECT email FROM users WHERE id = \$1$/.test(flat)) return out([{ email: 'operator@example.com' }]);
        if (/^INSERT INTO audit_log /.test(flat)) { db.audits.push({ action: p[2], targetId: p[4], detail: JSON.parse(p[5]) }); return out([{ id: 'audit-1' }]); }
        if (/^INSERT INTO jobs /.test(flat)) {
            if (p[3] && db.jobs.some((j) => j.dedupe_key === p[3])) return out([]);
            db.jobs.push({ kind: p[0], payload: JSON.parse(p[1]), creator_id: p[2], dedupe_key: p[3] });
            return out([{ id: `job-${db.jobs.length}` }]);
        }

        // ── kb_documents ──
        if (/^INSERT INTO kb_documents /.test(flat)) {
            const [id, creator_id, title, source_kind, source_ref, mime, bytes, storage_key, content_sha256, uploaded_by, status] = p;
            if (content_sha256 && [...db.docs.values()].some((d) => d.creator_id === creator_id && d.content_sha256 === content_sha256)) throw Object.assign(new Error('duplicate key value violates unique constraint "idx_kb_documents_creator_sha"'), { code: '23505' });
            const now = new Date();
            db.docs.set(id, { id, creator_id, title, source_kind, source_ref, mime, bytes, storage_key, content_sha256, visibility: 'staff', status, status_reason: null, status_at: now, lang: null, pages: null, tokens: null, chunk_count: 0, pii: {}, pii_keys: [], pii_confirmed_at: null, pii_confirmed_by: null, flags: {}, expires_on: null, version: 1, live_version: 0, uploaded_by, created_at: now, updated_at: now, ready_at: null });
            return out([], 1);
        }
        if (/^SELECT id, creator_id, title, source_kind, mime, bytes::float8 AS bytes, storage_key/.test(flat)) {
            const d = db.docs.get(p[1]);
            return out(d && d.creator_id === p[0] ? [d] : []);
        }
        if (/^SELECT d\.id, d\.title, d\.source_kind.* FROM kb_documents d WHERE d\.creator_id = \$1 AND d\.id = \$2$/.test(flat)) {
            const d = db.docs.get(p[1]);
            return out(d && d.creator_id === p[0] ? [viewRow(d)] : []);
        }
        if (/^SELECT d\.id, d\.title, d\.source_kind.* FROM kb_documents d WHERE d\.creator_id = \$1 ORDER BY d\.created_at DESC/.test(flat)) {
            return out([...db.docs.values()].filter((d) => d.creator_id === p[0]).sort((a, b) => b.created_at.getTime() - a.created_at.getTime()).map(viewRow));
        }
        if (/^SELECT COUNT\(\*\)::int AS documents, COUNT\(\*\) FILTER/.test(flat)) {
            const mine = [...db.docs.values()].filter((d) => d.creator_id === p[0]);
            return out([{ documents: mine.length, ready: mine.filter((d) => d.status === 'ready').length, passages: mine.reduce((n, d) => n + d.chunk_count, 0), bytes: mine.reduce((n, d) => n + d.bytes, 0) }]);
        }
        if (/^SELECT id, title FROM kb_documents WHERE creator_id = \$1 AND content_sha256 = \$2/.test(flat)) {
            const d = [...db.docs.values()].find((x) => x.creator_id === p[0] && x.content_sha256 === p[1] && (p[2] === null || x.id !== p[2]));
            return out(d ? [{ id: d.id, title: d.title }] : []);
        }
        if (/^UPDATE kb_documents SET status = \$3, status_reason = \$4, status_at = NOW\(\), updated_at = NOW\(\) WHERE creator_id = \$1 AND id = \$2 AND status = ANY\(\$5::text\[\]\)$/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (!d || d.creator_id !== p[0] || !(p[4] as string[]).includes(d.status)) return out([], 0);
            Object.assign(d, { status: p[2], status_reason: p[3], status_at: new Date(), updated_at: new Date() });
            return out([], 1);
        }
        if (/^SELECT status, version FROM kb_documents WHERE creator_id = \$1 AND id = \$2 FOR UPDATE$/.test(flat)) {
            const d = db.docs.get(p[1]);
            return out(d && d.creator_id === p[0] ? [{ status: d.status, version: d.version }] : []);
        }
        if (/^SELECT visibility, status, pii, pii_confirmed_at FROM kb_documents WHERE creator_id = \$1 AND id = \$2 FOR UPDATE$/.test(flat)) {
            const d = db.docs.get(p[1]);
            return out(d && d.creator_id === p[0] ? [d] : []);
        }
        if (/^UPDATE kb_documents SET content_sha256 = \$3, bytes = \$4, lang = \$5/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (!d || d.creator_id !== p[0]) return out([], 0);
            Object.assign(d, {
                content_sha256: p[2], bytes: p[3], lang: p[4], tokens: p[5], chunk_count: p[6], pii: JSON.parse(p[7]), pii_keys: p[8], flags: { ...d.flags, ...JSON.parse(p[9]) },
                live_version: d.version, status: 'ready', status_reason: null, status_at: new Date(), ready_at: new Date(), updated_at: new Date(),
            });
            return out([], 1);
        }
        if (/^UPDATE kb_documents SET storage_key = NULL, flags = flags \|\| jsonb_build_object\('duplicate_of', \$3::text\)/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (!d || d.creator_id !== p[0]) return out([], 0);
            d.storage_key = null; d.flags = { ...d.flags, duplicate_of: p[2] };
            return out([], 1);
        }
        if (/^UPDATE kb_documents SET bytes = \$3, updated_at = NOW\(\) WHERE creator_id = \$1 AND id = \$2$/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (d && d.creator_id === p[0]) d.bytes = p[2];
            return out([], d ? 1 : 0);
        }
        if (/^UPDATE kb_documents SET storage_key = NULL, bytes = \$3, status = 'failed', status_reason = 'too_large'/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (d && d.creator_id === p[0]) Object.assign(d, { storage_key: null, bytes: p[2], status: 'failed', status_reason: 'too_large' });
            return out([], d ? 1 : 0);
        }
        if (/^UPDATE kb_documents SET visibility = \$3, updated_at = NOW\(\) WHERE creator_id = \$1 AND id = \$2$/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (d && d.creator_id === p[0]) d.visibility = p[2];
            return out([], d ? 1 : 0);
        }
        if (/^UPDATE kb_documents SET pii_confirmed_at = NOW\(\), pii_confirmed_by = \$3/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (d && d.creator_id === p[0]) { d.pii_confirmed_at = new Date(); d.pii_confirmed_by = p[2]; }
            return out([], d ? 1 : 0);
        }
        if (/^DELETE FROM kb_documents WHERE creator_id = \$1 AND id = \$2 RETURNING storage_key$/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (!d || d.creator_id !== p[0]) return out([]);
            db.docs.delete(d.id);
            db.chunks = db.chunks.filter((c) => c.doc_id !== d.id); // ON DELETE CASCADE
            return out([{ storage_key: d.storage_key }]);
        }
        if (/^DELETE FROM kb_documents WHERE creator_id = \$1 AND id = \$2$/.test(flat)) {
            const d = db.docs.get(p[1]);
            if (d && d.creator_id === p[0]) { db.docs.delete(d.id); db.chunks = db.chunks.filter((c) => c.doc_id !== d.id); }
            return out([], d ? 1 : 0);
        }

        // ── kb_chunks ──
        if (/^SELECT COUNT\(\*\)::int AS n FROM kb_chunks WHERE creator_id = \$1 AND doc_id = \$2$/.test(flat)) return out([{ n: db.chunks.filter((c) => c.creator_id === p[0] && c.doc_id === p[1]).length }]);
        if (/^DELETE FROM kb_chunks WHERE creator_id = \$1 AND doc_id = \$2$/.test(flat)) {
            const before = db.chunks.length;
            db.chunks = db.chunks.filter((c) => !(c.creator_id === p[0] && c.doc_id === p[1]));
            return out([], before - db.chunks.length);
        }
        if (/^INSERT INTO kb_chunks /.test(flat)) {
            const [docId, creatorId, version, ords, heads, langs, toks, texts, searches, flags] = p;
            if (!db.docs.has(docId)) throw Object.assign(new Error('insert or update on table "kb_chunks" violates foreign key constraint'), { code: '23503' });
            for (let i = 0; i < ords.length; i++) {
                db.chunks.push({ id: unique(seq++), doc_id: docId, creator_id: creatorId, doc_version: version, live: true, public_ok: false, ord: ords[i], heading_path: heads[i], lang: langs[i], tokens: toks[i], text: texts[i], search_text: searches[i], flags: JSON.parse(flags[i]) });
            }
            return out([], ords.length);
        }
        if (/^UPDATE kb_chunks c SET public_ok = \(/.test(flat)) {
            const d = db.docs.get(p[1]);
            let n = 0;
            if (d && d.creator_id === p[0]) for (const c of db.chunks) if (c.creator_id === p[0] && c.doc_id === p[1]) { c.public_ok = publicOk(d, c); n++; }
            return out([], n);
        }
        if (/^UPDATE kb_chunks SET flags = flags \|\| '\{"cleared": true\}'::jsonb WHERE creator_id = \$1 AND doc_id = \$2/.test(flat)) {
            let n = 0;
            for (const c of db.chunks) {
                if (c.creator_id !== p[0] || c.doc_id !== p[1] || c.flags['flagged'] !== true || c.flags['cleared'] === true) continue;
                if (p[2] !== null && !(p[2] as string[]).includes(c.id)) continue;
                c.flags = { ...c.flags, cleared: true }; n++;
            }
            return out([], n);
        }
        if (/^SELECT c\.id, c\.doc_id, d\.title, c\.heading_path, c\.page_from, c\.text, d\.visibility, NULL::float8 AS score, c\.flags, d\.updated_at FROM kb_chunks c JOIN kb_documents d .* AND c\.id = \$2$/.test(flat)) {
            const c = db.chunks.find((x) => x.id === p[1] && x.creator_id === p[0]);
            const d = c && db.docs.get(c.doc_id);
            return out(c && d && d.creator_id === p[0] ? [{ ...c, page_from: null, title: d.title, visibility: d.visibility, score: null, updated_at: d.updated_at }] : []);
        }
        if (/^SELECT c\.id, c\.doc_id, d\.title, c\.heading_path, c\.page_from, c\.text, d\.visibility, NULL::float8 AS score, c\.flags, d\.updated_at FROM kb_chunks c JOIN kb_documents d .* AND c\.live AND COALESCE/.test(flat)) {
            const rows = db.chunks.filter((c) => c.creator_id === p[0] && c.doc_id === p[1] && c.live && c.flags['flagged'] === true && c.flags['cleared'] !== true).sort((a, b) => a.ord - b.ord).slice(0, p[2]);
            return out(rows.map((c) => { const d = db.docs.get(c.doc_id)!; return { ...c, page_from: null, title: d.title, visibility: d.visibility, score: null, updated_at: d.updated_at }; }));
        }
        if (/^SELECT c\.id, c\.doc_id, d\.title, c\.heading_path, c\.page_from, c\.text, d\.visibility, ts_rank_cd\(/.test(flat)) {
            const words = String(p[2]).split(' or ').map((w) => w.trim()).filter(Boolean);
            const rows = db.chunks
                .filter((c) => c.creator_id === p[0] && c.live && (p[1] === 'staff' || c.public_ok) && db.docs.get(c.doc_id)?.creator_id === p[0])
                .map((c) => ({ c, score: words.filter((w) => foldForSearch(c.search_text).split(/[^\p{L}\p{N}]+/u).includes(w)).length }))
                .filter((x) => x.score > 0)
                .sort((a, b) => b.score - a.score || a.c.ord - b.c.ord)
                .slice(0, p[3]);
            return out(rows.map(({ c, score }) => { const d = db.docs.get(c.doc_id)!; return { ...c, page_from: null, title: d.title, visibility: d.visibility, score, updated_at: d.updated_at }; }));
        }

        // ── the deletion queue and the budget ──
        if (/^INSERT INTO kb_object_deletions \(storage_key\) VALUES \(\$1\) ON CONFLICT/.test(flat)) { if (!db.deletions.includes(p[0])) db.deletions.push(p[0]); return out([], 1); }
        if (/^SELECT storage_key FROM kb_object_deletions ORDER BY queued_at, storage_key LIMIT \$1$/.test(flat)) return out(db.deletions.slice(0, p[0]).map((storage_key) => ({ storage_key })));
        if (/^DELETE FROM kb_object_deletions WHERE storage_key = ANY\(\$1::text\[\]\) RETURNING storage_key$/.test(flat)) {
            db.deletions = db.deletions.filter((k) => !(p[0] as string[]).includes(k));
            return out([]);
        }
        if (/^SELECT \(pg_total_relation_size\('kb_documents'\) \+ pg_total_relation_size\('kb_chunks'\)\)::float8 AS bytes$/.test(flat)) return out([{ bytes: db.tableBytes }]);
        if (/^SELECT COALESCE\(SUM\(bytes\), 0\) AS bytes FROM kb_documents WHERE storage_key IS NOT NULL$/.test(flat)) return out([{ bytes: [...db.docs.values()].filter((d) => d.storage_key).reduce((n, d) => n + d.bytes, 0) }]);
        return fail(`knowledge fake DB: no answer for SQL: ${flat}`);
    };
    (pool as unknown as { query: unknown }).query = run;
    (pool as unknown as { connect: unknown }).connect = async () => ({ query: run, release() {} });
    return db;
}

// ─── Private storage ─────────────────────────────────────────────────────────────────────────

export interface FakeStorage extends ObjectStorageClient {
    objects: Map<string, { bytes: Buffer; contentType: string }>;
    calls: string[];
    signedUploads: Array<{ key: string; contentType: string; expiresSeconds?: number }>;
    signedDownloads: Array<{ key: string; contentType: string; expiresSeconds?: number }>;
    removed: string[];
    /** Make the next call named `op` throw. */
    failNext(op: string, error: Error): void;
}

export function installFakeStorage(): FakeStorage {
    const fails = new Map<string, Error>();
    const check = (op: string) => { const e = fails.get(op); if (e) { fails.delete(op); throw e; } };
    const s: FakeStorage = {
        objects: new Map(), calls: [], signedUploads: [], signedDownloads: [], removed: [],
        failNext: (op, error) => { fails.set(op, error); },
        async getBucket() { return { id: 'media', public: false }; },
        async ensureBucket() { return { created: false, public: false }; },
        async upload(path, data, contentType) { s.calls.push('upload'); check('upload'); s.objects.set(path, { bytes: data, contentType }); },
        async createSignedUploadUrl(path, contentType, options): Promise<SignedUpload> {
            s.calls.push('sign'); check('sign');
            s.signedUploads.push({ key: path, contentType, expiresSeconds: options?.expiresSeconds });
            return { url: `https://r2.test/${path}?sig=1`, headers: { 'content-type': contentType }, expiresAt: '2026-11-29T10:15:00.000Z' };
        },
        async headObject(path) { s.calls.push('head'); check('head'); const o = s.objects.get(path); return o ? { size: o.bytes.length, contentType: o.contentType } : null; },
        async download(path) { s.calls.push('download'); check('download'); return s.objects.get(path)?.bytes ?? null; },
        async openStream(): Promise<ObjectStream | null> { throw new Error('the knowledge base never streams a file'); },
        async remove(paths) { s.calls.push('remove'); check('remove'); for (const k of paths) { s.objects.delete(k); s.removed.push(k); } return paths.length; },
        async createSignedDownloadUrl(path, options) {
            s.calls.push('link'); check('link');
            s.signedDownloads.push({ key: path, contentType: options.contentType, expiresSeconds: options.expiresSeconds });
            return `https://r2.test/${path}?sig=2`;
        },
    };
    setKbStorage(s);
    return s;
}

export function removeFakeStorage(): void { setKbStorage(undefined); }
export { StorageApiError };
