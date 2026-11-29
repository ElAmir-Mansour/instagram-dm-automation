/**
 * The comments under a post on Posts (v61 first comment, v63 three comments): the three parts in the composer (call to action, links on or off, sources) with their
 * counters, what the card says about each comment on each platform (waiting, posted, failed with its reason and its own Retry), the submit chain, and the Retry action. The REAL `posts.js` and both catalogues in a
 * `node:vm` context through `_harness.ts`, with the API stubbed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { loadDashboard, type Json } from './_harness.js';

const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));
const text = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(/[⁦-⁩]/g, '').replace(/\s+/g, ' ').trim();
const post = (over: Json = {}): Json => ({
    id: 'p1', platform: 'both', post_type: 'video', status: 'PUBLISHED', caption: 'hello', media_url: null, cover_url: null,
    scheduled_time: new Date().toISOString(), error_log: null, archived_at: null, published_post_id: 'FB:1 | IG:2', first_comment: 'Sources', first_comment_status: null, ...over,
});

function load(lang: 'ar' | 'en' = 'en') {
    const retries: Array<{ id: string; platform: string; kind?: string }> = [];
    let failure: Error | null = null;
    const api: Json = {
        token: 'tok',
        retryFirstComment: (id: string, platform: string, kind?: string) => { retries.push({ id, platform, kind }); return failure ? Promise.reject(failure) : Promise.resolve({ queued: [platform] }); },
    };
    const h = loadDashboard({ lang, files: ['dashboard/js/pages/posts.js'], globals: { API: api, Admin: { emptyState: () => '', confirm: () => {} }, App: { canOperate: () => true } } });
    const P = h.run('PostsPage');
    const toasts: Array<{ message: string; arg: Json }> = [];
    h.UI.toast = (message: string, arg: Json) => { toasts.push({ message, arg }); return null; };
    h.UI.setZone('Asia/Kuwait');
    return { h, P, retries, toasts, fail: (e: Error | null) => { failure = e; } };
}
const card = (r: ReturnType<typeof load>, p: Json): string => String(r.P.renderScheduledCard(p));
const entry = (status: string, extra: Json = {}): Json => ({ status, at: '2026-11-27T10:00:00Z', attempt: 0, ...extra });

describe('the composer field', () => {
    it('is a textarea named first_comment with a counter against 2,200, empty for a new post and filled for an edit', () => {
        const r = load();
        const empty = String(r.P.firstCommentField(null));
        assert.match(empty, /<textarea[^>]*id="post-first-comment"[^>]*name="first_comment"/);
        assert.match(empty, /data-input="posts:firstCommentInput"/);
        assert.ok(text(empty).includes('0/2,200'), text(empty));
        assert.ok(text(empty).includes('Sources'));
        const filled = String(r.P.firstCommentField(post({ first_comment: 'Sources\n1. A' })));
        assert.ok(filled.includes('Sources\n1. A'));
        assert.doesNotMatch(filled, /\bdisabled\b/);
    });

    it('is read-only once a platform\'s comment is posted or in flight, and says why; a failed one can still be edited', () => {
        const r = load();
        for (const status of ['posted', 'sending']) {
            const markup = String(r.P.firstCommentField(post({ first_comment_status: { instagram: entry(status) } })));
            assert.match(markup, /<textarea[^>]*\bdisabled\b/, status);
            assert.ok(text(markup).includes('can no longer be edited'), status);
        }
        const failed = String(r.P.firstCommentField(post({ first_comment_status: { instagram: entry('failed', { error: 'x' }) } })));
        assert.doesNotMatch(failed, /<textarea[^>]*\bdisabled\b/);
    });

    it('is in the create and edit modals, and shown only for Instagram and Facebook', () => {
        const src = readFileSync('dashboard/js/pages/posts.js', 'utf8');
        assert.equal((src.match(/\$\{this\.firstCommentField\(/g) ?? []).length, 2, 'create and edit');
        const r = load();
        const group = r.h.el('first-comment-group');
        for (const [platform, hidden] of [['instagram', false], ['facebook', false], ['both', false], ['tiktok', true], ['youtube', true]] as const) {
            r.P.applyFirstCommentVisibility(platform);
            assert.equal(group.classList.contains('hidden'), hidden, platform);
        }
    });

    it('checks the length in the submit chain, naming the field', () => {
        const r = load();
        assert.equal(r.P.checkFirstComment({}), null);
        assert.equal(r.P.checkFirstComment({ first_comment: null }), null);
        assert.equal(r.P.checkFirstComment({ first_comment: 'x'.repeat(2200) }), null);
        const over = r.P.checkFirstComment({ first_comment: 'x'.repeat(2201) });
        assert.equal(over.field, 'post-first-comment');
        assert.match(over.message, /at most 2,200 characters, and yours has 2,201/);
    });
});

describe('the card', () => {
    it('says nothing for a post with no comment', () => {
        const r = load();
        assert.doesNotMatch(card(r, post({ first_comment: null })), /posted on|waiting to post|failed on/);
    });

    it('a waiting post says the comment goes out once it is live', () => {
        const r = load();
        assert.ok(text(card(r, post({ status: 'PENDING', published_post_id: null }))).includes('post under the post as soon as it is live'));
    });

    it('shows each platform: waiting, posted, and failed with its reason and a Retry that names the post and platform', () => {
        const r = load();
        const markup = card(r, post({ first_comment_status: { instagram: entry('failed', { error: 'Permission denied' }), facebook: entry('posted', { id: 'c1' }) } }));
        const said = text(markup);
        // The reason is the failure translator's sentence (U3 wired posts.js to it); what Meta said is behind Details.
        assert.ok(said.includes('Sources failed on Instagram: Something went wrong'), said);
        assert.match(markup, /<details class="error-details">[\s\S]*Permission denied/);
        assert.ok(said.includes('The post itself is live'), said);
        assert.ok(said.includes('Sources posted on Facebook.'), said);
        assert.match(markup, /data-action="posts:retryFirstComment"[^>]*data-id="p1"[^>]*data-platform="instagram"|data-platform="instagram"[^>]*data-action="posts:retryFirstComment"/);
        assert.equal((markup.match(/posts:retryFirstComment/g) ?? []).length, 1, 'a posted comment has no Retry');
        const waiting = text(card(r, post({ first_comment_status: { instagram: entry('pending') } })));
        assert.ok(waiting.includes('waiting to post on Instagram'), waiting);
        const sending = text(card(r, post({ first_comment_status: { instagram: entry('sending') } })));
        assert.ok(sending.includes('posting on Instagram'), sending);
    });

    it('shows the three comments in their order, each with its own state and its own Retry naming the kind', () => {
        const r = load();
        const markup = card(r, post({ first_comment_status: {
            cta_instagram: entry('failed', { error: 'x' }), links_instagram: entry('posted'), instagram: entry('pending'), cta_facebook: entry('posted'), links_facebook: entry('sending'),
        } }));
        const said = text(markup);
        const at = (s: string): number => said.indexOf(s);
        assert.ok(at('Call to action failed on Instagram') >= 0 && at('Links posted on Instagram') >= 0 && at('Sources: waiting to post on Instagram') >= 0, said);
        assert.ok(at('Call to action failed on Instagram') < at('Links posted on Instagram') && at('Links posted on Instagram') < at('Sources: waiting to post on Instagram'), 'call to action, links, sources');
        assert.ok(at('Call to action posted on Facebook') >= 0 && at('Links: posting on Facebook') >= 0, said);
        assert.equal((markup.match(/posts:retryFirstComment/g) ?? []).length, 1, 'only the failed one has a Retry');
        assert.match(markup, /data-kind="cta"/);
        assert.match(markup, /data-platform="instagram"/);
    });

    it('says the comments are waiting for a pending post that has its own call to action or sources, and nothing for one with neither', () => {
        const r = load();
        assert.ok(text(card(r, post({ status: 'PENDING', published_post_id: null, first_comment: null, comment_cta: 'Mine' }))).includes('post under the post as soon as it is live'));
        assert.doesNotMatch(card(r, post({ status: 'PENDING', published_post_id: null, first_comment: null })), /as soon as it is live/);
    });

    it('escapes what Meta said', () => {
        const r = load();
        const markup = card(r, post({ first_comment_status: { instagram: entry('failed', { error: '<img src=x onerror=alert(1)>' }) } }));
        assert.doesNotMatch(markup, /<img src=x/);
    });

    it('is in Arabic too', () => {
        const r = load('ar');
        const said = text(card(r, post({ first_comment_status: { facebook: entry('failed', { error: 'x' }) } })));
        assert.ok(said.includes('تعذّر نشر المصادر على فيسبوك'), said);
        assert.ok(said.includes('أعد المحاولة'), said);
    });
});

describe('Retry', () => {
    it('asks the server once for that platform and shows it as waiting', async () => {
        const r = load();
        r.P.posts = [post({ first_comment_status: { instagram: entry('failed', { error: 'x', attempt: 1 }) } })];
        r.P.activeTab = 'other';
        await r.P.retryFirstComment('p1', 'instagram');
        assert.deepEqual(r.retries, [{ id: 'p1', platform: 'instagram', kind: 'sources' }]);
        assert.deepEqual([r.P.posts[0].first_comment_status.instagram.status, r.P.posts[0].first_comment_status.instagram.attempt], ['pending', 2]);
        assert.ok(r.toasts[0]!.message.includes('Queued'));
    });

    it('names the kind, and marks only that comment as waiting', async () => {
        const r = load();
        r.P.posts = [post({ first_comment_status: { links_facebook: entry('failed', { error: 'x', attempt: 0 }), instagram: entry('posted') } })];
        r.P.activeTab = 'other';
        await r.P.retryFirstComment('p1', 'facebook', 'links');
        assert.deepEqual(r.retries, [{ id: 'p1', platform: 'facebook', kind: 'links' }]);
        assert.deepEqual([r.P.posts[0].first_comment_status.links_facebook.status, r.P.posts[0].first_comment_status.links_facebook.attempt, r.P.posts[0].first_comment_status.instagram.status], ['pending', 1, 'posted']);
    });

    it('says why when the server refuses, and leaves the card as it was', async () => {
        const r = load();
        r.P.posts = [post({ first_comment_status: { instagram: entry('failed', { error: 'x' }) } })];
        r.P.activeTab = 'other';
        r.fail(Object.assign(new Error('nope'), { code: 'FIRST_COMMENT_NOT_FAILED', body: { code: 'FIRST_COMMENT_NOT_FAILED' } }));
        await r.P.retryFirstComment('p1', 'instagram');
        assert.equal(r.P.posts[0].first_comment_status.instagram.status, 'failed');
        assert.ok(r.toasts[0]!.message.includes('Could not retry'));
    });
});

describe('the three parts in the composer', () => {
    /** A form with the controls the field draws, as `formPayload` reads them. */
    function formOf(r: ReturnType<typeof load>, post: Json | null, change: (els: Json) => void = () => {}) {
        r.P.firstCommentField(post);
        const els: Json = {
            comment_cta: { value: String((post && post.comment_cta) || ''), disabled: false, dataset: { orig: String((post && post.comment_cta) || '') } },
            skip_cta: { checked: !!(post && (post.comment_skip || []).includes('cta')), disabled: false, dataset: { orig: post && (post.comment_skip || []).includes('cta') ? '1' : '0' } },
            links_on: { checked: !(post && (post.comment_skip || []).includes('links')), disabled: false, dataset: { orig: post && (post.comment_skip || []).includes('links') ? '0' : '1' } },
        };
        change(els);
        return { elements: els };
    }

    it('draws the call to action with a counter, the links box checked, and the sources, in that order', () => {
        const r = load();
        const markup = String(r.P.firstCommentField(null));
        const said = text(markup);
        assert.ok(said.indexOf('Call to action') < said.indexOf('Post my links under this post') && said.indexOf('Post my links under this post') < said.indexOf('Sources'), said);
        assert.match(markup, /<textarea[^>]*id="post-comment-cta"[^>]*name="comment_cta"/);
        assert.match(markup, /<input[^>]*id="post-links-on"[^>]*\bchecked\b/);
        assert.doesNotMatch(markup, /<input[^>]*id="post-skip-cta"[^>]*\bchecked\b/);
        assert.ok(said.includes('0/2,200'), said);
    });

    it('each part locks on its own once its comment is posted', () => {
        const r = load();
        const cta = String(r.P.firstCommentField(post({ first_comment_status: { cta_instagram: entry('posted') } })));
        assert.match(cta, /<textarea[^>]*id="post-comment-cta"[^>]*\bdisabled\b/);
        assert.match(cta, /<input[^>]*id="post-skip-cta"[^>]*\bdisabled\b/);
        assert.doesNotMatch(cta, /<textarea[^>]*id="post-first-comment"[^>]*\bdisabled\b/, 'the sources are not posted');
        assert.doesNotMatch(cta, /<input[^>]*id="post-links-on"[^>]*\bdisabled\b/);
        const links = String(r.P.firstCommentField(post({ first_comment_status: { links_facebook: entry('sending') } })));
        assert.match(links, /<input[^>]*id="post-links-on"[^>]*\bdisabled\b/);
        assert.doesNotMatch(links, /<textarea[^>]*id="post-comment-cta"[^>]*\bdisabled\b/);
    });

    it('an edit opens with the post\'s own call to action and what it turned off', () => {
        const r = load();
        const markup = String(r.P.firstCommentField(post({ comment_cta: 'Save this', comment_skip: ['cta', 'links'] })));
        assert.ok(markup.includes('Save this'));
        assert.match(markup, /<input[^>]*id="post-skip-cta"[^>]*\bchecked\b/);
        assert.doesNotMatch(markup, /<input[^>]*id="post-links-on"[^>]*\bchecked\b/);
    });

    it('a form nobody touched sends neither the call to action nor the turned-off list (today\'s fields only)', () => {
        const r = load();
        assert.deepEqual(json(r.P.commentFields(formOf(r, null))), {});
        assert.deepEqual(json(r.P.commentFields(formOf(r, post({ comment_cta: 'Mine', comment_skip: ['links'] })))), {});
    });

    it('sends the call to action when it changed, null when it was cleared, and the turned-off list when a box changed', () => {
        const r = load();
        assert.deepEqual(json(r.P.commentFields(formOf(r, null, (e) => { e.comment_cta.value = '  Mine '; }))), { comment_cta: 'Mine' });
        assert.deepEqual(json(r.P.commentFields(formOf(r, post({ comment_cta: 'Mine' }), (e) => { e.comment_cta.value = ''; }))), { comment_cta: null });
        assert.deepEqual(json(r.P.commentFields(formOf(r, null, (e) => { e.links_on.checked = false; }))), { comment_skip: ['links'] });
        assert.deepEqual(json(r.P.commentFields(formOf(r, null, (e) => { e.skip_cta.checked = true; e.links_on.checked = false; }))), { comment_skip: ['cta', 'links'] });
        assert.deepEqual(json(r.P.commentFields(formOf(r, post({ comment_skip: ['links'] }), (e) => { e.links_on.checked = true; }))), { comment_skip: null }, 'turned back on clears it');
    });

    it('a locked (disabled) control is never sent', () => {
        const r = load();
        assert.deepEqual(json(r.P.commentFields(formOf(r, null, (e) => { e.comment_cta.value = 'x'; e.comment_cta.disabled = true; e.links_on.checked = false; e.links_on.disabled = true; }))), {});
    });

    it('checks the call to action\'s length too, naming its field', () => {
        const r = load();
        assert.equal(r.P.checkFirstComment({ comment_cta: 'x'.repeat(2200) }), null);
        assert.equal(r.P.checkFirstComment({ comment_cta: 'x'.repeat(2201) }).field, 'post-comment-cta');
    });
});
