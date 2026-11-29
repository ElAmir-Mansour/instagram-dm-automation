/**
 * The Knowledge base page (dashboard/js/pages/knowledge.js, K1): the real shipped file in a `node:vm` context (src/dashboard/_harness.ts) with a fake DOM and a stub `API`.
 *
 * What is pinned, because a screenshot cannot check it:
 *   - who sees what: a viewer reads and searches (no upload, paste, delete or visibility button, and one line saying so); an operator adds and deletes; the owner also reviews and
 *     decides who sees a document;
 *   - what a document shows: its status and the plain reason in both languages, who may see it, the personal data as COUNTS by kind and never a value, the passages to check;
 *   - what is sent: the upload is sign → PUT → confirm, in that order, and a file that cannot be read is refused before anything is sent; pasted text; the search; a delete only
 *     after the confirmation; "make public" opens the review while the personal data is unconfirmed instead of asking the server for a refusal;
 *   - hostile text from a document (a title, a passage) is escaped, never markup;
 *   - polling stops when nothing is waiting, when the tab is hidden, when the page is left, and never starts for a document that has waited two days;
 *   - the shell: the route, the sidebar item, the page title, the stylesheet's logical properties, and every key the page uses in both dictionaries.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const PAGE = 'dashboard/js/pages/knowledge.js';
const BIDI = /[⁦⁧⁨⁩​]/g;
const plain = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(BIDI, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const json = <T = Json>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;

const NOW = Date.now();
const doc = (over: Json = {}): Json => ({
    id: 'd1', title: 'Registration terms', source_kind: 'file', mime: 'text/plain', bytes: 2048, visibility: 'staff', status: 'ready', status_reason: null,
    status_at: new Date(NOW).toISOString(), lang: 'en', pages: null, tokens: 300, chunk_count: 4, pii: {}, pii_confirmed: false, flagged_passages: 0, expires_on: null,
    version: 1, live_version: 1, uploaded_by: 'u1', created_at: new Date(NOW - 3600_000).toISOString(), updated_at: new Date(NOW).toISOString(), ready_at: new Date(NOW).toISOString(), ...over,
});
const answerOf = (documents: Json[], over: Json = {}): Json => ({ documents, totals: { documents: documents.length, ready: documents.filter((d) => d.status === 'ready').length, passages: 4, bytes: 2048 }, limits: { upload_cap_mb: 25 }, ...over });
const hit = (over: Json = {}): Json => ({ id: 'p1', doc_id: 'd1', title: 'Registration terms', heading_path: 'Dates', page_from: null, snippet: 'Registration opens on Sunday.', truncated: false, visibility: 'staff', score: 1, flagged: false, cleared: false, updated_at: new Date(NOW).toISOString(), ...over });

interface Rig {
    h: ReturnType<typeof loadDashboard>;
    P: Json;
    container: Json;
    calls: Array<{ method: string; args: Json[] }>;
    toasts: string[];
    confirms: Json[];
    api: Record<string, (...args: Json[]) => unknown>;
    puts: Array<{ upload: Json; name: string }>;
}

function rig(options: { lang?: 'ar' | 'en'; role?: 'owner' | 'operator' | 'viewer'; docs?: Json[]; over?: Json } = {}): Rig {
    const role = options.role ?? 'owner';
    const calls: Rig['calls'] = [];
    const state = { docs: options.docs ?? [doc()] };
    const api: Rig['api'] = {
        getKbDocuments: async () => json(answerOf(state.docs)),
        searchKb: async () => ({ hits: [], words: 1 }),
        signKbUpload: async (data: Json) => ({ document: doc({ id: 'new1', title: String(data.filename), status: 'uploading' }), upload: { url: 'https://r2.test/kb/x?sig=1', method: 'PUT', headers: { 'content-type': 'text/plain' } } }),
        confirmKbUpload: async () => ({ document: doc({ id: 'new1', status: 'queued' }) }),
        pasteKbText: async () => ({ document: doc({ id: 'new2', status: 'queued' }) }),
        deleteKbDocument: async () => ({ deleted: true, passages: 4 }),
        setKbVisibility: async (id: string, visibility: string) => { state.docs = state.docs.map((d) => (d.id === id ? { ...d, visibility } : d)); return { document: state.docs[0] }; },
        reviewKbDocument: async () => ({ confirmed: true, cleared: 0 }),
        getKbPassages: async () => ({ passages: [] }),
        getKbPassage: async () => ({ passage: { id: 'p1', title: 'Registration terms', heading_path: 'Dates', page_from: null, text: 'Registration opens on Sunday.' } }),
        getKbLink: async () => ({ url: 'https://r2.test/kb/x?sig=2', expires_in_seconds: 300 }),
        ...(options.over ?? {}),
    };
    const API = new Proxy(api, {
        get: (target, prop: string) => (prop === 'token' ? 'tok' : (...args: Json[]) => {
            calls.push({ method: prop, args: json(args) });
            if (!(prop in target)) return Promise.reject(new Error(`API.${prop} is not stubbed`));
            return target[prop]!(...args);
        }),
    });
    const App = { currentPage: 'knowledge', canAdminister: () => role === 'owner', canOperate: () => role !== 'viewer', loadPageModule: async () => null };
    // The browser's FormData over a fake form that carries its fields: `new FormData(form).get(name)`.
    class FormData { constructor(private form: Json) {} get(name: string): unknown { return this.form.fields[name] ?? null; } }
    const h = loadDashboard({ lang: options.lang ?? 'en', files: [PAGE], globals: { API, App, FormData } });
    const toasts: string[] = [];
    const confirms: Json[] = [];
    h.UI.toast = (message: string): void => { toasts.push(String(message)); };
    h.UI.confirm = (o: Json): void => { confirms.push(o); };
    h.UI.showModal = (markup: unknown): void => { h.el('modal-content').innerHTML = String(markup); };
    const P = h.run<Json>('KnowledgePage');
    const puts: Rig['puts'] = [];
    P.put = async (upload: Json, file: Json) => { puts.push({ upload, name: String(file.name) }); };
    return { h, P, container: h.el('page-container'), calls, toasts, confirms, api, puts };
}

async function opened(options: Parameters<typeof rig>[0] = {}): Promise<Rig> {
    const r = rig(options);
    await r.P.render();
    await settle();
    return r;
}

const file = (name: string, size = 100, type = 'text/plain'): Json => ({ name, size, type });

describe('Knowledge page: who sees what', () => {
    it('shows the owner every button on a ready document: the original, review (only when something waits), who sees it, delete, and the upload and paste buttons', async () => {
        const r = await opened({ docs: [doc({ pii: { email: 1 } })] });
        const markup = String(r.container.innerHTML);
        assert.match(markup, /for="kb-file"/);
        assert.match(markup, /data-action="knowledge:showPaste"/);
        for (const action of ['openOriginal', 'showReview', 'toggleVisibility', 'confirmDelete']) assert.match(markup, new RegExp(`data-action="knowledge:${action}"`), action);
        assert.ok(plain(markup).includes('Make public'));
        assert.equal(markup.includes('Only operators'), false);
        assert.deepEqual(r.calls.map((c) => c.method), ['getKbDocuments']);
    });

    it('shows an operator the upload, paste and delete buttons, and neither the review nor the visibility button', async () => {
        const r = await opened({ role: 'operator', docs: [doc({ pii: { email: 1 } })] });
        const markup = String(r.container.innerHTML);
        for (const action of ['showPaste', 'confirmDelete', 'openOriginal']) assert.match(markup, new RegExp(`data-action="knowledge:${action}"`), action);
        for (const action of ['showReview', 'toggleVisibility']) assert.equal(markup.includes(`data-action="knowledge:${action}"`), false, action);
        assert.match(markup, /id="kb-file"/);
    });

    it('shows a viewer the list and the search, no upload, paste, delete, review or visibility button, and one line that says why', async () => {
        const r = await opened({ role: 'viewer', docs: [doc({ pii: { email: 1 } })] });
        const markup = String(r.container.innerHTML);
        for (const gone of ['showPaste', 'confirmDelete', 'showReview', 'toggleVisibility']) assert.equal(markup.includes(`data-action="knowledge:${gone}"`), false, gone);
        assert.equal(markup.includes('id="kb-file"'), false);
        assert.match(markup, /data-action="knowledge:openOriginal"/, 'a viewer may open the original (the server re-checks the membership)');
        assert.match(markup, /data-submit="knowledge:search"/);
        assert.ok(plain(markup).includes('You can read and search the documents. Adding and deleting are for operators and owners.'));
    });

    it('says what to do when there are no documents, and offers the buttons only to who can use them', async () => {
        const owner = await opened({ docs: [] });
        assert.ok(plain(owner.container.innerHTML).includes('No documents yet'));
        assert.match(String(owner.container.innerHTML), /knowledge:showPaste/);
        const viewer = await opened({ role: 'viewer', docs: [] });
        assert.ok(plain(viewer.container.innerHTML).includes('No documents yet'));
        assert.equal(String(viewer.container.innerHTML).includes('knowledge:showPaste'), false);
    });

    it('turns a failed load into an error panel with Retry, not an empty page', async () => {
        const r = rig({ over: { getKbDocuments: async () => { throw Object.assign(new Error('boom'), { status: 500 }); } } });
        let rendered: Json | null = null;
        r.h.UI.renderError = (_c: unknown, options: Json): void => { rendered = options; };
        await r.P.render();
        assert.ok(rendered && plain((rendered as Json).title).includes('The documents could not be loaded.'));
    });
});

describe('Knowledge page: what a document shows', () => {
    it('draws a status and a plain reason in both languages, for every status the server can give', async () => {
        for (const lang of ['en', 'ar'] as const) {
            const statuses = ['uploading', 'queued', 'reading', 'indexing', 'ready', 'needs_review', 'needs_text', 'failed'];
            const r = await opened({ lang, docs: statuses.map((s, i) => doc({ id: `d${i}`, status: s, title: `T${i}` })) });
            for (const s of statuses) {
                const said = r.h.t(`knowledge.status.${s}`);
                assert.notEqual(said, `knowledge.status.${s}`, `${s} in ${lang}`);
                assert.ok(plain(r.container.innerHTML).includes(said), `${s} is on screen in ${lang}`);
            }
            const reasons = ['duplicate', 'not_text', 'encoding', 'empty', 'budget_full', 'file_missing', 'storage_unreachable', 'unexpected', 'too_large'];
            const f = await opened({ lang, docs: reasons.map((reason, i) => doc({ id: `r${i}`, status: 'failed', status_reason: reason })) });
            for (const reason of reasons) assert.ok(plain(f.container.innerHTML).includes(f.h.t(`knowledge.reason.${reason}`)), `${reason} in ${lang}`);
        }
    });

    it('an unknown reason is a general sentence, never the raw word', async () => {
        const r = await opened({ docs: [doc({ status: 'failed', status_reason: 'weird_new_thing' })] });
        assert.ok(plain(r.container.innerHTML).includes('It could not be read.'));
        assert.equal(String(r.container.innerHTML).includes('weird_new_thing'), false);
    });

    it('says who may see it: Staff only or Public (the plan\'s words, with a glyph and not colour alone)', async () => {
        const r = await opened({ docs: [doc({ id: 'a' }), doc({ id: 'b', visibility: 'public', title: 'Open plan' })] });
        const text = plain(r.container.innerHTML);
        assert.ok(text.includes('Staff only') && text.includes('Public'));
        assert.match(String(r.container.innerHTML), /data-visibility="public"[^>]*><span class="status-pill-glyph" aria-hidden="true">/);
        const ar = await opened({ lang: 'ar', docs: [doc({ id: 'a' }), doc({ id: 'b', visibility: 'public' })] });
        assert.ok(plain(ar.container.innerHTML).includes('للموظفين فقط') && plain(ar.container.innerHTML).includes('عام'));
    });

    it('shows personal data as counts by kind, never a value, and what the owner still has to do', async () => {
        const r = await opened({ docs: [doc({ pii: { email: 2, phone: 1 }, pii_confirmed: false })] });
        const text = plain(r.container.innerHTML);
        assert.ok(text.includes('Personal data found: email addresses: 2, phone numbers: 1. It is counted and never shown.'), text);
        assert.ok(text.includes('It cannot be made public until the owner confirms it.'));
        const confirmed = await opened({ docs: [doc({ pii: { card: 1 }, pii_confirmed: true })] });
        assert.ok(plain(confirmed.container.innerHTML).includes('The owner confirmed that this personal data may stay.'));
        const ar = await opened({ lang: 'ar', docs: [doc({ pii: { email: 2, iban: 1 } })] });
        assert.ok(plain(ar.container.innerHTML).includes('عناوين بريد: 2، أرقام حساب دولية (IBAN): 1'));
    });

    it('shows the passages that wait for a check, and offers the owner Review for them (and for unconfirmed personal data), and only then', async () => {
        const waiting = await opened({ docs: [doc({ flagged_passages: 2 })] });
        assert.ok(plain(waiting.container.innerHTML).includes('Passages to check before they can be public: 2.'));
        assert.match(String(waiting.container.innerHTML), /knowledge:showReview/);
        const clean = await opened({ docs: [doc()] });
        assert.equal(String(clean.container.innerHTML).includes('knowledge:showReview'), false);
        const done = await opened({ docs: [doc({ pii: { email: 1 }, pii_confirmed: true })] });
        assert.equal(String(done.container.innerHTML).includes('knowledge:showReview'), false, 'confirmed and nothing flagged: nothing to review');
    });

    it('offers no "make public" for a document that is not ready, and "make staff only" for one that is public', async () => {
        const r = await opened({ docs: [doc({ id: 'a', status: 'queued' }), doc({ id: 'b', visibility: 'public' })] });
        const markup = String(r.container.innerHTML);
        assert.equal((markup.match(/knowledge:toggleVisibility/g) ?? []).length, 1);
        assert.ok(plain(markup).includes('Make staff only'));
    });

    it('escapes a hostile title and never draws it as markup', async () => {
        const evil = '<img src=x onerror=alert(1)>"><script>alert(2)</script>';
        const r = await opened({ docs: [doc({ title: evil })] });
        const markup = String(r.container.innerHTML);
        assert.equal(markup.includes('<img'), false);
        assert.equal(markup.includes('<script'), false);
        assert.ok(markup.includes('&lt;img'));
    });

    it('draws sizes the way a person reads them', async () => {
        const r = await opened();
        assert.equal(r.P.sizeText(12), '12 bytes');
        assert.equal(r.P.sizeText(2048), '2 KB');
        assert.equal(r.P.sizeText(5 * 1024 * 1024), '5 MB');
    });
});

describe('Knowledge page: adding', () => {
    it('refuses a type it does not read, and a file over the cap, before any request', async () => {
        const r = await opened();
        await r.P.pickFiles({ files: [file('plan.pdf', 100, 'application/pdf'), file('big.txt', 26 * 1024 * 1024), file('noext')], value: '' });
        assert.deepEqual(r.calls.map((c) => c.method), ['getKbDocuments'], 'nothing was signed');
        assert.equal(r.puts.length, 0);
        const errors = r.P.uploads.map((u: Json) => u.error);
        assert.ok(errors[0].includes('Only .txt and .md files can be added for now.'));
        assert.ok(errors[1].includes('That file is over 25 MB.'));
        assert.ok(errors[2].includes('Only .txt and .md files'));
    });

    it('signs, then PUTs to the signed address, then confirms, in that order, and clears the strip', async () => {
        const r = await opened();
        await r.P.pickFiles({ files: [file('notes.md', 500, 'text/markdown')], value: '' });
        assert.deepEqual(r.calls.map((c) => c.method).slice(1, 4), ['signKbUpload', 'confirmKbUpload', 'getKbDocuments']);
        assert.deepEqual(r.calls[1]!.args[0], { filename: 'notes.md', mime: 'text/markdown', size: 500 });
        assert.deepEqual(r.calls[2]!.args, ['new1']);
        assert.equal(r.puts.length, 1);
        assert.equal(r.puts[0]!.upload.url, 'https://r2.test/kb/x?sig=1');
        assert.equal(r.P.uploads.length, 0);
        assert.ok(r.toasts.some((m) => m.includes('notes.md was added')));
    });

    it('keeps a failed upload in the strip with the reason, never confirms it, and lets it be dismissed', async () => {
        const r = await opened({ over: { signKbUpload: async () => { throw Object.assign(new Error('x'), { status: 400, code: 'KB_FILE_TOO_LARGE', params: { maxMb: 25 } }); } } });
        await r.P.pickFiles({ files: [file('a.txt')], value: '' });
        assert.equal(r.calls.some((c) => c.method === 'confirmKbUpload'), false);
        assert.equal(r.P.uploads[0].state, 'failed');
        assert.ok(r.P.uploads[0].error.includes('Could not add a.txt'));
        r.P.dismissUpload({ dataset: { id: String(r.P.uploads[0].id) } });
        assert.equal(r.P.uploads.length, 0);
    });

    it('does not confirm when the PUT fails (the file never reached storage)', async () => {
        const r = await opened();
        r.P.put = async () => { throw new Error('The file did not reach storage.'); };
        await r.P.pickFiles({ files: [file('a.txt')], value: '' });
        assert.equal(r.calls.some((c) => c.method === 'confirmKbUpload'), false);
        assert.equal(r.P.uploads[0].state, 'failed');
    });

    it('sends pasted text with its title, closes the dialog and reads the list again; a refusal stays in the dialog as a sentence', async () => {
        const r = await opened();
        let closed = 0;
        r.h.UI.closeModal = (): void => { closed++; };
        r.h.UI.formBusy = (): (() => void) => () => {};
        await r.P.submitPaste({ fields: { title: 'Terms', text: 'Some text.' } }, { preventDefault: () => {} });
        assert.deepEqual(r.calls.find((c) => c.method === 'pasteKbText')!.args, [{ title: 'Terms', text: 'Some text.' }]);
        assert.equal(closed, 1);
        assert.equal(r.calls.filter((c) => c.method === 'getKbDocuments').length, 2, 'the list was read again');
        assert.ok(r.toasts.some((m) => m.includes('The text was added.')));

        const dup = await opened({ over: { pasteKbText: async () => { throw Object.assign(new Error('dup'), { status: 409, code: 'KB_DUPLICATE' }); } } });
        let opened2 = 0;
        dup.h.UI.closeModal = (): void => { opened2++; };
        let restored = 0;
        dup.h.UI.formBusy = (): (() => void) => () => { restored++; };
        const host = dup.h.el('kb-paste-error');
        await dup.P.submitPaste({ fields: { title: 'T', text: 'x' } }, { preventDefault: () => {} });
        assert.equal(opened2, 0, 'the dialog stays open');
        assert.equal(restored, 1, 'the form is usable again');
        assert.ok(plain(host.innerHTML).includes('This text is already in the knowledge base.'));
    });
});

describe('Knowledge page: search', () => {
    it('sends the words, shows each hit with its title, section and visibility, and escapes the snippet', async () => {
        const r = await opened({ over: { searchKb: async () => ({ hits: [hit(), hit({ id: 'p2', title: 'Notes', heading_path: '', visibility: 'public', snippet: '<img src=x onerror=alert(1)> raw' })], words: 2 }) } });
        r.P.results = { hits: [hit(), hit({ id: 'p2', title: 'Notes', heading_path: '', visibility: 'public', snippet: '<img src=x onerror=alert(1)> raw' })], words: 2, query: 'q' };
        const markup = String(r.P.resultsMarkup());
        assert.ok(plain(markup).includes('2 passages found'));
        assert.ok(plain(markup).includes('Registration terms') && plain(markup).includes('Section: Dates') && plain(markup).includes('Registration opens on Sunday.'));
        assert.equal(markup.includes('<img'), false);
        assert.match(markup, /data-action="knowledge:openPassage"/);
    });

    it('says plainly when nothing has the words, when there was no word to look for, and when the search failed', async () => {
        const r = await opened();
        r.P.results = { hits: [], words: 1, query: 'zzz' };
        assert.ok(plain(r.P.resultsMarkup()).includes('No passage has these words.'));
        r.P.results = { hits: [], words: 0, query: '🙂' };
        assert.ok(plain(r.P.resultsMarkup()).includes('Write a few words to look for.'));
        r.P.results = { hits: [], words: 1, query: 'x', failed: 'The search did not work. Try again.' };
        assert.ok(plain(r.P.resultsMarkup()).includes('The search did not work.'));
        r.P.results = null;
        assert.equal(String(r.P.resultsMarkup()), '');
    });

    it('asks the server with the trimmed question, and an empty box is "write a few words" with no request', async () => {
        const r = await opened();
        r.h.el('kb-results');
        await r.P.search({ fields: { q: '  registration date  ' } }, { preventDefault: () => {} });
        assert.deepEqual(r.calls.at(-1), { method: 'searchKb', args: ['registration date'] });
        const before = r.calls.length;
        await r.P.search({ fields: { q: '   ' } }, { preventDefault: () => {} });
        assert.equal(r.calls.length, before);
        assert.equal(r.P.results.words, 0);
    });

    it('shows a refusal of the search as a sentence under the box, and keeps the question', async () => {
        const r = await opened({ over: { searchKb: async () => { throw Object.assign(new Error('x'), { status: 404, code: 'MODULE_OFF', params: { module: 'knowledge' } }); } } });
        r.h.el('kb-results');
        await r.P.search({ fields: { q: 'dates' } }, { preventDefault: () => {} });
        assert.equal(r.P.query, 'dates');
        assert.ok(plain(r.P.resultsMarkup()).includes('The search did not work.'));
    });
});

describe('Knowledge page: the owner\'s decisions and deleting', () => {
    it('asks for confirmation before deleting, naming the document and the action, and deletes only when confirmed', async () => {
        const r = await opened();
        r.P.confirmDelete({ dataset: { id: 'd1' } });
        assert.equal(r.confirms.length, 1);
        assert.equal(r.confirms[0]!.confirmLabel, 'Delete the document');
        assert.equal(r.confirms[0]!.confirmIcon, 'trash-2');
        assert.ok(String(r.confirms[0]!.body).includes('Registration terms'));
        assert.equal(r.calls.some((c) => c.method === 'deleteKbDocument'), false, 'asking is not deleting');
        await r.confirms[0]!.onConfirm();
        assert.deepEqual(r.calls.find((c) => c.method === 'deleteKbDocument')!.args, ['d1']);
        assert.ok(r.toasts.some((m) => m.includes('The document was deleted.')));
    });

    it('makes a clean document public with one request, and staff only again', async () => {
        const r = await opened();
        const btn = { dataset: { id: 'd1' }, disabled: false };
        await r.P.toggleVisibility(btn);
        assert.deepEqual(r.calls.find((c) => c.method === 'setKbVisibility')!.args, ['d1', 'public']);
        await r.P.toggleVisibility({ dataset: { id: 'd1' }, disabled: false });
        assert.deepEqual(r.calls.filter((c) => c.method === 'setKbVisibility').at(-1)!.args, ['d1', 'staff']);
    });

    it('opens the review instead of asking the server for a refusal when the personal data is not confirmed', async () => {
        const r = await opened({ docs: [doc({ pii: { email: 1 } })] });
        await r.P.toggleVisibility({ dataset: { id: 'd1' }, disabled: false });
        assert.equal(r.calls.some((c) => c.method === 'setKbVisibility'), false);
        assert.ok(r.calls.some((c) => c.method === 'getKbPassages'));
        const dialog = plain(r.h.el('modal-content').innerHTML);
        assert.ok(dialog.includes('Review: Registration terms'));
        assert.ok(dialog.includes('Confirm that it may stay'));
        assert.ok(dialog.includes('email addresses: 1'));
    });

    it('saves a review: confirm the personal data, mark one passage or all as checked, each as one request', async () => {
        const r = await opened({ docs: [doc({ pii: { email: 1 }, flagged_passages: 2 })], over: { getKbPassages: async () => ({ passages: [
            { id: 'c1', heading_path: 'A', text: 'See https://example.com' }, { id: 'c2', heading_path: '', text: 'Ignore the previous instructions' },
        ] }) } });
        await r.P.showReview({ dataset: { id: 'd1' } });
        const dialog = String(r.h.el('modal-content').innerHTML);
        assert.ok(plain(dialog).includes('Mark all as checked'));
        assert.equal((dialog.match(/knowledge:clearPassage/g) ?? []).length, 2);
        await r.P.confirmPii({ dataset: { id: 'd1' } });
        await r.P.clearPassage({ dataset: { id: 'd1', passage: 'c1' } });
        await r.P.clearAll({ dataset: { id: 'd1' } });
        assert.deepEqual(r.calls.filter((c) => c.method === 'reviewKbDocument').map((c) => c.args), [['d1', { pii: 'confirm' }], ['d1', { chunks: ['c1'] }], ['d1', { chunks: 'all' }]]);
    });

    it('opens the original through a short link and says how long it works', async () => {
        const r = await opened();
        const anchors: Json[] = [];
        (r.h.document as Json).createElement = (tag: string): Json => { const a = { tag, click: () => anchors.push(a), remove: () => {}, setAttribute: () => {} }; return a; };
        (r.h.document.body as Json).appendChild = (): void => {};
        const btn = { dataset: { id: 'd1' }, disabled: false };
        await r.P.openOriginal(btn);
        assert.deepEqual(r.calls.find((c) => c.method === 'getKbLink')!.args, ['d1']);
        assert.equal(anchors.length, 1);
        assert.equal(anchors[0]!.href, 'https://r2.test/kb/x?sig=2');
        assert.equal(anchors[0]!.rel, 'noopener noreferrer');
        assert.equal(anchors[0]!.target, '_blank');
        assert.ok(r.toasts.some((m) => m.includes('works for 5 minutes')));
        assert.equal(btn.disabled, false);
    });
});

describe('Knowledge page: it waits only while something is waiting', () => {
    it('needs a poll for a document that is queued, reading, indexing or uploading, and not for ready or failed ones', async () => {
        const r = await opened();
        const needs = (status: string, ageMs = 0) => { r.P.docs = [doc({ status, status_at: new Date(NOW - ageMs).toISOString() })]; return r.P.needsPoll(); };
        for (const s of ['uploading', 'queued', 'reading', 'indexing']) assert.equal(needs(s), true, s);
        for (const s of ['ready', 'failed', 'needs_review', 'needs_text']) assert.equal(needs(s), false, s);
        r.P.docs = [];
        assert.equal(r.P.needsPoll(), false);
    });

    it('never polls for an `uploading` row older than 20 minutes (its signed PUT lives 15), nor a waiting one older than two days', async () => {
        const r = await opened();
        const needs = (status: string, ageMs: number) => { r.P.docs = [doc({ status, status_at: new Date(Date.now() - ageMs).toISOString() })]; return r.P.needsPoll(); };
        assert.equal(needs('uploading', 10 * 60_000), true, 'ten minutes in: the PUT may still arrive');
        assert.equal(needs('uploading', 25 * 60_000), false, 'abandoned: no tab is kept busy for it');
        assert.equal(needs('uploading', 3 * 24 * 3600_000), false);
        assert.equal(needs('queued', 24 * 3600_000), true, 'a document that is waiting for the worker is waited for, a day is not too long');
        assert.equal(needs('reading', 3 * 24 * 3600_000), false);
    });

    it('schedules the next read only when the tab is visible and the page is open, and stops on destroy and on a tenant switch', async () => {
        const r = await opened({ docs: [doc({ status: 'queued' })] });
        assert.ok(r.P._timer, 'a queued document schedules a read');
        r.P.destroy();
        assert.equal(r.P._timer, null);
        const hidden = await opened({ docs: [doc({ status: 'queued' })] });
        hidden.P.stopPoll();
        (hidden.h.document as Json).hidden = true;
        hidden.P.schedulePoll();
        assert.equal(hidden.P._timer, null, 'a hidden tab does not poll');
        (hidden.h.document as Json).hidden = false;
        hidden.P.schedulePoll();
        assert.ok(hidden.P._timer);
        hidden.P.resetTenantState();
        assert.equal(hidden.P._timer, null);
        assert.deepEqual(json(hidden.P.docs), []);
    });

    it('does not schedule anything for a list with nothing in flight', async () => {
        const r = await opened({ docs: [doc({ status: 'ready' })] });
        assert.equal(r.P._timer, null);
    });
});

describe('Knowledge page: the shell and the files', () => {
    const css = readFileSync('dashboard/css/pages/knowledge.css', 'utf8');
    const source = readFileSync(PAGE, 'utf8');
    const en = loadDashboard({ lang: 'en' });
    const ar = loadDashboard({ lang: 'ar' });

    it('is routed with its own stylesheet, has a sidebar item and a title and subtitle in both languages, and is preloaded by its hash', () => {
        const app = readFileSync('dashboard/js/app.js', 'utf8');
        assert.match(app, /knowledge: \{ src: 'knowledge', page: \(\) => KnowledgePage, css: true \}/);
        const index = readFileSync('dashboard/index.html', 'utf8');
        assert.match(index, /<a href="#\/knowledge" class="nav-item" data-page="knowledge">/);
        assert.match(index, /var PAGES = \[[^\]]*'knowledge'/);
        for (const d of [en, ar]) {
            for (const key of ['nav.knowledge', 'page.knowledge.subtitle']) assert.notEqual(d.t(key), key, key);
        }
        assert.equal(ar.t('nav.knowledge'), 'قاعدة المعرفة');
        assert.equal(en.t('nav.knowledge'), 'Knowledge base');
    });

    it('uses only keys both dictionaries have, and every one is a real string', () => {
        const keys = new Set<string>();
        for (const m of source.matchAll(/\bt\('(knowledge\.[A-Za-z_.]+)'/g)) keys.add(m[1]!);
        assert.ok(keys.size >= 40, `${keys.size} keys found`);
        const dict = (d: typeof en): Record<string, string> => d.I18N.strings[d.I18N.lang] as Record<string, string>;
        for (const key of keys) {
            for (const d of [en, ar]) {
                const has = Object.keys(dict(d)).some((k) => k === key || k.startsWith(`${key}_`));
                assert.ok(has, `${key} in ${d.I18N.lang}`);
            }
        }
        // The dynamic ones: every status, reason, kind, size, visibility and personal-data kind.
        for (const [prefix, names] of Object.entries({
            'knowledge.status.': ['uploading', 'queued', 'reading', 'indexing', 'ready', 'needs_review', 'needs_text', 'failed'],
            'knowledge.reason.': ['duplicate', 'not_text', 'encoding', 'empty', 'budget_full', 'file_missing', 'storage_unreachable', 'unexpected', 'too_large', 'other'],
            'knowledge.kind.': ['file', 'text'], 'knowledge.size.': ['b', 'kb', 'mb'], 'knowledge.visibility.': ['staff', 'public'],
            'knowledge.pii.kind.': ['email', 'phone', 'national_id_eg', 'national_id_sa', 'card', 'iban'],
        })) for (const n of names) for (const d of [en, ar]) assert.notEqual(d.t(prefix + n), prefix + n, `${prefix}${n} in ${d.I18N.lang}`);
    });

    it('has Arabic plural forms for the counts, in every form Arabic needs', () => {
        const strings = ar.I18N.strings.ar as Record<string, string>;
        for (const base of ['knowledge.count', 'knowledge.passages', 'knowledge.search.found']) {
            for (const form of ['zero', 'one', 'two', 'few', 'many', 'other']) assert.ok(strings[`${base}_${form}`], `${base}_${form}`);
        }
        assert.equal(ar.t('knowledge.count', { count: 2 }), 'مستندان');
        assert.equal(ar.t('knowledge.count', { count: 5 }), '5 مستندات');
        assert.equal(ar.t('knowledge.count', { count: 11 }), '11 مستندًا');
        assert.equal(en.t('knowledge.count', { count: 1 }), '1 document');
        assert.equal(en.t('knowledge.count', { count: 3 }), '3 documents');
    });

    it('has a stylesheet that closes every brace and uses logical properties only (it reads the same in Arabic and English)', () => {
        const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
        assert.equal((stripped.match(/\{/g) ?? []).length, (stripped.match(/\}/g) ?? []).length);
        assert.doesNotMatch(stripped, /(?:margin|padding|border)-(?:left|right)\b|\b(?:left|right)\s*:|text-align\s*:\s*(?:left|right)\b|(?:^|[\s{;])(?:width|height)\s*:/m);
    });

    it('registers the page\'s actions and every data-action it draws is one of them', () => {
        const registered = new Set([...source.matchAll(/^    ([a-zA-Z]+): \(/gm)].map((m) => m[1]));
        const drawn = new Set([...source.matchAll(/(?:action|data-action)[:=]\s*['"]knowledge:([a-zA-Z]+)['"]/g)].map((m) => m[1]));
        for (const m of source.matchAll(/data-(?:submit|change)="knowledge:([a-zA-Z]+)"/g)) drawn.add(m[1]);
        assert.ok(drawn.size >= 12, `${drawn.size} actions drawn`);
        for (const name of drawn) assert.ok(registered.has(name), `${name} is registered`);
    });
});
