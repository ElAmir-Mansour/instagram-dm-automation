/**
 * The DM assistant's follow-up delay, as a Settings → Platform card (R1-A2).
 *
 * It is ONE value for the whole deployment (`app_settings`, one key, read and written with no tenant), so it lives where "every workspace" is true and
 * left the DM assistant page, where it sat under a workspace's own settings. The REAL `settings.js` in the shared harness, in both languages:
 *
 *   - the card is the platform admin's, in the Platform tab, and says "This applies to every workspace.";
 *   - the DM assistant page no longer draws the field or reads the delay;
 *   - the card is asked for only where the DM assistant module is on (its route is that module's, so a workspace without it would 404);
 *   - a good value saves through the route and says so; a value the server would refuse stops before ANY request, with the reason; 0 means off.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const FOLLOWUP = { minutes: 240, defaultMinutes: 240, min: 0, max: 1320 };

function load(lang: 'ar' | 'en', options: { admin?: boolean; api?: Json; modules?: string[]; hash?: string } = {}) {
    const stubs: Json = { token: 't', ...(options.api ?? {}) };
    const api = new Proxy(stubs, { get: (target, prop) => (prop in target ? target[prop as string] : () => Promise.reject(new Error(`API.${String(prop)} is not stubbed`))) });
    const h = loadDashboard({ lang, app: true, hash: options.hash ?? '#/settings?s=platform', files: ['dashboard/js/pages/admin_common.js', 'dashboard/js/pages/settings.js'], globals: { API: api } });
    const admin = options.admin ?? true;
    h.App.isAdmin = () => admin;
    h.App.canAdminister = () => admin;
    h.App.loadPageModule = async () => null;
    if (options.modules) h.App.hasModule = (id: string) => options.modules!.includes(id);
    for (const id of ['page-title', 'page-subtitle', 'sidebar', 'mobile-menu-btn']) h.el(id);
    return { h, t: h.t, Settings: h.run<Json>('SettingsPage'), container: h.el('page-container') as Json };
}

const text = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

describe('the follow-up delay card (Settings → Platform)', () => {
    for (const lang of ['ar', 'en'] as const) {
        it(`is a Platform card for the platform admin, says it applies to every workspace, and holds the delay and its help (${lang})`, () => {
            const { Settings, t } = load(lang);
            const card = Array.from<Json>(Settings.CARDS).find((c) => c.id === 'dm-followup')!;
            assert.ok(card, 'the card is registered');
            assert.equal(card.group, 'platform');
            assert.equal(card.who, 'admin');
            assert.equal(card.module, 'dm_assistant');
            const markup = String(Settings.followupSection({ ...FOLLOWUP, minutes: 10 }, null));
            assert.ok(markup.includes(t('settings.followup.scope')));
            assert.equal(t('settings.followup.scope'), lang === 'ar' ? 'ينطبق هذا على كل مساحات العمل.' : 'This applies to every workspace.');
            assert.ok(markup.includes(t('ai.salesFollowup')) && markup.includes(t('ai.salesFollowupDesc')));
            const input = markup.match(/<input[^>]*\bid="settings-followup-minutes"[^>]*>/)?.[0] ?? '';
            for (const attr of [/\btype="number"/, /\bdir="ltr"/, /\binputmode="numeric"/, /\bmin="0"/, /\bmax="1320"/, /\bstep="1"/, /\bvalue="10"/]) assert.match(input, attr);
            assert.match(markup, /<label[^>]*for="settings-followup-minutes"/);
            assert.ok(markup.includes('data-submit="settings:saveFollowup"'));
        });
    }

    it('the DM assistant page does not draw or read the delay any more', () => {
        const page = readFileSync('dashboard/js/pages/ai_settings.js', 'utf8');
        assert.equal(/sales-followup|getSalesFollowup|saveSalesFollowup|followupMinutes/.test(page), false);
    });

    it('is asked for, and drawn, for the platform admin, in the Platform tab', async () => {
        const calls: number[] = [];
        const { Settings, container, t } = load('en', { api: { getSalesFollowup: async () => { calls.push(1); return { ...FOLLOWUP, minutes: 90 }; } } });
        Settings.moduleOn = () => true;
        await Settings.render();
        await settle();
        assert.equal(calls.length, 1);
        const html = container.innerHTML;
        assert.ok(html.includes('data-settings-card="dm-followup"'));
        assert.ok(text(html).includes(t('settings.followup.title')));
        assert.match(html, /id="settings-followup-minutes"[^>]*value="90"/);
    });

    it('is never asked for, and never drawn, for anyone but a platform admin', async () => {
        const calls: number[] = [];
        const { Settings, container } = load('en', { admin: false, api: { getSalesFollowup: async () => { calls.push(1); return FOLLOWUP; } } });
        await Settings.render();
        await settle();
        assert.equal(calls.length, 0);
        assert.equal(container.innerHTML.includes('dm-followup'), false);
    });

    it('is not asked for where the DM assistant module is off: its route would answer MODULE_OFF, and the card is not drawn', async () => {
        const calls: number[] = [];
        const { Settings, container } = load('en', { modules: ['inbox'], api: { getSalesFollowup: async () => { calls.push(1); return FOLLOWUP; } } });
        await Settings.render();
        await settle();
        assert.equal(calls.length, 0);
        assert.equal(container.innerHTML.includes('data-settings-card="dm-followup"'), false);
    });

    it('a failed read says so on the card, with Retry, and the rest of the page still draws', async () => {
        const { Settings, container, t } = load('en', { api: { getSalesFollowup: async () => { throw new Error('Failed to read the follow-up delay.'); } } });
        Settings.moduleOn = () => true;
        await Settings.render();
        await settle();
        const html = container.innerHTML;
        assert.ok(html.includes(t('settings.followup.loadFailed')));
        assert.ok(html.includes('data-settings-card="storage"') || html.includes('data-settings-card="alerts"'), 'other Platform cards are there');
    });

    it('reads only a whole number of minutes in range', () => {
        const { Settings } = load('en');
        const read = (value: string) => Settings.followupMinutes(value, { min: 0, max: 1320 });
        assert.equal(read('240'), 240);
        assert.equal(read(' 10 '), 10);
        assert.equal(read('0'), 0);
        assert.equal(read('1320'), 1320);
        for (const bad of ['', '1321', '-5', '4.5', 'abc', '1e3']) assert.equal(read(bad), null, bad);
    });

    it('says what is wrong with a value, and that 0 means off, as text', () => {
        for (const lang of ['ar', 'en'] as const) {
            const { Settings, t } = load(lang);
            assert.deepEqual(JSON.parse(JSON.stringify(Settings.followupHint(null, 1320))), { tone: 'warning', text: t('ai.salesFollowupInvalid', { max: 1320 }) });
            assert.deepEqual(JSON.parse(JSON.stringify(Settings.followupHint(0, 1320))), { tone: 'muted', text: t('ai.salesFollowupOff') });
            assert.equal(Settings.followupHint(240, 1320), null);
        }
    });

    describe('saving it', () => {
        async function save(value: string, over: Json = {}) {
            const saves: Json[] = [];
            const { h, Settings, container, t } = load('en', { api: { getSalesFollowup: async () => FOLLOWUP, saveSalesFollowup: async (body: Json) => { saves.push(body); return { ...FOLLOWUP, minutes: body.minutes }; }, ...over } });
            Settings.moduleOn = () => true;
            await Settings.render();
            await settle();
            const toasts: { message: string; type?: string }[] = [];
            h.run<Json>('UI').toast = (message: unknown, type?: string) => { toasts.push({ message: String(message), type }); };
            h.el('settings-followup-minutes').value = value;
            const form = h.el('followup-settings-form') as Json;
            form.dataset = { min: '0', max: '1320' };
            await Settings.saveFollowup(form, { preventDefault() {} });
            return { saves, toasts, t, container };
        }

        it('a good value goes to its own route as { minutes } and says it saved', async () => {
            const { saves, toasts, t } = await save('10');
            assert.deepEqual(JSON.parse(JSON.stringify(saves)), [{ minutes: 10 }]);
            assert.equal(toasts.at(-1)!.type, 'success');
            assert.equal(toasts.at(-1)!.message, t('settings.followup.saved'));
        });

        it('0 is saved as 0: follow-ups off', async () => {
            const { saves } = await save('0');
            assert.deepEqual(JSON.parse(JSON.stringify(saves)), [{ minutes: 0 }]);
        });

        it('a value the server would refuse stops before ANY request, with the reason', async () => {
            const { saves, toasts } = await save('1500');
            assert.deepEqual(saves, []);
            assert.equal(toasts.length, 1);
            assert.equal(toasts[0]!.type, 'error');
            assert.match(toasts[0]!.message, /0 to 1320/);
        });

        it('a failed save says so and keeps the page', async () => {
            const { toasts } = await save('10', { saveSalesFollowup: async () => { throw new Error('Failed to save the follow-up delay.'); } });
            assert.equal(toasts.at(-1)!.type, 'error');
        });
    });
});
