/**
 * Tenant isolation for the knowledge base (FR-032, spec US4): every document, passage and file belongs to one workspace, and nothing in the source can reach another's.
 *
 * Source scan (the same idea as `ads/isolation.test.ts`, over the WHOLE of `src/`, not only the knowledge folder): every SQL statement on a `kb_*` table names `creator_id`,
 * except the two kinds that cannot, each named here with its reason. The router takes the workspace from `getTenantId(req)` and from nowhere else. A knowledge route that
 * is given another workspace's id answers 404 (`documents.test.ts` proves it function by function).
 *
 * RLS is not the wall: the app connects as a role that bypasses it, so this scan is. It is proved against a deliberate violation below, so an empty scan cannot pass.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..', '..');

/** Tenant tables: every `kb_*` table but the deletion queue. */
const KB_TABLE = /\b(?:FROM|JOIN|INTO|UPDATE)\s+(kb_(?!object_deletions\b)[a-z_]+)/i;

/**
 * The statements that may miss `creator_id`, each for a stated reason. An entry is a decision, not a loophole.
 *   - the deletion queue (`kb_object_deletions`) is excluded by name: it holds storage keys (which name their workspace) and nothing else, and the sweep that drains it is
 *     platform-wide by nature;
 *   - `r2Usage.ts`'s byte sum adds up every document's declared bytes for R2's per-ACCOUNT 10 GB limit: it reads one number and no row.
 */
const EXEMPT = [
    { file: 'src/services/r2Usage.ts', sql: /^[`'"]SELECT COALESCE\(SUM\(bytes\), 0\) AS bytes FROM kb_documents WHERE storage_key IS NOT NULL[`'"]$/, reason: 'platform-wide byte sum for the R2 account limit' },
];

export function sqlStatements(text: string): string[] {
    const out: string[] = [];
    const literal = /`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
    for (const m of text.matchAll(literal)) {
        if (KB_TABLE.test(m[0]) && /\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(m[0])) out.push(m[0]);
    }
    return out;
}

/** The statements of `text` that touch a tenant `kb_*` table and do not name `creator_id`. */
export function violations(text: string, file = 'src/x.ts'): string[] {
    return sqlStatements(text)
        .filter((sql) => !/\bcreator_id\b/.test(sql))
        .filter((sql) => !EXEMPT.some((e) => e.file === file && e.sql.test(sql.replace(/\s+/g, ' ').trim())))
        .map((sql) => `${file}: ${sql.replace(/\s+/g, ' ').slice(0, 120)}`);
}

function sourceFiles(dir = join(ROOT, 'src')): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...sourceFiles(full));
        else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) && entry.name !== 'testDb.ts') out.push(full);
    }
    return out;
}

describe('the source keeps every read and write on the knowledge tables inside one workspace', () => {
    it('finds the files it scans (a scan of nothing proves nothing)', () => {
        const store = readFileSync(join(ROOT, 'src/services/knowledge/store.ts'), 'utf8');
        assert.ok(sqlStatements(store).length >= 10, `${sqlStatements(store).length} statements in store.ts`);
        assert.ok(sourceFiles().some((f) => f.endsWith('services/knowledge/ingest.ts')));
        assert.ok(sourceFiles().some((f) => f.endsWith('services/r2Usage.ts')));
    });

    it('names creator_id in every SQL statement on a tenant kb_* table, anywhere in src/', () => {
        const missing: string[] = [];
        for (const file of sourceFiles()) {
            const rel = file.slice(ROOT.length + 1);
            missing.push(...violations(readFileSync(file, 'utf8'), rel));
        }
        assert.deepEqual(missing, []);
    });

    it('fails on a statement that forgets it (the scan is proved against a violation)', () => {
        assert.equal(violations('const a = "SELECT * FROM kb_documents WHERE id = $1";').length, 1);
        assert.equal(violations('const a = `DELETE FROM kb_chunks WHERE doc_id = $1`;').length, 1);
        assert.equal(violations("const a = 'UPDATE kb_documents SET title = $2 WHERE id = $1';").length, 1);
        assert.equal(violations('const a = `INSERT INTO kb_chunks (doc_id, text) VALUES ($1, $2)`;').length, 1);
        assert.equal(violations('const a = `SELECT x FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id WHERE c.live`;').length, 1);
        assert.deepEqual(violations('const a = "SELECT * FROM kb_documents WHERE creator_id = $1 AND id = $2";'), []);
        assert.deepEqual(violations('const a = "INSERT INTO kb_object_deletions (storage_key) VALUES ($1)";'), [], 'the key queue is exempt by name');
        // The one platform-wide read is exempt only in the one file it lives in, and only as exactly this statement.
        const sum = "const a = 'SELECT COALESCE(SUM(bytes), 0) AS bytes FROM kb_documents WHERE storage_key IS NOT NULL';";
        assert.deepEqual(violations(sum, 'src/services/r2Usage.ts'), []);
        assert.equal(violations(sum, 'src/services/other.ts').length, 1);
        assert.equal(violations("const a = 'SELECT COALESCE(SUM(bytes), 0) AS bytes FROM kb_documents';", 'src/services/r2Usage.ts').length, 1);
    });

    it('is not fooled by a creator_id in a different statement of the same file', () => {
        const text = 'const a = "SELECT 1 FROM kb_documents WHERE creator_id = $1"; const b = "DELETE FROM kb_chunks WHERE doc_id = $1";';
        assert.equal(violations(text).length, 1);
    });
});

describe('the knowledge router takes its workspace from the session and from nowhere else', () => {
    const router = readFileSync(join(ROOT, 'src/routes/knowledge.ts'), 'utf8');

    it('never reads a workspace or tenant id from the body, the query or the path', () => {
        assert.doesNotMatch(router, /req\.(?:body|query|params)\s*(?:\.|\[\s*['"`])\s*(?:creator|tenant|workspace)/i);
        assert.doesNotMatch(router, /creatorId\s*[:=]\s*(?:String\()?req\./);
    });

    it('passes getTenantId(req) to every service call, in every route', () => {
        const handlers = router.split(/\nknowledgeRouter\.(?=get|post|patch|delete|put)/).slice(1);
        assert.ok(handlers.length >= 11, `${handlers.length} routes`);
        for (const h of handlers) assert.match(h, /getTenantId\(req\)/, h.slice(0, 80));
    });

    it('names a role guard on every route (a viewer reads, an operator adds and deletes, the owner decides who sees)', () => {
        const handlers = router.split(/\nknowledgeRouter\.(?=get|post|patch|delete|put)/).slice(1);
        for (const h of handlers) assert.match(h, /requireTenantRole\('(viewer|operator|owner)'\)/, h.slice(0, 80));
    });
});
