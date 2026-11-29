/**
 * The DM assistant page in four sections (UX-4): Answers, Test, Instagram extras and Advanced.
 *
 * The REAL `ai_settings.js` in a `node:vm` context, through `_harness.ts`, in both languages. What is pinned:
 *
 *   - the four tabs and what each holds, for the platform admin (all four) and for a company owner (no Advanced, and no engine control anywhere);
 *   - the tab is kept in the address (`?tab=`), the old `?card=iceb` link opens Instagram extras, and a tab the session does not have is Answers;
 *   - the main switch and its status line sit above the tabs and are never touched by a tab change;
 *   - Save sends the body #361 made: `is_active` from the state the server confirmed, and engine fields only where the page has them, from whichever
 *     tab they were edited on; what is typed survives a tab switch, the leave guard still holds, and the tab with edits shows a dot;
 *   - the video library, the ice breakers and the sandbox ask for nothing before their tab is open.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

type Lang = 'ar' | 'en';
const LANGS = ['ar', 'en'] as const;

const ANSWERING = { configured: true, active: true, engine: 'providers', salesMode: 'on', testSenders: null, usesLayer: true, label: 'Meta muse-spark-1.3', salesLabel: 'Meta muse-spark-1.3', routeFailed: false, fallback: 'gemini' };
const SETTINGS = {
    is_active: true, system_prompt: 'Saved prompt', knowledge_base: 'Saved knowledge', model: 'gemini-3.5-flash', temperature: 0.3, engine: 'providers',
    gemini_fallback: true, sales_mode: 'on', sales_test_senders: [], answering: ANSWERING,
};

interface Opts { lang?: Lang; admin?: boolean; hash?: string; owner?: boolean; modules?: string[] | null }

function open(opts: Opts = {}) {
    const lang = opts.lang ?? 'en';
    const admin = opts.admin ?? true;
    const owner = opts.owner ?? true;
    const calls: { name: string; body?: Json }[] = [];
    const api: Json = {
        token: 't',
        getAiSettings: async () => { calls.push({ name: 'getAiSettings' }); return SETTINGS; },
        saveAiSettings: async (body: Json) => { calls.push({ name: 'saveAiSettings', body }); return { ...body, answering: ANSWERING }; },
        setAiActive: async (body: Json) => { calls.push({ name: 'setAiActive', body }); return { is_active: body.is_active, answering: { ...ANSWERING, active: body.is_active } }; },
        getSalesVariants: async () => null,
        getAdminAi: async () => ({ purposes: [], providers: [] }),
        getMuseLibrary: async () => { calls.push({ name: 'getMuseLibrary' }); return []; },
        getIceBreakers: async () => { calls.push({ name: 'getIceBreakers' }); return {}; },
        testAiSettings: async () => { calls.push({ name: 'testAiSettings' }); return {}; },
    };
    const modules = opts.modules === undefined ? null : opts.modules;
    let h!: ReturnType<typeof loadDashboard>;
    const app: Json = {
        currentTheme: () => 'auto', navigate: () => {},
        isAdmin: () => admin, canOperate: () => true, canAdminister: () => owner,
        hasModule: (id: string) => (modules === null ? true : modules.includes(id)),
        loadPageModule: async () => null,
        hashParam: (name: string) => new URLSearchParams(h.location.hash.split('?')[1] ?? '').get(name) ?? '',
        hashParams: () => Object.fromEntries(new URLSearchParams(h.location.hash.split('?')[1] ?? '')),
    };
    h = loadDashboard({ lang, hash: opts.hash ?? '#/ai_settings', files: ['dashboard/js/pages/ai_settings.js'], globals: { API: api, App: app } });
    h.ctx.console = Object.assign(Object.create(console), { error: () => undefined });
    h.UI.toast = () => {};
    h.UI.undoToast = () => Promise.resolve(false);
    const page: Json = h.run('AiSettingsPage');
    return { h, page, calls, t: h.t };
}

/** The elements the page finds by id: the form's, the switch's, the lines, and a panel and a button for each tab the session has. */
function mount(o: ReturnType<typeof open>) {
    const { h, page } = o;
    for (const id of [
        'ai-active-toggle', 'ai-status', 'ai-answers-with', 'system-prompt-text', 'knowledge-base-text', 'save-settings-btn', 'ai-settings-error', 'ai-unsaved-note',
        'sales-mode-selector', 'sales-test-senders', 'sales-senders-block', 'sales-senders-hint', 'ai-settings-form',
        'iceb-host', 'muse-library',
        // The engine room is on the page for the platform admin only; for anyone else the page has none of these, as in the real shell.
        ...(page.isPlatformAdmin() ? ['model-selector', 'temp-slider', 'temp-value', 'engine-selector', 'gemini-fallback-toggle', 'fallback-block', 'engine-route-hint', 'ai-gemini-group-title'] : []),
    ]) h.el(id);
    for (const key of page.availableTabs()) { h.el(`ai-panel-${key}`); h.el(`ai-tab-${key}`); h.el(`ai-tab-dot-${key}`).hidden = true; }
    h.el('ai-status').hidden = true;
    if (page.isPlatformAdmin()) { h.el('engine-selector').value = 'gemini'; h.el('gemini-fallback-toggle').checked = true; }
    return h;
}

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const tabIds = (shell: string): string[] => [...shell.matchAll(/<button[^>]*\bid="ai-tab-([a-z]+)"/g)].map((m) => m[1]!);
/** The markup of one panel: from where it starts to where the next one (or the Save bar, or the end of the page) starts. */
function panelOf(shell: string, key: string): string {
    const starts = ['answers', 'advanced', 'test', 'extras'].map((k) => shell.indexOf(`id="ai-panel-${k}"`)).filter((i) => i > -1);
    const save = shell.indexOf('id="ai-savebar"');
    const from = shell.indexOf(`id="ai-panel-${key}"`);
    assert.ok(from > -1, `a panel for ${key}`);
    const ends = [...starts, ...(save > -1 ? [save] : []), shell.length].filter((i) => i > from);
    return shell.slice(from, Math.min(...ends));
}
const isShown = (shell: string, key: string): boolean => !/^[^>]*\shidden/.test(shell.slice(shell.indexOf(`id="ai-panel-${key}"`)).replace(/^id="[^"]*"/, ''));

describe('the four tabs (UX-4)', () => {
    for (const lang of LANGS) {
        it(`the platform admin has Answers, Test, Instagram extras and Advanced, in that order (${lang})`, () => {
            const { page, t } = open({ lang });
            const shell = String(page.shell());
            assert.deepEqual(tabIds(shell), ['answers', 'test', 'extras', 'advanced']);
            assert.match(shell, /<nav class="segmented ai-tabs"/);
            assert.deepEqual(['answers', 'test', 'extras', 'advanced'].map((k) => t(`ai.tab.${k}`)),
                lang === 'ar' ? ['الإجابات', 'الاختبار', 'إضافات إنستجرام', 'متقدّم'] : ['Answers', 'Test', 'Instagram extras', 'Advanced']);
        });

        it(`a company owner has no Advanced tab, no panel for it and no engine control anywhere (${lang})`, () => {
            const { page } = open({ lang, admin: false });
            const shell = String(page.shell());
            assert.deepEqual(tabIds(shell), ['answers', 'test', 'extras']);
            assert.equal(shell.includes('ai-panel-advanced'), false);
            for (const id of ['engine-selector', 'gemini-fallback-toggle', 'model-selector', 'temp-slider']) assert.equal(shell.includes(`id="${id}"`), false, id);
            assert.ok(panelOf(shell, 'answers').includes('id="ai-answers-with"'), 'the read-only line is on Answers');
        });
    }

    it('each tab holds its own part of the page', () => {
        const shell = String(open().page.shell());
        const answers = panelOf(shell, 'answers');
        for (const id of ['system-prompt-text', 'knowledge-base-text', 'sales-mode-selector', 'sales-test-senders', 'sales-variants-block']) assert.ok(answers.includes(`id="${id}"`), `Answers has ${id}`);
        assert.equal(answers.includes('id="engine-selector"'), false);
        const test = panelOf(shell, 'test');
        for (const id of ['sandbox-user-input', 'sandbox-messages-container']) assert.ok(test.includes(`id="${id}"`), `Test has ${id}`);
        const extras = panelOf(shell, 'extras');
        for (const id of ['muse-card', 'muse-library', 'iceb-host']) assert.ok(extras.includes(`id="${id}"`), `Instagram extras has ${id}`);
        const advanced = panelOf(shell, 'advanced');
        for (const id of ['engine-selector', 'gemini-fallback-toggle', 'model-selector', 'temp-slider']) assert.ok(advanced.includes(`id="${id}"`), `Advanced has ${id}`);
    });

    it('a tab whose module is off is not drawn: no muse module and no ice breakers means no Instagram extras tab', () => {
        const none = open({ modules: ['inbox'], owner: false });
        assert.deepEqual(tabIds(String(none.page.shell())), ['answers', 'test', 'advanced']);
        const noMuse = open({ modules: ['inbox', 'dm_assistant'] });
        const shell = String(noMuse.page.shell());
        assert.deepEqual(tabIds(shell), ['answers', 'test', 'extras', 'advanced'], 'the ice breakers alone keep the tab');
        assert.equal(shell.includes('id="muse-card"'), false);
    });

    it('one Save bar, sticky, inside the form that holds Answers and Advanced', () => {
        const shell = String(open().page.shell());
        const form = shell.slice(shell.indexOf('<form id="ai-settings-form"'), shell.indexOf('</form>'));
        assert.ok(form.includes('class="studio-savebar surface ai-savebar" id="ai-savebar"'));
        assert.ok(form.includes('id="save-settings-btn"') && form.includes('id="ai-unsaved-note"'));
        assert.ok(form.includes('id="ai-panel-answers"') && form.includes('id="ai-panel-advanced"'));
        assert.equal(form.includes('id="ai-panel-test"') || form.includes('id="ai-panel-extras"'), false);
    });
});

describe('the tab is in the address', () => {
    it('opens the tab `?tab=` names, and Answers when there is none', () => {
        for (const key of ['answers', 'test', 'extras', 'advanced']) {
            const shell = String(open({ hash: `#/ai_settings?tab=${key}` }).page.shell());
            for (const other of ['answers', 'test', 'extras', 'advanced']) assert.equal(isShown(shell, other), other === key, `${key}: ${other}`);
        }
        const plain = String(open().page.shell());
        assert.ok(isShown(plain, 'answers') && !isShown(plain, 'test'));
        assert.match(plain, /id="ai-tab-answers"[^>]*aria-current="page"/);
    });

    it('the old `?card=iceb` link opens Instagram extras and mounts the ice breakers there', async () => {
        const o = open({ hash: '#/ai_settings?card=iceb' });
        assert.ok(isShown(String(o.page.shell()), 'extras'));
        assert.equal(o.page.activeTab(), 'extras');
        mount(o);
        o.h.run('App.loadPageModule = async () => ({ section: () => "<section id=\\"iceb-card\\"></section>" })');
        o.page.openedTab('extras');
        await settle();
        assert.equal(o.calls.filter((c) => c.name === 'getIceBreakers').length, 1);
    });

    it('a tab this session does not have is Answers: Advanced for a company owner, and an unknown name', () => {
        assert.equal(open({ hash: '#/ai_settings?tab=advanced', admin: false }).page.activeTab(), 'answers');
        assert.equal(open({ hash: '#/ai_settings?tab=nonsense' }).page.activeTab(), 'answers');
    });

    it('choosing a tab writes it to the address without drawing the page again, and keeps the other names in it', () => {
        const o = open({ hash: '#/ai_settings?card=iceb' });
        mount(o);
        o.page.setTab('test');
        assert.deepEqual(o.h.replaced, ['#/ai_settings?card=iceb&tab=test']);
        assert.equal(o.page.activeTab(), 'test');
        assert.equal(o.h.el('ai-panel-test').hidden, false);
        assert.equal(o.h.el('ai-panel-answers').hidden, true);
        assert.equal(o.h.el('ai-tab-test').getAttribute('aria-current'), 'page');
        assert.equal(o.h.el('ai-tab-answers').getAttribute('aria-current'), null);
        assert.equal(o.h.el('ai-settings-form').hidden, true, 'Save has nothing to write on Test');
        o.page.setTab('advanced');
        assert.equal(o.h.el('ai-settings-form').hidden, false);
        assert.equal(o.h.el('ai-panel-advanced').hidden, false);
    });

    it('a visit starts from the address again: leaving the page forgets the tab', () => {
        const o = open();
        mount(o);
        o.page.setTab('test');
        o.page.destroy();
        assert.equal(o.page._tab, null);
        o.h.location.hash = '#/ai_settings';   // the next visit arrives by its own address
        assert.equal(o.page.activeTab(), 'answers');
    });
});

describe('the switch and its status line stay above the tabs', () => {
    it('are drawn before the strip, outside every panel and the form', () => {
        const shell = String(open().page.shell());
        const at = (needle: string) => shell.indexOf(needle);
        assert.ok(at('id="ai-active-toggle"') > -1 && at('id="ai-active-toggle"') < at('id="ai-tabs"'));
        assert.ok(at('id="ai-status"') > -1 && at('id="ai-status"') < at('id="ai-tabs"'));
        assert.ok(at('id="ai-main-switch"') < at('id="ai-tabs"'));
    });

    for (const tab of ['answers', 'test', 'extras', 'advanced']) {
        it(`the switch still acts and the status line still reads while ${tab} is open`, async () => {
            const o = open({ hash: `#/ai_settings?tab=${tab}` });
            const h = mount(o);
            await o.page.loadSettings();
            await settle();
            assert.equal(h.el('ai-status').hidden, false);
            const line = h.el('ai-status').textContent;
            assert.ok(line.startsWith(o.t('ai.status.on')), line);
            // The switch is moved: it saves at once, whichever tab is open, and the tab does not change.
            h.el('ai-active-toggle').checked = false;
            await o.page.toggleActive();
            assert.deepEqual(plain(o.calls.filter((c) => c.name === 'setAiActive').map((c) => c.body)), [{ is_active: false }]);
            assert.equal(h.el('ai-status').textContent, o.t('ai.status.off'));
            assert.equal(o.page.activeTab(), tab);
        });
    }

    it('a tab change does not touch the switch or the status line', async () => {
        const o = open();
        const h = mount(o);
        await o.page.loadSettings();
        await settle();
        const before = h.el('ai-status').textContent;
        for (const key of ['test', 'extras', 'advanced', 'answers']) o.page.setTab(key);
        assert.equal(h.el('ai-status').textContent, before);
        assert.equal(h.el('ai-status').hidden, false);
        assert.equal(h.el('ai-active-toggle').checked, true);
    });
});

describe('Save and the unsaved-changes guard across tabs', () => {
    const SAVE = [{ querySelector: () => null }, { preventDefault() {} }] as const;

    for (const admin of [true, false]) {
        it(`Save sends what #361 sent: is_active from the confirmed state, and engine fields only for the platform admin (${admin ? 'admin' : 'company owner'})`, async () => {
            const o = open({ admin });
            const h = mount(o);
            await o.page.loadSettings();
            await settle();
            // Edits on two tabs, then a third is open when Save runs; the checkbox is moved but the server has not confirmed it.
            h.el('system-prompt-text').value = 'New prompt';
            o.page.refreshDirty();
            if (admin) { h.el('model-selector').value = 'gemini-3.8-flash'; h.el('engine-selector').value = 'gemini'; o.page.refreshDirty(); }
            o.page.setTab('test');
            h.el('ai-active-toggle').checked = false;
            await o.page.saveSettings(...SAVE);
            const body = o.calls.find((c) => c.name === 'saveAiSettings')!.body!;
            assert.equal(body.is_active, true, 'the last state the server confirmed, never the switch mid-flight');
            assert.equal(body.system_prompt, 'New prompt');
            assert.equal(body.knowledge_base, 'Saved knowledge');
            if (admin) {
                assert.equal(body.model, 'gemini-3.8-flash', 'an Advanced edit is saved from another tab');
                assert.equal(body.engine, 'gemini');
                assert.equal(typeof body.gemini_fallback, 'boolean');
            } else {
                for (const k of ['model', 'temperature', 'engine', 'gemini_fallback']) assert.equal(k in body, false, `${k} is not sent`);
            }
        });
    }

    it('what is typed survives a tab switch, the guard still refuses to leave, and the tab with the edits shows a dot', async () => {
        const o = open();
        const h = mount(o);
        await o.page.loadSettings();
        await settle();
        assert.equal(o.page.canLeave(), true);
        h.el('knowledge-base-text').value = 'Typed, not saved';
        h.el('model-selector').value = 'gemini-3.8-flash';
        o.page.refreshDirty();
        for (const key of ['test', 'extras']) {
            o.page.setTab(key);
            assert.equal(h.el('knowledge-base-text').value, 'Typed, not saved', `kept on ${key}`);
            assert.equal(o.page.canLeave(), false, `the guard holds on ${key}`);
            assert.equal(h.el('ai-tab-dot-answers').hidden, false, `the Answers dot on ${key}`);
            assert.equal(h.el('ai-tab-dot-advanced').hidden, false, `the Advanced dot on ${key}`);
            assert.equal(h.el('ai-tab-dot-test').hidden, true);
        }
        o.page.setTab('answers');
        assert.equal(h.el('ai-tab-dot-answers').hidden, true, 'no dot on the tab that is open: its own note says it');
        assert.equal(h.el('ai-unsaved-note').classes.has('hidden'), false);
        assert.equal(o.page.isDirty(), true);
        // Leaving the page parks the text, and the next visit gives it back.
        o.page.destroy();
        assert.equal(o.page._draft!.knowledge_base, 'Typed, not saved');
    });

    it('after a Save nothing is unsaved on any tab', async () => {
        const o = open();
        const h = mount(o);
        await o.page.loadSettings();
        await settle();
        h.el('system-prompt-text').value = 'Changed';
        o.page.refreshDirty();
        o.page.setTab('test');
        assert.equal(h.el('ai-tab-dot-answers').hidden, false);
        await o.page.saveSettings(...SAVE);
        assert.equal(h.el('ai-tab-dot-answers').hidden, true);
        assert.equal(o.page.canLeave(), true);
    });
});

describe('Save pressed away from Answers', () => {
    it('with the voice box empty, opens Answers first: the browser cannot show its "required" message on a hidden field', async () => {
        const o = open();
        const h = mount(o);
        await o.page.loadSettings();
        await settle();
        h.el('system-prompt-text').value = '   ';
        o.page.setTab('advanced');
        o.page.saveClicked();
        assert.equal(o.page.activeTab(), 'answers');
        assert.equal(h.el('ai-panel-answers').hidden, false);
        assert.equal(h.el('system-prompt-text').focusCalls.length, 1, 'and the box is focused');
        // With text in the box, or when Answers is already open, the press changes nothing.
        h.el('system-prompt-text').value = 'Something';
        o.page.setTab('advanced');
        o.page.saveClicked();
        assert.equal(o.page.activeTab(), 'advanced');
    });

    it('the Save button runs that handler on the press', () => {
        const shell = String(open().page.shell());
        assert.match(shell, /id="save-settings-btn"[^>]*data-action="ai:saveClicked"|data-action="ai:saveClicked"[^>]*id="save-settings-btn"/);
    });
});

describe('an address change inside the page', () => {
    it('opens the tab it names in place, mounts what that tab holds, and keeps what was typed', async () => {
        const o = open();
        const h = mount(o);
        o.h.run('App.loadPageModule = async () => ({ section: () => "<section id=\\"iceb-card\\"></section>" })');
        await o.page.loadSettings();
        await settle();
        h.el('knowledge-base-text').value = 'Typed';
        o.page.setTab('test');
        o.h.location.hash = '#/ai_settings?card=iceb';   // a link followed while the page is open
        o.page.onHashChange();
        await settle();
        assert.equal(o.page.activeTab(), 'extras');
        assert.equal(h.el('ai-panel-extras').hidden, false);
        assert.equal(o.calls.filter((c) => c.name === 'getIceBreakers').length, 1);
        assert.equal(h.el('knowledge-base-text').value, 'Typed');
    });
});

describe('each tab asks for nothing before it opens', () => {
    it('the video library and the ice breakers wait for Instagram extras', async () => {
        const o = open();
        const h = mount(o);
        o.h.run('App.loadPageModule = async () => ({ section: () => "<section id=\\"iceb-card\\"></section>" })');
        await o.page.loadSettings();
        // The card is ready for the owner, as a server with Meta vision answers.
        o.page.adoptMuse({ switches: { dm_media: false, voice: false, memory: true }, allow: { everyone: false, senders: [] }, daily_usd: 3, spent_usd: 0, ready: true, model: 'x', soon: {} });
        await settle();
        if (o.page._muse && o.page._muse.status !== 'ready') return assert.fail(`the Meta vision card is not ready in this test: ${o.page._muse.status}`);
        assert.deepEqual(o.calls.filter((c) => c.name === 'getMuseLibrary' || c.name === 'getIceBreakers'), [], 'nothing on Answers');
        o.page.setTab('test');
        await settle();
        assert.deepEqual(o.calls.filter((c) => c.name === 'getMuseLibrary' || c.name === 'getIceBreakers'), [], 'nothing on Test');
        void h;
        o.page.setTab('extras');
        await settle();
        assert.equal(o.calls.filter((c) => c.name === 'getMuseLibrary').length, 1, 'the library, once');
        assert.equal(o.calls.filter((c) => c.name === 'getIceBreakers').length, 1, 'the ice breakers, once');
        o.page.setTab('answers');
        o.page.setTab('extras');
        await settle();
        assert.equal(o.calls.filter((c) => c.name === 'getMuseLibrary').length, 1, 'not again on a second visit to the tab');
        assert.equal(o.calls.filter((c) => c.name === 'getIceBreakers').length, 1);
    });

    it('opening the page on Instagram extras asks for them at once', async () => {
        const o = open({ hash: '#/ai_settings?tab=extras' });
        mount(o);
        o.h.run('App.loadPageModule = async () => ({ section: () => "<section id=\\"iceb-card\\"></section>" })');
        o.h.el('page-container').innerHTML = '';
        o.h.document.getElementById = ((orig) => (id: string) => (id === 'page-container' ? Object.assign(o.h.el('page-container'), { querySelector: () => ({}) }) : orig(id)))(o.h.document.getElementById);
        o.page.render();
        await settle();
        assert.equal(o.calls.filter((c) => c.name === 'getIceBreakers').length, 1);
    });

    it('opening the page on Answers (or Test) asks for neither the ice breakers nor the library', async () => {
        for (const hash of ['#/ai_settings', '#/ai_settings?tab=test']) {
            const o = open({ hash });
            mount(o);
            o.h.run('App.loadPageModule = async () => ({ section: () => "<section id=\\"iceb-card\\"></section>" })');
            o.h.document.getElementById = ((orig) => (id: string) => (id === 'page-container' ? Object.assign(o.h.el('page-container'), { querySelector: () => ({}) }) : orig(id)))(o.h.document.getElementById);
            o.page.render();
            await settle();
            assert.deepEqual(o.calls.filter((c) => c.name === 'getIceBreakers' || c.name === 'getMuseLibrary'), [], hash);
        }
    });

    it('the sandbox sends nothing until a question is asked, and its panel is not shown before its tab', () => {
        const o = open();
        assert.equal(isShown(String(o.page.shell()), 'test'), false);
        assert.deepEqual(o.calls.filter((c) => c.name === 'testAiSettings'), []);
    });
});

