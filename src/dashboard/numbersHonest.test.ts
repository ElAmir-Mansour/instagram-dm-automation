/**
 * Honest numbers on Results › Numbers (Wave 2: RESULTS-L1, NUM-1, NUM-2b, NUM-6, NUM-7, NUM-9).
 *
 * What these pin, which a screenshot cannot: a rate says what it rests on and holds back below 20 attempts; "People who got the DM"
 * is the delivered people, beside everyone who commented; "Needs you" is the window's own count and is red only above zero; the
 * failure panel names and asks for the chosen range (All = no window); and the keyword table lists every reply, sortable, with
 * accurate `aria-sort`, 10 rows then "Show all N", the "didn't fire" filter, two keywords and "+N", and an Edit action.
 * The REAL shipped files run through `_harness.ts`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Dashboard, type Json } from './_harness.js';

const FILES = ['dashboard/js/charts.js', 'dashboard/js/pages/analytics.js'];

function load(lang: 'ar' | 'en' = 'en'): Dashboard & { A: Json } {
    const h = loadDashboard({ lang, files: FILES, globals: { Admin: { emptyState: (_i: string, title: string) => `<div class="empty-state">${title}</div>` } } });
    return Object.assign(h, { A: h.run('AnalyticsPage') });
}

const plain = (v: unknown): Json => JSON.parse(JSON.stringify(v));
const text = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(/[⁦⁩]/g, '').replace(/\s+/g, ' ').trim();
const outcomes = (delivered: number, by_design: number, actionable: number) => ({ delivered, by_design, actionable, pending: 0, blocked: 0 });

async function renderPage(h: ReturnType<typeof load>, range: string, answers: { stats?: Json; campaigns?: Json[]; failures?: Json }) {
    const calls: Json[] = [];
    const api: Json = {
        getStats: (d: unknown) => { calls.push(['stats', d]); return Promise.resolve(answers.stats ?? {}); },
        getDailyStats: () => Promise.resolve([]),
        getCampaignStats: (d: unknown) => { calls.push(['campaigns', d]); return Promise.resolve(answers.campaigns ?? []); },
        getFailureReasons: (d: unknown) => { calls.push(['failures', d]); return Promise.resolve(answers.failures ?? { days: null, total: 0, reasons: [] }); },
    };
    h.ctx.API = new Proxy(api, { get: (target, prop: string) => target[prop] ?? (() => Promise.reject(new Error(`API.${prop} not stubbed`))) });
    const container = h.el('page-container');
    for (const id of ['analytics-strip', 'analytics-campaigns', 'analytics-failures']) h.el(id);
    h.A.range = range;
    await h.A.render();
    await settle();
    return { page: container.innerHTML as string, calls };
}

const campaign = (i: number, over: Json = {}): Json => ({
    id: `c${i}`, trigger_keyword: `kw${i}`, total_triggers: i, sent_count: i, failed_count: 0, delivered: i, by_design: 0, actionable: 0, pending: 0, blocked: 0, ...over,
});

describe('UI.rateText (RESULTS-L1)', () => {
    it('shows the rate with the counts it rests on', () => {
        const h = load();
        assert.equal(text(h.UI.rateText(58, 69, { min: 20 })), '84% · 58 of 69');
        assert.equal(text(h.UI.rateText(1, 3)), '33% · 1 of 3', 'no minimum: any base above zero');
    });

    it('holds back below the minimum, and for a base of zero', () => {
        const h = load();
        assert.equal(h.UI.rateText(6, 6, { min: 20 }), 'Too few yet for a reliable rate', '100% from 6 is not a rate');
        assert.equal(h.UI.rateText(19, 19, { min: 20 }), 'Too few yet for a reliable rate');
        assert.equal(text(h.UI.rateText(20, 20, { min: 20 })), '100% · 20 of 20', 'the minimum itself is enough');
        assert.equal(h.UI.rateText(0, 0), 'Too few yet for a reliable rate');
        assert.equal(h.UI.rateText('x', 'y'), 'Too few yet for a reliable rate');
    });

    it('speaks Arabic', () => {
        const h = load('ar');
        assert.ok(String(h.UI.rateText(5, 10)).includes('من'));
        assert.equal(h.UI.rateText(1, 1, { min: 20 }), 'العدد قليل بعدُ لنسبة يُعتمد عليها');
    });
});

describe('Numbers — the success-rate tile (NUM-6)', () => {
    it('with 20 or more attempts: coloured, and the counts under the rate', async () => {
        const h = load();
        const { page } = await renderPage(h, '28', { stats: { totalInteractions: 70, successRate: 84, outcomes: outcomes(58, 3, 11) } });
        assert.match(page, /class="stat-value text-warning" id="analytics-success-rate"/);
        assert.match(page, /id="analytics-rate-basis">58 of 69 that could be sent</);
    });

    it('with fewer than 20 attempts: no colour band, and the "too few" line, even at 100%', async () => {
        const h = load();
        const { page } = await renderPage(h, '28', { stats: { totalInteractions: 6, successRate: 100, outcomes: outcomes(6, 0, 0) } });
        assert.match(page, /class="stat-value " id="analytics-success-rate">⁦100%⁩</);
        assert.ok(!/class="stat-value text-[a-z]+" id="analytics-success-rate"/.test(page));
        assert.match(page, /id="analytics-rate-basis">Too few yet for a reliable rate</);
        const low = await renderPage(load(), '28', { stats: { successRate: 10, outcomes: outcomes(1, 0, 9) } });
        assert.ok(!low.page.includes('text-danger" id="analytics-success-rate"'), 'a small, low sample is not red either');
    });

    it('keeps the formula sentence reachable behind "How this is counted"', async () => {
        const h = load();
        const { page } = await renderPage(h, '28', { stats: { successRate: 90, outcomes: outcomes(30, 0, 3) } });
        assert.match(page, /<details class="stat-how">\s*<summary>How this is counted<\/summary>/);
        assert.ok(text(page).includes(h.t('analytics.successRate.definition')));
    });
});

describe('Numbers — people who got the DM (NUM-2b)', () => {
    for (const lang of ['en', 'ar'] as const) {
        it(`counts the delivered people, "of N who commented" under it (${lang})`, async () => {
            const h = load(lang);
            const { page } = await renderPage(h, 'all', { stats: { uniqueUsersReached: 52, uniqueUsersDelivered: 30, outcomes: outcomes(30, 0, 0) } });
            assert.match(page, /id="analytics-people">30</);
            assert.match(page, new RegExp(`id="analytics-people-of">${h.t('analytics.users.of', { n: '52' })}<`));
            assert.ok(text(page).includes(h.t('analytics.users')));
        });
    }

    it('says "People who got the DM" and "of 52 who commented" in English, and never the 52 as the big number', async () => {
        const h = load();
        const { page } = await renderPage(h, 'all', { stats: { uniqueUsersReached: 52, uniqueUsersDelivered: 30, outcomes: outcomes(30, 0, 0) } });
        assert.ok(text(page).includes('People who got the DM'));
        assert.ok(text(page).includes('of 52 who commented'));
        assert.ok(!/id="analytics-people">52</.test(page));
    });

    it('from a server that does not send it yet: a dash, never the commenters as if they were reached', async () => {
        const h = load();
        const { page } = await renderPage(h, 'all', { stats: { uniqueUsersReached: 52, outcomes: outcomes(30, 0, 0) } });
        assert.match(page, /id="analytics-people">—</);
        assert.ok(!page.includes('analytics-people-of'));
    });
});

describe('Numbers — the Needs you tile (NUM-1)', () => {
    it('is the window’s actionable count, red above 0, with a link into the log that carries the range', async () => {
        const h = load();
        const { page } = await renderPage(h, '28', { stats: { outcomes: outcomes(40, 2, 3) } });
        assert.match(page, /class="stat-value text-danger" id="analytics-needs-you">3</);
        assert.match(page, /id="analytics-needs-you-open"[^>]*data-target="activity" data-query="outcome=actionable&amp;range=28"/);
        assert.ok(text(page).includes('Show them in the log'));
        assert.ok(!text(page).includes('Sent today'));
    });

    it('under All the link has no range; at 0 the number is not red and there is nothing to open', async () => {
        const h = load();
        const all = await renderPage(h, 'all', { stats: { outcomes: outcomes(40, 2, 3) } });
        assert.match(all.page, /id="analytics-needs-you-open"[^>]*data-query="outcome=actionable"/);
        const zero = await renderPage(load(), '7', { stats: { outcomes: outcomes(40, 2, 0) } });
        assert.match(zero.page, /class="stat-value" id="analytics-needs-you">0</);
        assert.ok(!zero.page.includes('analytics-needs-you-open'));
    });

    it('speaks Arabic', async () => {
        const h = load('ar');
        const { page } = await renderPage(h, '90', { stats: { outcomes: outcomes(40, 2, 3) } });
        assert.ok(text(page).includes('بحاجة إليك') && text(page).includes('اعرضها في السجل'));
        assert.match(page, /data-query="outcome=actionable&amp;range=90"/);
    });
});

describe('Numbers — the failure panel follows the range (NUM-9)', () => {
    it('asks for the chosen days, titles itself with them, and hands the same range to the log', async () => {
        for (const range of ['7', '28', '90']) {
            const h = load();
            const { page, calls } = await renderPage(h, range, { failures: { days: Number(range), total: 0, reasons: [] } });
            assert.deepEqual(plain(calls.filter((c) => c[0] === 'failures')), [['failures', Number(range)]]);
            assert.match(page, new RegExp(`id="analytics-failures-title">Why DMs fail — last ${range} days<`));
            assert.match(page, new RegExp(`id="analytics-failures-open"[^>]*data-query="outcome=actionable&amp;range=${range}"`));
        }
    });

    it('under All asks for no window, says "all time" (never 30 or 365 days) and links with no range', async () => {
        const h = load();
        const { page, calls } = await renderPage(h, 'all', {});
        assert.deepEqual(plain(calls.filter((c) => c[0] === 'failures')), [['failures', null]], 'no days: the server’s all-time branch');
        assert.match(page, /id="analytics-failures-title">Why DMs fail — all time</);
        assert.ok(!/Why DMs fail — last/.test(page));
        assert.match(page, /id="analytics-failures-open"[^>]*data-query="outcome=actionable"/);
        assert.ok(text(h.A.failuresMarkup({ days: null, total: 0, reasons: [] })).includes('No failed DMs so far.'));
    });

    it('the API client sends days=all for no window, and limit=all with the campaign stats', async () => {
        const sent: string[] = [];
        const fetchStub = async (url: string): Promise<Json> => { sent.push(url); return { ok: true, status: 200, text: async () => '[]' }; };
        const h = loadDashboard({ files: ['dashboard/js/api.js'], globals: { fetch: fetchStub } });
        const API = h.run('API');
        API.token = 't';
        API.getFailureReasons(undefined);
        API.getFailureReasons(90);
        API.getCampaignStats(undefined);
        API.getCampaignStats(28);
        await settle();
        const tail = (suffix: string) => sent.some((u) => u.endsWith(suffix));
        assert.ok(tail('/stats/failures?days=all'));
        assert.ok(tail('/stats/failures?days=90'));
        assert.ok(tail('/stats/campaigns?limit=all'));
        assert.ok(tail('/stats/campaigns?limit=all&days=28'));
    });
});

describe('Numbers — every keyword reply (NUM-7)', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => campaign(i + 1));

    it('is titled "Your keyword replies", and asks for every reply', async () => {
        const h = load();
        const { page } = await renderPage(h, '28', {});
        assert.ok(page.includes('Your keyword replies'));
        assert.ok(!page.includes('Top performing'));
        assert.equal(load('ar').t('analytics.topCampaigns'), 'ردودك التلقائية');
    });

    it('shows 10 rows, then "Show all N" opens the rest without asking the server again', async () => {
        const h = load();
        const { calls } = await renderPage(h, '28', { campaigns: many(25) });
        const host = h.dom.get('analytics-campaigns')!;
        const rowsOf = () => (host.innerHTML.match(/<tr>/g) || []).length - 1;
        assert.equal(rowsOf(), 10);
        assert.match(host.innerHTML, /id="analytics-campaigns-showall"[^>]*>Show all 25</);
        const before = calls.length;
        h.A.showAllCampaigns();
        assert.equal(rowsOf(), 25);
        assert.ok(!host.innerHTML.includes('analytics-campaigns-showall'));
        assert.equal(calls.length, before, 'a local change');
    });

    it('with 10 or fewer replies there is no "Show all"', async () => {
        const h = load();
        await renderPage(h, '28', { campaigns: many(10) });
        assert.ok(!h.dom.get('analytics-campaigns')!.innerHTML.includes('showall'));
    });

    it('sorts by a header, with an accurate aria-sort on each column, and flips on a second press', async () => {
        const h = load();
        const rows = [
            campaign(1, { trigger_keyword: 'low', total_triggers: 1, delivered: 5, actionable: 5 }),
            campaign(2, { trigger_keyword: 'busy', total_triggers: 90, delivered: 1, actionable: 0 }),
            campaign(3, { trigger_keyword: 'mid', total_triggers: 20, delivered: 9, actionable: 1 }),
        ];
        await renderPage(h, '28', { campaigns: rows });
        const host = h.dom.get('analytics-campaigns')!;
        const order = (): string[] => [...host.innerHTML.matchAll(/class="chip chip-accent chip-link"[^>]*>(\w+)</g)].map((m) => m[1]!).slice(0, 3);
        const ariaSorts = (): string[] => [...host.innerHTML.matchAll(/<th scope="col" class="cell-num" aria-sort="(\w+)">/g)].map((m) => m[1]!);
        assert.deepEqual(order(), ['mid', 'low', 'busy'], 'delivered, most first: the default, as before');
        assert.deepEqual(ariaSorts(), ['none', 'descending', 'none', 'none'], 'Triggers, Delivered, Needs you, Success: only the sorted one says so');

        h.A.sortCampaigns({ dataset: { sort: 'triggers' } });
        assert.deepEqual(order(), ['busy', 'mid', 'low']);
        assert.deepEqual(ariaSorts(), ['descending', 'none', 'none', 'none']);
        h.A.sortCampaigns({ dataset: { sort: 'triggers' } });
        assert.deepEqual(order(), ['low', 'mid', 'busy']);
        assert.deepEqual(ariaSorts(), ['ascending', 'none', 'none', 'none']);
        h.A.sortCampaigns({ dataset: { sort: 'actionable' } });
        assert.deepEqual(order(), ['low', 'mid', 'busy'], 'needs you, most first (5, 1, 0)');
        h.A.sortCampaigns({ dataset: { sort: 'nonsense' } });
        assert.deepEqual(ariaSorts(), ['none', 'none', 'descending', 'none'], 'a column that cannot be sorted changes nothing');
    });

    it('sorts by success with the replies that attempted nothing last, whichever way', async () => {
        const h = load();
        const rows = [
            campaign(1, { trigger_keyword: 'never', total_triggers: 0, delivered: 0 }),
            campaign(2, { trigger_keyword: 'good', delivered: 9, actionable: 1 }),
            campaign(3, { trigger_keyword: 'bad', delivered: 1, actionable: 9 }),
        ];
        await renderPage(h, '28', { campaigns: rows });
        const host = h.dom.get('analytics-campaigns')!;
        const order = (): string[] => [...host.innerHTML.matchAll(/class="chip chip-accent chip-link"[^>]*>(\w+)</g)].map((m) => m[1]!).slice(0, 3);
        h.A.sortCampaigns({ dataset: { sort: 'success' } });
        assert.deepEqual(order(), ['good', 'bad', 'never']);
        h.A.sortCampaigns({ dataset: { sort: 'success' } });
        assert.deepEqual(order(), ['bad', 'good', 'never']);
    });

    it('offers "Didn’t fire in this period (N)", and the chip lists only those, even past 10', async () => {
        const h = load();
        const rows = [...many(12), ...Array.from({ length: 11 }, (_, i) => campaign(100 + i, { trigger_keyword: `idle${i}`, total_triggers: 0, delivered: 0 }))];
        await renderPage(h, '28', { campaigns: rows });
        const host = h.dom.get('analytics-campaigns')!;
        assert.match(host.innerHTML, /id="analytics-campaigns-idle"[^>]*aria-pressed="false">Didn&#39;t fire in this period \(11\)<|id="analytics-campaigns-idle"[^>]*aria-pressed="false">Didn't fire in this period \(11\)</);
        h.A.toggleIdleCampaigns();
        assert.match(host.innerHTML, /id="analytics-campaigns-idle"[^>]*aria-pressed="true"/);
        assert.ok(!host.innerHTML.includes('>kw1<'), 'the ones that fired are out');
        assert.match(host.innerHTML, /showall"[^>]*>Show all 11</, 'the count follows the filter');
        h.A.toggleIdleCampaigns();
        assert.match(host.innerHTML, /aria-pressed="false"/);
    });

    it('has no chip when every reply fired', async () => {
        const h = load();
        await renderPage(h, '28', { campaigns: many(3) });
        assert.ok(!h.dom.get('analytics-campaigns')!.innerHTML.includes('analytics-campaigns-idle'));
    });

    it('shows two keywords and "+N", with the whole list on the chip’s label', () => {
        const h = load();
        const markup = String(h.A.campaignsMarkup([campaign(1, { trigger_keyword: 'a, b, c, d, e' }), campaign(2, { trigger_keyword: 'solo' })]));
        assert.ok(markup.includes('>a, b<'), 'the first two');
        assert.match(markup, /analytics-kw-more"> \+3</, 'and how many more');
        assert.ok(markup.includes('aria-label="Show «a, b, c, d, e» interactions in the log"'), 'the full list is the label');
        assert.ok(!markup.includes('>solo +'), 'one keyword has no +N');
        const ar = load('ar');
        assert.ok(String(ar.A.campaignsMarkup([campaign(1, { trigger_keyword: 'س، ص، ع' })])).includes('>س، ص<'), 'Arabic list uses «، »');
    });

    it('gives each row an Edit action to the keyword replies page, in the table and on the card', () => {
        const h = load();
        const table = String(h.A.campaignsMarkup([campaign(1)]));
        assert.match(table, /<a class="btn btn-ghost btn-sm" href="#\/campaigns" aria-label="Edit «kw1»">Edit<\/a>/);
        const card = String(h.A.campaignCardsMarkup([campaign(1)]));
        assert.match(card, /href="#\/campaigns"/);
        assert.equal(load('ar').t('analytics.campaigns.edit'), 'عدّل');
    });

    it('draws cards beside the table for phones, in the Log’s own classes', async () => {
        const h = load();
        await renderPage(h, '28', { campaigns: many(3) });
        const html = h.dom.get('analytics-campaigns')!.innerHTML as string;
        assert.match(html, /<div class="log-table">\s*<table class="data-table outcome-table"/);
        assert.match(html, /<ul class="log-cards campaign-cards"/);
        assert.equal((html.match(/<li class="log-card">/g) || []).length, 3);
        const css = (await import('node:fs')).readFileSync('dashboard/css/styles.css', 'utf8');
        assert.match(css, /@media \(max-width: 768px\)[\s\S]*?\.log-table \{ display: none; \}[\s\S]*?\.log-cards \{ display: flex; \}/);
    });

    it('a window that changes closes the rows and clears the filter, keeping the sort', async () => {
        const h = load();
        await renderPage(h, '28', { campaigns: many(25) });
        h.A.sortCampaigns({ dataset: { sort: 'triggers' } });
        h.A.showAllCampaigns();
        await h.A.render();
        await settle();
        assert.equal(h.A.campaignView.all, false);
        assert.equal(h.A.campaignView.sort, 'triggers');
    });
});
