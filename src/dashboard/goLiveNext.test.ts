/**
 * Today's go-live card, wave 3 (R1-T1, R1-T2, R4-F6, CROSS-L2 overview part): the next step first in three groups, listening for the
 * test comment, the workspace's name under the product name, and keyword lists joined the way the language joins them.
 *
 * The real files run in the harness's `node:vm` context; `App` and `API` are stubs a test arranges. Pinned:
 *
 *   - the groups and their order, the first unfinished item open with the ONLY primary button, done items on one line, and an item that
 *     needs Instagram saying so (no button) until it is connected;
 *   - listening: one re-read every 15 s, stopping when the tab is hidden, when the page is left and after 10 minutes, a "Check again" that
 *     starts it again, and the confirmation when the comment arrives;
 *   - the workspace line, in English and Arabic, following a switch;
 *   - a keyword list in the stored text is split on both commas and joined with the language's own separator.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { FakeEl, loadDashboard, settle, type Json } from './_harness.js';

const IDS = ['profile', 'meta', 'test_comment', 'first_reply_on', 'assistant_tested', 'team', 'alerts_chosen'];
const HREF: Record<string, string> = {
    profile: '#/welcome', meta: '#/settings?s=channels&card=meta', test_comment: '#/help/go-live#test-comment', first_reply_on: '#/campaigns',
    assistant_tested: '#/ai_settings', team: '#/settings?s=team', alerts_chosen: '#/settings?s=notifications',
};
const answer = (done: string[]) => ({
    show: true, done: done.length, total: 7, live: false, liveAt: null, dismissedAt: null, optional: [], activation: {},
    items: IDS.map((id) => ({ id, done: done.includes(id), doneAt: null, detail: null, href: HREF[id] })),
});
const fulfilled = (value: unknown) => ({ status: 'fulfilled', value });

function load(o: { lang?: 'ar' | 'en'; reads?: () => unknown } = {}) {
    let calls = 0;
    const API: Record<string, (...a: any[]) => any> = {
        getGoLive: () => {
            calls += 1;
            try { return Promise.resolve(o.reads ? o.reads() : answer(['profile', 'meta'])); } catch (err) { return Promise.reject(err); }
        },
    };
    const App: Json = {
        pages: { overview: {}, settings: {}, campaigns: {}, ai_settings: {}, inbox: {}, welcome: { routable: false } },
        canAdminister: () => true, canOperate: () => true, isAdmin: () => false,
        currentTenant: () => ({ id: 't1', name: 'Acme' }),
        hashParam: () => '',
    };
    const h = loadDashboard({ lang: o.lang ?? 'en', files: ['dashboard/js/pages/overview.js'], globals: { App, API } });
    const Page = h.run('OverviewPage') as Json;
    const hosts: Record<string, FakeEl> = {};
    Page.region = (name: string) => (hosts[name] ??= new FakeEl(name));
    return { h, Page, hosts, calls: () => calls };
}

// One row: from its own marker to the next row's (a row holds an inner <ol>, so `</li>` is not its end).
const li = (html: string, id: string) => html.split(`data-item="${id}"`)[1]!.split('data-item=')[0]!;
const primaries = (html: string) => (html.match(/btn-primary/g) ?? []).length;

afterEach(() => { mock.timers.reset(); });

describe('R1-T1: the next step first, in three groups', () => {
    it('draws three groups in order, with the right items in each', () => {
        const { Page, hosts } = load();
        Page.fillGoLive(fulfilled(answer(['profile', 'meta', 'test_comment'])));
        const html = hosts['golive']!.innerHTML;
        const heads = [...html.matchAll(/golive-group-title">([^<]+)</g)].map((m) => m[1]);
        assert.deepEqual(heads, ['1 · Connect', '2 · Switch on', '3 · Your team']);
        const group = (id: string) => html.split(`data-group="${id}"`)[1]!.split('</ul>')[0]!;
        const ids = (chunk: string) => [...chunk.matchAll(/data-item="([a-z_]+)"/g)].map((m) => m[1]);
        assert.deepEqual(ids(group('connect')), ['profile', 'meta', 'test_comment']);
        assert.deepEqual(ids(group('switch')), ['first_reply_on', 'assistant_tested']);
        assert.deepEqual(ids(group('team')), ['team', 'alerts_chosen']);
        assert.match(html, /1 of 7|3 of 7/, 'the title keeps its count');
    });

    it('the first unfinished item is open and holds the only primary button; done items are one line', () => {
        const { Page, hosts } = load();
        Page.fillGoLive(fulfilled(answer(['profile', 'meta', 'test_comment'])));
        const html = hosts['golive']!.innerHTML;
        assert.equal(primaries(html), 1);
        const next = li(html, 'first_reply_on');
        assert.match(next, /data-next="true"/);
        assert.match(next, /btn-primary[^>]*data-action="app:navigate" data-target="campaigns">Open keyword replies</);
        assert.match(html, /<p class="golive-next"[^>]*>Next: Switch on a keyword reply</);
        for (const id of ['profile', 'meta', 'test_comment']) {
            const done = li(html, id);
            assert.match(done, /data-done="true"/);
            assert.doesNotMatch(done, /<button|golive-why|golive-steps/, `${id} is a title line`);
        }
        // Later items name themselves and offer nothing yet.
        assert.doesNotMatch(li(html, 'assistant_tested'), /<button/);
        assert.doesNotMatch(li(html, 'team'), /data-next|<button/);
    });

    it('an item that needs Instagram says it cannot start yet, with no button, until Instagram is connected', () => {
        const before = load();
        before.Page.fillGoLive(fulfilled(answer(['profile'])));
        const html = before.hosts['golive']!.innerHTML;
        assert.match(li(html, 'meta'), /data-next="true"/);
        for (const id of ['test_comment', 'first_reply_on']) {
            const row = li(html, id);
            assert.match(row, /data-blocked="true"/);
            assert.match(row, /Can&#39;t start yet: connect Instagram first/);
            assert.doesNotMatch(row, /<button/);
        }
        assert.equal(primaries(html), 1, 'only Connect is primary');
        const after = load();
        after.Page.fillGoLive(fulfilled(answer(['profile', 'meta'])));
        assert.doesNotMatch(after.hosts['golive']!.innerHTML, /Can&#39;t start yet/);
        after.Page.stopGoLiveListen();
    });

    it('words it in Arabic, with the new live line', () => {
        const { Page, hosts } = load({ lang: 'ar' });
        Page.fillGoLive(fulfilled(answer(['profile'])));
        const html = hosts['golive']!.innerHTML;
        assert.match(html, /لا يمكن البدء بعد: اربط إنستجرام أولًا/);
        assert.match(html, /الخطوة التالية: اربط إنستجرام وفيسبوك/);
        const live = load({ lang: 'ar' });
        live.Page.fillGoLive(fulfilled({ ...answer(IDS), live: true }));
        assert.match(live.hosts['golive']!.innerHTML, /<strong>انطلقت مساحة عملك<\/strong>/);
        const en = load();
        en.Page.fillGoLive(fulfilled({ ...answer(IDS), live: true }));
        assert.match(en.hosts['golive']!.innerHTML, /<strong>Your workspace is live<\/strong>/);
    });
});

describe('R1-T2: listening for the test comment', () => {
    const start = (opts: Parameters<typeof load>[0] = {}) => {
        mock.timers.enable({ apis: ['setInterval'] });
        const w = load(opts);
        w.Page.fillGoLive(fulfilled(answer(['profile', 'meta'])));
        return w;
    };
    // One 15 s step at a time, letting the read finish between steps (as the real clock does).
    const tick = async (ms: number) => { for (let left = ms; left > 0; left -= 15000) { mock.timers.tick(Math.min(15000, left)); await settle(); } };

    it('shows the three steps and the waiting line once Instagram is connected', () => {
        const { Page, hosts } = start();
        const row = li(hosts['golive']!.innerHTML, 'test_comment');
        assert.equal((row.match(/<li>/g) ?? []).length, 3);
        assert.match(row, /top-level comment/);
        assert.match(row, /Waiting for a comment… we check every 15 seconds/);
        assert.doesNotMatch(row, /<button/);
        Page.destroy();
    });

    it('re-reads every 15 seconds, and not before', async () => {
        const { Page, calls } = start();
        await tick(14000);
        assert.equal(calls(), 0);
        await tick(1000);
        assert.equal(calls(), 1);
        await tick(30000);
        assert.equal(calls(), 3);
        Page.destroy();
    });

    it('stops when the tab is hidden, and Check again starts it again', async () => {
        const { h, Page, hosts, calls } = start();
        h.document.visibilityState = 'hidden';
        h.fire('document', 'visibilitychange');
        await tick(60000);
        assert.equal(calls(), 0);
        const html = hosts['golive']!.innerHTML;
        assert.match(html, /We stopped checking/);
        assert.match(li(html, 'test_comment'), /btn-primary[^>]*data-action="overview:listenAgain">Check again</);
        h.document.visibilityState = 'visible';
        Page.listenAgain();
        await settle();
        assert.equal(calls(), 1, 'it looks once at once');
        await tick(15000);
        assert.equal(calls(), 2);
        Page.destroy();
    });

    it('stops when the page is left', async () => {
        const { Page, calls } = start();
        await tick(15000);
        assert.equal(calls(), 1);
        Page.destroy();
        await tick(120000);
        assert.equal(calls(), 1);
    });

    it('stops after 10 minutes, then offers Check again', async () => {
        const { Page, hosts, calls } = start();
        await tick(10 * 60 * 1000);
        assert.equal(calls(), 40);
        await tick(5 * 60 * 1000);
        assert.equal(calls(), 40);
        assert.match(hosts['golive']!.innerHTML, /Check again/);
        Page.destroy();
    });

    it('confirms when the comment arrives, opens the next step and stops reading', async () => {
        let arrived = false;
        const { Page, hosts, calls } = start({ reads: () => answer(arrived ? ['profile', 'meta', 'test_comment'] : ['profile', 'meta']) });
        await tick(15000);
        assert.doesNotMatch(hosts['golive']!.innerHTML, /Your test comment arrived/, 'nothing yet: no redraw');
        arrived = true;
        await tick(15000);
        const html = hosts['golive']!.innerHTML;
        assert.match(html, /Your test comment arrived/);
        assert.match(li(html, 'first_reply_on'), /data-next="true"/);
        assert.match(li(html, 'test_comment'), /data-done="true"/);
        const seen = calls();
        await tick(60000);
        assert.equal(calls(), seen);
        Page.destroy();
    });

    it('a failed read changes nothing and the next one tries again', async () => {
        let n = 0;
        const { Page, hosts, calls } = start({ reads: () => { n += 1; if (n === 1) throw new Error('boom'); return answer(['profile', 'meta']); } });
        const before = hosts['golive']!.innerHTML;
        await tick(15000);
        assert.equal(hosts['golive']!.innerHTML, before);
        await tick(15000);
        assert.equal(calls(), 2);
        Page.destroy();
    });

    it('says the arrival in Arabic', async () => {
        let arrived = false;
        const { Page, hosts } = start({ lang: 'ar', reads: () => answer(arrived ? ['profile', 'meta', 'test_comment'] : ['profile', 'meta']) });
        assert.match(hosts['golive']!.innerHTML, /بانتظار تعليق… نتحقق كل 15 ثانية/);
        arrived = true;
        await tick(15000);
        assert.match(hosts['golive']!.innerHTML, /وصل تعليقك التجريبي/);
        Page.destroy();
    });
});

describe('R4-F6: the workspace line in the sidebar', () => {
    const shell = (lang: 'ar' | 'en', tenants: Json[], tenantId: string) => {
        const h = loadDashboard({ lang, app: true });
        h.App.session = { available: true, tenantId, tenants };
        h.App.needsSetup = () => false;
        const line = h.el('sidebar-workspace') as Json;
        line.classList.add('hidden');
        return { h, line };
    };
    const TENANTS = [{ id: 'a', name: 'Acme' }, { id: 'b', name: 'Beta Trading' }];

    it('names the workspace in English and Arabic, with the whole name in its title', () => {
        const en = shell('en', TENANTS, 'a');
        en.h.App.renderSidebarWorkspace();
        assert.equal(en.line.textContent, 'Workspace: Acme');
        assert.equal(en.line.attrs.get('title'), 'Acme');
        assert.equal(en.line.classes.has('hidden'), false);
        const ar = shell('ar', TENANTS, 'a');
        ar.h.App.renderSidebarWorkspace();
        assert.equal(ar.line.textContent, 'مساحة العمل: Acme');
    });

    it('follows a switch of workspace', async () => {
        const { h, line } = shell('en', TENANTS, 'a');
        h.App.renderSidebarWorkspace();
        h.App.loadSession = async () => { h.App.session.tenantId = 'b'; return true; };
        h.App.applyChrome = () => h.App.renderSidebarWorkspace();
        await h.App.refreshSession();
        assert.equal(line.textContent, 'Workspace: Beta Trading');
        assert.equal(line.attrs.get('title'), 'Beta Trading');
    });

    it('applyChrome itself repaints it (the path a switch takes)', () => {
        const { h, line } = shell('en', TENANTS, 'b');
        const src = h.App.applyChrome.toString();
        assert.match(src, /renderSidebarWorkspace/);
        h.App.renderSidebarWorkspace();
        assert.equal(line.textContent, 'Workspace: Beta Trading');
    });

    it('is hidden when there is no workspace', () => {
        const { h, line } = shell('en', [], 'a');
        h.App.renderSidebarWorkspace();
        assert.equal(line.classes.has('hidden'), true);
        assert.equal(line.textContent, '');
    });
});

describe('CROSS-L2: Today prints a keyword list the way its language joins it', () => {
    it('Arabic joins with «، », English with ", ", whichever comma was typed', () => {
        const ar = load({ lang: 'ar' });
        assert.equal(ar.Page.keywordList('تم, سعر،كورس ,  '), 'تم، سعر، كورس');
        const en = load();
        assert.equal(en.Page.keywordList('price,سعر، course'), 'price, سعر, course');
        assert.equal(en.Page.keywordList(null), '');
    });

    it('the recent table prints it', () => {
        const ar = load({ lang: 'ar' });
        const html = String(ar.Page.renderRecent([{ trigger_keyword: 'تم,سعر', status: 'SUCCESS', timestamp: '2026-11-01T10:00:00Z' }]));
        assert.match(html, /<td dir="auto">تم، سعر<\/td>/);
    });
});
