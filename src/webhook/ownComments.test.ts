/**
 * The app's own comments never fire a keyword reply (v63). The call to action under a post may contain a live keyword on purpose ("Comment PLAN"), and Meta
 * sends it back to us as a comment webhook. Nothing may be written (no interaction row) and nothing sent (no private reply, no public reply) for it, on
 * Instagram or on Facebook: by the sender check when `from.id` is the account itself, and by the comment's own id when it is not (an Instagram-Login `from.id`
 * can be an app-scoped id that is not the stored account id). A stranger typing the same words is still answered.
 *
 * Nothing here touches Postgres or Meta: `pool.query` answers on the SQL it is handed and any call a test did not arrange throws.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { pool } from '../config/db.js';
import { metaHttp } from '../services/http.js';
import { invalidateTenantCache } from '../services/tenant.js';
import { setLogSink } from '../utils/log.js';
import { handleCommentChange } from './comments.js';
import { FINAL_ATTEMPT } from './options.js';

const CREATOR = { id: 'creator-1', instagram_page_id: 'ig-page-1', facebook_page_id: 'fb-page-1', page_access_token: 'EAAGplaintext' };
const CAMPAIGN = {
    id: 'camp-1', trigger_keyword: 'plan', dm_template: 'Here is the plan', public_reply_template: 'Check your DMs', post_id: null,
    is_active: true, created_at: new Date(), match_mode: 'substring',
};
const CALL_TO_ACTION = 'Comment PLAN here and the link reaches you in a private message.';

const originals = { query: pool.query, post: metaHttp.post, get: metaHttp.get };
afterEach(() => {
    (pool as any).query = originals.query;
    (metaHttp as any).post = originals.post;
    (metaHttp as any).get = originals.get;
});

async function run(platform: 'instagram' | 'facebook', opts: { fromId: string; commentId: string; ownedByApp?: boolean }) {
    const statements: string[] = [];
    const sends: string[] = [];
    const previousSink = setLogSink(() => {});
    invalidateTenantCache();
    (pool as any).query = async (sql: string, params: any[] = []) => {
        const flat = sql.replace(/\s+/g, ' ');
        statements.push(flat);
        if (/FROM creators\s+WHERE is_active/.test(sql)) return { rows: [CREATOR], rowCount: 1 };
        if (/FROM campaigns/.test(sql)) return { rows: [CAMPAIGN], rowCount: 1 };
        if (/jsonb_path_exists\(first_comment_status/.test(sql)) {
            const own = opts.ownedByApp === true && params[1] === opts.commentId;
            return { rows: own ? [{ one: 1 }] : [], rowCount: own ? 1 : 0 };
        }
        if (/INSERT INTO interactions/.test(sql)) return { rows: [{ id: 'interaction-1' }], rowCount: 1 };
        if (/FROM dm_send_log/.test(sql)) return { rows: [], rowCount: 0 };
        if (/INSERT INTO dm_send_log|INSERT INTO rate_limit_counters|INSERT INTO app_rate_limit_counters|UPDATE interactions/.test(sql)) return { rows: [{ count: 1 }], rowCount: 1 };
        throw new Error(`no result arranged for SQL:\n${sql}`);
    };
    (metaHttp as any).post = async (url: string) => { sends.push(url); return { data: { id: 'x', recipient_id: 'r1', message_id: 'm1' } }; };
    (metaHttp as any).get = async (url: string) => { throw new Error(`no GET was arranged for ${url}`); };
    const change = platform === 'instagram'
        ? { field: 'comments', value: { id: opts.commentId, text: CALL_TO_ACTION, media: { id: 'media-1' }, from: { id: opts.fromId, username: 'account' } } }
        : { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: opts.commentId, post_id: 'post-1', message: CALL_TO_ACTION, from: { id: opts.fromId, name: 'Page' } } };
    try {
        await handleCommentChange(change, platform === 'instagram' ? 'ig-page-1' : 'fb-page-1', FINAL_ATTEMPT);
    } finally {
        setLogSink(previousSink);
    }
    return { statements, sends, wrote: statements.filter((s) => /^(INSERT|UPDATE|DELETE)/.test(s)) };
}

describe('the app\'s own call to action, with a live keyword in it, coming back as a webhook', () => {
    for (const platform of ['instagram', 'facebook'] as const) {
        it(`${platform}: from the account itself writes nothing and sends nothing`, async () => {
            const out = await run(platform, { fromId: platform === 'instagram' ? 'ig-page-1' : 'fb-page-1', commentId: `${platform}-own-1` });
            assert.deepEqual(out.wrote, [], 'no interaction row, no counter');
            assert.deepEqual(out.sends, [], 'no private reply, no public reply');
        });

        it(`${platform}: a sender id that is NOT the stored account id is still recognised by the comment's own id, and answered with nothing`, async () => {
            const out = await run(platform, { fromId: '17841499999999999', commentId: `${platform}-own-2`, ownedByApp: true });
            assert.deepEqual(out.wrote, []);
            assert.deepEqual(out.sends, []);
            assert.ok(out.statements.some((s) => /jsonb_path_exists/.test(s)), 'the lookup by comment id ran');
        });

        it(`${platform}: the same words from a stranger are still answered (the guard is not a blanket)`, async () => {
            const out = await run(platform, { fromId: '4000000000001', commentId: `${platform}-stranger-1` });
            assert.ok(out.wrote.some((s) => /INSERT INTO interactions/.test(s)), 'an interaction row was claimed');
            assert.ok(out.sends.length > 0, 'a reply went out');
        });
    }
});
