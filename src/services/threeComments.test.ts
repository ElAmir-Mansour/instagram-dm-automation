/**
 * Three comments under a post (v63): call to action, links, sources, in that order, each its own Meta comment with every v61 safety rule. Meta is a stubbed
 * `metaHttp` that throws on anything not arranged; the table, the settings row and the queue are the in-memory ones of `firstCommentTestSupport.ts`.
 * The queue is drained by hand: each job runs the way the drain would run it, and whatever it queues next is run after it.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { metaHttp } from './http.js';
import { API_VERSION } from './instagram.js';
import { setLogSink } from '../utils/log.js';
import { queueFirstComments, retryFirstComment, runFirstCommentJob, firstCommentDedupeKey } from './firstComment.js';
import { installFakeWorld, type FakePost, type FakeWorld } from './firstCommentTestSupport.js';

const BASE = `https://graph.facebook.com/${API_VERSION}`;
const TENANT = '11111111-1111-4111-8111-111111111111';
const POST = '33333333-3333-4333-8333-333333333333';
const originalPost = metaHttp.post;

const SETTING = JSON.stringify({ v: 1, enabled: true, cta_keyword: 'Comment {keyword} here', cta_plain: 'Save this post', links: 'Follow: @example' });

let world: FakeWorld;
let restore: () => void;
let restoreSink: () => void;
let calls: Array<{ url: string; message: string }>;
let onPost: (url: string, message: string) => Promise<any>;

const livePost = (over: Partial<FakePost> = {}): FakePost => ({
    id: POST, creator_id: TENANT, platform: 'both', status: 'PUBLISHED', first_comment: 'Sources\n1. A paper',
    first_comment_status: null, published_post_id: 'FB:fb-1 | IG:ig-1', ...over,
});
const arrange = (post: FakePost, settingValue: string | null = SETTING) => {
    ({ world, restore } = installFakeWorld(post));
    world.settingValue = settingValue;
};
const queue = (over: Partial<Parameters<typeof queueFirstComments>[0]> = {}) =>
    queueFirstComments({ id: POST, creator_id: TENANT, platform: 'both', first_comment: world.post!.first_comment, comment_cta: world.post!.comment_cta ?? null,
        comment_keyword: world.post!.comment_keyword ?? null, comment_skip: world.post!.comment_skip ?? null, ...over }, { fbId: 'fb-1', igId: 'ig-1' });

/** Run every queued job, and whatever each one queues, in the order the queue holds them. */
async function drain(): Promise<void> {
    let ran = 0;
    for (let guard = 0; guard < 50 && ran < world.enqueued.length; guard++) await runFirstCommentJob(world.enqueued[ran++]!.payload as any);
}
const bodiesOn = (platform: 'ig' | 'fb') => calls.filter((c) => c.url === `${BASE}/${platform}-1/comments`).map((c) => c.message);
const status = (key: string) => (world.post!.first_comment_status as any)?.[key]?.status;

beforeEach(() => {
    const previous = setLogSink(() => {});
    restoreSink = () => setLogSink(previous);
    calls = [];
    onPost = async () => ({ data: { id: `c-${calls.length}` } });
    (metaHttp as any).post = (url: string, body: any) => { calls.push({ url, message: body.message }); return onPost(url, body.message); };
});
afterEach(() => {
    (metaHttp as any).post = originalPost;
    restore?.();
    restoreSink?.();
});

describe('the order of the three', () => {
    it('queues ONE job per platform (the call to action) and each job queues the next: call to action, then links, then sources, on both platforms', async () => {
        arrange(livePost({ comment_cta: 'Own call to action' }));
        await queue();
        assert.deepEqual(world.enqueued.map((j) => [(j.payload as any).kind, (j.payload as any).platform]), [['cta', 'instagram'], ['cta', 'facebook']], 'only the first of each platform is queued up front');
        for (const p of ['instagram', 'facebook']) for (const k of ['cta_', 'links_', '']) assert.equal(status(`${k}${p}`), 'pending', `${k}${p}`);
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Own call to action', 'Follow: @example', 'Sources\n1. A paper']);
        assert.deepEqual(bodiesOn('fb'), ['Own call to action', 'Follow: @example', 'Sources\n1. A paper']);
        assert.deepEqual(world.enqueued.map((j) => (j.payload as any).kind), ['cta', 'cta', 'links', 'links', 'sources', 'sources']);
        for (const key of ['cta_instagram', 'links_instagram', 'instagram', 'cta_facebook', 'links_facebook', 'facebook']) assert.equal(status(key), 'posted', key);
        assert.equal(world.post!.status, 'PUBLISHED');
    });

    it('each comment has its own dedupe key; the sources keep the v61 key', async () => {
        arrange(livePost());
        await queue();
        await drain();
        assert.deepEqual(world.enqueued.filter((j) => (j.payload as any).platform === 'instagram').map((j) => j.dedupeKey), [
            `fc:${POST}:instagram:cta`, `fc:${POST}:instagram:links`, `fc:${POST}:instagram`,
        ]);
        assert.equal(firstCommentDedupeKey(POST, 'instagram', 2, 'links'), `fc:${POST}:instagram:links:2`);
        assert.equal(firstCommentDedupeKey(POST, 'facebook', 0), `fc:${POST}:facebook`);
    });

    it('an empty one is skipped: no sources means two comments, and no workspace texts means only the sources', async () => {
        arrange(livePost({ first_comment: null }));
        await queue();
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Save this post', 'Follow: @example']);
        restore();
        arrange(livePost(), JSON.stringify({ v: 1, enabled: true, cta_keyword: '', cta_plain: '', links: '' }));
        calls = [];
        await queue();
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Sources\n1. A paper']);
    });
});

describe('where the call to action comes from', () => {
    it('a post with a keyword (a reel) uses the template with {keyword}; without one, the plain template; its own text beats both', async () => {
        arrange(livePost({ first_comment: null, comment_keyword: 'PLAN' }));
        await queue();
        await drain();
        assert.equal(bodiesOn('ig')[0], 'Comment PLAN here');
        restore();
        arrange(livePost({ first_comment: null, comment_keyword: 'PLAN', comment_cta: 'Mine' }));
        calls = [];
        await queue();
        await drain();
        assert.equal(bodiesOn('ig')[0], 'Mine');
    });
});

describe('never twice, per comment', () => {
    it('a call to action found at `sending` (the run died after the call) is NOT posted again, says so, and the links and sources still go out', async () => {
        arrange(livePost({ first_comment_status: { cta_instagram: { status: 'sending', at: 'x', attempt: 0 }, links_instagram: { status: 'pending', at: 'x', attempt: 0 }, instagram: { status: 'pending', at: 'x', attempt: 0 } } }));
        await runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', kind: 'cta', attempt: 0 });
        assert.equal(status('cta_instagram'), 'failed');
        assert.match((world.post!.first_comment_status as any).cta_instagram.error, /may already be under the post/);
        assert.deepEqual(world.enqueued.map((j) => (j.payload as any).kind), ['links'], 'the chain goes on');
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Follow: @example', 'Sources\n1. A paper'], 'nothing was posted for the call to action');
    });

    it('a timeout that may have landed is not retried (one call), is recorded as failed, and the next comment still goes out', async () => {
        arrange(livePost());
        onPost = async (_url, message) => {
            if (message === 'Save this post') throw Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' });
            return { data: { id: 'ok' } };
        };
        await queue({ platform: 'instagram' });
        await drain();
        assert.equal(bodiesOn('ig').filter((m) => m === 'Save this post').length, 1, 'one attempt, no retry');
        assert.equal(status('cta_instagram'), 'failed');
        assert.equal(status('links_instagram'), 'posted');
        assert.equal(status('instagram'), 'posted');
        assert.equal(world.post!.status, 'PUBLISHED', 'a failed comment never fails the post');
    });

    it('a job that runs twice posts once: the second finds the entry no longer pending and queues nothing', async () => {
        arrange(livePost());
        await queue({ platform: 'instagram' });
        const first = world.enqueued[0]!.payload as any;
        await runFirstCommentJob(first);
        const queuedAfterFirst = world.enqueued.length;
        await runFirstCommentJob(first);
        assert.equal(bodiesOn('ig').length, 1);
        assert.equal(world.enqueued.length, queuedAfterFirst);
    });
});

describe('a failed comment has its own Retry and does not stop the others', () => {
    it('a failed call to action: links and sources are posted; Retry(kind=cta) queues only it, with a new key', async () => {
        arrange(livePost());
        onPost = async (_url, message) => {
            if (message === 'Save this post') throw Object.assign(new Error('x'), { response: { status: 400, data: { error: { code: 10, message: 'Permission denied' } } } });
            return { data: { id: 'ok' } };
        };
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual([status('cta_instagram'), status('links_instagram'), status('instagram')], ['failed', 'posted', 'posted']);
        const before = world.enqueued.length;
        const out = await retryFirstComment(TENANT, POST, undefined, 'cta');
        assert.deepEqual(out, { ok: true, queued: ['instagram'], kinds: ['cta'] });
        assert.equal(world.enqueued.length, before + 1);
        assert.equal(world.enqueued.at(-1)!.dedupeKey, `fc:${POST}:instagram:cta:1`);
        onPost = async () => ({ data: { id: 'now-ok' } });
        await runFirstCommentJob(world.enqueued.at(-1)!.payload as any);
        assert.equal(status('cta_instagram'), 'posted');
        assert.equal(bodiesOn('ig').filter((m) => m === 'Follow: @example').length, 1, 'the links are not posted again');
        assert.equal(world.enqueued.length, before + 1, 'and nothing after it is queued: the others are posted');
    });

    it('Retry with no kind re-queues every failed one in order: the first is queued, and it queues the rest', async () => {
        const failed = (attempt = 0) => ({ status: 'failed' as const, error: 'e', at: 'x', attempt });
        arrange(livePost({ first_comment_status: { cta_instagram: failed(), links_instagram: failed(), instagram: { status: 'posted', id: 'c', at: 'x', attempt: 0 } } }));
        const out = await retryFirstComment(TENANT, POST);
        assert.deepEqual(out, { ok: true, queued: ['instagram'], kinds: ['cta', 'links'] });
        assert.deepEqual(world.enqueued.map((j) => (j.payload as any).kind), ['cta'], 'only the first is queued');
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Save this post', 'Follow: @example']);
    });
});

describe('a row that carries only the v61 first_comment (a scheduled explainer)', () => {
    it('posts it as the sources, under the old state key, after the call to action and the links', async () => {
        arrange(livePost({ first_comment: '1. Source A\n2. Source B' }));
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Save this post', 'Follow: @example', '1. Source A\n2. Source B']);
        assert.equal(status('instagram'), 'posted', 'the plain platform key is the sources, as in v61');
    });

    it('a job queued before v63 (no kind in its payload) is the sources', async () => {
        arrange(livePost({ first_comment_status: { instagram: { status: 'pending', at: 'x', attempt: 0 } } }));
        await runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', attempt: 0 });
        assert.deepEqual(bodiesOn('ig'), ['Sources\n1. A paper']);
        assert.equal(status('instagram'), 'posted');
    });
});

describe('the workspace settings, read when the post goes out', () => {
    it('a post scheduled BEFORE (no call to action or links of its own, no skip) gets the workspace\'s when it is published', async () => {
        arrange(livePost({ first_comment: null }));
        await queue();
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Save this post', 'Follow: @example']);
        assert.deepEqual(bodiesOn('fb'), ['Save this post', 'Follow: @example']);
    });

    it('NOTHING SAVED means no automatic comment: a workspace whose owner has not opened the card posts only what a post carries itself', async () => {
        arrange(livePost({ first_comment: null }), null);
        await queue();
        assert.deepEqual(world.enqueued, [], 'no call to action, no links');
        restore();
        arrange(livePost({ comment_cta: 'Mine' }), null);
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Mine', 'Sources\n1. A paper'], 'a post\'s own call to action and sources still go');
        assert.ok(!world.sql.some((s) => /studio_settings|creator_profiles/.test(s)), 'the publish path does not read the Studio settings for a prefill');
    });

    it('the workspace switch OFF posts nothing automatic, but the post\'s own sources and own call to action still go', async () => {
        const off = JSON.stringify({ v: 1, enabled: false, cta_keyword: 'K {keyword}', cta_plain: 'P', links: 'L' });
        arrange(livePost({ first_comment: null }), off);
        await queue();
        assert.deepEqual(world.enqueued, [], 'nothing queued at all');
        restore();
        arrange(livePost({ comment_cta: 'Mine' }), off);
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Mine', 'Sources\n1. A paper']);
    });

    it('a post that turns the links (or the call to action) off skips just that one', async () => {
        arrange(livePost({ comment_skip: ['links'] }));
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Save this post', 'Sources\n1. A paper']);
        restore();
        arrange(livePost({ comment_skip: ['cta'] }));
        calls = [];
        await queue({ platform: 'instagram' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Follow: @example', 'Sources\n1. A paper']);
    });

    it('switching the workspace off after the post went out stops the automatic comments not yet sent (dropped quietly, the next still goes)', async () => {
        arrange(livePost());
        await queue({ platform: 'instagram' });
        world.settingValue = JSON.stringify({ v: 1, enabled: false, cta_keyword: '', cta_plain: '', links: '' });
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Sources\n1. A paper']);
        assert.equal(status('cta_instagram'), undefined);
        assert.equal(status('links_instagram'), undefined);
    });

    it('an unreadable setting never blocks the post\'s own sources and never posts what might be switched off', async () => {
        arrange(livePost());
        const original = world.settingValue;
        world.settingValue = original;
        const pool = (await import('../config/db.js')).pool as any;
        const query = pool.query;
        pool.query = async (sql: string, params: any[]) => {
            if (/app_settings/.test(sql)) throw new Error('database hiccup');
            return query(sql, params);
        };
        try {
            await queue({ platform: 'instagram' });
            await drain();
        } finally {
            pool.query = query;
        }
        assert.deepEqual(bodiesOn('ig'), ['Sources\n1. A paper']);
    });
});

describe('a chain that died between two comments is picked up again', () => {
    it('a re-run of a comment that already ended (the earlier run died before queueing the next) queues the next one that is still pending', async () => {
        arrange(livePost({ first_comment_status: { cta_instagram: { status: 'posted', id: 'c', at: 'x', attempt: 0 }, links_instagram: { status: 'pending', at: 'x', attempt: 0 }, instagram: { status: 'pending', at: 'x', attempt: 0 } } }));
        await runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', kind: 'cta', attempt: 0 });
        assert.deepEqual(calls, [], 'the call to action is not posted again');
        assert.deepEqual(world.enqueued.map((j) => (j.payload as any).kind), ['links']);
        await drain();
        assert.deepEqual(bodiesOn('ig'), ['Follow: @example', 'Sources\n1. A paper']);
    });

    it('a database error while queueing the next comment is thrown, so the job is retried (and finds its own comment ended)', async () => {
        arrange(livePost({ first_comment_status: { cta_instagram: { status: 'pending', at: 'x', attempt: 0 }, links_instagram: { status: 'pending', at: 'x', attempt: 0 } } }));
        const pool = (await import('../config/db.js')).pool as any;
        const query = pool.query;
        let failNextSelect = true;
        pool.query = async (sql: string, params: any[]) => {
            // the SELECT that `queueNext` sends after the comment was posted
            if (failNextSelect && /^\s*SELECT status, first_comment_status FROM scheduled_posts/.test(sql) && status('cta_instagram') === 'posted') { failNextSelect = false; throw new Error('database hiccup'); }
            return query(sql, params);
        };
        try {
            await assert.rejects(() => runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', kind: 'cta', attempt: 0 }), /database hiccup/);
            assert.equal(bodiesOn('ig').length, 1);
            await runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', kind: 'cta', attempt: 0 });
        } finally { pool.query = query; }
        assert.equal(bodiesOn('ig').length, 1, 'the call to action was posted once');
        assert.deepEqual(world.enqueued.map((j) => (j.payload as any).kind), ['links'], 'and the retry queued the links');
    });
});

describe('no comment is ever made for a post that is not live', () => {
    it('a held reel (PENDING) calls nothing and queues nothing further', async () => {
        arrange(livePost({ status: 'PENDING', first_comment_status: { cta_instagram: { status: 'pending', at: 'x', attempt: 0 } } }));
        await runFirstCommentJob({ postId: POST, creatorId: TENANT, platform: 'instagram', kind: 'cta', attempt: 0 });
        assert.deepEqual(calls, []);
        assert.deepEqual(world.enqueued, []);
    });
});
