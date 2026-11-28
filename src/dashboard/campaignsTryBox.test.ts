/**
 * "Try a comment" (R1-K2) and the Arabic keyword list on the card (CROSS-L2, campaigns part).
 *
 * The REAL `dashboard/js/pages/campaigns.js` in the shared `node:vm` harness, in both languages. `API.tryCampaign` is a stub that records
 * what the box sends: the box writes and sends nothing itself, so what it asks and how it words the answer is all there is to check.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeEl, loadDashboard, settle, type Json } from './_harness.js';

const text = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const plain = (value: unknown): Json => JSON.parse(JSON.stringify(value));

function load(lang: 'ar' | 'en', api: Json = {}) {
    const h = loadDashboard({
        lang,
        files: ['dashboard/js/pages/campaigns.js'],
        globals: { API: { token: 't', ...api }, App: { canOperate: () => true } },
    });
    return { h, page: h.run('CampaignsPage') as Json, t: h.t };
}

/** The page's box: a comment field, a post field and the result region. */
function pageBox(h: Json, fields: { comment: string; post?: string }) {
    const comment = h.el('campaign-try-comment-page');
    comment.value = fields.comment;
    const post = h.el('campaign-try-post-page');
    post.value = fields.post ?? '';
    const result = h.el('campaign-try-result-page');
    return { comment, post, result, button: { closest: () => null } };
}

/** The editor's box inside an open editor: the form's fields (keywords, mode, post, DM, public reply) as the page reads them. */
function dialogBox(h: Json, fields: { comment: string; keywords: string; mode?: string; post?: string; dm?: string; pub?: string; id?: string | null }) {
    const form = new FakeEl('campaign-form', 'form');
    form.dataset = fields.id === null ? {} : { id: fields.id ?? 'c-self' };
    const byId: Record<string, Json> = {
        '#campaign-trigger': { value: fields.keywords },
        '#campaign-match-mode': { value: fields.mode ?? 'word' },
        '#campaign-post-id': { value: fields.post ?? '' },
        '#campaign-dm': { value: fields.dm ?? '' },
        '#campaign-public': { value: fields.pub ?? '' },
    };
    (form as Json).querySelector = (selector: string) => byId[selector] ?? null;
    h.dom.set('campaign-form', form);
    const comment = h.el('campaign-try-comment-dialog');
    comment.value = fields.comment;
    const result = h.el('campaign-try-result-dialog');
    return { form, comment, result, button: { closest: () => ({ dataset: { tryScope: 'dialog' } }) } };
}

const winnerOf = (id: string, keywords: string[], matched = keywords[0]!) => ({
    normalized: 'x', winner: { id, keywords, matched, matchMode: 'word', reason: 'only_match' }, draftMatches: id === 'draft', nearMisses: [],
});

const SAVED = {
    id: 'c-1', trigger_keyword: 'دورة, الدورة', dm_template: 'هلا {username}[SPLIT]هذا الرابط', public_reply_template: 'تم الإرسال {username}|وصلتك الرسالة',
};

for (const lang of ['ar', 'en'] as const) {
    describe(`Try a comment on the page (${lang})`, () => {
        it('sends { comment, postId } and nothing else when no post is named, shows the winner, its DM bubbles and one sample public reply', async () => {
            const calls: Json[] = [];
            const { h, page, t } = load(lang, { tryCampaign: async (body: Json) => { calls.push(body); return winnerOf('c-1', ['دورة', 'الدورة']); } });
            page.campaigns = [SAVED];
            const box = pageBox(h, { comment: '  ابغى الدورة  ' });
            await page.runTry(box.button);
            await settle();
            assert.deepEqual(plain(calls), [{ comment: 'ابغى الدورة' }], 'trimmed; no postId, no draft');
            const said = box.result.innerHTML;
            assert.ok(said.includes(t('campaigns.tryBox.got', { keywords: '⁨' + (lang === 'ar' ? 'دورة، الدورة' : 'دورة, الدورة') + '⁩' })), said);
            assert.match(said, /data-try="winner"/);
            assert.equal((said.match(/class="sandbox-bubble bubble-bot"/g) || []).length, 3, 'two DM bubbles and one sample public reply');
            assert.ok(said.includes('هلا @username') && said.includes('هذا الرابط'), 'one bubble per [SPLIT] part, {username} filled');
            assert.ok(said.includes('تم الإرسال @username'), 'the first public variant');
            assert.equal(said.includes('وصلتك الرسالة'), false, 'one sample, not every variant');
            assert.ok(text(said).includes(t('campaigns.tryBox.dm')) && text(said).includes(t('campaigns.tryBox.public')));
            assert.equal(/campaigns\.tryBox\./.test(text(said)), false, 'no raw key');
        });

        it('names the post when one is typed', async () => {
            const calls: Json[] = [];
            const { h, page } = load(lang, { tryCampaign: async (body: Json) => { calls.push(body); return winnerOf('c-1', ['دورة']); } });
            page.campaigns = [SAVED];
            await page.runTry(pageBox(h, { comment: 'دورة', post: ' 1784 ' }).button);
            assert.deepEqual(plain(calls), [{ comment: 'دورة', postId: '1784' }]);
        });

        it('says so when no keyword reply answers', async () => {
            const { h, page, t } = load(lang, { tryCampaign: async () => ({ normalized: 'x', winner: null, draftMatches: false, nearMisses: [] }) });
            const box = pageBox(h, { comment: 'مرحبا' });
            await page.runTry(box.button);
            assert.match(box.result.innerHTML, /data-try="none"/);
            assert.ok(text(box.result.innerHTML).includes(t('campaigns.tryBox.none')));
            assert.equal(box.result.innerHTML.includes('data-try="winner"'), false);
        });

        it('a near miss says which word nearly matched; a saved reply offers its editor, not Also add', async () => {
            const { h, page, t } = load(lang, {
                tryCampaign: async () => ({ normalized: 'x', winner: null, draftMatches: false, nearMisses: [{ id: 'c-1', keyword: 'دورة', why: 'word_mode' }] }),
            });
            page.campaigns = [SAVED];
            const box = pageBox(h, { comment: 'ابغى الدورة' });
            await page.runTry(box.button);
            const said = box.result.innerHTML;
            assert.ok(said.includes(t('campaigns.tryBox.almost', { typed: '⁨الدورة⁩', keyword: '⁨دورة⁩' })), said);
            assert.match(said, /data-try-near="saved"/);
            assert.match(said, /data-action="campaigns:editOther"/);
            assert.equal(said.includes('campaigns:addKeywordForm'), false);
        });

        it('a failure is said as UI.errorText says it (translated when a pattern names it), inside the result region', async () => {
            const err = new Error('Failed to fetch');
            const { h, page } = load(lang, { tryCampaign: async () => { throw err; } });
            const box = pageBox(h, { comment: 'دورة' });
            await page.runTry(box.button);
            const sentence = String(h.UI.errorText(err).sentence);
            assert.ok(sentence.length > 0);
            assert.ok(text(box.result.innerHTML).includes(text(sentence)), box.result.innerHTML);
            assert.match(box.result.innerHTML, /text-warning/);
            assert.equal(box.result.innerHTML.includes('data-try="winner"'), false);
        });

        it('an empty comment asks nothing and says to type one', async () => {
            const calls: Json[] = [];
            const { h, page, t } = load(lang, { tryCampaign: async (body: Json) => { calls.push(body); return winnerOf('c-1', ['x']); } });
            const box = pageBox(h, { comment: '   ' });
            await page.runTry(box.button);
            assert.equal(calls.length, 0);
            assert.ok(text(box.result.innerHTML).includes(t('campaigns.tryBox.empty')));
        });
    });

    describe(`Try a comment in the editor (${lang})`, () => {
        it('sends the unsaved form as the draft, on the post the draft is tied to, and tells the draft\'s own messages', async () => {
            const calls: Json[] = [];
            const { h, page, t } = load(lang, { tryCampaign: async (body: Json) => { calls.push(body); return winnerOf('draft', ['دورة']); } });
            const box = dialogBox(h, { comment: 'ابغى دورة', keywords: 'دورة', mode: 'word', post: '1784', dm: 'رسالة جديدة {username}', pub: 'ردّ جديد', id: 'c-self' });
            await page.runTry(box.button);
            await settle();
            assert.deepEqual(plain(calls), [{
                comment: 'ابغى دورة', postId: '1784',
                draft: { id: 'c-self', trigger_keyword: 'دورة', match_mode: 'word', post_id: '1784', is_active: true },
            }]);
            const said = box.result.innerHTML;
            assert.ok(said.includes(t('campaigns.tryBox.got', { keywords: '⁨دورة⁩' })));
            assert.ok(said.includes('رسالة جديدة @username') && said.includes('ردّ جديد'), 'from the form, not from a saved reply');
        });

        it('a new reply has no id and no post; Also add puts the word that nearly matched into the keyword field', async () => {
            const calls: Json[] = [];
            const { h, page, t } = load(lang, {
                tryCampaign: async (body: Json) => {
                    calls.push(body);
                    return { normalized: 'x', winner: null, draftMatches: false, draftMissReason: 'word_mode', nearMisses: [{ id: 'draft', keyword: 'دورة', why: 'word_mode' }] };
                },
            });
            const box = dialogBox(h, { comment: 'ابغى الدورة', keywords: 'دورة', id: null });
            await page.runTry(box.button);
            assert.deepEqual(plain(calls[0].draft), { id: null, trigger_keyword: 'دورة', match_mode: 'word', post_id: null, is_active: true });
            assert.equal('postId' in calls[0], false);
            const said = box.result.innerHTML;
            assert.ok(said.includes(t('campaigns.tryBox.almost', { typed: '⁨الدورة⁩', keyword: '⁨دورة⁩' })), said);
            assert.match(said, /data-try-near="draft"/);
            assert.match(said, /data-action="campaigns:addKeywordForm"/);
            assert.match(said, /data-form="الدورة"/);
            assert.ok(text(said).includes(t('campaigns.forms.add', { form: '⁨الدورة⁩' })), 'the existing Also add label');
            assert.equal(said.includes('data-try="draft-miss"'), false, 'the near miss already says why');
        });

        it('says why the unsaved reply would not answer when it is outranked', async () => {
            const { h, page, t } = load(lang, {
                tryCampaign: async () => ({ ...winnerOf('c-1', ['دورة']), draftMatches: false, draftMissReason: 'shadowed' }),
            });
            page.campaigns = [SAVED];
            const box = dialogBox(h, { comment: 'دورة', keywords: 'دورة' });
            await page.runTry(box.button);
            assert.match(box.result.innerHTML, /data-try="draft-miss"/);
            assert.ok(text(box.result.innerHTML).includes(t('campaigns.tryBox.draft.shadowed')));
        });
    });
}

describe('the box itself', () => {
    it('is a polite live region in both places, with the box in the toolbar page and in both editors', () => {
        const { page } = load('en');
        for (const scope of ['page', 'dialog']) {
            const markup = String(page.tryBox(scope));
            assert.match(markup, new RegExp(`id="campaign-try-result-${scope}" aria-live="polite"`));
            assert.match(markup, /data-action="campaigns:runTry"/);
            assert.match(markup, /data-keydown="campaigns:tryKey"/);
        }
        assert.equal(String(page.tryBox('dialog')).includes('campaign-try-post-dialog'), false, 'the editor takes its post from the form');
        const source = String(h_source());
        assert.equal((source.match(/\$\{this\.tryBox\('dialog'\)\}/g) || []).length, 2, 'the create editor and the edit editor');
        assert.ok(source.includes("this.tryBox('page')"));
    });

    it('titles it «Try a comment» / «جرّب تعليقًا»', () => {
        assert.ok(text(load('en').page.tryBox('page')).includes('Try a comment'));
        assert.ok(text(load('ar').page.tryBox('page')).includes('جرّب تعليقًا'));
    });

    it('Enter runs the try and is kept from submitting the form behind it', async () => {
        const calls: Json[] = [];
        const { h, page } = load('en', { tryCampaign: async (body: Json) => { calls.push(body); return winnerOf('c-1', ['x']); } });
        pageBox(h, { comment: 'دورة' });
        let prevented = 0;
        page.tryKey({ closest: () => null }, { key: 'a', preventDefault: () => { prevented++; } });
        assert.equal(calls.length + prevented, 0, 'other keys do nothing');
        page.tryKey({ closest: () => null }, { key: 'Enter', preventDefault: () => { prevented++; } });
        await settle();
        assert.equal(prevented, 1);
        assert.equal(calls.length, 1);
        assert.ok(Object.keys(h.run('UI._actions.campaigns') as Json).includes('tryKey'));
        assert.ok(Object.keys(h.run('UI._actions.campaigns') as Json).includes('runTry'));
    });

    it('an answer that comes back after a newer try is dropped', async () => {
        let release!: (v: Json) => void;
        const first = new Promise<Json>((r) => { release = r; });
        const queue = [first, Promise.resolve(winnerOf('c-1', ['دورة']))];
        const { h, page } = load('en', { tryCampaign: () => queue.shift() });
        page.campaigns = [SAVED];
        const box = pageBox(h, { comment: 'دورة' });
        const slow = page.runTry(box.button);
        await page.runTry(box.button);
        release({ normalized: 'x', winner: null, draftMatches: false, nearMisses: [] });
        await slow;
        assert.match(box.result.innerHTML, /data-try="winner"/, 'the late "no reply" did not overwrite the newer answer');
    });
});

describe('the card\'s keyword list (CROSS-L2)', () => {
    const card = { id: 'c-1', trigger_keyword: 'دورة، دورة, بايثون', dm_template: 'x', is_active: true, match_mode: 'word' };
    it('the screen-reader label joins with «، » in Arabic, splitting on both commas', () => {
        const markup = String(load('ar').page.renderCard(card));
        assert.ok(markup.includes('<span dir="auto">دورة، دورة، بايثون</span>'), markup);
        assert.equal(markup.includes('دورة, دورة'), false);
    });
    it('and with ", " in English', () => {
        const markup = String(load('en').page.renderCard(card));
        assert.ok(markup.includes('<span dir="auto">دورة, دورة, بايثون</span>'), markup);
    });
});

import { readFileSync } from 'node:fs';
function h_source(): string { return readFileSync('dashboard/js/pages/campaigns.js', 'utf8'); }
