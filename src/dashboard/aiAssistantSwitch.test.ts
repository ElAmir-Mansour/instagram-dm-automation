/**
 * The DM assistant page: the main switch acts at once, the status line says who answers, and the engine room is the platform admin's (R1-A1, R1-A2).
 *
 * The REAL `ai_settings.js` in a `node:vm` context, in both languages, as aiEngine.test.ts loads it. What is pinned:
 *
 *   - the switch saves at once through its own route, with exactly `{ is_active }`; turning it off says so with an Undo that turns it back on; the
 *     agent gate's refusal on turning it on is said with `UI.errorText` and the switch goes back to off;
 *   - the switch neither saves nor discards what is typed in the form below it, and is never "unsaved" itself; a Save sends the last state the
 *     server confirmed, never the checkbox mid-flight;
 *   - the status line is built from what the server resolved, each part from data: a part the page does not know is left out, never guessed;
 *   - anyone but the platform admin has no engine, model, temperature or fallback on the page, one read-only "Answers with" line instead, and their
 *     Save names none of those fields (so the server keeps what it stores); the platform admin has them, folded under "Engine (advanced)".
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import vm from 'node:vm';

type Json = Record<string, any>;
type Lang = 'ar' | 'en';

interface FakeEl {
    id: string;
    value: string;
    checked: boolean;
    disabled: boolean;
    hidden?: boolean;
    innerHTML: string;
    textContent: string;
    scrollTop: number;
    scrollHeight: number;
    classes: Set<string>;
    classList: { toggle(name: string, force?: boolean): boolean; add(name: string): void; remove(name: string): void; contains(name: string): boolean };
    inserted: string[];
    insertAdjacentHTML(where: string, markup: string): void;
    querySelector(selector: string): unknown;
    focus(): void;
    setAttribute(): void;
    getAttribute(): null;
}

function fakeEl(id: string, over: Partial<FakeEl> = {}): FakeEl {
    const classes = new Set<string>();
    const el: FakeEl = {
        id, value: '', checked: false, disabled: false, innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 0, classes,
        classList: {
            toggle: (name, force) => { const on = force === undefined ? !classes.has(name) : force; if (on) classes.add(name); else classes.delete(name); return on; },
            add: (name) => { classes.add(name); }, remove: (name) => { classes.delete(name); }, contains: (name) => classes.has(name),
        },
        inserted: [],
        insertAdjacentHTML(_where, markup) { this.inserted.push(markup); },
        querySelector: () => null, focus: () => {}, setAttribute: () => {}, getAttribute: () => null,
        ...over,
    };
    return el;
}

function load(lang: Lang, opts: { admin?: boolean; api?: Json; canOperate?: boolean } = {}) {
    const noop = (): void => {};
    const stub = {
        addEventListener: noop, removeEventListener: noop,
        querySelectorAll: () => [], querySelector: () => null,
        appendChild: noop, setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        style: {}, dataset: {}, focus: noop, remove: noop, closest: () => null,
        contains: () => false, children: [], innerHTML: '',
    };
    const dom = new Map<string, FakeEl>();
    const adminCalls: number[] = [];
    const api: Json = {
        token: 'test',
        getAdminAi: async () => { adminCalls.push(1); return { purposes: [], providers: [] }; },
        ...(opts.api ?? {}),
    };
    const ctx: Json = {
        document: {
            ...stub,
            createElement: () => ({ ...stub }),
            body: { ...stub }, head: { ...stub },
            documentElement: { ...stub, lang, dir: lang === 'ar' ? 'rtl' : 'ltr' },
            getElementById: (id: string) => dom.get(id) ?? null,
            activeElement: null,
            visibilityState: 'visible',
        },
        window: { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '#/ai_settings' } },
        location: { hash: '#/ai_settings', pathname: '/dashboard', origin: 'https://example.test' },
        Intl, console, clearTimeout, clearInterval, setTimeout, setInterval,
        requestAnimationFrame: (f: () => void) => f(),
        navigator: { language: lang },
        CSS: { escape: (v: string) => String(v) },
        API: api,
        App: { currentTheme: () => 'auto', navigate: noop, isAdmin: () => opts.admin ?? true, canOperate: () => opts.canOperate ?? true },
        localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
        URLSearchParams,
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    for (const f of [
        'dashboard/js/components.js',
        'dashboard/js/i18n.js', 'dashboard/js/i18n.ar.js', 'dashboard/js/i18n.en.js',
        'dashboard/js/motion.js',
        'dashboard/js/pages/ai_settings.js',
    ]) {
        vm.runInContext(readFileSync(f, 'utf8'), ctx, { filename: f });
    }
    vm.runInContext(`I18N.lang = ${JSON.stringify(lang)};`, ctx);
    const pages = vm.runInContext('({ AiSettingsPage, UI, t })', ctx) as {
        AiSettingsPage: Json; UI: Json; t: (key: string, params?: Json) => string;
    };
    // The real toast needs a container this DOM does not have; what was said is the point.
    const toasts: { message: string; type?: string }[] = [];
    pages.UI.toast = (message: unknown, type?: string) => { toasts.push({ message: String(message), type }); };
    // The real undo toast needs a toast region; what matters is what it said and what Undo does.
    const undos: { message: string; undo: () => unknown }[] = [];
    pages.UI.undoToast = (message: unknown, options: { onUndo: () => unknown }) => { undos.push({ message: String(message), undo: options.onUndo }); return Promise.resolve(false); };
    return { ...pages, dom, toasts, undos, adminCalls, api };
}


const LANGS = ['ar', 'en'] as const;
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const iso = (value: string): string => `\u2068${value}\u2069`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ANSWERING = { configured: true, active: true, engine: 'gemini', salesMode: 'on', testSenders: null, usesLayer: true, label: 'Meta muse-spark-1.3', salesLabel: 'Meta muse-spark-1.3', routeFailed: false, fallback: 'gemini' };
const SETTINGS = { is_active: true, system_prompt: 'Saved prompt', knowledge_base: 'Saved knowledge', model: 'gemini-3.5-flash', temperature: 0.3, engine: 'providers', gemini_fallback: true, sales_mode: 'on', sales_test_senders: [], answering: ANSWERING };

/** The elements the page finds by id; the form's, the switch's and the two lines. */
function mount(dom: Map<string, FakeEl>, { engineRoom = true }: { engineRoom?: boolean } = {}): void {
    for (const id of [
        'ai-active-toggle', 'ai-status', 'ai-answers-with', 'system-prompt-text', 'knowledge-base-text', 'save-settings-btn', 'ai-settings-error', 'ai-unsaved-note',
        'sales-mode-selector', 'sales-test-senders', 'sales-senders-block', 'sales-senders-hint',
        ...(engineRoom ? ['model-selector', 'temp-slider', 'temp-value', 'engine-selector', 'gemini-fallback-toggle', 'fallback-block', 'engine-route-hint', 'ai-gemini-group-title'] : []),
    ]) dom.set(id, fakeEl(id));
    dom.get("ai-status")!.hidden = true;
    if (engineRoom) {
        dom.get('engine-selector')!.value = 'gemini';
        dom.get('gemini-fallback-toggle')!.checked = true;
    }
}

async function loaded(lang: Lang, opts: { admin?: boolean; api?: Json; settings?: Json; canOperate?: boolean } = {}) {
    const admin = opts.admin ?? true;
    const calls: { name: string; body?: Json }[] = [];
    const api: Json = {
        getAiSettings: async () => { calls.push({ name: 'getAiSettings' }); return opts.settings ?? SETTINGS; },
        saveAiSettings: async (body: Json) => { calls.push({ name: 'saveAiSettings', body }); return { ...body, answering: ANSWERING }; },
        setAiActive: async (body: Json) => { calls.push({ name: 'setAiActive', body }); return { is_active: body.is_active, answering: { ...ANSWERING, active: body.is_active } }; },
        getSalesVariants: async () => null,
        ...(opts.api ?? {}),
    };
    const h = load(lang, { admin, api, canOperate: opts.canOperate });
    mount(h.dom, { engineRoom: admin });
    await h.AiSettingsPage.loadSettings();
    await settle();
    return { ...h, calls };
}

const flip = (h: { dom: Map<string, FakeEl> }, on: boolean) => { h.dom.get('ai-active-toggle')!.checked = on; };

describe('The main switch acts at once (R1-A1)', () => {
    it('is outside the form, with the status line under its heading, and names the assistant, not keyword replies', () => {
        for (const lang of LANGS) {
            const { AiSettingsPage, t } = load(lang);
            const shell = String(AiSettingsPage.shell());
            const form = shell.slice(shell.indexOf('<form id="ai-settings-form"'), shell.indexOf('</form>'));
            assert.ok(shell.includes('id="ai-active-toggle"'));
            assert.equal(form.includes('ai-active-toggle'), false, 'the switch is not part of the form that waits for Save');
            assert.match(shell, /id="ai-active-toggle" data-change="ai:toggleActive"/);
            assert.ok(shell.indexOf('id="ai-status"') > 0 && shell.indexOf('id="ai-status"') < shell.indexOf('<form id="ai-settings-form"'), 'the line is above the form');
            assert.equal(t('ai.enableTitle'), lang === 'ar' ? 'المساعد يردّ على الرسائل الخاصة' : 'The assistant answers DMs');
            assert.ok(!t('ai.enableDesc').includes(lang === 'ar' ? 'تلقائي' : 'automatically using AI'), 'no keyword-reply wording');
            assert.ok(t('ai.enableDesc').includes(lang === 'ar' ? 'في الحال' : 'at once'), 'it says it takes effect at once');
        }
    });

    it('turning it off saves at once with exactly { is_active: false }, saves nothing else, and offers Undo', async () => {
        for (const lang of LANGS) {
            const h = await loaded(lang);
            h.calls.length = 0;
            flip(h, false);
            await h.AiSettingsPage.toggleActive();
            assert.deepEqual(plain(h.calls), [{ name: 'setAiActive', body: { is_active: false } }]);
            assert.equal(h.dom.get('ai-active-toggle')!.checked, false);
            assert.equal(h.undos.length, 1);
            assert.equal(h.undos[0]!.message, h.t('ai.stopped'));
            assert.equal(h.t('ai.stopped'), lang === 'ar' ? 'توقف المساعد عن الردّ على الرسائل الخاصة.' : 'The assistant stopped answering DMs.');
            assert.equal(h.dom.get('ai-status')!.textContent, h.t('ai.status.off'), 'the line now says Off');
        }
    });

    it('Undo turns it back on, through the same route, and the line says On again', async () => {
        const h = await loaded('en');
        flip(h, false);
        await h.AiSettingsPage.toggleActive();
        h.calls.length = 0;
        await h.undos[0]!.undo();
        assert.deepEqual(plain(h.calls), [{ name: 'setAiActive', body: { is_active: true } }]);
        assert.equal(h.dom.get('ai-active-toggle')!.checked, true);
        assert.ok(h.dom.get('ai-status')!.textContent.startsWith(h.t('ai.status.on')));
        assert.equal(h.undos.length, 1, 'turning it back on does not offer another Undo');
    });

    it('turning it on can be refused by the agent gate: the reason is said with UI.errorText and the switch goes back to off', async () => {
        for (const lang of LANGS) {
            const refusal = Object.assign(new Error('This assistant cannot be switched on until your profile is complete.'), { status: 409, code: 'PROFILE_INCOMPLETE', body: { code: 'PROFILE_INCOMPLETE' } });
            const h = await loaded(lang, { settings: { ...SETTINGS, is_active: false, answering: { ...ANSWERING, active: false } }, api: { setAiActive: async () => { throw refusal; } } });
            assert.equal(h.dom.get('ai-active-toggle')!.checked, false);
            flip(h, true);
            await h.AiSettingsPage.toggleActive();
            assert.equal(h.dom.get('ai-active-toggle')!.checked, false, 'back to off');
            assert.equal(h.toasts.length, 1);
            assert.equal(h.toasts[0]!.type, 'error');
            assert.equal(h.toasts[0]!.message, h.UI.errorText(refusal).sentence);
            assert.equal(h.dom.get('ai-status')!.textContent, h.t('ai.status.off'), 'the line still says Off');
        }
    });

    it('any other failure puts the switch back where it was, and says why', async () => {
        const h = await loaded('en', { api: { setAiActive: async () => { throw Object.assign(new Error('Failed to update AI settings.'), { status: 500 }); } } });
        flip(h, false);
        await h.AiSettingsPage.toggleActive();
        assert.equal(h.dom.get('ai-active-toggle')!.checked, true);
        assert.equal(h.toasts.at(-1)!.type, 'error');
        assert.equal(h.undos.length, 0, 'nothing was stopped, so there is nothing to undo');
    });

    it('neither saves nor discards what is typed in the form: no reload, no save, the texts and the unsaved note stay as they were', async () => {
        const h = await loaded('en');
        h.dom.get('system-prompt-text')!.value = 'Typed but not saved';
        h.dom.get('knowledge-base-text')!.value = 'Also typed';
        assert.equal(h.AiSettingsPage.hasUnsavedChanges(), true);
        h.calls.length = 0;
        flip(h, false);
        await h.AiSettingsPage.toggleActive();
        assert.deepEqual(h.calls.map((c) => c.name), ['setAiActive'], 'one request, and it is not a reload');
        assert.equal(h.dom.get('system-prompt-text')!.value, 'Typed but not saved');
        assert.equal(h.dom.get('knowledge-base-text')!.value, 'Also typed');
        assert.equal(h.AiSettingsPage.hasUnsavedChanges(), true, 'the edits are still unsaved');
        await h.undos[0]!.undo();
        assert.equal(h.dom.get('system-prompt-text')!.value, 'Typed but not saved', 'and Undo leaves them too');
    });

    it('is never unsaved itself: a moved switch alone leaves nothing waiting for Save', async () => {
        const h = await loaded('en');
        assert.equal(h.AiSettingsPage.hasUnsavedChanges(), false);
        flip(h, false);
        assert.equal(h.AiSettingsPage.hasUnsavedChanges(), false, 'the checkbox alone is not an edit');
        assert.equal(h.AiSettingsPage.canLeave(), true);
    });

    it('a Save sends the last state the server confirmed: off stays off after Save, whatever the checkbox shows mid-flight', async () => {
        const h = await loaded('en');
        flip(h, false);
        await h.AiSettingsPage.toggleActive();
        h.calls.length = 0;
        await h.AiSettingsPage.saveSettings({ querySelector: () => null }, { preventDefault() {} });
        const save = h.calls.find((c) => c.name === 'saveAiSettings')!;
        assert.equal(save.body!.is_active, false);
        // A checkbox flipped but not confirmed (a request still in flight) is not what Save sends.
        flip(h, true);
        h.calls.length = 0;
        await h.AiSettingsPage.saveSettings({ querySelector: () => null }, { preventDefault() {} });
        assert.equal(h.calls.find((c) => c.name === 'saveAiSettings')!.body!.is_active, false);
    });

    it('a tenant with no agent row shows the switch off, because nothing answers until it is saved or switched on', async () => {
        const h = await loaded('en', { settings: { ...SETTINGS, is_active: true, answering: { ...ANSWERING, configured: false, active: false } } });
        assert.equal(h.dom.get('ai-active-toggle')!.checked, false);
        assert.equal(h.dom.get('ai-status')!.textContent, `${h.t('ai.status.off')} · ${h.t('ai.status.notSetUp')}`);
    });

    it('a viewer cannot move it: nothing is sent', async () => {
        const h = await loaded('en', { canOperate: false });
        h.calls.length = 0;
        flip(h, false);
        await h.AiSettingsPage.toggleActive();
        assert.deepEqual(h.calls, []);
    });

    it('a second change while the first is in flight waits: one request, and the checkbox shows what the server last confirmed', async () => {
        let release: (v: Json) => void = () => {};
        const h = await loaded('en', { api: { setAiActive: (body: Json) => new Promise((resolve) => { release = () => resolve({ is_active: body.is_active, answering: { ...ANSWERING, active: body.is_active } }); }) } });
        flip(h, false);
        const first = h.AiSettingsPage.toggleActive();
        assert.equal(h.dom.get('ai-active-toggle')!.disabled, true, 'disabled while in flight');
        flip(h, true);
        await h.AiSettingsPage.toggleActive();
        assert.equal(h.dom.get('ai-active-toggle')!.checked, true, 'the second change was ignored: it shows the confirmed state');
        release({});
        await first;
        assert.equal(h.dom.get('ai-active-toggle')!.disabled, false);
    });
});

describe('The status line is built from what the server resolved (R1-A1)', () => {
    for (const lang of LANGS) {
        it(`says on or off, the sales assistant, who it answers, the model and the fallback, each from data (${lang})`, () => {
            const { AiSettingsPage, t } = load(lang);
            const line = (over: Json) => AiSettingsPage.statusLine({ ...ANSWERING, ...over });
            const sep = ' · ';
            assert.equal(line({}), [t('ai.status.on'), t('ai.status.withLabel', { who: t('ai.status.salesOn'), label: iso('Meta muse-spark-1.3') }), t('ai.status.fallback')].join(sep));
            assert.equal(line({ active: false }), t('ai.status.off'));
            assert.equal(line({ configured: false, active: false }), `${t('ai.status.off')}${sep}${t('ai.status.notSetUp')}`);
            // Sales Off: the assistant answers everyone, with the engine's model.
            assert.equal(line({ salesMode: 'off', usesLayer: false, fallback: null, label: 'gemini-2.5-flash', salesLabel: null }),
                [t('ai.status.on'), t('ai.status.withLabel', { who: t('ai.status.everyone'), label: iso('gemini-2.5-flash') })].join(sep));
            // Test: the sales assistant answers the listed senders with the route, everyone else gets the engine.
            assert.equal(line({ salesMode: 'test', testSenders: 2, label: 'gemini-2.5-flash' }),
                [t('ai.status.on'), t('ai.status.withLabel', { who: t('ai.status.salesTest'), label: iso('Meta muse-spark-1.3') }), t('ai.status.others', { label: iso('gemini-2.5-flash') }), t('ai.status.fallback')].join(sep));
            assert.equal(line({ salesMode: 'test', testSenders: 0 }), [t('ai.status.on'), t('ai.status.salesTestNone'), t('ai.status.fallback')].join(sep));
            // A route that cannot answer is said.
            assert.ok(line({ routeFailed: true, label: null, salesLabel: null }).includes(t('ai.status.noRoute')));
        });

        it(`leaves out a part it does not know and never guesses one (${lang})`, () => {
            const { AiSettingsPage, t } = load(lang);
            const noLabel = AiSettingsPage.statusLine({ ...ANSWERING, label: null, salesLabel: null });
            assert.equal(noLabel, [t('ai.status.on'), t('ai.status.salesOn'), t('ai.status.fallback')].join(' · '), 'no model named, so no "with"');
            const noFallback = AiSettingsPage.statusLine({ ...ANSWERING, fallback: null });
            assert.equal(noFallback.includes(t('ai.status.fallback')), false);
            const bare = AiSettingsPage.statusLine({ active: true });
            assert.equal(bare, [t('ai.status.on'), t('ai.status.everyone')].join(' · '), 'only what is known');
            for (const nothing of [undefined, null, 'x', 7]) assert.equal(AiSettingsPage.statusLine(nothing), null, String(nothing));
        });
    }

    it('is written as text under the switch after a load, and hidden for a server that sent nothing', async () => {
        const withData = await loaded('en');
        assert.ok(withData.dom.get('ai-status')!.textContent.startsWith('On · '));
        assert.equal(withData.dom.get('ai-status')!.hidden, false);
        const { answering: _drop, ...older } = SETTINGS;
        const without = await loaded('en', { settings: older });
        assert.equal(without.dom.get('ai-status')!.textContent, '');
        assert.equal(without.dom.get('ai-status')!.hidden, true);
    });

    it('is repainted after a Save, from the answer the server resolved for the new settings', async () => {
        const h = await loaded('en', { api: { saveAiSettings: async (body: Json) => ({ ...body, answering: { ...ANSWERING, salesMode: 'off', usesLayer: false, fallback: null, label: 'gemini-3.5-flash', salesLabel: null } }) } });
        await h.AiSettingsPage.saveSettings({ querySelector: () => null }, { preventDefault() {} });
        assert.ok(h.dom.get('ai-status')!.textContent.includes(iso('gemini-3.5-flash')));
    });

    it('is written as text: a label with markup in it stays text', () => {
        const { AiSettingsPage } = load('en');
        const line = AiSettingsPage.statusLine({ ...ANSWERING, label: '<img src=x>', salesLabel: '<img src=x>' });
        assert.ok(line.includes('<img src=x>'), 'kept as characters; the page sets textContent, never innerHTML');
    });
});

describe('The engine room is the platform admin\'s (R1-A2)', () => {
    const ENGINE_IDS = ['engine-selector', 'gemini-fallback-toggle', 'model-selector', 'temp-slider', 'fallback-block'];

    for (const lang of LANGS) {
        it(`anyone else has none of the engine controls, and one read-only line instead (${lang})`, () => {
            const { AiSettingsPage, t } = load(lang, { admin: false });
            const shell = String(AiSettingsPage.shell());
            for (const id of ENGINE_IDS) assert.equal(shell.includes(`id="${id}"`), false, `${id} is not on their page`);
            assert.equal(shell.includes('ai-engine-fold'), false);
            assert.ok(shell.includes('id="ai-answers-with"'));
            assert.equal(t('ai.answersWith', { label: 'X' }), lang === 'ar' ? 'يجيب بـ: X' : 'Answers with: X');
        });

        it(`the platform admin has them, in the Advanced tab, with model and temperature as the fallback's own settings (${lang})`, () => {
            const { AiSettingsPage, t } = load(lang, { admin: true });
            const shell = String(AiSettingsPage.shell());
            const from = shell.indexOf('id="ai-panel-advanced"');
            const panel = shell.slice(from, shell.indexOf('</section>', from));
            assert.ok(from > -1 && panel.length > 0, 'a panel of its own');
            assert.ok(panel.includes(`>${t('ai.engineAdvanced')}</h3>`));
            for (const id of ENGINE_IDS) assert.ok(panel.includes(`id="${id}"`), `${id} is inside the Advanced panel`);
            assert.equal(shell.includes('id="ai-answers-with"'), false, 'no read-only line next to the real controls');
            assert.equal(t('ai.engineAdvanced'), lang === 'ar' ? 'المحرّك (متقدّم)' : 'Engine (advanced)');
            assert.equal(t('ai.fallbackGroup'), lang === 'ar' ? 'الاحتياطي (Gemini)' : 'Fallback (Gemini)');
        });
    }

    it('the model and temperature group is titled Fallback (Gemini) while the providers layer writes the replies, and Gemini settings otherwise', async () => {
        const h = await loaded('en');
        assert.equal(h.dom.get('ai-gemini-group-title')!.textContent, h.t('ai.fallbackGroup'), 'providers engine');
        h.dom.get('engine-selector')!.value = 'gemini';
        h.dom.get('sales-mode-selector')!.value = 'off';
        h.AiSettingsPage.engineChanged();
        assert.equal(h.dom.get('ai-gemini-group-title')!.textContent, h.t('ai.geminiGroup'));
    });

    it('the read-only line shows the server\'s label for someone who cannot see the engine room', async () => {
        const h = await loaded('en', { admin: false });
        assert.equal(h.dom.get('ai-answers-with')!.textContent, `Answers with: ${iso('Meta muse-spark-1.3')}`);
        assert.equal(h.dom.get('ai-answers-with')!.hidden, false);
        const none = await loaded('en', { admin: false, settings: { ...SETTINGS, answering: { ...ANSWERING, label: null } } });
        assert.equal(none.dom.get('ai-answers-with')!.hidden, true, 'a label the server did not name is left out');
    });

    it('a Save by someone else names none of the engine fields, so the server keeps what it stores', async () => {
        const h = await loaded('en', { admin: false });
        h.calls.length = 0;
        await h.AiSettingsPage.saveSettings({ querySelector: () => null }, { preventDefault() {} });
        const body = h.calls.find((c) => c.name === 'saveAiSettings')!.body!;
        for (const field of ['engine', 'gemini_fallback', 'model', 'temperature']) assert.equal(field in body, false, `${field} is not sent`);
        assert.equal(body.system_prompt, 'Saved prompt');
    });

    it('the platform admin\'s Save is what it always was: every engine field, as on screen', async () => {
        const h = await loaded('en', { admin: true });
        h.calls.length = 0;
        await h.AiSettingsPage.saveSettings({ querySelector: () => null }, { preventDefault() {} });
        const body = h.calls.find((c) => c.name === 'saveAiSettings')!.body!;
        assert.equal(body.engine, 'providers');
        assert.equal(body.gemini_fallback, true);
        assert.equal(body.model, 'gemini-3.5-flash');
        assert.equal(body.temperature, 0.3);
    });

    it('the sandbox of someone else tests on the stored model and temperature, so it matches what customers get', async () => {
        const h = await loaded('en', { admin: false });
        const payload = h.AiSettingsPage.sandboxPayload('hello');
        assert.equal(payload.model, 'gemini-3.5-flash');
        assert.equal(payload.temperature, 0.3);
        assert.equal('engine' in payload, false);
    });

    it('nothing about the engine is unsaved for someone who cannot change it', async () => {
        const h = await loaded('en', { admin: false });
        assert.equal(h.AiSettingsPage.hasUnsavedChanges(), false);
    });
});
