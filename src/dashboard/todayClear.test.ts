/**
 * Today, built from the server's attention summary and cleared where it shows (U2: DW-T2, DW-T3).
 *
 * The real dashboard files are evaluated in a `vm` (the harness), with `API` stubbed. What is pinned:
 *   - the heartbeat line: the four facts, in both languages, the worker left out for a tenant that never had one, a quiet day warned about;
 *   - the failed-posts card: one line per reason with its count and age, "dated" instead of an age for a post still ahead, recent against old;
 *   - clearing: Archive these / Mark handled act at once with ONE undo toast and no question, Undo restores exactly what was cleared, a failure is
 *     said, a viewer is never offered either, and a double click is one request.
 * Nothing here reaches a network or a database.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number): string => new Date(Date.now() + ms).toISOString();
const ok = (value: unknown) => ({ status: 'fulfilled', value });
const plain = (v: unknown): Json => JSON.parse(JSON.stringify(v));

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const failedItem = (over: Json = {}): Json => ({
    type: 'post_failed', severity: 'danger', count: 2, oldestAt: ago(3 * DAY),
    sentence: { key: 'attention.post_failed', params: { n: 2 } }, action: { verb: 'attention.verb.review', href: '#/posts?filter=needs-you' },
    detail: { reasons: [{ reason: 'media', count: 1, oldestAt: ago(3 * DAY) }, { reason: 'replaced', count: 1, oldestAt: ahead(30 * DAY) }], ids: [ID(1), ID(2), ID(3)] },
    ...over,
});
const oldItem = (over: Json = {}): Json => failedItem({
    type: 'post_failed_old', severity: 'info', count: 2, oldestAt: ago(35 * DAY),
    sentence: { key: 'attention.post_failed_old', params: { n: 2, days: 14 } },
    detail: { reasons: [{ reason: 'tiktok_private', count: 2, oldestAt: ago(35 * DAY) }], ids: [ID(4), ID(5)] }, ...over,
});
const handoffItem = (over: Json = {}): Json => ({
    type: 'handoff', severity: 'warning', count: 1, oldestAt: ago(17 * DAY),
    sentence: { key: 'attention.handoff', params: { n: 1 } }, action: { verb: 'attention.verb.reply', href: '#/inbox?filter=todo' },
    detail: { closed: { count: 1, ids: [ID(7)], oldestAt: ago(17 * DAY) } }, ...over,
});
const beat = (over: Json = {}): Json => ({
    lastCommentAt: ago(12 * DAY), lastDmAt: ago(4 * DAY), lastWebhookAt: ago(2 * HOUR),
    lastCommentJobAt: ago(5 * HOUR), lastDmJobAt: ago(2 * HOUR), lastInstagramCommentJobAt: ago(5 * HOUR), instagramConnected: true,
    queue: { pending: 0, oldestPendingAt: null, failed: 0 }, worker: { online: true, lastSeenAt: ago(20_000) }, ...over,
});
const summary = (items: Json[], over: Json = {}): Json => ({
    checkedAt: new Date().toISOString(), heartbeat: beat(), items, counts: { inbox: 1, studio: 0, scheduler: 4 }, ...over,
});

interface Rig {
    h: ReturnType<typeof loadDashboard>;
    O: Json;
    calls: Array<{ method: string; id?: string }>;
    toasts: Array<{ message: string; kind: string; onUndo?: () => unknown }>;
    answers: { attention: Json; failOn: Set<string> };
    briefing: { innerHTML: string };
    stats: { innerHTML: string };
    badge: number[];
}

function rig(lang: 'ar' | 'en' = 'en', canOperate = true): Rig {
    const calls: Rig['calls'] = [];
    const answers = { attention: summary([failedItem(), oldItem()]), failOn: new Set<string>() };
    const act = (method: string) => (id: string) => {
        calls.push({ method, id });
        return answers.failOn.has(id) ? Promise.reject(new Error('Meta said no')) : Promise.resolve({ id });
    };
    const badge: number[] = [];
    const h = loadDashboard({
        lang, files: ['dashboard/js/pages/overview.js'],
        globals: {
            API: {
                token: 't',
                archiveScheduledPost: act('archive'), unarchiveScheduledPost: act('unarchive'),
                markConversationHandled: act('handled'), unmarkConversationHandled: act('unhandled'),
                getAttention: () => { calls.push({ method: 'getAttention' }); return Promise.resolve(answers.attention); },
            },
            App: { canOperate: () => canOperate, isAdmin: () => true, canAdminister: () => true, setInboxWaiting: (n: number) => { badge.push(n); } },
            Admin: {},
        },
    });
    const O = h.run<Json>('OverviewPage');
    const toasts: Rig['toasts'] = [];
    h.UI.undoToast = (message: string, options: Json) => { toasts.push({ message, kind: 'undo', onUndo: options && options.onUndo }); return Promise.resolve(false); };
    h.UI.toast = (message: string, type: string) => { toasts.push({ message, kind: String(type) }); return null; };
    const briefing = { innerHTML: '' };
    const stats = { innerHTML: '' };
    O.region = (name: string) => (name === 'briefing' ? briefing : name === 'stats' ? stats : null);
    O._briefingInputs = { statsRes: ok({ activeCampaigns: 1 }), failedRes: ok({ data: [] }), tokenRes: ok({ status: 'valid' }), dailyRes: ok([]), metaRes: ok(null), healthRes: ok({}) };
    O._statsInputs = { statsRes: ok({ activeCampaigns: 1 }), dailyRes: ok([]) };
    return { h, O, calls, toasts, answers, briefing, stats, badge };
}

const alertsOf = (r: Rig, res: Json = ok(r.answers.attention)): Json[] => plain(r.O.attentionAlerts(res, {}));
const btn = (key: string): Json => ({ dataset: { key }, disabled: false, getAttribute: () => null, setAttribute() {}, removeAttribute() {}, style: {}, innerHTML: '', textContent: '' });

describe('the heartbeat (DW-T2, R1-T6): is it working, comments and messages apart', () => {
    it('says each channel is arriving with its own last answer, and that the Mac worker is online', () => {
        const { h, O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([]))));
        assert.deepEqual(parts.map((p: Json) => [p.key, p.level, p.text, p.href]), [
            ['comments', 'ok', 'Comments are arriving · last keyword reply 12 days ago', '#/activity'],
            ['dms', 'ok', 'Messages are arriving · last DM 4 days ago', '#/inbox?filter=all'],
            ['worker', 'ok', 'Mac worker online', undefined],
        ]);
        const markup = String(O.renderHeartbeat(ok(summary([]))));
        assert.equal((markup.match(/class="heartbeat-item/g) || []).length, 3);
        assert.ok(markup.includes('href="#/activity"') && markup.includes('href="#/inbox?filter=all"'));
        assert.ok(markup.includes(h.t('overview.heartbeat.label')));
        assert.equal(/\bevents?\b/i.test(parts.map((p: Json) => p.text).join(' ')), false, 'no "events" in the copy');
    });

    it('does not let busy messages keep the comment line green: the comment delivery is its own', () => {
        const { O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastWebhookAt: ago(HOUR), lastDmJobAt: ago(HOUR), lastCommentJobAt: ago(8 * DAY), lastInstagramCommentJobAt: ago(8 * DAY) }) }))));
        assert.equal(parts.find((p: Json) => p.key === 'comments').level, 'warn');
        assert.equal(parts.find((p: Json) => p.key === 'dms').level, 'ok');
    });

    it('a quiet day without DMs is neutral, never amber: only the comment path warns', () => {
        const { O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastDmJobAt: ago(2 * DAY) }) }))));
        const dms = parts.find((p: Json) => p.key === 'dms');
        assert.equal(dms.level, 'info');
        assert.equal(dms.text, 'No messages lately · last DM 4 days ago');
    });

    it('after three days with no comment delivery for a connected Instagram account, warns and sends the platform admin to the events card', () => {
        const { O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: ago(7 * DAY + HOUR), lastInstagramCommentJobAt: ago(7 * DAY + HOUR) }) }))));
        const warn = parts.find((p: Json) => p.key === 'comments_silent');
        assert.deepEqual(warn, {
            key: 'comments_silent', level: 'warn', icon: 'alert-triangle', href: '#/settings?s=platform&card=meta-events',
            text: 'No comments have arrived from Instagram for 7 days — check where Meta sends your events',
        });
        // Six days is a quiet stretch on a quiet Instagram, not a warning.
        const two = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: ago(6 * DAY), lastInstagramCommentJobAt: ago(6 * DAY) }) }))));
        assert.equal(two.some((p: Json) => p.key === 'comments_silent'), false);
        assert.equal(two.find((p: Json) => p.key === 'comments').level, 'info');
    });

    it('a busy Facebook Page does not hide a silent Instagram: comments are arriving, and the Instagram warning still shows', () => {
        const { O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: ago(10 * 60_000), lastInstagramCommentJobAt: ago(7 * DAY + HOUR) }) }))));
        assert.equal(parts.find((p: Json) => p.key === 'comments').level, 'ok', 'Facebook comments arrive');
        const warn = parts.find((p: Json) => p.key === 'comments_silent');
        assert.ok(warn, 'the Instagram warning');
        assert.match(warn.text, /^No comments have arrived from Instagram for 7 days/);
        // And the other way round: Instagram fresh, nothing to warn about.
        const fresh = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: ago(4 * DAY), lastInstagramCommentJobAt: ago(HOUR) }) }))));
        assert.equal(fresh.some((p: Json) => p.key === 'comments_silent'), false);
    });

    it('tells everyone else whom to ask, with no link, and words the empty answer as "in the last 7 days", never "never"', () => {
        const { h, O } = rig();
        h.run<Json>('App').isAdmin = () => false;
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: null, lastInstagramCommentJobAt: null }) }))));
        const warn = parts.find((p: Json) => p.key === 'comments_silent');
        assert.equal(warn.text, 'No comments have arrived from Instagram in the last 7 days — ask your platform admin to check where Meta sends your events');
        assert.equal(warn.href, '');
    });

    it('does not warn when no Instagram account is connected', () => {
        const { O } = rig();
        const parts = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: null, lastInstagramCommentJobAt: null, instagramConnected: false }) }))));
        assert.equal(parts.some((p: Json) => p.key === 'comments_silent'), false);
    });

    it('follows the workspace\'s modules: no comments line without keyword replies, no messages line without the inbox', () => {
        const { O } = rig();
        O.hasModule = (id: string) => id !== 'keyword_replies';
        const noKw = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: null }) })))).map((p: Json) => p.key);
        assert.deepEqual(noKw, ['dms', 'worker']);
        O.hasModule = (id: string) => id !== 'inbox';
        const noInbox = plain(O.heartbeatParts(ok(summary([])))).map((p: Json) => p.key);
        assert.deepEqual(noInbox, ['comments', 'worker']);
    });

    it('leaves the worker out for a tenant that never registered one, and warns when it went offline', () => {
        const { O } = rig();
        const none = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ worker: { online: false, lastSeenAt: null } }) }))));
        assert.equal(none.some((p: Json) => p.key === 'worker'), false, 'no Mac, nothing to be offline');
        const off = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ worker: { online: false, lastSeenAt: ago(5 * HOUR) } }) }))));
        assert.deepEqual(off.find((p: Json) => p.key === 'worker'), { key: 'worker', level: 'warn', icon: 'laptop', text: 'Mac worker offline for 5 hours' });
    });

    it('draws nothing for a summary that has no heartbeat, or no summary', () => {
        const { O } = rig();
        assert.equal(String(O.renderHeartbeat(ok(summary([], { heartbeat: null })))), '');
        assert.equal(String(O.renderHeartbeat({ status: 'rejected', reason: new Error('x') })), '');
        assert.equal(String(O.renderHeartbeat(undefined)), '');
    });

    it('is in the briefing, above the cards', () => {
        const { O } = rig();
        const res = ok(summary([failedItem()]));
        const markup = String(O.renderBriefing(alertsOf(rig(), res), new Date(), res));
        assert.ok(markup.indexOf('class="heartbeat"') > -1 && markup.indexOf('class="heartbeat"') < markup.indexOf('class="briefing-list"'));
    });

    it('speaks فصحى with the right plural: dual for two days, «يومًا» past ten', () => {
        const { h, O } = rig('ar');
        const two = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentAt: ago(2 * DAY), lastDmAt: ago(12 * DAY) }) }))));
        assert.equal(two[0].text, 'التعليقات تصل · آخر ردّ تلقائي منذ يومين');
        assert.equal(two[1].text, 'الرسائل تصل · آخر رسالة خاصة منذ 12 يومًا');
        assert.match(two[2].text, /عامل الماك متصل/);
        const silent = plain(O.heartbeatParts(ok(summary([], { heartbeat: beat({ lastCommentJobAt: ago(8 * DAY), lastInstagramCommentJobAt: ago(8 * DAY) }) }))));
        assert.equal(silent.find((p: Json) => p.key === 'comments_silent').text, 'لم يصل أي تعليق من إنستجرام منذ 8 أيام — تحقّق من وجهة أحداث ميتا');
        assert.ok(h.t('overview.heartbeat.silentAsk').includes('مشرف المنصة'));
    });
});

describe('the failed-posts card (DW-T3): why, and how old', () => {
    it('gives one line per reason with its count and age, from the posts\' real reasons', () => {
        const [card] = alertsOf(rig());
        assert.equal(card!.key, 'post_failed');
        assert.equal(card!.level, 'danger');
        assert.equal(card!.reasons.length, 2);
        assert.equal(card!.reasons[0], '1 had a problem with its media · 3 days ago');
        assert.match(card!.reasons[1], /^1 was replaced on purpose: nothing to fix, archive it · dated /, 'a post still ahead has a date, not an age');
        assert.equal(card!.body, 'Why each one failed is below. Archive the ones you no longer want to fix; they stay under Archived in the Scheduler.');
    });

    it('a count of 2 or more is plural, and the TikTok rule says what to do', () => {
        const [recent, old] = alertsOf(rig());
        assert.ok(recent);
        assert.equal(old!.key, 'post_failed_old');
        assert.equal(old!.level, 'info', 'old failures are one quiet line, not a red card');
        assert.equal(old!.title, '2 posts failed more than 14 days ago');
        assert.deepEqual(old!.reasons, ['2 TikTok direct posts need a private TikTok account · 35 days ago']);
    });

    it('the link is the server\'s, one verb, to exactly those posts', () => {
        const [card] = alertsOf(rig());
        assert.equal(card!.href, '#/posts?filter=needs-you');
        assert.equal(card!.action, 'Review');
    });

    it('in Arabic the reasons, ages and plural titles are Arabic, not the server\'s English', () => {
        const r = rig('ar');
        const [recent, old] = alertsOf(r);
        assert.match(recent!.title, /[؀-ۿ]/);
        assert.match(recent!.reasons[0], /^منشور واحد واجه مشكلة في وسائطه · منذ 3 أيام$/);
        assert.equal(old!.title, 'منشوران فشل نشرهما منذ أكثر من 14 يومًا');
        assert.equal(old!.reasons[0], 'منشوران بالنشر المباشر على تيك توك يحتاجان حسابًا خاصًا · منذ 35 يومًا');
        assert.equal(/[a-z]{4,}/i.test(recent!.reasons.join(' ').replace(/dated/gi, '')), false);
    });

    it('an unknown reason reads as "other", never as a missing string', () => {
        const r = rig();
        const [card] = alertsOf(r, ok(summary([failedItem({ detail: { reasons: [{ reason: 'something_new', count: 1, oldestAt: ago(DAY) }], ids: [ID(1)] } })])));
        assert.match(card!.reasons[0], /^1 failed for another reason/);
    });
});

describe('clearing from Today (DW-T3)', () => {
    it('offers "Archive these" on a failed card with the rows to archive, and "Mark handled" on a conversation card whose window has closed', () => {
        const r = rig();
        const list = alertsOf(r, ok(summary([failedItem(), handoffItem()])));
        const posts = list.find((a) => a.key === 'post_failed')!;
        assert.deepEqual(posts.clear, { kind: 'archive', ids: [ID(1), ID(2), ID(3)], count: 2, icon: 'eye-off', button: 'Archive these' });
        const waiting = list.find((a) => a.key === 'waiting')!;
        assert.equal(waiting.clear.kind, 'handled');
        assert.deepEqual(waiting.clear.ids, [ID(7)]);
        assert.equal(waiting.clear.button, 'Mark handled');
        assert.equal(waiting.clear.line, 'A reply can no longer reach 1 conversation: Meta’s 24-hour window has closed.');
    });

    it('offers nothing to clear when no conversation is past its window, and says "Archive it" for one post', () => {
        const r = rig();
        const list = alertsOf(r, ok(summary([failedItem({ count: 1, detail: { reasons: [{ reason: 'media', count: 1, oldestAt: ago(DAY) }], ids: [ID(1)] } }), handoffItem({ detail: undefined })])));
        assert.equal(list.find((a) => a.key === 'waiting')!.clear, undefined);
        assert.equal(list.find((a) => a.key === 'post_failed')!.clear.button, 'Archive it');
    });

    it('a viewer is shown neither action (the routes would answer 403)', () => {
        const r = rig('en', false);
        const list = alertsOf(r, ok(summary([failedItem(), oldItem(), handoffItem()])));
        assert.equal(list.length, 3);
        assert.deepEqual(list.map((a) => a.clear), [undefined, undefined, undefined]);
        assert.equal(String(r.O.renderBriefing(list, new Date(), ok(summary([])))).includes('overview:clear'), false);
    });

    it('draws the button with the one action and a key, never the ids, in the markup', () => {
        const r = rig();
        const markup = String(r.O.renderBriefing(alertsOf(r), new Date(), ok(r.answers.attention)));
        assert.equal((markup.match(/data-action="overview:clear"/g) || []).length, 2);
        assert.match(markup, /data-key="post_failed"/);
        assert.equal(markup.includes(ID(1)), false);
    });

    it('Archive these archives every row at once, asks nothing, offers ONE Undo, and reads the summary again', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        r.answers.attention = summary([oldItem()]);
        await r.O.clear(btn('post_failed'));
        assert.deepEqual(r.calls.filter((c) => c.method === 'archive').map((c) => c.id), [ID(1), ID(2), ID(3)]);
        assert.equal(r.h.native.confirms.length, 0, 'no question: Undo instead');
        assert.deepEqual(r.toasts.map((t) => t.kind), ['undo']);
        assert.equal(r.toasts[0]!.message, 'Archived 2 posts. They will not be published.');
        assert.equal(r.calls.filter((c) => c.method === 'getAttention').length, 1);
        assert.equal(r.briefing.innerHTML.includes('post_failed"'), false, 'the card is gone from the screen at once');
    });

    it('Undo really restores: it un-archives exactly the rows that were archived, then reads the summary again', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        await r.O.clear(btn('post_failed'));
        r.calls.length = 0;
        await r.toasts[0]!.onUndo!();
        assert.deepEqual(r.calls.filter((c) => c.method === 'unarchive').map((c) => c.id), [ID(1), ID(2), ID(3)]);
        assert.equal(r.calls.filter((c) => c.method === 'getAttention').length, 1);
        assert.equal(r.h.announcements.includes('Back in the queue.'), true);
    });

    it('Undo says so when a row could not be brought back, instead of pretending', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        await r.O.clear(btn('post_failed'));
        r.answers.failOn.add(ID(2));
        await assert.rejects(Promise.resolve(r.toasts[0]!.onUndo!()), /Could not bring everything back/);
    });

    it('Mark handled marks each conversation, with ONE Undo that reopens them', async () => {
        const r = rig();
        r.answers.attention = summary([handoffItem()]);
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        await r.O.clear(btn('waiting'));
        assert.deepEqual(r.calls.filter((c) => c.method === 'handled').map((c) => c.id), [ID(7)]);
        assert.equal(r.toasts[0]!.message, 'Marked 1 conversation handled. If they write again, it comes back to your list.');
        r.calls.length = 0;
        await r.toasts[0]!.onUndo!();
        assert.deepEqual(r.calls.filter((c) => c.method === 'unhandled').map((c) => c.id), [ID(7)]);
    });

    it('a request that failed changes nothing and says so; a partial one undoes only what happened and reports the rest', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        for (const id of [ID(1), ID(2), ID(3)]) r.answers.failOn.add(id);
        await r.O.clear(btn('post_failed'));
        assert.deepEqual(r.toasts.map((t) => t.kind), ['error'], 'no undo for nothing');
        r.toasts.length = 0;
        r.answers.failOn.delete(ID(1));
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        r.calls.length = 0;
        await r.O.clear(btn('post_failed'));
        assert.deepEqual(r.toasts.map((t) => t.kind), ['undo', 'error']);
        assert.equal(r.toasts[0]!.message, 'Archived 1 post. It will not be published.');
        assert.equal(r.toasts[1]!.message, '2 could not be changed. Try them again from the Scheduler or the Inbox.');
        await r.toasts[0]!.onUndo!();
        assert.deepEqual(r.calls.filter((c) => c.method === 'unarchive').map((c) => c.id), [ID(1)], 'only the row that was archived');
    });

    it('a viewer who somehow triggers it changes nothing', async () => {
        const r = rig('en', false);
        r.O._clears = { post_failed: { kind: 'archive', ids: [ID(1)], count: 1 } };
        await r.O.clear(btn('post_failed'));
        assert.deepEqual(r.calls, []);
    });

    it('a double click is one request set', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        const el = btn('post_failed');
        const first = r.O.clear(el);
        const second = r.O.clear(el);
        await Promise.all([first, second]);
        await settle();
        assert.equal(r.calls.filter((c) => c.method === 'archive').length, 3);
    });

    it('after a clear the waiting tile and the Inbox badge follow the new count', async () => {
        const r = rig();
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        r.answers.attention = summary([], { counts: { inbox: 0, studio: 0, scheduler: 0 } });
        await r.O.refreshAttention();
        assert.deepEqual(r.badge, [0]);
        assert.match(r.stats.innerHTML, /id="stat-waiting">0</);
    });
});

describe('Today asks for what it needs (DW-T2)', () => {
    it('reads the attention summary once and no scheduled post or conversation list; the heartbeat and the cards come from it', async () => {
        const r = rig();
        const names: string[] = [];
        const api = r.h.ctx.API as Json;
        for (const m of ['getStats', 'getInteractions', 'getTokenStatus', 'getMetaConnection', 'getTenantHealth', 'getDailyStats', 'getGrowthOverview', 'getGrowthSettings', 'getProfileProgress', 'getAttention']) {
            api[m] = () => { names.push(m); return Promise.resolve(m === 'getAttention' ? summary([failedItem()]) : m === 'getInteractions' ? { data: [] } : m === 'getDailyStats' ? [] : {}); };
        }
        for (const region of ['briefing', 'growth', 'stats', 'charts', 'recent', 'busy', 'profile']) r.h.el(`region:${region}`);
        r.h.el('page-container');
        r.O.region = (name: string) => (name === 'briefing' ? r.briefing : name === 'stats' ? r.stats : null);
        r.O.render();
        await settle(20);
        assert.equal(names.filter((n) => n === 'getAttention').length, 1);
        assert.equal(names.includes('getScheduledPosts'), false);
        assert.equal(names.includes('getConversations'), false);
        assert.match(r.briefing.innerHTML, /class="heartbeat"/);
        assert.match(r.briefing.innerHTML, /2 posts failed to publish/);
        r.O.destroy();
    });
});

// ─── Count only what needs the owner (R1-T15, TODAY-L1, TODAY-L2) ───────────────────────────────

const replacedItem = (over: Json = {}): Json => failedItem({
    count: 1, detail: { reasons: [{ reason: 'replaced', count: 1, oldestAt: ago(2 * DAY) }], ids: [ID(8)] }, ...over,
});
const draftItem = (over: Json = {}): Json => ({
    type: 'tiktok_draft', severity: 'info', count: 4, oldestAt: ago(35 * DAY),
    sentence: { key: 'attention.tiktok_draft', params: { n: 4, days: 35 } }, action: { verb: 'attention.verb.open', href: '#/posts?filter=needs-you' },
    detail: { ids: [ID(21), ID(22), ID(23), ID(24)] }, ...over,
});
const heading = (markup: string): string => (/<h2 id="briefing-heading">([^<]*)<\/h2>/.exec(markup) || [])[1] || '';

describe('Today counts what needs the owner, and says the rest quietly (R1-T15)', () => {
    it('counts danger and warning cards only; the info cards sit in a group of their own, open on a desktop', () => {
        const r = rig();
        const list = alertsOf(r, ok(summary([failedItem(), handoffItem(), oldItem()])));
        assert.deepEqual(list.map((a) => a.level), ['danger', 'warning', 'info']);
        assert.equal(r.O.needCount(list), 2);
        const markup = String(r.O.renderBriefing(list, new Date(), ok(summary([]))));
        assert.equal(heading(markup), '2 things need you');
        const more = markup.indexOf('class="briefing-more"');
        assert.ok(more > markup.indexOf('alert-warning'), 'the quieter group comes after the counted cards');
        assert.ok(markup.indexOf('alert-info') > more, 'the info card is inside it');
        assert.ok(markup.includes('Also worth knowing'));
        assert.match(markup, /<details class="briefing-more" open>/);
    });

    it('says "1 thing needs you", and in Arabic «شيء واحد بحاجة إليك»', () => {
        const one = rig();
        assert.equal(heading(String(one.O.renderBriefing(alertsOf(one, ok(summary([handoffItem(), oldItem()]))), new Date(), ok(summary([]))))), '1 thing needs you');
        const ar = rig('ar');
        assert.equal(heading(String(ar.O.renderBriefing(alertsOf(ar, ok(summary([handoffItem(), oldItem()]))), new Date(), ok(summary([]))))), 'شيء واحد بحاجة إليك');
        assert.equal(ar.h.t('overview.alsoKnow'), 'للعلم');
    });

    it('with only info cards nothing needs you: "Nothing needs you" above the quiet group, and the page announces the same', () => {
        const r = rig();
        const markup = String(r.O.renderBriefing(alertsOf(r, ok(summary([oldItem()]))), new Date(), ok(summary([]))));
        assert.equal(heading(markup), 'Today&#39;s briefing', 'the plain heading: no count');
        assert.ok(markup.includes('Nothing needs you'));
        assert.ok(markup.includes('class="briefing-more"'));
    });

    it('starts the group folded on a phone', () => {
        const r = rig();
        r.O.isPhone = () => true;
        const markup = String(r.O.renderBriefing(alertsOf(r, ok(summary([oldItem()]))), new Date(), ok(summary([]))));
        assert.match(markup, /<details class="briefing-more">/);
    });
});

describe('a post replaced on purpose is information (TODAY-L1)', () => {
    it('when every reason is replaced, it is an info card with its Archive button, outside the count', () => {
        const r = rig();
        const list = alertsOf(r, ok(summary([replacedItem(), failedItem()])));
        const replaced = list.find((a) => a.level === 'info')!;
        assert.equal(replaced.key, 'post_failed');
        assert.equal(replaced.title, '1 post was replaced on purpose — nothing to fix');
        assert.deepEqual(replaced.clear, { kind: 'archive', ids: [ID(8)], count: 1, icon: 'eye-off', button: 'Archive it' });
        assert.equal(r.O.needCount(list), 1, 'only the real failure is counted');
    });

    it('says it in Arabic with the plural forms', () => {
        const r = rig('ar');
        assert.equal(alertsOf(r, ok(summary([replacedItem()])))[0]!.title, 'استُبدل منشور واحد عمدًا — لا شيء يحتاج إلى إصلاح');
        const two = alertsOf(r, ok(summary([replacedItem({ count: 2, detail: { reasons: [{ reason: 'replaced', count: 2, oldestAt: ago(DAY) }], ids: [ID(8), ID(9)] } })])))[0]!;
        assert.equal(two.title, 'استُبدل منشوران عمدًا — لا شيء يحتاج إلى إصلاح');
        assert.equal(two.clear.button, 'أرشِفهما');
    });

    it('a failure with any other reason beside it stays a red card', () => {
        const r = rig();
        const mixed = alertsOf(r, ok(summary([failedItem()])))[0]!;
        assert.equal(mixed.level, 'danger');
        assert.equal(r.O.needCount([mixed]), 1);
    });

    it('Archive on that card archives its row at once, with one Undo', async () => {
        const r = rig();
        r.answers.attention = summary([replacedItem()]);
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        r.answers.attention = summary([]);
        await r.O.clear(btn('post_failed'));
        assert.deepEqual(r.calls.filter((c) => c.method === 'archive').map((c) => c.id), [ID(8)]);
        assert.deepEqual(r.toasts.map((t) => t.kind), ['undo']);
    });
});

describe('TikTok drafts: the count first, the real age, a way to clear (TODAY-L2)', () => {
    it('leads with the count and the age of the oldest, and is info, outside the count', () => {
        const r = rig();
        const list = alertsOf(r, ok(summary([draftItem()])));
        assert.equal(list[0]!.level, 'info');
        assert.equal(list[0]!.title, '4 TikTok drafts never posted · the oldest is 35 days old');
        assert.equal(list[0]!.body, 'TikTok posts only from its own app. Post them there, or archive them here.');
        assert.equal(r.O.needCount(list), 0);
    });

    it('says it in Arabic: «4 مسودات على تيك توك لم تُنشر · أقدمها منذ 35 يومًا»', () => {
        const r = rig('ar');
        const list = alertsOf(r, ok(summary([draftItem()])));
        assert.equal(list[0]!.title, '4 مسودات على تيك توك لم تُنشر · أقدمها منذ 35 يومًا');
        assert.equal(list[0]!.body, 'لا يُنشر على تيك توك إلا من تطبيقه. انشرها هناك، أو أرشِفها من هنا.');
        assert.equal(list[0]!.clear.button, 'أرشِفها');
    });

    it('offers Archive these with the draft rows, to an operator only', () => {
        const r = rig();
        assert.deepEqual(alertsOf(r, ok(summary([draftItem()])))[0]!.clear, { kind: 'archive', ids: [ID(21), ID(22), ID(23), ID(24)], count: 4, icon: 'eye-off', button: 'Archive these' });
        const viewer = rig('en', false);
        assert.equal(alertsOf(viewer, ok(summary([draftItem()])))[0]!.clear, undefined);
        assert.equal(alertsOf(r, ok(summary([draftItem({ detail: undefined })])))[0]!.clear, undefined, 'no rows, nothing to archive');
    });

    it('archives every draft at once through the same path as failed posts, one Undo, no question, and Undo brings them back', async () => {
        const r = rig();
        r.answers.attention = summary([draftItem()]);
        r.O.paintBriefing(r.briefing, ok(r.answers.attention));
        r.answers.attention = summary([]);
        await r.O.clear(btn('tiktok_draft'));
        assert.deepEqual(r.calls.filter((c) => c.method === 'archive').map((c) => c.id), [ID(21), ID(22), ID(23), ID(24)]);
        assert.equal(r.h.native.confirms.length, 0);
        assert.deepEqual(r.toasts.map((t) => t.kind), ['undo']);
        r.calls.length = 0;
        await r.toasts[0]!.onUndo!();
        assert.deepEqual(r.calls.filter((c) => c.method === 'unarchive').map((c) => c.id), [ID(21), ID(22), ID(23), ID(24)]);
    });
});
