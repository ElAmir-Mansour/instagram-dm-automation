/**
 * The knowledge base's private files are NEVER served by the public upload route (docs/specs/008-knowledge-base, FR-002; README D3's fallback keeps them in the media
 * bucket under `kb/`, so this is what stops that being a leak).
 *
 * Three walls, each tested: a knowledge document has no `media_uploads` row, so its id finds nothing at `/api/uploads/:id`; a row somebody PLANTS that names a `kb/` key (as
 * an R2 path or a bare one) is refused by the store, whatever client asks and whether the route would stream it or redirect to R2; and the signed link of the knowledge
 * module is the only thing that makes a URL for such a key (`knowledge/storage.ts`).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { setLogSink } from '../utils/log.js';
import { R2UsageGuard, setR2Guard, type R2Guard } from '../services/r2Usage.js';
import { CREATOR, FakeDb, FakeStores } from '../services/r2TestKit.js';
import { getMediaStore, setMediaStore, type MediaStore } from '../services/storage.js';
import { isKbKey, kbStorageKey } from '../services/knowledge/types.js';
import apiRouter from './api.js';

const DOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PLANTED = '0b8a7a0e-3c1f-4f7e-9d0a-1234567890ab';
const PLANTED_BARE = '1b8a7a0e-3c1f-4f7e-9d0a-1234567890ab';
const NOV = new Date('2026-11-06T10:00:00Z');
const KEY = kbStorageKey(CREATOR, DOC, 1);

class FakeResponse extends Writable {
    statusCode = 200;
    headers: Record<string, string> = {};
    chunks: Buffer[] = [];
    jsonBody: any = undefined;
    headersSent = false;
    constructor() { super(); this.on('error', () => {}); }
    status(code: number) { this.statusCode = code; return this; }
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = String(value); return this; }
    send() { this.headersSent = true; this.end(); return this; }
    json(body: unknown) { this.jsonBody = body; this.headersSent = true; this.end(); return this; }
    redirect(code: number | string, url?: string) { this.statusCode = typeof code === 'number' ? code : 302; this.headers['location'] = String(url ?? code); this.headersSent = true; this.end(); return this; }
    override _write(data: Buffer, _e: BufferEncoding, done: () => void) { this.headersSent = true; this.chunks.push(Buffer.from(data)); done(); }
}

function routeHandler(path: string): (req: unknown, res: unknown) => Promise<void> {
    const stack = (apiRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } }> }).stack;
    const layer = stack.find((l) => l.route?.path === path && l.route.methods['get']);
    assert.ok(layer, `get ${path} must be mounted`);
    return layer!.route!.stack[layer!.route!.stack.length - 1]!.handle as (req: unknown, res: unknown) => Promise<void>;
}

let db: FakeDb;
let stores: FakeStores;
let restoreDb: () => void;
let restoreFetch: () => void;
let restoreSink: (() => void) | undefined;
let previousStore: MediaStore | null;
let previousGuard: R2Guard | null;
let logged: string[];

before(() => {
    const previous = setLogSink((_l, line) => { try { logged.push(JSON.parse(line).event); } catch { /* not ours */ } });
    restoreSink = () => setLogSink(previous);
});
after(() => restoreSink?.());

beforeEach(() => {
    logged = [];
    db = new FakeDb();
    stores = new FakeStores();
    restoreDb = db.install();
    restoreFetch = stores.install();
    process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    mock.timers.enable({ apis: ['Date'], now: NOV });
    previousStore = setMediaStore(null);
    previousGuard = setR2Guard(new R2UsageGuard());
    db.configureSupabase();
    db.configureR2();
    // The knowledge file is in the bucket, as K1 stores it.
    stores.r2.set(KEY, { data: Buffer.from('private company text'), contentType: 'text/plain' });
    // A row nobody should be able to make, planted: it names the knowledge object.
    db.addMedia({ id: PLANTED, storage_path: `r2:${KEY}`, size_bytes: '20', mime_type: 'text/plain' });
    db.addMedia({ id: PLANTED_BARE, storage_path: KEY, size_bytes: '20', mime_type: 'text/plain' });
});
afterEach(() => {
    mock.timers.reset();
    setMediaStore(previousStore);
    setR2Guard(previousGuard);
    restoreFetch();
    restoreDb();
});

const CLIENTS: Array<[string, Record<string, string>]> = [
    ['the dashboard', { referer: 'https://msg-response-auto.vercel.app/dashboard', host: 'msg-response-auto.vercel.app', 'user-agent': 'Mozilla/5.0' }],
    ['Meta', { 'user-agent': 'facebookexternalhit/1.1' }],
    ['TikTok', { 'user-agent': 'TikTok-Fetcher/1.0' }],
    ['a script', { 'user-agent': 'curl/8.0' }],
];

async function serve(id: string, headers: Record<string, string>, method = 'GET'): Promise<FakeResponse> {
    const res = new FakeResponse();
    await routeHandler('/uploads/:id')({ method, params: { id }, headers }, res);
    return res;
}

describe('GET /api/uploads/:id never reaches a knowledge file', () => {
    it('finds nothing for the id of a knowledge document: it has no media row', async () => {
        for (const [who, headers] of CLIENTS) {
            const res = await serve(DOC, headers);
            assert.equal(res.statusCode, 404, who);
        }
        assert.equal(stores.r2Calls().length, 0);
    });

    it('refuses a planted row that names a `kb/` key, for every client and in every `r2_direct` mode: no stream, no redirect, nothing asked of R2', async () => {
        for (const mode of ['off', 'apps', 'all']) {
            db.set('storage.r2_direct', mode);
            for (const id of [PLANTED, PLANTED_BARE]) {
                for (const [who, headers] of CLIENTS) {
                    for (const method of ['GET', 'HEAD']) {
                        const res = await serve(id, headers, method);
                        assert.equal(res.statusCode, 404, `${mode} ${id} ${who} ${method}`);
                        assert.equal(res.headers['location'], undefined, 'never a redirect to R2');
                        assert.equal(Buffer.concat(res.chunks).length, 0);
                    }
                }
            }
        }
        assert.equal(stores.r2Calls().length, 0, 'R2 was never asked for the object');
        assert.ok(logged.includes('media.kb_key_refused'), 'and the refusal is logged');
    });

    it('the store itself says no: open, get and directUrl all answer null for a `kb/` row', async () => {
        const store = await getMediaStore();
        for (const id of [PLANTED, PLANTED_BARE]) {
            assert.equal(await store.open(id), null);
            assert.equal(await store.get(id), null);
            assert.equal(await store.directUrl!(id, 'dashboard', (m) => m), null);
        }
        assert.equal(stores.r2Calls().length, 0);
    });

    it('still serves an ordinary R2 row beside it (the wall is the `kb/` prefix, not R2)', async () => {
        const ID = '2b8a7a0e-3c1f-4f7e-9d0a-1234567890ab';
        stores.r2.set(`${CREATOR}/${ID}.mp4`, { data: Buffer.from('0123456789'), contentType: 'video/mp4' });
        db.addMedia({ id: ID, storage_path: `r2:${CREATOR}/${ID}.mp4`, size_bytes: '10', mime_type: 'video/mp4' });
        const res = await serve(ID, CLIENTS[3]![1]);
        assert.ok(res.statusCode === 200 || res.statusCode === 302, `served (streamed or sent to R2), got ${res.statusCode}`);
    });
});

describe('only the knowledge module makes a link to a `kb/` key', () => {
    it('isKbKey names the prefix, with or without `r2:`, and nothing else', () => {
        assert.equal(isKbKey(KEY), true);
        assert.equal(isKbKey(`r2:${KEY}`), true);
        for (const other of [`${CREATOR}/x.mp4`, `r2:${CREATOR}/x.mp4`, 'private/a/b.ogg', 'kbx/a', 'xkb/a', '', null, undefined, 7]) assert.equal(isKbKey(other), false, String(other));
    });

    it('no media code signs a download link or opens a stream without going through the media store\'s refusal', () => {
        const root = join(import.meta.dirname, '..', '..');
        const offenders: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = join(dir, entry.name);
                if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
                if (!/\.ts$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) continue;
                const rel = full.slice(root.length + 1);
                // The files that hold the clients, and the knowledge module (the one place that signs a link to a `kb/` key, for 5 minutes, audited).
                if (['src/services/r2Storage.ts', 'src/services/supabaseStorage.ts', 'src/services/storage.ts', 'src/services/knowledge/storage.ts', 'src/services/knowledge/testDb.ts', 'src/services/r2TestKit.ts'].includes(rel)) continue;
                if (/createSignedDownloadUrl\(/.test(readFileSync(full, 'utf8'))) offenders.push(rel);
            }
        };
        walk(join(root, 'src'));
        assert.deepEqual(offenders, [], 'a signed download link is made only by the media store (which refuses kb/ keys) and by the knowledge module');
    });
});
