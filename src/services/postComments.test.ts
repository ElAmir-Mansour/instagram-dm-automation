/** The texts of the three comments (v63): the workspace setting, its prefill, its validation, and which text each post gets. Pure, except the two routes at the end. */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { pool } from '../config/db.js';
import apiRouter from '../routes/api.js';
import { setLogSink } from '../utils/log.js';
import {
    commentKindsFor, COMMENT_TEXT_MAX, DEFAULT_CTA_KEYWORD, DEFAULT_CTA_PLAIN, parsePostComments, prefillLinks, resolveCommentText, validateCommentSkip, validatePostComments,
    type PostCommentsSetting,
} from './postComments.js';

const ON: PostCommentsSetting = { enabled: true, ctaKeyword: 'Comment {keyword} here', ctaPlain: 'Save this', links: 'Follow @x' };

describe('prefillLinks (the links text a workspace starts with)', () => {
    it('is built from the infographic brand\'s handle, networks and site, in its language', () => {
        assert.equal(prefillLinks({ handle: '@example', socials: ['instagram', 'linkedin'], site: 'example.dev', language: 'en' }), 'Follow on Instagram · LinkedIn: @example\n🔗 example.dev');
        assert.equal(prefillLinks({ handle: '@example', socials: ['instagram', 'x'], site: '', language: 'ar' }), 'تابعنا على إنستجرام · إكس: @example');
    });
    it('is empty when the workspace knows nothing, and ignores a network it has no name for', () => {
        assert.equal(prefillLinks({ handle: '', socials: [], site: '', language: 'en' }), '');
        assert.equal(prefillLinks(null), '');
        assert.equal(prefillLinks({ handle: '', socials: ['nope'], site: 'a.dev', language: 'en' }), '🔗 a.dev');
    });
});

describe('parsePostComments', () => {
    it('nothing saved is OFF, with the built-in defaults and the prefilled links as the draft the card shows', () => {
        assert.deepEqual(parsePostComments(null, 'P'), { enabled: false, ctaKeyword: DEFAULT_CTA_KEYWORD, ctaPlain: DEFAULT_CTA_PLAIN, links: 'P' });
        assert.ok(DEFAULT_CTA_KEYWORD.includes('{keyword}') && !DEFAULT_CTA_PLAIN.includes('{keyword}'));
    });
    it('a saved empty links text stays empty (the owner cleared it: the prefill does not come back), and on is read only when exactly true', () => {
        assert.equal(parsePostComments(JSON.stringify({ links: '' }), 'P').links, '');
        assert.equal(parsePostComments(JSON.stringify({ enabled: true }), 'P').enabled, true);
        assert.equal(parsePostComments(JSON.stringify({ enabled: 1 }), 'P').enabled, false);
        assert.equal(parsePostComments(JSON.stringify({ links: 'x' }), 'P').enabled, false, 'a value with no switch is off');
    });
    it('a damaged value is the default: off', () => {
        for (const raw of ['{', '[]', '"x"', '5']) assert.equal(parsePostComments(raw, '').enabled, false, raw);
    });
});

describe('validatePostComments', () => {
    const body = { enabled: true, cta_keyword: 'Say {keyword}', cta_plain: 'Save', links: 'L' };
    it('accepts a whole, trimmed setting', () => {
        assert.deepEqual(validatePostComments({ ...body, links: ' L \n' }), { ok: true, setting: { enabled: true, ctaKeyword: 'Say {keyword}', ctaPlain: 'Save', links: 'L' } });
        assert.equal(validatePostComments({ ...body, cta_keyword: '', cta_plain: '', links: '' }).ok, true, 'all three may be empty');
    });
    it('refuses a missing switch, a non-text, more than 2,200 characters, a keyword template without {keyword}, a plain one with it', () => {
        assert.equal(validatePostComments({ ...body, enabled: 'yes' }).ok, false);
        assert.equal(validatePostComments({ ...body, links: 5 }).ok, false);
        const long = validatePostComments({ ...body, links: 'x'.repeat(COMMENT_TEXT_MAX + 1) });
        assert.deepEqual(long.ok ? null : long.field, 'links');
        assert.equal(validatePostComments({ ...body, links: 'x'.repeat(COMMENT_TEXT_MAX) }).ok, true);
        assert.equal((validatePostComments({ ...body, cta_keyword: 'no placeholder' }) as any).field, 'cta_keyword');
        assert.equal((validatePostComments({ ...body, cta_plain: 'has {keyword}' }) as any).field, 'cta_plain');
    });
});

describe('resolveCommentText / commentKindsFor', () => {
    it('is call to action, links, sources, from the right places', () => {
        assert.equal(resolveCommentText('cta', {}, ON), 'Save this');
        assert.equal(resolveCommentText('cta', { comment_keyword: 'PLAN' }, ON), 'Comment PLAN here');
        assert.equal(resolveCommentText('cta', { comment_keyword: 'PLAN', comment_cta: ' Mine ' }, ON), 'Mine');
        assert.equal(resolveCommentText('links', {}, ON), 'Follow @x');
        assert.equal(resolveCommentText('sources', { first_comment: ' 1. A ' }, ON), '1. A');
        assert.equal(resolveCommentText('sources', {}, ON), '', 'sources are only ever a post\'s own: none is made up');
        assert.deepEqual(commentKindsFor({ first_comment: 'S' }, ON), ['cta', 'links', 'sources']);
        assert.deepEqual(commentKindsFor({}, ON), ['cta', 'links']);
    });
    it('the keyword template with no keyword on the post falls to the plain one; an empty keyword template makes no comment for a keyword post', () => {
        assert.equal(resolveCommentText('cta', { comment_keyword: '  ' }, ON), 'Save this');
        assert.equal(resolveCommentText('cta', { comment_keyword: 'PLAN' }, { ...ON, ctaKeyword: '' }), 'Save this', 'falls back to the plain one rather than say nothing');
    });
    it('the workspace switch off silences the templates and the links, not the post\'s own call to action or sources', () => {
        const off = { ...ON, enabled: false };
        assert.deepEqual(commentKindsFor({ first_comment: 'S' }, off), ['sources']);
        assert.deepEqual(commentKindsFor({ first_comment: 'S', comment_cta: 'Mine' }, off), ['cta', 'sources']);
    });
    it('a post can turn off the call to action, the links, or both; nothing turns the sources off', () => {
        assert.deepEqual(commentKindsFor({ first_comment: 'S', comment_skip: ['links'] }, ON), ['cta', 'sources']);
        assert.deepEqual(commentKindsFor({ first_comment: 'S', comment_skip: ['cta', 'links'] }, ON), ['sources']);
        assert.deepEqual(commentKindsFor({ first_comment: 'S', comment_skip: ['cta'], comment_cta: 'Mine' }, ON), ['links', 'sources'], 'off beats its own text too');
    });
    it('never longer than Instagram allows', () => {
        assert.equal(resolveCommentText('links', {}, { ...ON, links: 'x'.repeat(5000) }).length, COMMENT_TEXT_MAX);
    });
});

describe('validateCommentSkip', () => {
    it('absent is not sent, null clears, a list is de-duplicated and may only hold cta and links', () => {
        assert.deepEqual(validateCommentSkip(undefined), { ok: true, provided: false, value: null });
        assert.deepEqual(validateCommentSkip(null), { ok: true, provided: true, value: null });
        assert.deepEqual(validateCommentSkip([]), { ok: true, provided: true, value: null });
        assert.deepEqual(validateCommentSkip(['links', 'cta', 'links']), { ok: true, provided: true, value: ['links', 'cta'] });
        assert.equal(validateCommentSkip(['sources']).ok, false);
        assert.equal(validateCommentSkip('cta').ok, false);
    });
});

// ─── The routes ───────────────────────────────────────────────────────────────────────────────

describe('GET and POST /settings/post-comments', () => {
    const TENANT = '11111111-1111-4111-8111-111111111111';
    const originalQuery = pool.query;
    let stored: string | null = null;
    let audits: any[] = [];
    afterEach(() => { (pool as any).query = originalQuery; stored = null; audits = []; });

    const handlerFor = (method: string) => {
        const stack = (apiRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } }> }).stack;
        const layer = stack.find((l) => l.route?.path === '/settings/post-comments' && l.route.methods[method]);
        assert.ok(layer, `${method} /settings/post-comments must be mounted`);
        return layer!.route!.stack.map((l) => l.handle);
    };
    async function call(method: 'get' | 'post', role: 'owner' | 'operator' | 'viewer', body: unknown = {}) {
        const previous = setLogSink(() => {});
        (pool as any).query = async (sql: string, params: any[] = []) => {
            const flat = sql.replace(/\s+/g, ' ');
            if (/SELECT value, is_secret FROM app_settings/.test(flat)) return { rows: stored === null ? [] : [{ value: stored, is_secret: false }], rowCount: stored === null ? 0 : 1 };
            if (/INSERT INTO app_settings/.test(flat)) { stored = params[1]; return { rows: [], rowCount: 1 }; }
            if (/audit_log|INSERT INTO audit/i.test(flat)) { audits.push(params); return { rows: [], rowCount: 1 }; }
            return { rows: [], rowCount: 0 };
        };
        const res = { statusCode: 200, body: null as any, status(c: number) { this.statusCode = c; return this; }, set() { return this; }, json(b: unknown) { this.body = b; return this; } };
        const req = { query: {}, params: {}, body, session: { userId: 'u-1', role: 'user', tenantId: TENANT }, tenantRole: role, headers: {}, originalUrl: '/api/settings/post-comments' };
        try {
            for (const handle of handlerFor(method)) {
                let passed = false;
                await handle(req, res, () => { passed = true; });
                if (!passed) break;
            }
        } finally { setLogSink(previous); }
        return res;
    }

    it('GET answers the defaults as a draft (stored: false, switched off) for a workspace that never saved, to any member', async () => {
        const res = await call('get', 'viewer');
        assert.equal(res.statusCode, 200);
        assert.deepEqual([res.body.stored, res.body.enabled, res.body.ctaKeyword, res.body.ctaPlain, res.body.max], [false, false, DEFAULT_CTA_KEYWORD, DEFAULT_CTA_PLAIN, COMMENT_TEXT_MAX]);
    });

    it('POST saves for the owner only, validates whole, and answers what GET will', async () => {
        assert.equal((await call('post', 'operator', { enabled: true, cta_keyword: '', cta_plain: '', links: '' })).statusCode, 403);
        assert.equal(stored, null, 'nothing written for an operator');
        const bad = await call('post', 'owner', { enabled: true, cta_keyword: 'no placeholder', cta_plain: '', links: '' });
        assert.deepEqual([bad.statusCode, bad.body.code, bad.body.field], [400, 'POST_COMMENTS_INVALID', 'cta_keyword']);
        assert.equal(stored, null);
        const ok = await call('post', 'owner', { enabled: false, cta_keyword: 'Say {keyword}', cta_plain: 'Save', links: 'Links' });
        assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
        assert.deepEqual(JSON.parse(stored!), { v: 1, enabled: false, cta_keyword: 'Say {keyword}', cta_plain: 'Save', links: 'Links' });
        const read = await call('get', 'owner');
        assert.deepEqual([read.body.stored, read.body.enabled, read.body.links], [true, false, 'Links']);
    });
});
