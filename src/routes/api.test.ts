/**
 * The CSV export's tenant binding.
 *
 * GET /api/interactions/export runs above the auth boundary — a browser navigation cannot
 * carry an Authorization header — so it has no session to read a tenant from. The tenant
 * therefore travels in the download token as `<tenantId>~<one-shot token>`, where the token is
 * minted over a path key containing that same tenant id.
 *
 * What these tests are actually for: proving that rewriting the tenant half of that string
 * does not hand you another tenant's interactions. That is the one place in this codebase
 * where a tenant id is taken from a URL.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Request, Response } from 'express';
import {
    consumeDownloadToken, createDownloadToken, createLegacySession, requireAuth,
} from '../middleware/auth.js';
import { invalidateTenantCache, requireLiveSession, resolveTenant } from '../services/tenant.js';
import { invalidateModulesCache, MODULE_API_PREFIXES, MODULE_IDS, refuseOffPlatforms } from '../services/modules.js';
import { installFakeDb } from '../services/monteur/testDb.js';
import { pool } from '../config/db.js';
import adminRouter from './admin.js';
import { REDACT_KEY, setLogSink } from '../utils/log.js';
import { DEFAULT_MODEL } from '../services/ai.js';
import { FITNESS_EN, SHOP_EG } from '../services/profile/fixtures.js';
import { throughJsonb } from '../services/profile/testSupport.js';
import apiRouter, {
    conversationSearchPattern, exportScopeFor, formatPublishedIds, parseExportDownload, publishDuePosts, publishedPlatforms,
    splitDueByTenantActivity, unsupportedAfterEdit, unsupportedPlatformCombination,
} from './api.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

/** What the authenticated half of the export hands to the dashboard. */
function mintDownload(tenantId: string): string {
    return `${tenantId}~${createDownloadToken(exportScopeFor(tenantId))}`;
}

function setEnv(key: string, value: string | undefined): void {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
}

describe('export download binding', () => {
    let savedPassword: string | undefined;
    let savedAppSecret: string | undefined;

    beforeEach(() => {
        savedPassword = process.env.DASHBOARD_PASSWORD;
        savedAppSecret = process.env.META_APP_SECRET;
        process.env.DASHBOARD_PASSWORD = 'dashboard-password';
        process.env.META_APP_SECRET = 'meta-app-secret';
    });

    afterEach(() => {
        setEnv('DASHBOARD_PASSWORD', savedPassword);
        setEnv('META_APP_SECRET', savedAppSecret);
    });

    it('round-trips the tenant it was minted for', () => {
        const parsed = parseExportDownload(mintDownload(TENANT_A));

        assert.ok(parsed);
        assert.equal(parsed.tenantId, TENANT_A);
        assert.equal(consumeDownloadToken(parsed.token, exportScopeFor(parsed.tenantId)), true);
    });

    it('refuses a token whose tenant half was swapped for another tenant', () => {
        // The attack this exists to stop: log in as A, edit the id in the URL, export B.
        const token = mintDownload(TENANT_A).split('~')[1];
        const parsed = parseExportDownload(`${TENANT_B}~${token}`);

        assert.ok(parsed);
        assert.equal(parsed.tenantId, TENANT_B, 'the id is taken at face value...');
        assert.equal(
            consumeDownloadToken(parsed.token, exportScopeFor(parsed.tenantId)),
            false,
            '...but the signature was made over tenant A, so it no longer verifies'
        );
    });

    it('still burns after a single use', () => {
        const parsed = parseExportDownload(mintDownload(TENANT_A))!;

        assert.equal(consumeDownloadToken(parsed.token, exportScopeFor(parsed.tenantId)), true);
        assert.equal(consumeDownloadToken(parsed.token, exportScopeFor(parsed.tenantId)), false);
    });

    it('rejects anything that is not <uuid>~<token>', () => {
        for (const raw of [
            undefined, null, 42, {}, '',
            'no-separator',
            '~leading-separator',
            `${TENANT_A}~`,                 // no token
            `not-a-uuid~${'a'.repeat(10)}`, // tenant half must be a uuid
        ]) {
            assert.equal(parseExportDownload(raw), null, `input ${JSON.stringify(raw)}`);
        }
    });

    it('keeps the tenant inside the signed path key', () => {
        // If two tenants shared a scope string, either token would verify for both.
        assert.notEqual(exportScopeFor(TENANT_A), exportScopeFor(TENANT_B));
        assert.equal(exportScopeFor(TENANT_A).includes(TENANT_A), true);
    });
});

/**
 * The partial-publish bug, which is the one on this branch with a consequence that cannot be
 * undone: a duplicate post on a live Instagram or Facebook account.
 *
 * `platform: 'both'` publishes Facebook first. A Facebook success followed by an Instagram
 * failure used to throw away the Facebook post id and record the row as FAILED — so the post
 * was live, the dashboard said it was not, and editing the row (which flips FAILED back to
 * PENDING) republished it to Facebook a second time.
 */
describe('publishedPlatforms', () => {
    it('reads back both ids from the string the publisher writes', () => {
        assert.deepEqual(publishedPlatforms('FB:123 | IG:456'), { fb: '123', ig: '456' });
    });

    it('reads back a single-platform publish', () => {
        assert.deepEqual(publishedPlatforms('FB:123'), { fb: '123', ig: null });
        assert.deepEqual(publishedPlatforms('IG:456'), { fb: null, ig: '456' });
    });

    it('handles the Facebook composite id format', () => {
        // Facebook returns page-scoped ids as `<pageId>_<postId>`, which contains an
        // underscore and no space — the id must survive intact or the skip check misfires.
        assert.deepEqual(publishedPlatforms('FB:102938_5566'), { fb: '102938_5566', ig: null });
    });

    it('finds nothing in an empty or absent value, so a fresh post publishes normally', () => {
        for (const raw of [null, undefined, '', 42, {}, 'FAILED']) {
            assert.deepEqual(publishedPlatforms(raw), { fb: null, ig: null },
                `input ${JSON.stringify(raw)}`);
        }
    });

    it('does not mistake an id containing FB: for a platform marker', () => {
        // `IG:` must be matched at a boundary, not anywhere in the string.
        assert.deepEqual(publishedPlatforms('IG:abcFB:def'), { fb: null, ig: 'abcFB:def' });
    });
});

describe('formatPublishedIds', () => {
    it('round-trips through publishedPlatforms', () => {
        for (const [fb, ig] of [['1', '2'], ['1', null], [null, '2']] as [string | null, string | null][]) {
            assert.deepEqual(publishedPlatforms(formatPublishedIds(fb, ig)), { fb, ig });
        }
    });

    it('is empty when nothing was published', () => {
        assert.equal(formatPublishedIds(null, null), '');
    });
});

describe('unsupportedPlatformCombination', () => {
    it('rejects a story aimed at Facebook, where it silently cannot work', () => {
        // `publishFacebookPost` throws on 'story' — Page stories need /photo_stories and
        // /video_stories, which this service does not implement. On `both`, Facebook runs
        // first, so the throw means Instagram is never attempted even though it would have
        // worked. Caught at create time instead of once a day in a cron log.
        assert.ok(unsupportedPlatformCombination('facebook', 'story'));
        assert.ok(unsupportedPlatformCombination('both', 'story'));
    });

    it('allows an Instagram story, which is implemented', () => {
        assert.equal(unsupportedPlatformCombination('instagram', 'story'), null);
    });

    it('allows every other combination unchanged', () => {
        for (const platform of ['instagram', 'facebook', 'both']) {
            for (const postType of ['image', 'video', 'reel']) {
                assert.equal(unsupportedPlatformCombination(platform, postType), null,
                    `${platform}/${postType}`);
            }
        }
    });
});

describe('unsupportedAfterEdit', () => {
    it('refuses the two-step edit the create-time guard exists to prevent', () => {
        // Create instagram + story (allowed), then change only the platform. The body alone
        // says nothing about post_type, so a guard reading the body would let this through —
        // and the publish would fail a day later at the cron instead of in the form.
        const current = { platform: 'instagram', post_type: 'story' };

        assert.ok(unsupportedAfterEdit({ platform: 'both' }, current));
        assert.ok(unsupportedAfterEdit({ platform: 'facebook' }, current));
    });

    it('refuses the mirror image: changing only the post type', () => {
        assert.ok(unsupportedAfterEdit({ post_type: 'story' }, { platform: 'both', post_type: 'video' }));
    });

    it('allows an edit that moves a post OUT of the unsupported combination', () => {
        // The row is already facebook+story — a state that predates the create-time guard.
        // Editing it back to something publishable must not be refused on account of the
        // column it is leaving behind.
        const current = { platform: 'both', post_type: 'story' };

        assert.equal(unsupportedAfterEdit({ platform: 'instagram' }, current), null);
        assert.equal(unsupportedAfterEdit({ post_type: 'video' }, current), null);
    });

    it('treats an absent field as COALESCE does — keep the stored value', () => {
        const current = { platform: 'instagram', post_type: 'story' };

        assert.equal(unsupportedAfterEdit({}, current), null, 'a caption-only edit must still save');
        assert.equal(unsupportedAfterEdit({ platform: undefined, post_type: null }, current), null);
    });

    it('agrees with the create-time guard when the body says everything', () => {
        for (const platform of ['instagram', 'facebook', 'both']) {
            for (const postType of ['image', 'video', 'story']) {
                assert.equal(
                    unsupportedAfterEdit({ platform, post_type: postType }, { platform: 'x', post_type: 'y' }),
                    unsupportedPlatformCombination(platform, postType),
                    `${platform}/${postType}`
                );
            }
        }
    });
});

/**
 * Whose scheduled posts a sweep may publish.
 *
 * The bug: `publishDuePosts`' join had no `is_active` filter while the webhook path has always
 * had one. Disabling a tenant — for non-payment, at their request, or because their token is
 * compromised — stopped their auto-replies and left their scheduler publishing to live
 * Instagram and Facebook accounts.
 */
describe('splitDueByTenantActivity', () => {
    it('holds an inactive tenant\'s due posts instead of publishing them', () => {
        const { due, held } = splitDueByTenantActivity([
            { creator_id: 'c-live', is_active: true },
            { creator_id: 'c-off', is_active: false },
            { creator_id: 'c-live', is_active: true },
        ]);

        assert.deepEqual(due.map((r) => r.creator_id), ['c-live', 'c-live']);
        assert.deepEqual(held.map((r) => r.creator_id), ['c-off']);
    });

    it('reports the held rows rather than dropping them', () => {
        // Held, not cancelled, and counted. `is_active` is routinely temporary — the
        // dashboard's switch is a pause, not a delete — so the rows stay PENDING and the next
        // sweep after re-enabling picks them up. Counting them is what stops the whole thing
        // being a silent filter: "nothing was due" and "a suspended client's backlog is piling
        // up" would otherwise be the same log line.
        const { held } = splitDueByTenantActivity([{ creator_id: 'c-off', is_active: false }]);

        assert.equal(held.length, 1, 'a held row must remain visible to the caller');
    });

    it('holds a row whose is_active did not come back from the query at all', () => {
        // pool.query rows are `any`. A SELECT that stops listing the column would hand every
        // row `undefined`, and a truthy test would hold every tenant — safe, but silent.
        const { due, held } = splitDueByTenantActivity([{ creator_id: 'c-1' }]);

        assert.equal(due.length, 0);
        assert.equal(held.length, 1);
    });

    it('publishes everything when every tenant is active', () => {
        const rows = [{ creator_id: 'a', is_active: true }, { creator_id: 'b', is_active: true }];
        const { due, held } = splitDueByTenantActivity(rows);

        assert.equal(due.length, 2);
        assert.equal(held.length, 0);
    });
});

/**
 * That `publishDuePosts` actually holds a disabled tenant's posts.
 *
 * `splitDueByTenantActivity` proves the rule and the sweep proves the wiring — and the wiring
 * is what was wrong: nothing about the rule was missing, the query simply never asked. The
 * sweep is run against a stubbed pool with only an inactive tenant due, which returns before
 * any Meta call, so the assertion is exactly "no claim was issued" plus "somebody was told".
 */
describe('publishDuePosts — a disabled tenant', () => {
    async function sweepWith(rows: Array<Record<string, unknown>>) {
        const statements: string[] = [];
        const logged: Array<{ level: string; event: string; creator_ids?: string[] }> = [];

        const originalQuery = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string) => {
            statements.push(sql);
            if (/FROM scheduled_posts s/.test(sql)) return { rows, rowCount: rows.length };
            return { rows: [], rowCount: 0 };
        };
        // The sink takes a level and one JSON line, which is what makes a log assertion an
        // assertion about fields rather than about prose.
        const previousSink = setLogSink((level, line) => logged.push({ level, ...JSON.parse(line) }));
        try {
            return { result: await publishDuePosts(), statements, logged };
        } finally {
            (pool as unknown as { query: unknown }).query = originalQuery;
            setLogSink(previousSink);
        }
    }

    it('never claims a post belonging to a tenant that is switched off', async () => {
        const { result, statements } = await sweepWith([
            { id: 'p-1', creator_id: 'c-off', is_active: false, platform: 'both', post_type: 'video' },
        ]);

        assert.equal(result.due, 0, 'nothing is publishable');
        assert.equal(result.claimed, 0);
        assert.ok(!statements.some((sql) => /UPDATE scheduled_posts/.test(sql)),
            'claiming the row is the step that leads to a live post — it must not happen');
    });

    it('leaves the row PENDING, so re-enabling the tenant resumes it', async () => {
        const { statements } = await sweepWith([
            { id: 'p-1', creator_id: 'c-off', is_active: false },
        ]);

        // Held, not cancelled: `is_active` is a pause, and a post that quietly became FAILED
        // during a suspension would have to be rebuilt by hand afterwards.
        assert.ok(!statements.some((sql) => /FAILED|SKIPPED|DELETE/.test(sql)));
    });

    it('says so out loud, because a silent filter is the same bug in the other direction', async () => {
        const { result, logged } = await sweepWith([
            { id: 'p-1', creator_id: 'c-off', is_active: false },
            { id: 'p-2', creator_id: 'c-off', is_active: false },
        ]);

        assert.equal(result.heldForInactiveTenant, 2, 'the count must reach the caller');
        const warning = logged.find((entry) => entry.event === 'cron.publish_held_inactive');
        assert.ok(warning, 'a held backlog that is never mentioned is indistinguishable from an empty one');
        assert.equal(warning!.level, 'warn');
        assert.deepEqual(warning!.creator_ids, ['c-off']);
    });

    it('reports nothing held when every tenant is active', async () => {
        const { result, logged } = await sweepWith([]);

        assert.equal(result.heldForInactiveTenant, 0);
        assert.ok(!logged.some((entry) => entry.event === 'cron.publish_held_inactive'));
    });
});

/** The final handler for one route on the API router. */
function handlerFor(method: string, path: string) {
    const stack = (apiRouter as unknown as {
        stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } }>;
    }).stack;
    const layer = stack.find((l) => l.route?.path === path && l.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${path} must be mounted`);
    return layer!.route!.stack[layer!.route!.stack.length - 1]!.handle;
}

/**
 * That the edit guard is actually CALLED by the edit route.
 *
 * `unsupportedAfterEdit` above proves the rule; this proves the wiring, which is the half that
 * was missing — the create route called the create-time guard and the edit route called
 * nothing at all. A pure function nobody invokes is exactly the shape of the original bug, so
 * the handler is pulled off the router's own stack and run against a stubbed pool.
 */
describe('PUT /posts/scheduled/:id — the edit-time platform guard', () => {
    /** Run the handler with `pool.query` answering from `rows`, and collect the response. */
    async function runEdit(body: Record<string, unknown>, current: Record<string, unknown> | null) {
        const res = {
            statusCode: 200,
            body: null as unknown,
            status(code: number) { this.statusCode = code; return this; },
            json(payload: unknown) { this.body = payload; return this; },
        };
        const statements: string[] = [];
        const original = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string) => {
            statements.push(sql);
            if (/SELECT platform, post_type/.test(sql)) return { rows: current ? [current] : [], rowCount: current ? 1 : 0 };
            return { rows: [{ id: 'post-1', ...current, ...body }], rowCount: 1 };
        };
        try {
            await handlerFor('put', '/posts/scheduled/:id')(
                { params: { id: TENANT_A }, body, session: { userId: 'u-1', role: 'user', tenantId: TENANT_B } },
                res,
                () => {}
            );
        } finally {
            (pool as unknown as { query: unknown }).query = original;
        }
        return { res, statements };
    }

    it('refuses the two-step edit at the form, not at the cron', async () => {
        const { res } = await runEdit({ platform: 'both' }, { platform: 'instagram', post_type: 'story' });

        assert.equal(res.statusCode, 400);
        assert.match(String((res.body as { error: string }).error), /Facebook Page stories/);
    });

    it('reads the stored row, because the body alone cannot answer the question', async () => {
        const { statements } = await runEdit({ platform: 'both' }, { platform: 'instagram', post_type: 'story' });

        assert.ok(statements.some((sql) => /SELECT platform, post_type/.test(sql)),
            'the effective combination needs the columns the PUT did not send');
        assert.ok(!statements.some((sql) => /UPDATE scheduled_posts/.test(sql)),
            'and the refused edit must not have been written');
    });

    it('still saves an ordinary edit', async () => {
        const { res, statements } = await runEdit({ caption: 'جديد' }, { platform: 'instagram', post_type: 'video' });

        assert.equal(res.statusCode, 200);
        assert.ok(statements.some((sql) => /UPDATE scheduled_posts/.test(sql)));
    });

    it('404s an edit of a row this tenant does not own', async () => {
        const { res, statements } = await runEdit({ platform: 'both' }, null);

        assert.equal(res.statusCode, 404);
        assert.ok(!statements.some((sql) => /UPDATE scheduled_posts/.test(sql)));
    });
});

/**
 * GET /conversations — the inbox list, and the `?search=` the inbox sends once the box is non-empty.
 *
 * The search used to run in the browser over the 20 most recent rows, so a customer who wrote
 * last month was unfindable. The server now searches the tenant's whole table, parameterised,
 * and the count answers for the same filter.
 */
describe('GET /conversations — search', () => {
    async function list(query: Record<string, string>) {
        const res = {
            statusCode: 200,
            body: null as unknown,
            status(code: number) { this.statusCode = code; return this; },
            json(payload: unknown) { this.body = payload; return this; },
        };
        const statements: { sql: string; params: unknown[] }[] = [];
        const original = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string, params: unknown[]) => {
            statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 250 }], rowCount: 1 };
            return { rows: [{ id: 'c-1', username: 'sara_dev' }], rowCount: 1 };
        };
        try {
            await handlerFor('get', '/conversations')(
                { params: {}, query, session: { userId: 'u-1', role: 'user', tenantId: TENANT_A } },
                res,
                () => {}
            );
        } finally {
            (pool as unknown as { query: unknown }).query = original;
        }
        return { res, statements };
    }

    it('filters the rows AND the count by the sender, parameterised and tenant-scoped', async () => {
        const { res, statements } = await list({ search: ' sara ', limit: '100' });
        assert.equal(res.statusCode, 200);
        const [rows, count] = statements;
        // The profile's display name (v40) is searched with the handle and the id: "sara" finds a customer whose name is Sara.
        assert.match(rows!.sql, /c\.creator_id = \$1 AND \(c\.username ILIKE \$2 OR c\.instagram_user_id ILIKE \$2 OR c\.profile_name ILIKE \$2\)/);
        assert.deepEqual(rows!.params, [TENANT_A, '%sara%', 100, 0]);
        assert.match(count!.sql, /COUNT\(\*\).*c\.username ILIKE \$2/);
        assert.deepEqual(count!.params, [TENANT_A, '%sara%'], 'the total is the total of the MATCHES');
        assert.deepEqual((res.body as { pagination: { total: number; limit: number } }).pagination, { page: 1, limit: 100, total: 250, totalPages: 3 });
    });

    it('sends no ILIKE at all when the search is empty, and caps the limit at 100', async () => {
        const { statements } = await list({ search: '   ', limit: '500' });
        assert.ok(!statements.some((s) => /ILIKE/.test(s.sql)));
        assert.deepEqual(statements[0]!.params, [TENANT_A, 100, 0]);
    });

    it('escapes LIKE metacharacters, so a typed underscore is an underscore', () => {
        assert.equal(conversationSearchPattern('sara_dev'), '%sara\\_dev%');
        assert.equal(conversationSearchPattern('100%'), '%100\\%%');
        assert.equal(conversationSearchPattern(''), null);
        assert.equal(conversationSearchPattern(['x']), null);
        assert.equal(conversationSearchPattern('a'.repeat(200))!.length, 102, 'clipped to 100 characters');
    });
});

/**
 * GET and POST /settings/ai — which model the AI Settings screen shows, and which it saves.
 *
 * The picker can only display a model it has an option for, and it has exactly the supported
 * list. So GET hands it the model the agent actually runs on rather than the raw column — a
 * row naming a retired model otherwise loaded as an empty selection — and POST stores the
 * model it will run on, not a name that would fall back on every DM.
 */
describe('/settings/ai — the model shown and saved', () => {
    let restoreSink: (() => void) | undefined;
    beforeEach(() => {
        // resolveModel warns about unknown models by design; that is not what is under test.
        const previous = setLogSink(() => {});
        restoreSink = () => setLogSink(previous);
    });
    afterEach(() => restoreSink?.());

    async function call(method: 'get' | 'post', stored: Record<string, unknown> | null, body: Record<string, unknown> = {}, profile?: unknown, owner?: string | null, role: 'user' | 'platform_admin' = 'platform_admin') {
        const res = {
            statusCode: 200,
            body: null as any,
            status(code: number) { this.statusCode = code; return this; },
            json(payload: unknown) { this.body = payload; return this; },
        };
        const statements: Array<{ sql: string; params: unknown[] }> = [];
        const original = pool.query;
        invalidateTenantCache();
        (pool as unknown as { query: unknown }).query = async (sql: string, params: unknown[] = []) => {
            statements.push({ sql, params });
            if (/SELECT \* FROM ai_agents/.test(sql)) return { rows: stored ? [stored] : [], rowCount: stored ? 1 : 0 };
            if (/INSERT INTO ai_agents/.test(sql)) return { rows: [{ creator_id: params[0], model: params[3] }], rowCount: 1 };
            // The profile the starter persona's language is read from (P8). Not arranged = unreadable, which is the owner's Arabic.
            if (profile !== undefined && /FROM creator_profiles/.test(sql)) return { rows: [{ profile: throughJsonb(profile), version: 1, activated_at: null }], rowCount: 1 };
            // Who the platform owner is, when the test says (it only matters when the profile cannot be read).
            if (owner !== undefined && /SELECT id FROM creators ORDER BY created_at, id LIMIT 1/.test(sql)) return { rows: owner === null ? [] : [{ id: owner }], rowCount: owner === null ? 0 : 1 };
            throw new Error(`no result arranged for SQL: ${sql}`);
        };
        try {
            await handlerFor(method, '/settings/ai')(
                { params: {}, body, session: { userId: 'u-1', role, tenantId: TENANT_A } },
                res,
                () => {}
            );
        } finally {
            (pool as unknown as { query: unknown }).query = original;
            invalidateTenantCache();
        }
        return { res, statements };
    }

    const row = { creator_id: TENANT_A, is_active: true, system_prompt: 'p', knowledge_base: 'k', temperature: 0.2 };

    it('shows a stored model Google retired as the default it now runs on', async () => {
        const { res } = await call('get', { ...row, model: 'gemini-1.5-flash' });

        assert.equal(res.statusCode, 200);
        assert.equal(res.body.model, DEFAULT_MODEL);
        assert.equal(res.body.system_prompt, 'p', 'the rest of the row is passed through untouched');
        assert.equal(res.body.temperature, 0.2);
    });

    it('shows a supported stored model as it is', async () => {
        const { res } = await call('get', { ...row, model: 'gemini-3.8-flash' });
        assert.equal(res.body.model, 'gemini-3.8-flash');
    });

    it('shows the default for a tenant with no agent row yet', async () => {
        const { res } = await call('get', null);
        assert.equal(res.body.model, DEFAULT_MODEL);
    });

    it('shows a tenant with no agent row yet the starter persona in the language its DMs speak (P8): English, Egyptian\'s Arabic, and the owner\'s Arabic when its profile cannot be read', async () => {
        const english = await call('get', null, {}, FITNESS_EN);
        assert.equal(english.res.body.system_prompt, 'You are a smart assistant who answers followers\' questions in English.');
        const egyptian = await call('get', null, {}, SHOP_EG);
        assert.equal(egyptian.res.body.system_prompt, 'أنت مساعد ذكي يجيب على استفسارات المتابعين باللغة العربية.');
        const unreadable = await call('get', null);
        assert.equal(unreadable.res.body.system_prompt, 'أنت مساعد ذكي يجيب على استفسارات المتابعين باللغة العربية.');
    });

    it('a tenant that is not the owner, whose profile cannot be read, gets an error and not the owner\'s Arabic persona; the owner still gets his', async () => {
        const stranger = await call('get', null, {}, undefined, 'someone-else');
        assert.equal(stranger.res.statusCode, 500);
        assert.equal(stranger.res.body.system_prompt, undefined);
        const owner = await call('get', null, {}, undefined, TENANT_A);
        assert.equal(owner.res.statusCode, 200);
        assert.equal(owner.res.body.system_prompt, 'أنت مساعد ذكي يجيب على استفسارات المتابعين باللغة العربية.');
    });

    it('does not read the profile for a tenant that has an agent row: its own persona is shown as it is', async () => {
        const { res, statements } = await call('get', { ...row, model: DEFAULT_MODEL }, {}, FITNESS_EN);
        assert.equal(res.body.system_prompt, 'p');
        assert.equal(statements.filter((st) => /FROM creator_profiles/.test(st.sql)).length, 0);
    });

    it('saves a retired or mistyped model as the default it would run on', async () => {
        for (const model of ['gemini-1.5-flash', 'gemini-2.0-flash', 'Gemini 2.5 Flash', undefined]) {
            const { res, statements } = await call('post', null, { system_prompt: 'p', model });
            const insert = statements.find((st) => /INSERT INTO ai_agents/.test(st.sql));

            assert.equal(res.statusCode, 200, String(model));
            assert.equal(insert?.params[3], DEFAULT_MODEL, String(model));
        }
    });

    it('saves a supported model as chosen', async () => {
        const { statements } = await call('post', null, { system_prompt: 'p', model: 'gemini-3.5-flash' });
        const insert = statements.find((st) => /INSERT INTO ai_agents/.test(st.sql));
        assert.equal(insert?.params[3], 'gemini-3.5-flash');
    });

    // ── The reply engine (v37, DM plan S3) ────────────────────────────────────────────────────

    const insertOf = (statements: Array<{ sql: string; params: unknown[] }>) => statements.find((st) => /INSERT INTO ai_agents/.test(st.sql));
    const squash = (sql: string) => sql.replace(/\s+/g, ' ').trim();

    it('shows a tenant with no agent row the engine it will have: gemini, with the fallback on', async () => {
        const { res } = await call('get', null);
        assert.equal(res.body.engine, 'gemini');
        assert.equal(res.body.gemini_fallback, true);
    });

    it('passes the stored engine and fallback through as they are', async () => {
        const { res } = await call('get', { ...row, model: DEFAULT_MODEL, engine: 'providers', gemini_fallback: false });
        assert.equal(res.body.engine, 'providers');
        assert.equal(res.body.gemini_fallback, false);
    });

    it('a save that names neither is the statement it always was: no engine column, six values', async () => {
        const { res, statements } = await call('post', null, { system_prompt: 'p', model: DEFAULT_MODEL });
        const insert = insertOf(statements)!;
        assert.equal(res.statusCode, 200);
        assert.equal(insert.params.length, 6);
        assert.ok(!/engine|gemini_fallback/.test(insert.sql), insert.sql);
        assert.match(squash(insert.sql), /^INSERT INTO ai_agents \(creator_id, system_prompt, knowledge_base, model, temperature, is_active\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6\) ON CONFLICT \(creator_id\) DO UPDATE SET system_prompt = EXCLUDED\.system_prompt, knowledge_base = EXCLUDED\.knowledge_base, model = EXCLUDED\.model, temperature = EXCLUDED\.temperature, is_active = EXCLUDED\.is_active RETURNING \*$/);
    });

    it('saves the engine and the fallback switch when the form sends them, after the six it always sends', async () => {
        const { res, statements } = await call('post', null, { system_prompt: 'p', model: DEFAULT_MODEL, engine: 'providers', gemini_fallback: false });
        const insert = insertOf(statements)!;
        assert.equal(res.statusCode, 200);
        assert.deepEqual(insert.params.slice(6), ['providers', false]);
        assert.match(squash(insert.sql), /\(creator_id, system_prompt, knowledge_base, model, temperature, is_active, engine, gemini_fallback\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8\)/);
        assert.match(squash(insert.sql), /engine = EXCLUDED\.engine, gemini_fallback = EXCLUDED\.gemini_fallback RETURNING \*$/);
    });

    it('saves one of them without touching the other, and an update leaves a column the form did not name as it is', async () => {
        const onlyEngine = insertOf((await call('post', null, { system_prompt: 'p', engine: 'gemini' })).statements)!;
        assert.deepEqual(onlyEngine.params.slice(6), ['gemini']);
        assert.ok(!/gemini_fallback/.test(onlyEngine.sql));
        const onlyFallback = insertOf((await call('post', null, { system_prompt: 'p', gemini_fallback: true })).statements)!;
        assert.deepEqual(onlyFallback.params.slice(6), [true]);
        assert.ok(!/engine/.test(onlyFallback.sql));
    });

    it('treats a missing, null or empty engine as "not sent", not as a choice', async () => {
        for (const body of [{ engine: null }, { engine: '' }, { engine: undefined }, { gemini_fallback: null }]) {
            const { res, statements } = await call('post', null, { system_prompt: 'p', ...body });
            assert.equal(res.statusCode, 200, JSON.stringify(body));
            assert.equal(insertOf(statements)!.params.length, 6, JSON.stringify(body));
        }
    });

    // ── The engine's controls are the platform admin's (#361 hid them; the server now agrees) ──────

    describe('engine, model, temperature and fallback from someone who is not the platform admin', () => {
        const forbidden = { engine: 'providers', model: 'gemini-3.8-flash', temperature: 1.5, gemini_fallback: false };
        const stored = { creator_id: TENANT_A, system_prompt: 'old', knowledge_base: '', model: DEFAULT_MODEL, temperature: 0.7, is_active: true };
        let lines: Array<{ event: string; fields: Record<string, unknown> }> = [];
        beforeEach(() => {
            lines = [];
            const previous = setLogSink((_level, line) => { const l = JSON.parse(line); lines.push({ event: l.event, fields: l }); });
            restoreSink = () => setLogSink(previous);
        });

        it('keeps the stored values: the four are dropped, the prompt still saves, and nothing is refused', async () => {
            const { res, statements } = await call('post', stored, { system_prompt: 'new', knowledge_base: 'k', ...forbidden }, undefined, undefined, 'user');
            assert.equal(res.statusCode, 200);
            const insert = insertOf(statements)!;
            assert.deepEqual(insert.params.length, 6, 'no engine column, no fallback column');
            assert.ok(!/engine|gemini_fallback/.test(insert.sql));
            assert.ok(!/model = EXCLUDED|temperature = EXCLUDED/.test(insert.sql), 'an existing row keeps its model and temperature');
        });

        it('drops a bad engine too instead of answering 400', async () => {
            const { res } = await call('post', stored, { system_prompt: 'new', engine: 'claude', gemini_fallback: 'yes' }, undefined, undefined, 'user');
            assert.equal(res.statusCode, 200);
        });

        it('a platform admin sending the same body still changes them', async () => {
            const { res, statements } = await call('post', stored, { system_prompt: 'new', ...forbidden }, undefined, undefined, 'platform_admin');
            assert.equal(res.statusCode, 200);
            const insert = insertOf(statements)!;
            assert.match(insert.sql, /engine = EXCLUDED\.engine/);
            assert.match(insert.sql, /gemini_fallback = EXCLUDED\.gemini_fallback/);
            assert.match(insert.sql, /temperature = EXCLUDED\.temperature/);
            assert.ok(insert.params.includes('providers') && insert.params.includes(1.5) && insert.params.includes(false));
            assert.ok(!lines.some((l) => l.event === 'ai.settings_engine_fields_ignored'));
        });

        it('a non-admin body without them is unchanged: the sales fields and the prompt are written as before, no line is logged', async () => {
            const { res, statements } = await call('post', stored, { system_prompt: 'new', sales_mode: 'test', sales_test_senders: ['17841400000000001'] }, undefined, undefined, 'user');
            assert.equal(res.statusCode, 200);
            const insert = insertOf(statements)!;
            assert.match(insert.sql, /sales_mode = EXCLUDED\.sales_mode/);
            assert.match(insert.sql, /sales_test_senders = EXCLUDED\.sales_test_senders/);
            assert.ok(!lines.some((l) => l.event === 'ai.settings_engine_fields_ignored'));
        });

        it('logs one line naming the dropped fields, with no field a redactor would blank', async () => {
            await call('post', stored, { system_prompt: 'new', engine: 'providers', temperature: 1 }, undefined, undefined, 'user');
            const line = lines.find((l) => l.event === 'ai.settings_engine_fields_ignored');
            assert.ok(line, JSON.stringify(lines));
            assert.equal(line!.fields.fields, 'engine,temperature');
            assert.ok(Object.keys(line!.fields).every((k) => !REDACT_KEY.test(k)), Object.keys(line!.fields).join());
        });
    });

    it('refuses an engine it does not run, and a fallback that is not a boolean, before writing anything', async () => {
        for (const body of [
            { engine: 'claude' }, { engine: 'Providers' }, { engine: 'gemini ' }, { engine: 7 }, { engine: true }, { engine: ['providers'] },
            { gemini_fallback: 'false' }, { gemini_fallback: 0 }, { gemini_fallback: 'yes' }, { gemini_fallback: {} },
        ]) {
            const { res, statements } = await call('post', null, { system_prompt: 'p', ...body });
            assert.equal(res.statusCode, 400, JSON.stringify(body));
            assert.match(res.body.error, /engine|gemini_fallback/, JSON.stringify(body));
            assert.equal(insertOf(statements), undefined, `${JSON.stringify(body)} wrote nothing`);
        }
    });

    it('still asks for the system prompt first, and a bad engine is no reason to save a prompt', async () => {
        const { res } = await call('post', null, { engine: 'claude' });
        assert.equal(res.statusCode, 400);
        assert.match(res.body.error, /System prompt is required/);
    });

    it('says which migration to apply when the engine columns are not there yet, and not "Failed"', async () => {
        // The statement is rebuilt here as the stub for this one call: Postgres's own error for a column that does not exist.
        const original = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string) => {
            if (/INSERT INTO ai_agents/.test(sql)) throw Object.assign(new Error('column "engine" of relation "ai_agents" does not exist'), { code: '42703' });
            throw new Error(`no result arranged for SQL: ${sql}`);
        };
        const res = { statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, json(payload: unknown) { this.body = payload; return this; } };
        try {
            await handlerFor('post', '/settings/ai')({ params: {}, body: { system_prompt: 'p', engine: 'providers' }, session: { userId: 'u-1', role: 'user', tenantId: TENANT_A } }, res, () => {});
        } finally {
            (pool as unknown as { query: unknown }).query = original;
        }
        assert.equal(res.statusCode, 500);
        assert.match(res.body.error, /migration v37/);
        assert.equal(res.body.migrationPending, true);
    });

    it('does not mistake another missing column for this one', async () => {
        const original = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string) => {
            if (/INSERT INTO ai_agents/.test(sql)) throw Object.assign(new Error('column "something_else" does not exist'), { code: '42703' });
            throw new Error(`no result arranged for SQL: ${sql}`);
        };
        const res = { statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, json(payload: unknown) { this.body = payload; return this; } };
        try {
            await handlerFor('post', '/settings/ai')({ params: {}, body: { system_prompt: 'p' }, session: { userId: 'u-1', role: 'user', tenantId: TENANT_A } }, res, () => {});
        } finally {
            (pool as unknown as { query: unknown }).query = original;
        }
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.error, 'Failed to update AI settings.');
    });

    // ── The sales turn's switch (v39, DM plan S6) ─────────────────────────────────────────────

    it('shows a tenant with no agent row the sales mode it will have: off, with nobody on the test list', async () => {
        const { res } = await call('get', null);
        assert.equal(res.body.sales_mode, 'off');
        assert.deepEqual(res.body.sales_test_senders, []);
    });

    it('passes the stored sales mode and test senders through as they are', async () => {
        const { res } = await call('get', { ...row, model: DEFAULT_MODEL, sales_mode: 'test', sales_test_senders: ['17841400000000001'] });
        assert.equal(res.body.sales_mode, 'test');
        assert.deepEqual(res.body.sales_test_senders, ['17841400000000001']);
    });

    it('a save that names neither is still the statement it always was: no sales column, six values', async () => {
        const { res, statements } = await call('post', null, { system_prompt: 'p', model: DEFAULT_MODEL });
        const insert = insertOf(statements)!;
        assert.equal(res.statusCode, 200);
        assert.equal(insert.params.length, 6);
        assert.ok(!/sales_/.test(insert.sql), insert.sql);
    });

    it('saves the sales mode and the test senders when the form sends them, after the columns it always sends, the senders cleaned up', async () => {
        const { res, statements } = await call('post', null, {
            system_prompt: 'p', model: DEFAULT_MODEL, sales_mode: 'test', sales_test_senders: ' 17841400000000001\n17841400000000002, 17841400000000001 ',
        });
        const insert = insertOf(statements)!;
        assert.equal(res.statusCode, 200);
        assert.deepEqual(insert.params.slice(6), ['test', ['17841400000000001', '17841400000000002']]);
        assert.match(squash(insert.sql), /\(creator_id, system_prompt, knowledge_base, model, temperature, is_active, sales_mode, sales_test_senders\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8\)/);
        assert.match(squash(insert.sql), /sales_mode = EXCLUDED\.sales_mode, sales_test_senders = EXCLUDED\.sales_test_senders RETURNING \*$/);
    });

    it('takes a list of senders as well as text, saves the mode alone, and an empty list clears it', async () => {
        const list = insertOf((await call('post', null, { system_prompt: 'p', sales_test_senders: ['12345', '67890'] })).statements)!;
        assert.deepEqual(list.params.slice(6), [['12345', '67890']]);
        assert.ok(!/sales_mode/.test(list.sql));
        const mode = insertOf((await call('post', null, { system_prompt: 'p', sales_mode: 'on' })).statements)!;
        assert.deepEqual(mode.params.slice(6), ['on']);
        assert.ok(!/sales_test_senders/.test(mode.sql));
        const cleared = insertOf((await call('post', null, { system_prompt: 'p', sales_test_senders: [] })).statements)!;
        assert.deepEqual(cleared.params.slice(6), [[]]);
    });

    it('treats a missing, null or empty mode as "not sent", not as off', async () => {
        for (const body of [{ sales_mode: null }, { sales_mode: '' }, { sales_mode: undefined }, { sales_test_senders: null }]) {
            const { res, statements } = await call('post', null, { system_prompt: 'p', ...body });
            assert.equal(res.statusCode, 200, JSON.stringify(body));
            assert.equal(insertOf(statements)!.params.length, 6, JSON.stringify(body));
        }
    });

    it('refuses a mode it does not run and a test sender that is not an id, before writing anything: a typo must not quietly change who is answered', async () => {
        for (const body of [
            { sales_mode: 'ON' }, { sales_mode: 'sales' }, { sales_mode: true }, { sales_mode: 1 }, { sales_mode: ['on'] },
            { sales_test_senders: 'someone' }, { sales_test_senders: '12345, abc' }, { sales_test_senders: ['12345', '@x'] }, { sales_test_senders: 5 },
            { sales_test_senders: [1234567] }, { sales_test_senders: Array.from({ length: 21 }, (_, i) => String(10000 + i)) },
        ]) {
            const { res, statements } = await call('post', null, { system_prompt: 'p', ...body });
            assert.equal(res.statusCode, 400, JSON.stringify(body).slice(0, 80));
            assert.match(res.body.error, /sales|sender/i, JSON.stringify(body).slice(0, 80));
            assert.equal(insertOf(statements), undefined, `${JSON.stringify(body).slice(0, 80)} wrote nothing`);
        }
    });

    it('says which migration to apply when the sales columns are not there yet, and not "Failed"', async () => {
        const original = pool.query;
        (pool as unknown as { query: unknown }).query = async (sql: string) => {
            if (/INSERT INTO ai_agents/.test(sql)) throw Object.assign(new Error('column "sales_mode" of relation "ai_agents" does not exist'), { code: '42703' });
            throw new Error(`no result arranged for SQL: ${sql}`);
        };
        const res = { statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, json(payload: unknown) { this.body = payload; return this; } };
        try {
            await handlerFor('post', '/settings/ai')({ params: {}, body: { system_prompt: 'p', sales_mode: 'test' }, session: { userId: 'u-1', role: 'user', tenantId: TENANT_A } }, res, () => {});
        } finally {
            (pool as unknown as { query: unknown }).query = original;
        }
        assert.equal(res.statusCode, 500);
        assert.match(res.body.error, /migration v39/);
        assert.equal(res.body.migrationPending, true);
    });
});

/**
 * The guards mounted on the API router, and the order they run in.
 *
 * This exists because both of them were deletable with the suite green. Verified by mutation:
 * commenting out `router.use(requireLiveSession)` left 281/281 passing, and `users.token_version`
 * — described elsewhere in this codebase as the only kill switch it has — stopped being
 * enforced at all. Nothing asserted that the line was there, because every test of the rule
 * tested `checkSessionValidity` in isolation, and the rule is only worth anything if something
 * calls it.
 *
 * Asserted structurally, against the router's own middleware stack, because that is the thing
 * that actually broke: the decision functions were all fine.
 */
describe('API router middleware stack', () => {
    /** The router-level middleware, in mount order, ignoring routes. */
    function middlewareOrder(): unknown[] {
        return ((apiRouter as unknown as { stack: Array<{ handle: unknown; route?: unknown }> }).stack)
            .filter((layer) => !layer.route)
            .map((layer) => layer.handle);
    }

    it('mounts requireAuth, then requireLiveSession, then resolveTenant', () => {
        const order = middlewareOrder();
        const auth = order.indexOf(requireAuth);
        const live = order.indexOf(requireLiveSession);
        const tenant = order.indexOf(resolveTenant);

        assert.ok(auth >= 0, 'requireAuth must be mounted on the API router');
        assert.ok(live >= 0, 'requireLiveSession must be mounted — it is the token_version kill switch');
        assert.ok(tenant >= 0, 'resolveTenant must be mounted');

        assert.ok(live > auth, 'requireLiveSession must run after requireAuth, which sets req.session');
        assert.ok(tenant > live,
            'resolveTenant must run after requireLiveSession, or a revoked session would still '
            + 'resolve a tenant and reach tenant-scoped data');
    });

    it('keeps the admin router above resolveTenant', () => {
        // resolveTenant 409s when the deployment has no creator at all, which is precisely the
        // state POST /api/admin/tenants exists to fix. Behind it, the first-run endpoint is
        // unreachable on exactly the deployment that needs it.
        // By reference, not by mount path: Express 5's Layer does not expose the path it was
        // mounted at, and comparing the handle is the stronger assertion anyway.
        const order = middlewareOrder();
        const adminAt = order.indexOf(adminRouter as unknown as never);
        const tenantAt = order.indexOf(resolveTenant);

        assert.ok(adminAt >= 0, 'the admin router must be mounted');
        assert.ok(adminAt < tenantAt, 'the admin router must be mounted above resolveTenant');
    });
});

/**
 * Which tenant-scoped routes a restricted membership may reach.
 *
 * `memberships.role` was stored, displayed and audited for four migrations while no
 * authorization decision anywhere read it — so a "member" could delete campaigns, rotate the
 * Meta page access token and publish to the live account. The decision functions are tested in
 * `src/services/tenant.test.ts`; the thing that was actually missing is the MOUNT, and a guard
 * nobody mounted is worth nothing. That is what this asserts, against the router's own stack,
 * exactly as the middleware-order test above does for `requireLiveSession`.
 *
 * The blanket rule is the valuable half: every route below `resolveTenant` that is not a GET
 * must carry a guard. A route added later without one fails here rather than shipping open,
 * which is how this class of hole gets in — not by somebody deleting a guard, but by the next
 * route not knowing it needed one.
 */
describe('tenant role guards', () => {
    interface RouteLayer {
        route?: {
            path: string;
            methods: Record<string, boolean>;
            stack: Array<{ handle: { minimumRole?: string } }>;
        };
        handle: unknown;
    }

    const stack = (apiRouter as unknown as { stack: RouteLayer[] }).stack;
    const resolveTenantAt = stack.findIndex((layer) => !layer.route && layer.handle === resolveTenant);

    /** Every route mounted below `resolveTenant`, as `METHOD /path` plus the guard it carries. */
    function tenantScopedRoutes(): Array<{ key: string; method: string; guard: string | null }> {
        return stack.slice(resolveTenantAt + 1).flatMap((layer) => {
            if (!layer.route) return [];
            const guard = layer.route.stack
                .map((inner) => inner.handle?.minimumRole)
                .find((min): min is string => typeof min === 'string') ?? null;
            return Object.keys(layer.route.methods).map((method) => ({
                key: `${method.toUpperCase()} ${layer.route!.path}`,
                method,
                guard,
            }));
        });
    }

    it('mounts every guard below resolveTenant, which is what sets req.tenantRole', () => {
        assert.ok(resolveTenantAt >= 0, 'resolveTenant must be mounted');
        const guarded = tenantScopedRoutes().filter((r) => r.guard);
        assert.ok(guarded.length > 0, 'no guard is mounted at all — the whole feature is inert');
    });

    it('refuses a viewer on every mutating tenant-scoped route', () => {
        // The blanket rule. `/interactions/export/token` is the one deliberate exception: it
        // mints a short-lived token for an export of rows the caller can already read on
        // screen, so it is a read that happens to be a POST. `/campaigns/try` is the other: a dry run
        // of the matcher over campaigns the caller can already list (its test pins that it writes nothing).
        const READ_ONLY_POSTS = new Set(['POST /interactions/export/token', 'POST /campaigns/try']);

        const ungated = tenantScopedRoutes()
            .filter((r) => r.method !== 'get' && !r.guard && !READ_ONLY_POSTS.has(r.key))
            .map((r) => r.key);

        assert.deepEqual(ungated, [],
            'these routes mutate a tenant and any membership can reach them — add canOperate '
            + 'or canAdminister, or list the route as a deliberate read');
    });

    it('reserves the Meta connection for an owner', () => {
        // The one distinction three tiers exist for. Rotating the page access token or the
        // webhook verify token is not the same permission as running campaigns: break either
        // and the tenant goes dark, and holding the page token means being able to post as the
        // business anywhere Meta allows.
        const byKey = new Map(tenantScopedRoutes().map((r) => [r.key, r.guard]));

        for (const key of [
            'POST /settings/token',
            'POST /settings/token/extend',
            'POST /settings/webhook-token',
        ]) {
            assert.equal(byKey.get(key), 'owner', `${key} must require an owner`);
        }
    });

    it('lets an operator run the account without holding its credentials', () => {
        const byKey = new Map(tenantScopedRoutes().map((r) => [r.key, r.guard]));

        for (const key of [
            'POST /campaigns',
            'PUT /campaigns/:id',
            'DELETE /campaigns/:id',
            'POST /posts/scheduled',
            'PUT /posts/scheduled/:id',
            'DELETE /posts/scheduled/:id',
            'POST /posts/scheduled/:id/publish-now',
            'POST /upload',
            'POST /conversations/:id/messages',
            'PUT /conversations/:id/toggle-bot',
            'POST /settings/ai',
            'POST /settings/ai/test',
            'POST /settings/token/recheck',
        ]) {
            assert.equal(byKey.get(key), 'operator', `${key} must require an operator`);
        }
    });

    it('gates no read, so a membership still means you can see the account', () => {
        // Hiding rows by role would need a second parallel set of filters on every read query,
        // and would leave a viewer unable to see the thing they are being asked about.
        // `GET /settings/webhook-token` is the only read touching a secret, and it has always
        // returned a masked preview rather than the value.
        const gatedReads = tenantScopedRoutes()
            .filter((r) => r.method === 'get' && r.guard)
            .map((r) => r.key);

        assert.deepEqual(gatedReads, []);
    });
});

/**
 * POST /api/auth/password — the route that made `users.passwordHint` stop being a lie.
 *
 * Only the branches that decide before any SQL are exercised here; there is no database in
 * this suite. The password rule itself lives in `passwordProblem`
 * (src/services/adminGuards.test.ts) so that this route, user creation and the admin reset
 * cannot drift apart.
 */
describe('POST /auth/password', () => {
    let savedPassword: string | undefined;
    let savedAppSecret: string | undefined;

    beforeEach(() => {
        savedPassword = process.env.DASHBOARD_PASSWORD;
        savedAppSecret = process.env.META_APP_SECRET;
        process.env.DASHBOARD_PASSWORD = 'dashboard-password';
        process.env.META_APP_SECRET = 'meta-app-secret';
    });

    afterEach(() => {
        setEnv('DASHBOARD_PASSWORD', savedPassword);
        setEnv('META_APP_SECRET', savedAppSecret);
    });

    function post(body: unknown, token: string): Promise<{ status: number; body: any }> {
        return new Promise((resolve) => {
            const req = {
                method: 'POST', url: '/auth/password', originalUrl: '/api/auth/password',
                body, query: {}, params: {},
                headers: { authorization: `Bearer ${token}` },
                socket: { remoteAddress: '127.0.0.1' },
            } as unknown as Request;

            const res = {
                statusCode: 200,
                status(code: number) { (this as any).statusCode = code; return this; },
                json(payload: unknown) { resolve({ status: (this as any).statusCode, body: payload }); return this; },
                setHeader() { return this; },
            } as unknown as Response;

            apiRouter(req, res, () => resolve({ status: 0, body: { fellThrough: true } }));
        });
    }

    it('401s a request with no session at all', async () => {
        const reply = await post({}, 'not-a-token');

        assert.equal(reply.status, 401);
    });

    it('explains itself to a shared-password session instead of 404ing', async () => {
        // The only kind of session that exists on this deployment: the `users` table is empty,
        // so every operator today holds a legacy token with no user row behind it. "Not found"
        // would read as a broken endpoint; this has to say what to do instead.
        const reply = await post(
            { currentPassword: 'x', newPassword: 'a-long-enough-password' },
            createLegacySession('t-1')
        );

        assert.equal(reply.status, 400);
        assert.equal(reply.body.code, 'NO_USER_ACCOUNT');
        assert.match(reply.body.error, /shared dashboard password/);
        assert.match(reply.body.error, /DASHBOARD_PASSWORD/);
    });

    it('never answers 401 for a validation failure', async () => {
        // The dashboard's shared client clears the token and bounces to login on ANY 401,
        // before a page's handler runs — so a 401 here logs an operator out for a typo.
        // 401 on an authenticated route must mean "your session died" and nothing else.
        const reply = await post({ newPassword: 'short' }, createLegacySession('t-1'));

        assert.notEqual(reply.status, 401);
        assert.equal(reply.status, 400);
    });
});

/**
 * `GET /api/auth/me` and the module gates (U3, contract §1.7 and §12.1): the two new fields, and that the gates are mounted where they must be.
 * What the owner sees must not change: every module on, `workspace.owner` true, every other field as it was.
 */
describe('GET /api/auth/me: modules and workspace (U3)', () => {
    const COMPANY_TENANT = '33333333-3333-4333-8333-333333333333';
    const ADMIN_USER = '44444444-4444-4444-8444-444444444444';
    const COMPANY_DOC = JSON.stringify({ v: 1, on: ['inbox', 'keyword_replies', 'dm_assistant', 'scheduler', 'results'], preset: 'company', metaConnect: 'self' });
    let settings: Map<string, string>;
    let db: ReturnType<typeof installFakeDb>;
    let restoreSink: (() => void) | undefined;

    beforeEach(() => {
        invalidateModulesCache();
        invalidateTenantCache();
        settings = new Map();
        db = installFakeDb({ platformTenant: TENANT_A });
        db.routes.push([/^SELECT value, is_secret FROM app_settings WHERE key = \$1$/, ([key]) => (settings.has(key) ? { rows: [{ value: settings.get(key), is_secret: false }] } : { rows: [] })]);
        const previous = setLogSink(() => undefined);
        restoreSink = () => setLogSink(previous);
    });

    afterEach(() => {
        db.restore();
        restoreSink?.();
        invalidateModulesCache();
    });

    async function me(session: Record<string, unknown>) {
        const layer = (apiRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } }> }).stack
            .find((l) => l.route?.path === '/auth/me' && l.route.methods.get);
        assert.ok(layer, 'GET /auth/me is mounted');
        const reply: { status: number; body: any } = { status: 200, body: null };
        const res = { status(code: number) { reply.status = code; return this; }, json(payload: unknown) { reply.body = payload; return this; } } as unknown as Response;
        await layer!.route!.stack.at(-1)!.handle({ session, headers: {}, query: {}, params: {}, body: {} } as unknown as Request, res, () => {});
        return reply;
    }

    it('the platform owner\'s workspace: every available module, `workspace.owner` true, and Connect as the operator\'s own', async () => {
        settings.set(`ads.enabled.${TENANT_A}`, 'true');
        settings.set(`explainers.enabled.${TENANT_A}`, 'true');
        const { status, body } = await me({ userId: ADMIN_USER, role: 'user', tenantId: TENANT_A });
        assert.equal(status, 200);
        assert.deepEqual(body.modules, [...MODULE_IDS], 'every module, the opt-in knowledge base included');
        assert.deepEqual(body.workspace, { owner: true, metaConnect: 'operator', timezone: 'UTC' });
        // Nothing else moved.
        assert.deepEqual(Object.keys(body).sort(), ['modules', 'onboarding', 'role', 'tenantId', 'tenantRole', 'tenants', 'userId', 'workspace']);
        assert.equal(body.userId, ADMIN_USER);
        assert.equal(body.tenantId, TENANT_A);
    });

    it('stays all-on for the owner whatever a document written by hand says', async () => {
        settings.set(`tenant.modules.${TENANT_A}`, COMPANY_DOC);
        const { body } = await me({ userId: ADMIN_USER, role: 'user', tenantId: TENANT_A });
        assert.equal(body.modules.length, 12, 'ads and explainers follow their own (off) switches, as they always did; the opt-in knowledge base is his');
        assert.ok(body.modules.includes('knowledge'));
        assert.equal(body.workspace.owner, true);
    });

    it('a company workspace: its five, not the owner, and the Connect choice it was made with', async () => {
        settings.set(`tenant.modules.${COMPANY_TENANT}`, COMPANY_DOC);
        const { body } = await me({ userId: ADMIN_USER, role: 'user', tenantId: COMPANY_TENANT });
        assert.deepEqual(body.modules, ['inbox', 'keyword_replies', 'dm_assistant', 'scheduler', 'results']);
        assert.deepEqual(body.workspace, { owner: false, metaConnect: 'self', timezone: 'UTC' });
    });

    it('a workspace with no document is legacy: everything it had, so nobody loses a screen on deploy', async () => {
        const { body } = await me({ userId: ADMIN_USER, role: 'user', tenantId: COMPANY_TENANT });
        assert.equal(body.modules.length, 11);
        assert.deepEqual(body.workspace, { owner: false, metaConnect: 'operator', timezone: 'UTC' });
    });

    it('carries the workspace\'s time zone for every role (R2-SC-1): the profile\'s identity.timezone, which Studio settings call schedule.timezone', async () => {
        db.routes.unshift([/FROM creator_profiles WHERE creator_id/, () => ({ rows: [{ profile_schema: 1, identity_timezone: 'Asia/Kuwait' }] })]);
        settings.set(`tenant.modules.${COMPANY_TENANT}`, COMPANY_DOC);
        const viewer = await me({ userId: ADMIN_USER, role: 'user', tenantId: COMPANY_TENANT });
        assert.equal(viewer.body.workspace.timezone, 'Asia/Kuwait');
    });

    it('a zone that cannot be read is \'\' and never an error: the dashboard keeps the zone it had', async () => {
        db.routes.unshift([/FROM studio_settings WHERE creator_id/, () => { throw new Error('connection terminated'); }]);
        const { status, body } = await me({ userId: ADMIN_USER, role: 'user', tenantId: COMPANY_TENANT });
        assert.equal(status, 200);
        assert.equal(body.workspace.timezone, '');
    });

    it('both are null with no tenant, and null (not an error) when the modules cannot be read: the dashboard then hides nothing', async () => {
        // Only the modules read fails: who the session is still answers.
        db.routes.unshift([/^SELECT value, is_secret FROM app_settings WHERE key = \$1$/, ([key]) => { if (String(key).startsWith('tenant.modules.')) throw new Error('connection terminated'); return { rows: [] }; }]);
        const broken = await me({ userId: ADMIN_USER, role: 'user', tenantId: COMPANY_TENANT });
        assert.equal(broken.status, 200, 'identity still answers');
        assert.equal(broken.body.modules, null);
        assert.equal(broken.body.workspace, null);

        const none = await me({ userId: ADMIN_USER, role: 'platform_admin', tenantId: null });
        assert.equal(none.body.modules, null);
        assert.equal(none.body.workspace, null);
    });
});

describe('the module gates on the API router (U3)', () => {
    interface Layer { route?: unknown; handle: any }
    const stack = (apiRouter as unknown as { stack: Layer[] }).stack;
    const resolveAt = stack.findIndex((layer) => !layer.route && layer.handle === resolveTenant);

    it('mounts one gate per MODULE_API_PREFIXES row as a non-route layer directly below resolveTenant, each carrying its module id', () => {
        const mounted = stack.slice(resolveAt + 1, resolveAt + 1 + MODULE_API_PREFIXES.length);
        assert.deepEqual(mounted.map((l) => !l.route), MODULE_API_PREFIXES.map(() => true));
        assert.deepEqual(mounted.map((l) => l.handle.moduleId), MODULE_API_PREFIXES.map((r) => r.module));
        assert.equal(stack[resolveAt + 1 + MODULE_API_PREFIXES.length]!.handle, refuseOffPlatforms);
    });

    it('calls next() for a workspace that has every module (the owner\'s), and adds no route for the "every mutating route has a guard" rule to trip on', async () => {
        invalidateModulesCache();
        invalidateTenantCache();
        const db = installFakeDb({ platformTenant: TENANT_A });
        try {
            for (const layer of stack.slice(resolveAt + 1, resolveAt + 1 + MODULE_API_PREFIXES.length)) {
                let advanced = false;
                const req = { method: 'GET', path: '/anything', url: '/anything', body: {}, session: { tenantId: TENANT_A } } as unknown as Request;
                await layer.handle(req, { status() { return this; }, json() { return this; } }, () => { advanced = true; });
                assert.equal(advanced, true, layer.handle.moduleId);
            }
        } finally {
            db.restore();
            invalidateTenantCache();
            invalidateModulesCache();
        }
    });
});
