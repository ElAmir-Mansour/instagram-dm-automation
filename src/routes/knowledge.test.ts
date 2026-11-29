/**
 * The knowledge base's routes (src/routes/knowledge.ts): who may do what (viewer reads and searches, operator adds and deletes, owner decides who sees), what every
 * answer carries and leaves out, the 404 for another workspace's id, the audit rows, and the module gate that keeps the whole router dark.
 *
 * Driven through the router with a plain request object, against the in-memory stand-in for the knowledge tables and a fake private storage.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Request, Response } from 'express';
import { AUDIT_ACTIONS } from '../services/audit.js';
import { runIngest } from '../services/knowledge/ingest.js';
import { installFakeStorage, installKbDb, removeFakeStorage, type FakeStorage, type KbFakeDb } from '../services/knowledge/testDb.js';
import { invalidateModulesCache, MODULE_API_PREFIXES } from '../services/modules.js';
import { setLogSink } from '../utils/log.js';
import { setWaitUntil } from '../utils/waitUntil.js';
import { knowledgeRouter } from './knowledge.js';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const USER = '99999999-9999-4999-8999-999999999999';

type Role = 'viewer' | 'operator' | 'owner';
interface Reply { status: number; body: any }

let db: KbFakeDb;
let store: FakeStorage;
let restoreSink: () => void;
let restoreWait: (typeof setWaitUntil extends (n: infer N) => infer R ? R : never);
let handedOver: Promise<unknown>[];

beforeEach(() => {
    process.env['TOKEN_ENCRYPTION_KEY'] ??= 'd'.repeat(64);
    db = installKbDb();
    store = installFakeStorage();
    invalidateModulesCache();
    const previous = setLogSink(() => {});
    restoreSink = () => setLogSink(previous);
    handedOver = [];
    restoreWait = setWaitUntil((work) => { handedOver.push(work); });
});
afterEach(() => {
    db.restore();
    removeFakeStorage();
    restoreSink();
    setWaitUntil(restoreWait);
});

function call(method: string, url: string, role: Role | null, body?: unknown, tenant = T1): Promise<Reply> {
    return new Promise((resolve) => {
        const req = { method, url, originalUrl: url, path: url.split('?')[0], body, query: Object.fromEntries(new URL(`http://x${url}`).searchParams), params: {}, headers: {}, session: { userId: USER, role: 'user', tenantId: tenant, tokenVersion: 0 }, tenantRole: role ?? undefined } as unknown as Request;
        const res = {
            statusCode: 200,
            status(code: number) { (this as any).statusCode = code; return this; },
            json(payload: unknown) { resolve({ status: (this as any).statusCode, body: payload }); return this; },
            setHeader() { return this; },
        } as unknown as Response;
        knowledgeRouter(req, res, () => resolve({ status: 0, body: null }));
    });
}

async function readyDoc(text = 'The workshop is eight weeks long and starts on Sunday.', tenant = T1, title = 'Plan'): Promise<string> {
    const r = await call('POST', '/documents/text', 'operator', { title, text }, tenant);
    assert.equal(r.status, 201);
    await runIngest(db.jobs.find((j) => j.payload.docId === r.body.document.id)!.payload, { lastAttempt: false });
    return r.body.document.id;
}

describe('roles', () => {
    it('a viewer reads the list, a document, passages, a search and the link to the original', async () => {
        const id = await readyDoc();
        assert.equal((await call('GET', '/documents', 'viewer')).status, 200);
        assert.equal((await call('GET', `/documents/${id}`, 'viewer')).status, 200);
        assert.equal((await call('GET', `/documents/${id}/passages?filter=flagged`, 'viewer')).status, 200);
        const search = await call('POST', '/search', 'viewer', { q: 'workshop weeks' });
        assert.equal(search.status, 200);
        assert.equal(search.body.hits.length, 1);
        const passageId = search.body.hits[0].id;
        assert.equal((await call('GET', `/passages/${passageId}`, 'viewer')).status, 200);
        assert.equal((await call('POST', `/documents/${id}/link`, 'viewer')).status, 200);
    });

    it('a viewer cannot add, delete, change who sees a document or review it (403, nothing changed)', async () => {
        const id = await readyDoc();
        const before = JSON.stringify([...db.docs.values()]);
        for (const [method, url, body] of [
            ['POST', '/uploads/sign', { filename: 'a.txt', mime: 'text/plain', size: 10 }],
            ['POST', '/documents/text', { title: 'x', text: 'some text' }],
            ['POST', `/documents/${id}/uploaded`, undefined],
            ['DELETE', `/documents/${id}`, undefined],
            ['PATCH', `/documents/${id}`, { visibility: 'public' }],
            ['POST', `/documents/${id}/review`, { pii: 'confirm' }],
        ] as const) {
            const r = await call(method, url, 'viewer', body);
            assert.equal(r.status, 403, `${method} ${url}`);
        }
        assert.equal(JSON.stringify([...db.docs.values()]), before);
        assert.deepEqual(store.signedUploads, []);
    });

    it('an operator adds and deletes, but cannot make a document public or review it (the owner\'s acts)', async () => {
        const id = await readyDoc();
        assert.equal((await call('PATCH', `/documents/${id}`, 'operator', { visibility: 'public' })).status, 403);
        assert.equal((await call('POST', `/documents/${id}/review`, 'operator', { pii: 'confirm' })).status, 403);
        assert.equal(db.docs.get(id)!.visibility, 'staff');
        assert.equal((await call('POST', '/uploads/sign', 'operator', { filename: 'a.txt', mime: 'text/plain', size: 10 })).status, 201);
        assert.equal((await call('DELETE', `/documents/${id}`, 'operator')).status, 200);
    });

    it('the owner changes who sees a document and reviews it', async () => {
        const id = await readyDoc();
        const patched = await call('PATCH', `/documents/${id}`, 'owner', { visibility: 'public' });
        assert.equal(patched.status, 200);
        assert.equal(patched.body.document.visibility, 'public');
        assert.equal((await call('POST', `/documents/${id}/review`, 'owner', { pii: 'confirm' })).status, 200);
        assert.equal((await call('PATCH', `/documents/${id}`, 'owner', { visibility: 'everyone' })).status, 400);
        assert.equal((await call('PATCH', `/documents/${id}`, 'owner', {})).status, 400);
    });

    it('searches with a POST body and never reads a question from the URL (request logs record URLs)', async () => {
        await readyDoc();
        const viaUrl = await call('GET', '/search?q=workshop%20weeks', 'viewer');
        assert.equal(viaUrl.status, 0, 'there is no GET route for it');
        const viaPost = await call('POST', '/search?q=ignored', 'viewer', { q: 'workshop weeks' });
        assert.equal(viaPost.body.hits.length, 1);
        const onlyUrl = await call('POST', '/search?q=workshop%20weeks', 'viewer', {});
        assert.deepEqual(onlyUrl.body, { hits: [], words: 0 }, 'a question in the query string is not read');
        assert.equal((await call('POST', '/search', 'viewer', { q: 7 })).body.words, 0);
        assert.equal((await call('POST', '/search', 'viewer', undefined)).status, 200);
    });

    it('a request with no role at all is refused (no tenant role resolved)', async () => {
        const r = await call('GET', '/documents', null);
        assert.notEqual(r.status, 200);
    });
});

describe('what an answer carries', () => {
    it('lists documents with their counts and the upload cap, and never a storage key, a keyed hash or a passage\'s text', async () => {
        await readyDoc('Call 01012345678 for the workshop. Write to sami@example.com.');
        const r = await call('GET', '/documents', 'viewer');
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.limits, { upload_cap_mb: 25 });
        assert.equal(r.body.totals.documents, 1);
        assert.equal(r.body.totals.ready, 1);
        const [doc] = r.body.documents;
        assert.deepEqual(doc.pii, { email: 1, phone: 1 });
        assert.equal(doc.status, 'ready');
        const json = JSON.stringify(r.body);
        for (const secret of ['storage_key', 'pii_keys', 'content_sha256', 'kb/', '01012345678', 'sami@example.com', 'The workshop']) assert.equal(json.includes(secret), false, secret);
    });

    it('sign answers 201 with the document and a PUT the browser uses; confirm queues the file and starts the drain after the answer', async () => {
        const sign = await call('POST', '/uploads/sign', 'operator', { filename: 'handbook.md', mime: '', size: 12 });
        assert.equal(sign.status, 201);
        assert.equal(sign.body.upload.method, 'PUT');
        assert.match(sign.body.upload.url, /^https:\/\/r2\.test\/kb\//);
        const id = sign.body.document.id;
        store.objects.set(`kb/${T1}/${id}/v1`, { bytes: Buffer.from('hello there!!'), contentType: 'text/markdown' });
        const confirm = await call('POST', `/documents/${id}/uploaded`, 'operator');
        assert.equal(confirm.status, 200);
        assert.equal(confirm.body.document.status, 'queued');
        assert.equal(db.jobs.length, 1);
        assert.equal(handedOver.length, 1, 'the drain was handed to waitUntil, after the answer');
    });

    it('answers a refusal with its registered code, params and English sentence', async () => {
        const r = await call('POST', '/uploads/sign', 'operator', { filename: 'plan.pdf', mime: 'application/pdf', size: 10 });
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'KB_FILE_TYPE');
        assert.equal(typeof r.body.error, 'string');
        assert.equal(r.body.message, r.body.error);
        const big = await call('POST', '/uploads/sign', 'operator', { filename: 'a.txt', mime: 'text/plain', size: 99 * 1024 * 1024 });
        assert.deepEqual([big.status, big.body.code, big.body.params], [400, 'KB_FILE_TOO_LARGE', { maxMb: 25 }]);
        const dup = await call('POST', '/documents/text', 'operator', { title: 'A', text: 'same words in both' });
        await runIngest(db.jobs[0]!.payload, { lastAttempt: false });
        const again = await call('POST', '/documents/text', 'operator', { title: 'B', text: 'same words in both' });
        assert.equal(dup.status, 201);
        assert.deepEqual([again.status, again.body.code], [409, 'KB_DUPLICATE']);
    });

    it('link answers the signed URL and its life in seconds, and the audit row names the document and never the URL', async () => {
        const id = await readyDoc();
        const r = await call('POST', `/documents/${id}/link`, 'viewer');
        assert.equal(r.body.expires_in_seconds, 300);
        assert.match(r.body.url, /^https:\/\/r2\.test\/kb\//);
        const audit = db.audits.find((a) => a.action === AUDIT_ACTIONS.kbFileLink)!;
        assert.equal(audit.targetId, id);
        assert.equal(JSON.stringify(audit).includes('r2.test'), false);
    });

    it('delete answers how many passages went, and search no longer finds them', async () => {
        const id = await readyDoc();
        const r = await call('DELETE', `/documents/${id}`, 'operator');
        assert.deepEqual(r.body, { deleted: true, passages: 1 });
        assert.deepEqual((await call('POST', '/search', 'viewer', { q: 'workshop weeks' })).body.hits, []);
    });
});

describe('another workspace\'s id, and ids that are not ids', () => {
    it('is 404 KB_DOCUMENT_NOT_FOUND on every route that takes one, for every role, and changes nothing', async () => {
        const theirs = await readyDoc('Their private plan text with details.', T2, 'Theirs');
        const passage = db.chunks.find((c) => c.doc_id === theirs)!;
        const before = JSON.stringify([[...db.docs.values()], db.chunks]);
        for (const [method, url, role, body] of [
            ['GET', `/documents/${theirs}`, 'viewer', undefined],
            ['GET', `/documents/${theirs}/passages`, 'viewer', undefined],
            ['GET', `/passages/${passage.id}`, 'viewer', undefined],
            ['POST', `/documents/${theirs}/link`, 'viewer', undefined],
            ['POST', `/documents/${theirs}/uploaded`, 'operator', undefined],
            ['DELETE', `/documents/${theirs}`, 'operator', undefined],
            ['PATCH', `/documents/${theirs}`, 'owner', { visibility: 'public' }],
            ['POST', `/documents/${theirs}/review`, 'owner', { chunks: 'all' }],
        ] as const) {
            const r = await call(method, url, role, body);
            assert.equal(r.status, 404, `${method} ${url}`);
            assert.equal(r.body.code, 'KB_DOCUMENT_NOT_FOUND');
        }
        assert.equal(JSON.stringify([[...db.docs.values()], db.chunks]), before);
        assert.deepEqual(store.signedDownloads, []);
        assert.deepEqual((await call('GET', '/documents', 'viewer')).body.documents, []);
        assert.deepEqual((await call('POST', '/search', 'viewer', { q: 'private plan' })).body.hits, []);
    });

    it('is 404 for an id that is not a uuid, without touching the database', async () => {
        const before = db.statements.length;
        for (const id of ['x', '1', 'abc-def', '%27%20OR%201=1']) {
            assert.equal((await call('GET', `/documents/${id}`, 'viewer')).status, 404, id);
            assert.equal((await call('DELETE', `/documents/${id}`, 'operator')).status, 404, id);
        }
        assert.equal(db.statements.length, before);
    });
});

describe('the audit trail', () => {
    it('writes a row for an upload, a visibility change, a review, a link and a delete: ids and counts, never a title, a file name or text', async () => {
        const sign = await call('POST', '/uploads/sign', 'operator', { filename: 'سري للغاية.txt', mime: 'text/plain', size: 10, title: 'عنوان سري' });
        const text = await call('POST', '/documents/text', 'operator', { title: 'عنوان ثان', text: 'نص سري عن العميل' });
        await runIngest(db.jobs[0]!.payload, { lastAttempt: false });
        const id = text.body.document.id;
        await call('PATCH', `/documents/${id}`, 'owner', { visibility: 'public' });
        await call('POST', `/documents/${id}/review`, 'owner', { pii: 'confirm', chunks: 'all' });
        await call('POST', `/documents/${id}/link`, 'viewer');
        await call('DELETE', `/documents/${id}`, 'operator');
        assert.deepEqual(db.audits.map((a) => a.action), [
            AUDIT_ACTIONS.kbDocumentUpload, AUDIT_ACTIONS.kbDocumentUpload, AUDIT_ACTIONS.kbVisibilityChange, AUDIT_ACTIONS.kbReview, AUDIT_ACTIONS.kbFileLink, AUDIT_ACTIONS.kbDocumentDeleted,
        ]);
        assert.deepEqual(db.audits[2]!.detail, { creator_id: T1, before: 'staff', after: 'public' });
        assert.equal(db.audits[0]!.targetId, sign.body.document.id);
        const all = JSON.stringify(db.audits);
        for (const secret of ['سري', 'عنوان', 'العميل']) assert.equal(all.includes(secret), false, secret);
    });

    it('writes nothing for a refused request', async () => {
        await call('POST', '/uploads/sign', 'operator', { filename: 'plan.pdf', mime: 'application/pdf', size: 10 });
        await call('PATCH', '/documents/cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner', { visibility: 'public' });
        await call('DELETE', '/documents/cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'viewer');
        assert.deepEqual(db.audits, []);
    });
});

describe('the module gate', () => {
    it('mounts /knowledge behind requireModule(knowledge), which refuses a workspace without it with 404 MODULE_OFF', () => {
        const row = MODULE_API_PREFIXES.find((r) => r.prefix === '/knowledge');
        assert.deepEqual(row && { module: row.module, exceptGet: row.exceptGet, exceptPrefix: row.exceptPrefix }, { module: 'knowledge', exceptGet: undefined, exceptPrefix: undefined });
    });
});
