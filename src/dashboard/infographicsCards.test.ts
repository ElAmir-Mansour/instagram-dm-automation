/**
 * The infographics list: still covers with Play, re-reads only while work runs, cards patched in place, no dead MP4 after posting
 * (UX Wave 3: R2-IG-1, INFOGRAPHICS-L1, R2-IG-3, INFOGRAPHICS-L2).
 *
 * The REAL `infographics.js` and `motion.js` (`Motion.patchList`) in the `_harness.ts` context. The grid the cards are patched into is a small
 * fake with the few members `patchList` uses: what is pinned is which card elements are kept, redrawn or removed, which a screenshot cannot say.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Dashboard, type Json } from './_harness.js';

const ITEM = {
    id: 'i1', headline: 'RAG vs CAG', topic: 'RAG vs CAG', status: 'ready', theme: 'dark', language: 'en', spec: {}, caption: 'x', problems: [], review: null,
    render: { mp4_url: 'https://x.test/api/uploads/mp4', gif_url: 'https://x.test/api/uploads/gif', cover_url: 'https://x.test/api/uploads/cover' },
    mp4_missing: false, cover_missing: false, updated_at: '2026-11-01T10:00:00Z',
};
const GIF = 'src="https://x.test/api/uploads/gif"';

function world(lang: 'ar' | 'en' = 'en', api: Record<string, (...a: Json[]) => unknown> = {}): { h: Dashboard; P: Json } {
    const h = loadDashboard({
        lang,
        files: ['dashboard/js/pages/admin_common.js', 'dashboard/js/pages/infographics.js'],
        globals: { API: new Proxy(api, { get: (t, p: string) => (p in t ? t[p] : () => Promise.reject(new Error(`API.${p} not stubbed`))) }), App: { currentPage: 'infographics', canOperate: () => true } },
    });
    return { h, P: h.run<Json>('InfographicsPage') };
}

describe('a still cover first, the GIF on Play (R2-IG-1)', () => {
    it('shows the cover and a Play button that names the infographic, and does not ask for the GIF', () => {
        for (const lang of ['en', 'ar'] as const) {
            const { h, P } = world(lang);
            const markup = String(P.cardMarkup(ITEM));
            assert.match(markup, /class="ig-cover" src="https:\/\/x\.test\/api\/uploads\/cover"/);
            assert.doesNotMatch(markup, /ig-gif/);
            assert.ok(!markup.includes(GIF), 'no <img> for the GIF before Play: its address appears only in the download link');
            assert.match(markup, /data-action="infographics:togglePlay"/);
            assert.match(markup, /aria-pressed="false"/);
            assert.ok(markup.includes(h.t('infographics.play.aria', { title: 'RAG vs CAG' }).replace(/&/g, '&amp;')), 'its accessible name names the infographic');
            assert.ok(markup.includes(`</i> ${h.t('infographics.play')}</button>`));
            assert.equal(h.t('infographics.play'), lang === 'ar' ? 'شغّل' : 'Play');
            assert.equal(h.t('infographics.pause'), lang === 'ar' ? 'أوقِف مؤقتًا' : 'Pause');
        }
    });

    it('nothing plays by itself, whatever the status, and a new list starts with nothing playing', () => {
        const { P } = world();
        for (const status of ['ready', 'scheduled', 'writing', 'rendering', 'failed']) {
            assert.doesNotMatch(String(P.cardMarkup({ ...ITEM, status })), /ig-gif/, status);
        }
        P.acceptList({ status: 'fulfilled', value: { infographics: [ITEM] } });
        assert.equal(P.playing.size, 0);
    });

    it('Play swaps the cover for the GIF (aria-pressed true, "Pause"); Pause brings the cover back', () => {
        for (const lang of ['en', 'ar'] as const) {
            const { h, P } = world(lang);
            P.items = [{ ...ITEM }];
            const preview = { innerHTML: String(P.previewMarkup(ITEM)) };
            const button = { dataset: { id: 'i1' }, focus() { (button as Json).focused = true; }, closest: () => card };
            const card: Json = { dataset: {}, querySelector: (sel: string) => (sel === '.ig-preview' ? preview : sel.includes('togglePlay') ? button : null) };
            const act = h.UI._actions.infographics.togglePlay;

            act(button);
            assert.match(preview.innerHTML, /class="ig-gif" src="https:\/\/x\.test\/api\/uploads\/gif"/, 'the GIF replaces the cover');
            assert.doesNotMatch(preview.innerHTML, /ig-cover/);
            assert.match(preview.innerHTML, /aria-pressed="true"/);
            assert.ok(preview.innerHTML.includes(`</i> ${h.t('infographics.pause')}</button>`));
            assert.equal((button as Json).focused, true, 'focus goes back to the button');

            act(button);
            assert.match(preview.innerHTML, /class="ig-cover"/);
            assert.doesNotMatch(preview.innerHTML, /ig-gif/);
            assert.match(preview.innerHTML, /aria-pressed="false"/);
        }
    });

    it('where the cover is gone, a plain tile with the title and Play stands in; no <img> points at a gone file', () => {
        const { h, P } = world();
        for (const gone of [{ cover_missing: true }, { render: { ...ITEM.render, cover_url: '' } }]) {
            const markup = String(P.cardMarkup({ ...ITEM, ...gone }));
            assert.match(markup, /class="ig-tile"[^>]*><span class="ig-tile-title" dir="auto">RAG vs CAG<\/span>/);
            assert.doesNotMatch(markup, /ig-cover/);
            assert.doesNotMatch(markup, /<img/);
            assert.ok(markup.includes(`</i> ${h.t('infographics.play')}</button>`), 'the tile still has Play');
        }
    });
});

describe('no dead MP4 after posting (INFOGRAPHICS-L2)', () => {
    it('a removed MP4 has no download and the card says so, in English and Arabic', () => {
        for (const [lang, line] of [['en', 'MP4 removed after posting; the GIF stays.'], ['ar', 'حُذف ملف MP4 بعد النشر، ويبقى ملف GIF.']] as const) {
            const { h, P } = world(lang);
            const gone = String(P.cardMarkup({ ...ITEM, status: 'scheduled', mp4_missing: true }));
            assert.doesNotMatch(gone, /\.mp4"/, 'no MP4 download');
            assert.ok(gone.includes('-dark.gif"'), 'the GIF download stays');
            assert.ok(gone.includes(line));
            assert.equal(h.t('infographics.mp4Removed'), line);
            const kept = String(P.cardMarkup(ITEM));
            assert.match(kept, /-dark\.mp4"/);
            assert.ok(!kept.includes(line));
        }
    });

    it('a single-row answer keeps what the list said about the same files', () => {
        const { P } = world();
        P.items = [{ ...ITEM, mp4_missing: true, cover_missing: true }];
        P.paintList = () => {};
        P.put({ ...ITEM, mp4_missing: undefined, cover_missing: undefined, headline: 'New' });
        assert.deepEqual([P.items[0].mp4_missing, P.items[0].cover_missing], [true, true]);
        P.put({ ...ITEM, render: { ...ITEM.render, mp4_url: 'https://x.test/api/uploads/other' }, mp4_missing: undefined });
        assert.equal(P.items[0].mp4_missing, undefined, 'another file: nothing is claimed about it');
    });
});

describe('coming back to the tab re-reads only while work runs (INFOGRAPHICS-L1)', () => {
    function visits(items: Json[], state = 'visible'): number {
        const { h, P } = world();
        P.items = items;
        let reads = 0;
        P.poll = () => { reads += 1; };
        P.bindVisibility(P._seq);
        h.document.visibilityState = state;
        h.fire('document', 'visibilitychange');
        return reads;
    }

    it('reads nothing when every card is ready, scheduled or failed', () => {
        assert.equal(visits([{ ...ITEM }, { ...ITEM, id: 'b', status: 'scheduled' }, { ...ITEM, id: 'c', status: 'failed' }]), 0);
        assert.equal(visits([]), 0);
    });

    it('reads once when a card is writing or rendering, and not while the tab is hidden', () => {
        assert.equal(visits([{ ...ITEM }, { ...ITEM, id: 'b', status: 'writing' }]), 1);
        assert.equal(visits([{ ...ITEM, status: 'rendering' }]), 1);
        assert.equal(visits([{ ...ITEM, status: 'rendering' }], 'hidden'), 0);
    });
});

// ─── The grid: a fake with what Motion.patchList uses ──────────────────────────

class Card {
    dataset: Record<string, string> = {};
    className = '';
    innerHTML = '';
    isConnected = true;
    parentNode: Grid | null = null;
    focusInside: unknown = null;
    openDetails = false;
    contains(node: unknown): boolean { return node !== null && node === this.focusInside; }
    querySelector(sel: string): unknown { return sel === 'details[open]' && this.openDetails ? {} : null; }
    remove(): void { if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; this.isConnected = false; }
    get nextElementSibling(): Card | null { const c = this.parentNode!.children; return c[c.indexOf(this) + 1] ?? null; }
}
class Grid {
    children: Card[] = [];
    get firstElementChild(): Card | null { return this.children[0] ?? null; }
    contains(node: unknown): boolean { return this.children.some((c) => c.contains(node)); }
    insertBefore(el: Card, ref: Card | null): void {
        const at = this.children.indexOf(el);
        if (at !== -1) this.children.splice(at, 1);
        this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, el);
        el.parentNode = this;
    }
}

function paintedGrid(items: Json[]): { h: Dashboard; P: Json; grid: Grid } {
    const { h, P } = world();
    const grid = new Grid();
    h.document.createElement = () => new Card();
    h.dom.set('ig-grid', grid as unknown as never);
    h.el('ig-list');
    h.el('ig-worker');
    P.items = items;
    P.paintList();
    return { h, P, grid };
}
const byKey = (grid: Grid, id: string): Card => grid.children.find((c) => c.dataset.rowKey === id)!;

describe('cards are patched in place (R2-IG-3)', () => {
    it('a re-read with nothing changed touches no card: the elements, and so their <img> and a playing GIF, stay', () => {
        const { P, grid } = paintedGrid([{ ...ITEM }, { ...ITEM, id: 'b' }]);
        const [a, b] = grid.children;
        a!.innerHTML += '<!--the img node-->';
        P.acceptList({ status: 'fulfilled', value: { infographics: [{ ...ITEM }, { ...ITEM, id: 'b' }] } });
        P.paintList();
        assert.deepEqual(grid.children, [a, b], 'the same elements');
        assert.ok(a!.innerHTML.endsWith('<!--the img node-->'), 'not rewritten');
        assert.ok(a!.innerHTML.includes('ig-cover'));
    });

    it('a card whose content moved is redrawn and the others are not', () => {
        const { P, grid } = paintedGrid([{ ...ITEM, status: 'rendering', render: null }, { ...ITEM, id: 'b' }]);
        const b = byKey(grid, 'b');
        b.innerHTML += '<!--kept-->';
        P.items = [{ ...ITEM, status: 'ready' }, { ...ITEM, id: 'b' }];
        P.paintList();
        assert.ok(byKey(grid, 'i1').innerHTML.includes('ig-cover'), 'the finished card now shows its cover');
        assert.ok(b.innerHTML.endsWith('<!--kept-->'));
    });

    it('a card with focus in it is not redrawn, and catches up when the person acts on it (force)', () => {
        const { h, P, grid } = paintedGrid([{ ...ITEM, status: 'failed', error: 'x' }]);
        const card = byKey(grid, 'i1');
        const button = {};
        card.focusInside = button;
        h.document.activeElement = button as never;
        card.innerHTML = '<!--held-->';
        P.items = [{ ...ITEM, status: 'ready' }];
        P.paintList();
        assert.equal(card.innerHTML, '<!--held-->', 'focus stays where it is');
        assert.equal(P._deferred, true, 'and the page knows the card is behind');
        P.paintList({ force: 'i1' });
        assert.ok(card.innerHTML.includes('ig-cover'), 'the answer to the person\'s own action shows');
    });

    it('a card with an open "Likely comments" is left alone, then updated once it is closed', () => {
        const { P, grid } = paintedGrid([{ ...ITEM, headline: 'Old' }]);
        const card = byKey(grid, 'i1');
        card.openDetails = true;
        card.innerHTML = '<!--open-->';
        P.items = [{ ...ITEM, headline: 'New' }];
        P.paintList();
        assert.equal(card.innerHTML, '<!--open-->');
        card.openDetails = false;
        P.paintList();
        assert.ok(card.innerHTML.includes('New'));
    });

    it('a new card is added, a deleted one is removed, and a card\'s Play state survives a patch', () => {
        const { P, grid } = paintedGrid([{ ...ITEM }]);
        P.playing.add('i1');
        P.items = [{ ...ITEM }];
        P.paintList(); // Play was pressed outside a card here: the signature moved, so the card shows the GIF
        assert.match(byKey(grid, 'i1').innerHTML, /class="ig-gif"/);
        P.items = [{ ...ITEM }, { ...ITEM, id: 'b' }];
        P.paintList();
        assert.equal(grid.children.length, 2);
        assert.match(byKey(grid, 'i1').innerHTML, /class="ig-gif"/, 'still playing after the patch that added a card');
        P.items = [{ ...ITEM, id: 'b' }];
        P.paintList();
        assert.deepEqual(grid.children.map((c) => c.dataset.rowKey), ['b']);
    });

    it('a poll\'s cards carry their key from the first paint, so the first patch recognises them', async () => {
        const { P } = world('en');
        const markup = String(P.cardMarkup(ITEM));
        assert.match(markup, /data-row-key="i1" data-row-sig="[^"]+"/);
        await settle(1);
    });
});
