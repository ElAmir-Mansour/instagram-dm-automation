/**
 * The Log's date chips and its address (LOG-1, LOG-L1): each chip sends `since`, Today starts at midnight in the WORKSPACE's zone, the
 * count names the window, every change writes the view into the address, a reload restores it, and a link from Numbers lands on its chip.
 * The REAL `activity.js` in the shared harness; no network, so `API` is a recorder.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

// 28 Nov 2026, 22:30 UTC = 01:30 on 29 Nov in Kuwait (UTC+3): the workspace's today is not the device's.
const NOW = Date.parse('2026-11-28T22:30:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

/**
 * The dashboard runs in a `vm` with its own `Date`, which `mock.timers` cannot reach: the page is given a Date whose "now" is pinned.
 * Everything else about it (parsing, formatting, `Date.UTC`) is the real one.
 */
class PinnedDate extends Date {
    constructor(...args: unknown[]) {
        if (args.length === 0) super(NOW);
        else super(...(args as [number]));
    }
    static now(): number { return NOW; }
}

function rig(hash = '', lang: 'en' | 'ar' = 'en') {
    const asked: Json[] = [];
    const exported: Json[] = [];
    const API = {
        token: 't',
        getInteractions: (params: Json) => { asked.push({ ...params }); return Promise.resolve({ data: [], pagination: { total: 23, page: params.page, totalPages: 3 } }); },
        getCampaigns: () => Promise.resolve([]),
        exportInteractions: (params: Json) => { exported.push({ ...params }); return Promise.resolve(); },
    };
    const h = loadDashboard({ lang, app: true, hash, files: ['dashboard/js/pages/activity.js'], globals: { API, Date: PinnedDate } });
    h.UI.setZone('Asia/Kuwait');
    const container = h.el('page-container');
    const page: Json = h.run('ActivityPage');
    return { h, asked, exported, container, page };
}

describe('Log date chips', () => {
    it('draws Today, 7, 28, 90 days and All, All pressed by default', async () => {
        const { page, container, asked } = rig();
        await page.render();
        await settle();
        const html = container.innerHTML;
        for (const id of ['today', '7', '28', '90', 'all']) assert.match(html, new RegExp(`id="activity-range-${id}"`));
        assert.match(html, /id="activity-range-all"[^>]*aria-pressed="true"/s);
        assert.match(html, /id="activity-range-7"[^>]*aria-pressed="false"/s);
        assert.equal(asked[0].since, undefined, 'All sends no since');
    });

    it('a chip sends since: now minus N days, and presses itself', async () => {
        const { page, container, asked } = rig();
        await page.render();
        for (const [r, days] of [['7', 7], ['28', 28], ['90', 90]] as const) {
            page.setRange(r);
            await settle();
            assert.equal(asked.at(-1).since, new Date(NOW - days * DAY).toISOString(), `${r} days`);
            assert.match(container.innerHTML, new RegExp(`id="activity-range-${r}"[^>]*aria-pressed="true"`, 's'));
            assert.equal(asked.at(-1).page, 1);
        }
        page.setRange('');
        await settle();
        assert.equal(asked.at(-1).since, undefined);
    });

    it("Today starts at midnight in the workspace's zone, not the device's or UTC", async () => {
        const { page, asked } = rig();
        await page.render();
        page.setRange('today');
        await settle();
        // Kuwait's 29 Nov 00:00 is 28 Nov 21:00 UTC.
        assert.equal(asked.at(-1).since, '2026-11-28T21:00:00.000Z');
    });

    it('the count names the window, in both languages', async () => {
        const en = rig();
        await en.page.render();
        en.page.setRange('7');
        await settle();
        assert.match(en.container.innerHTML, /23 results in the last 7 days/);
        en.page.setRange('today');
        await settle();
        assert.match(en.container.innerHTML, /23 results today</, 'never "results in today"');
        en.page.setRange('');
        await settle();
        assert.match(en.container.innerHTML, /23 results</);

        const ar = rig('', 'ar');
        await ar.page.render();
        ar.page.setRange('7');
        await settle();
        assert.match(ar.container.innerHTML, /23 نتيجة خلال آخر 7 أيام/);
        ar.page.setRange('today');
        await settle();
        assert.match(ar.container.innerHTML, /23 نتيجة اليوم</);
    });

    it('the export carries the same since', async () => {
        const { page, exported } = rig();
        await page.render();
        page.setRange('28');
        await settle();
        await page.handleExport({ setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {} }, dataset: {}, disabled: false, innerHTML: '', textContent: '', querySelector: () => null });
        assert.equal(exported.at(-1).since, new Date(NOW - 28 * DAY).toISOString());
    });

    it('Clear filters also clears the chip', async () => {
        const { page, asked } = rig();
        await page.render();
        page.setRange('7');
        await settle();
        page.clearFilters();
        await settle();
        assert.equal(page.currentRange, '');
        assert.equal(asked.at(-1).since, undefined);
    });
});

describe('Log address', () => {
    it('writes every filter, search, chip and page into the address, and nothing for an unfiltered log', async () => {
        const { h, page } = rig();
        await page.render();
        await settle();
        assert.equal(h.replaced.at(-1), '/dashboard#/activity');
        page.handleFilter('actionable'); await settle();
        page.handlePlatformFilter('instagram'); await settle();
        page.handleCampaignFilter('7'); await settle();
        page.setRange('7'); await settle();
        assert.equal(h.replaced.at(-1), '/dashboard#/activity?outcome=actionable&campaign=7&platform=instagram&range=7');
        page.currentSearch = 'sara'; page.currentPage = 1;
        page.goToPage(2); await settle();
        assert.equal(h.replaced.at(-1), '/dashboard#/activity?outcome=actionable&campaign=7&platform=instagram&search=sara&range=7&page=2');
        page.clearFilters(); await settle();
        assert.equal(h.replaced.at(-1), '/dashboard#/activity');
    });

    it('a reload on the written address restores the same view', async () => {
        const first = rig();
        await first.page.render();
        first.page.handleFilter('actionable'); first.page.setRange('28'); await settle();
        const address = first.h.location.hash;
        assert.match(address, /range=28/);

        const second = rig(address);
        await second.page.render();
        await settle();
        assert.equal(second.page.currentOutcome, 'actionable');
        assert.equal(second.page.currentRange, '28');
        assert.equal(second.asked[0].outcome, 'actionable');
        assert.equal(second.asked[0].since, new Date(NOW - 28 * DAY).toISOString());
        assert.match(second.container.innerHTML, /id="activity-range-28"[^>]*aria-pressed="true"/s);
    });

    it('a link from Numbers lands on its chip, and the address keeps it', async () => {
        for (const r of ['today', '7', '28', '90']) {
            const { h, page, container } = rig(`#/activity?outcome=actionable&range=${r}`);
            await page.render();
            await settle();
            assert.equal(page.currentRange, r);
            assert.match(container.innerHTML, new RegExp(`id="activity-range-${r}"[^>]*aria-pressed="true"`, 's'));
            assert.equal(h.replaced.at(-1), `/dashboard#/activity?outcome=actionable&range=${r}`);
        }
    });

    it('an unknown range is All, and a link clears the filters it does not name', async () => {
        const { page } = rig('#/activity?outcome=actionable&range=forever');
        page.currentPlatform = 'facebook';
        await page.render();
        assert.equal(page.currentRange, '');
        assert.equal(page.currentPlatform, '');
    });
});
