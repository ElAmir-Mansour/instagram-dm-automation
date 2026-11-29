/**
 * Settings reads and draws only the open tab, and an action redraws only its own card (R4-S1).
 *
 * Before: arriving on Settings asked for every tab's data at once (22 reads for a platform admin on Channels, 4 s for the slowest), while
 * only one tab is shown, and every save did it again. Now `load(groups)` asks for the reads of the open tab's cards (`CARD_READS`),
 * a tab opened later reads its own once (`drawGroup`), and a read two tabs share is made once.
 *
 * The REAL `settings.js` and `app.js` in the shared harness; every `API.*` call is counted by name, so a number here is the number of
 * requests the page makes. What only a browser shows (the real scroll, the sticky bars) is for the live check.
 *
 *   - requests per tab, pinned for a platform admin, an owner and a member;
 *   - a tab switch reads that tab's reads once and reuses what another tab already read, and coming back reads nothing;
 *   - each kind of address still lands on its card, once the card has been drawn: old `?s=` names, `?card=`, a card in another tab,
 *     the OAuth returns (TikTok, YouTube, Meta) on Channels with their toast;
 *   - an action (a click, a switch, a Retry) redraws only the card it was made in.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

type Role = 'admin' | 'owner' | 'member';
const ROLES: Record<Role, { isAdmin: boolean; canAdminister: boolean }> = {
    admin: { isAdmin: true, canAdminister: true },
    owner: { isAdmin: false, canAdminister: true },
    member: { isAdmin: false, canAdminister: false },
};

const ALL_SCOPES = ['pages_manage_engagement', 'pages_messaging', 'instagram_manage_comments', 'instagram_manage_messages', 'instagram_content_publish', 'instagram_manage_insights', 'read_insights'];
const FIXTURES: Record<string, unknown> = {
    getTokenStatus: { status: 'valid', type: 'PAGE', expiresAt: null, dataAccessExpiresAt: null, scopes: ALL_SCOPES, instagramPageId: 'ig-1', facebookPageId: 'fb-1', isActive: true },
    getMetaConnection: { enabled: true, appConfigured: true, redirectUriConfigured: true, connection: { connected: true, via: 'login', instagramUsername: 'mybrand', webhookSubscribed: true, reconnectDue: false, tokenStatus: 'valid' } },
    getTikTokConnection: { appConfigured: true, connection: { connected: true, status: 'active', displayName: 'Sample', refreshExpiresAt: null, canUpload: true } },
    getYouTubeConnection: { appConfigured: true, connection: { connected: true, status: 'active', channelTitle: 'My channel', refreshExpiresAt: null, canUpload: true } },
    getWhatsAppConnection: { connected: true, status: 'active', display_phone_number: '+20 100 000 0000', verified_name: 'My shop', token_expires_at: null },
    getMediaStorage: { backend: 'supabase', bucket: 'media', url: { value: 'https://x.supabase.co', source: 'database' }, key: { source: 'database', preview: 'ab12' }, connection: { ok: true, bucketExists: true }, usage: { tierBytes: 5 * 1024 ** 3, storage: { bytes: 1024 ** 3, files: 12 }, database: { files: 0, bytes: 0 }, queuedDeletions: 0 } },
    getNotifySettings: { telegram: { enabled: true, botToken: { set: true, last4: 'abcd' }, chatId: '4242', hotLeads: true }, email: { enabled: false, ready: false, to: '', apiKey: { set: false } }, echo: { takeover: false, ownerAppIds: [], documentedAppIds: [] } },
    getSiteSettings: { whatsappNumber: '', contactEmail: '', eidCouponsExpire: '', source: {} },
    getMetaAppSettings: { enabled: true, configId: {}, mode: 'scope', app: { idSet: true, secretSet: true }, publicBaseUrl: 'https://x.example', register: null },
    getTeam: { members: [], invites: [] },
    getAutoArchive: { enabled: true, days: 30, minDays: 7, maxDays: 365, defaultDays: 30 },
    getAdsSettings: { token: { set: false } },
    getWebhookToken: { configuredInDatabase: true, preview: 'ab•••yz', length: 12, webhookUrl: 'https://example.test/webhook' },
    getTenantHealth: null,
};

/** The Settings page with the real `App`, and an `API` that records every call by name and answers from FIXTURES (anything else is refused). */
function rig(role: Role, hash: string, options: { files?: string[]; api?: Json } = {}) {
    const calls: string[] = [];
    const answers: Json = { ...FIXTURES, ...(options.api ?? {}) };
    const api = new Proxy({ token: 't' } as Json, {
        get: (target, prop: string) => (prop in target ? target[prop] : (...args: unknown[]) => {
            calls.push(prop);
            const answer = answers[prop];
            if (typeof answer === 'function') return (answer as (...a: unknown[]) => unknown)(...args);
            return prop in answers ? Promise.resolve(answer) : Promise.reject(new Error(`API.${prop} is not stubbed`));
        }),
    });
    const h = loadDashboard({
        lang: 'en', app: true, hash,
        files: ['dashboard/js/pages/admin_common.js', 'dashboard/js/pages/settings.js', ...(options.files ?? [])],
        globals: { API: api },
    });
    h.App.isAdmin = () => ROLES[role].isAdmin;
    h.App.canAdminister = () => ROLES[role].canAdminister;
    h.App.loadPageModule = async () => null;
    for (const id of ['page-title', 'page-subtitle', 'sidebar', 'mobile-menu-btn']) h.el(id);
    const toasts: string[] = [];
    h.UI.toast = (message: string) => { toasts.push(String(message)); return null; };
    return { h, calls, toasts, Settings: h.run<Json>('SettingsPage'), container: h.el('page-container') as Json, t: h.t };
}

const sorted = (values: string[]): string[] => [...values].sort();

// ─── Requests per tab ────────────────────────────────────────────────────────────────────────

/** What arriving on each tab asks for, as a platform admin, an owner and a member. Pinned: a number that grows is a tab reading what it does not show. */
const ARRIVING: Array<[Role, string, string[]]> = [
    ['admin', 'you', []],
    ['admin', 'team', ['getTeam']],
    ['admin', 'notifications', ['getAutoArchive']],
    ['admin', 'advanced', ['getTokenStatus', 'getWebhookToken']],
    ['admin', 'channels', ['getAdsSettings', 'getMediaStorage', 'getMetaConnection', 'getNotifySettings', 'getTenantHealth', 'getTikTokConnection', 'getTokenStatus', 'getWhatsAppConnection', 'getYouTubeConnection']],
    ['admin', 'platform', ['getAdminExplainers', 'getMediaCleanup', 'getMediaStorage', 'getMetaAppSettings', 'getMetaWebhooks', 'getMonitoringSettings', 'getNotifySettings', 'getOnboardingSettings', 'getSalesFollowup', 'getSiteSettings', 'getTikTokAppSettings', 'getTikTokConnection', 'getYouTubeAppSettings', 'getYouTubeConnection']],
    ['owner', 'you', []],
    ['owner', 'team', ['getTeam']],
    ['owner', 'notifications', ['getAutoArchive']],
    ['owner', 'channels', ['getAdsSettings', 'getMetaConnection', 'getTenantHealth', 'getTikTokConnection', 'getTokenStatus', 'getWhatsAppConnection', 'getYouTubeConnection']],
    ['member', 'you', []],
    ['member', 'notifications', []],
    ['member', 'channels', ['getMetaConnection', 'getTenantHealth', 'getTikTokConnection', 'getTokenStatus', 'getWhatsAppConnection', 'getYouTubeConnection']],
];

describe('Settings: arriving on a tab asks only for that tab\'s reads (R4-S1)', () => {
    for (const [role, tab, expected] of ARRIVING) {
        it(`${role} on ${tab}: ${expected.length} request${expected.length === 1 ? '' : 's'}`, async () => {
            const { Settings, calls } = rig(role, `#/settings?s=${tab}`);
            await Settings.render();
            await settle();
            assert.deepEqual(sorted(calls), sorted(expected));
        });
    }

    it('the totals: one tab is a fraction of what the whole page used to read (22 for a platform admin)', () => {
        const counts = Object.fromEntries(ARRIVING.filter(([role]) => role === 'admin').map(([, tab, calls]) => [tab, calls.length]));
        assert.deepEqual(counts, { you: 0, team: 1, notifications: 1, advanced: 2, channels: 9, platform: 14 });
        // Every read of the old all-at-once page is still made by SOME tab: nothing was dropped, only moved.
        const all = new Set(ARRIVING.flatMap(([, , calls]) => calls));
        for (const name of ['getTokenStatus', 'getWebhookToken', 'getTenantHealth', 'getTikTokConnection', 'getTikTokAppSettings', 'getMediaStorage', 'getSiteSettings', 'getYouTubeConnection', 'getYouTubeAppSettings', 'getMediaCleanup', 'getOnboardingSettings', 'getMetaConnection', 'getMetaAppSettings', 'getNotifySettings', 'getTeam', 'getWhatsAppConnection', 'getAdsSettings', 'getAdminExplainers', 'getMetaWebhooks', 'getMonitoringSettings', 'getAutoArchive', 'getSalesFollowup']) {
            assert.ok(all.has(name), `${name} is read by a tab`);
        }
    });

    it('a tab that is not open has no cards in the page, only an empty hidden panel', async () => {
        const { Settings, container } = rig('admin', '#/settings?s=channels');
        await Settings.render();
        await settle();
        const html: string = container.innerHTML;
        for (const group of ['team', 'notifications', 'you', 'advanced', 'platform']) {
            const panel = new RegExp(`<div class="settings-panel" data-group="${group}"[^>]*>([\\s\\S]*?)</div>`).exec(html);
            assert.ok(panel, `${group} has a panel`);
            assert.match(html, new RegExp(`data-group="${group}"\\s+hidden`));
            assert.equal(panel![1]!.trim(), '', `${group} is not drawn yet`);
        }
        assert.ok(html.includes('data-settings-card="meta"'));
    });

    it('a viewer with no module for a channel is not asked for it, and the summary needs only what is on', async () => {
        const { h, Settings, calls } = rig('owner', '#/settings?s=channels');
        h.App.hasModule = (id: string) => ['inbox', 'keyword_replies', 'dm_assistant', 'scheduler', 'results'].includes(id);
        await Settings.render();
        await settle();
        assert.deepEqual(sorted(calls), ['getMetaConnection', 'getTenantHealth', 'getTokenStatus']);
    });
});

describe('Settings: what a tab needs besides its reads (R4-S1)', () => {
    it('the Platform tab fetches the Meta module itself: its two Meta cards are drawn by it, and Channels may never have been opened', async () => {
        const r = rig('admin', '#/settings?s=platform', { files: ['dashboard/js/pages/meta_connect.js'] });
        const modules: string[] = [];
        r.h.App.loadPageModule = async (name: string) => { modules.push(name); return r.h.run('MetaConnect'); };
        await r.Settings.render();
        await settle();
        assert.ok(modules.includes('meta_connect'));
        assert.ok(r.container.innerHTML.includes('data-settings-card="meta-events"') && r.container.innerHTML.includes('data-settings-card="meta-app"'));
    });

    it('the Meta module repaints the card acted on, from any tab: sending the events back from Platform redraws that card alone', async () => {
        const r = rig('admin', '#/settings?s=platform', { files: ['dashboard/js/pages/meta_connect.js'] });
        r.h.App.loadPageModule = async () => r.h.run('MetaConnect');
        await r.Settings.render();
        await settle();
        const MC = r.h.run<Json>('MetaConnect');
        assert.equal(typeof MC.afterChange, 'function', 'bound on arrival, not only when the Instagram & Facebook card is drawn');
        let inner = 'OLD';
        const written: string[] = [];
        r.container.querySelector = (selector: string) => {
            if (selector === '[data-settings-root]') return {};
            return selector === '[data-settings-card="meta-events"]' ? { dataset: { settingsCard: 'meta-events' }, hidden: false, get innerHTML() { return inner; }, set innerHTML(value: string) { inner = value; written.push('meta-events'); }, querySelectorAll: () => [] } : null;
        };
        r.calls.length = 0;
        r.Settings.noteActed({ closest: () => ({ dataset: { settingsCard: 'meta-events' } }) });
        await MC.changed();
        assert.deepEqual(r.calls, ['getMetaWebhooks']);
        assert.deepEqual(written, ['meta-events']);
    });

    it('an address that moves to another tab while the first is being read draws the tab it names now', async () => {
        const r = rig('admin', '#/settings?s=channels', { api: { getTokenStatus: () => new Promise((resolve) => setTimeout(() => resolve(FIXTURES.getTokenStatus), 20)) } });
        const painting = r.Settings.render();
        r.h.location.hash = '#/settings?s=team';
        await painting;
        await settle();
        assert.match(r.container.innerHTML, /data-group="team"\s*>/);
        assert.ok(r.container.innerHTML.includes('data-settings-card="team"'));
    });
});

describe('Settings: Notifications with the real card module (R4-S1)', () => {
    const NOTIFY_API = { getNotifyMe: { telegram: { linked: false }, inApp: true }, getNotifyRouting: { handoff: [], hotLeads: [], members: [] } };

    /** The page with the REAL `notify_card.js`: its own two reads count, and its hosts are found where the page drew them. */
    async function arriveWithCard(role: Role, hash: string) {
        const r = rig(role, hash, { files: ['dashboard/js/pages/notify_card.js'], api: NOTIFY_API });
        r.h.App.loadPageModule = async (name: string) => (name === 'notify_card' ? r.h.run('NotifyCard') : null);
        const hosts: Record<string, Json> = { '#notify-me-host': { id: 'me', innerHTML: '' }, '#notify-routing-host': { id: 'routing', innerHTML: '' } };
        r.container.querySelector = (selector: string) => hosts[selector] ?? null;
        await r.Settings.render();
        await settle();
        return { ...r, hosts };
    }

    it('arriving on Notifications asks for the clean-up and the card\'s two reads: 3 for an owner or an admin, 1 for a member', async () => {
        assert.deepEqual(sorted((await arriveWithCard('admin', '#/settings?s=notifications')).calls), ['getAutoArchive', 'getNotifyMe', 'getNotifyRouting']);
        assert.deepEqual(sorted((await arriveWithCard('owner', '#/settings?s=notifications')).calls), ['getAutoArchive', 'getNotifyMe', 'getNotifyRouting']);
        assert.deepEqual((await arriveWithCard('member', '#/settings?s=notifications')).calls, ['getNotifyMe']);
    });

    it('arriving on any other tab makes no notification request: the card is not mounted until its tab is opened', async () => {
        for (const tab of ['channels', 'team', 'you', 'advanced', 'platform']) {
            const r = await arriveWithCard('admin', `#/settings?s=${tab}`);
            assert.equal(r.calls.some((name) => /Notify(Me|Routing)$/.test(name)), false, tab);
        }
    });

    it('opening Notifications later mounts the card then, once; a refresh of the tab leaves its two hosts alone', async () => {
        const r = await arriveWithCard('owner', '#/settings?s=channels');
        const { panels, go } = withPanels(r);
        const hosts: Record<string, Json> = { '#notify-me-host': { id: 'me', innerHTML: '' }, '#notify-routing-host': { id: 'routing', innerHTML: '' } };
        const panelFinder = r.container.querySelector;
        r.container.querySelector = (selector: string) => hosts[selector] ?? panelFinder(selector);
        r.calls.length = 0;
        await go('#/settings?s=notifications');
        assert.deepEqual(sorted(r.calls), ['getAutoArchive', 'getNotifyMe', 'getNotifyRouting']);
        assert.ok(panels.notifications!.innerHTML.includes('id="notify-me-host"'));
        r.calls.length = 0;
        await go('#/settings?s=channels');
        await go('#/settings?s=notifications');
        assert.deepEqual(r.calls, [], 'coming back mounts nothing again');
        // A refresh of the open tab redraws the clean-up, never the hosts the card keeps.
        const written: string[] = [];
        const wrap = (id: string): Json => ({ dataset: { settingsCard: id }, hidden: false, innerHTML: 'OLD', querySelectorAll: () => [] });
        const live: Record<string, Json> = { 'notify-me': wrap('notify-me'), 'notify-routing': wrap('notify-routing'), cleanup: wrap('cleanup') };
        for (const [id, el] of Object.entries(live)) { let inner = 'OLD'; Object.defineProperty(el, 'innerHTML', { get: () => inner, set: (v: string) => { inner = v; written.push(id); } }); }
        const finder = r.container.querySelector;
        r.container.querySelector = (selector: string) => {
            const m = /^\[data-settings-card="([^"]+)"\]$/.exec(selector);
            return m ? live[m[1]!] ?? null : finder(selector);
        };
        r.calls.length = 0;
        await r.Settings.refreshGroup('notifications');
        assert.deepEqual(written, ['cleanup']);
        assert.deepEqual(r.calls, ['getAutoArchive']);
    });
});

describe('Settings: what the page does when it is left and entered again (R4-S1)', () => {
    it('the router always tears the page down and draws it afresh (a theme change, a workspace switch, the same page again): nothing of the last visit is reused', async () => {
        const first = rig('admin', '#/settings?s=channels');
        await first.Settings.render();
        await settle();
        assert.equal(first.calls.includes('getTokenStatus'), true);
        // The same object, as the router holds it: destroy(), then render() for the new workspace and role.
        first.Settings.destroy();
        assert.equal(first.Settings._ctx, null);
        assert.equal(first.Settings._loaded.size, 0);
        first.h.App.isAdmin = () => false;
        first.h.App.canAdminister = () => false;
        first.calls.length = 0;
        first.container.innerHTML = '';
        await first.Settings.render();
        await settle();
        assert.deepEqual(sorted(first.calls), ['getMetaConnection', 'getTenantHealth', 'getTikTokConnection', 'getTokenStatus', 'getWhatsAppConnection', 'getYouTubeConnection'], 'read again, as the member');
        assert.equal(first.Settings._ctx.isAdmin, false, 'the viewer is the new one');
        assert.deepEqual(Array.from<Json>(first.Settings.visibleGroups()).map((g) => g.id), ['channels', 'notifications', 'you']);
        assert.equal(first.container.innerHTML.includes('data-settings-card="storage"'), false);
    });
});

// ─── Switching tabs ─────────────────────────────────────────────────────────────────────────

/** Panels and tab links the page can find, as elements that record what is written into them; ids written become elements a link can reach. */
function withPanels(r: ReturnType<typeof rig>) {
    const { h, container } = r;
    const scrolled: string[] = [];
    const panels: Record<string, Json> = {};
    const register = (markup: string): void => {
        for (const match of markup.matchAll(/\sid="([^"]+)"/g)) {
            const id = match[1]!;
            h.el(id, { scrollIntoView: () => { scrolled.push(id); } } as Json);
        }
    };
    for (const group of ['channels', 'team', 'notifications', 'you', 'advanced', 'platform']) {
        let inner = '';
        panels[group] = {
            dataset: { group }, hidden: group !== 'channels', setAttribute() {}, removeAttribute() {},
            get innerHTML() { return inner; },
            set innerHTML(value: string) { inner = value; register(value); },
        };
    }
    container.querySelector = (selector: string) => {
        const panel = /^\.settings-panel\[data-group="([^"]+)"\]$/.exec(selector);
        return panel ? panels[panel[1]!] ?? null : null;
    };
    container.querySelectorAll = (selector: string) => (selector === '.settings-panel' ? Object.values(panels) : []);
    const go = async (hash: string) => {
        h.location.hash = hash;
        r.Settings.applyView();
        await settle();
    };
    return { panels, scrolled, go };
}

describe('Settings: a tab opened later reads its own cards once, and a tab already read is shown as it was (R4-S1)', () => {
    it('Channels then Platform: Platform reads what Channels did not (the four shared reads are not asked again)', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { panels, go } = withPanels(r);
        r.calls.length = 0;
        await go('#/settings?s=platform');
        assert.deepEqual(sorted(r.calls), ['getAdminExplainers', 'getMediaCleanup', 'getMetaAppSettings', 'getMetaWebhooks', 'getMonitoringSettings', 'getOnboardingSettings', 'getSalesFollowup', 'getSiteSettings', 'getTikTokAppSettings', 'getYouTubeAppSettings'], '14 reads, minus the 4 Channels made');
        assert.ok(panels.platform!.innerHTML.includes('data-settings-card="storage"'), 'its cards are drawn into its panel');
    });

    it('a tab drawn earlier that draws from a read an action changed is redrawn when it is opened, and reads nothing to do it', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { panels, go } = withPanels(r);
        await go('#/settings?s=advanced');
        assert.ok(panels.advanced!.innerHTML.includes('data-settings-card="token"'));
        // Back on Channels, a save on the Instagram & Facebook card changes the token check that Advanced drew.
        await go('#/settings?s=channels');
        const redrawn: string[] = [];
        const live: Record<string, Json> = {};
        for (const id of ['token', 'account', 'webhook', 'meta', 'ads', 'tiktok']) {
            let inner = 'OLD';
            live[id] = { dataset: { settingsCard: id }, hidden: false, get innerHTML() { return inner; }, set innerHTML(value: string) { inner = value; redrawn.push(id); }, querySelectorAll: () => [] };
        }
        const panelFinder = r.container.querySelector;
        r.container.querySelector = (selector: string) => {
            const wrap = /^\[data-settings-card="([^"]+)"\]$/.exec(selector);
            return wrap ? live[wrap[1]!] ?? null : panelFinder(selector);
        };
        await r.Settings.refreshCard('meta');
        assert.deepEqual(sorted(redrawn), ['ads', 'meta'], 'only the open tab is redrawn now');
        redrawn.length = 0;
        r.calls.length = 0;
        await go('#/settings?s=advanced');
        assert.deepEqual(sorted(redrawn), ['account', 'token'], 'the cards that draw from the token check, when the tab is opened');
        assert.deepEqual(r.calls, [], 'from what was already read');
    });

    it('Channels then Advanced: the token check is shared, so only the verify token is read', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { go } = withPanels(r);
        r.calls.length = 0;
        await go('#/settings?s=advanced');
        assert.deepEqual(r.calls, ['getWebhookToken']);
    });

    it('going back and forth reads nothing more: a drawn tab is only shown again', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { panels, go } = withPanels(r);
        await go('#/settings?s=team');
        await go('#/settings?s=notifications');
        r.calls.length = 0;
        const teamDrawn = panels.team!.innerHTML;
        for (const hash of ['#/settings?s=channels', '#/settings?s=team', '#/settings?s=notifications', '#/settings?s=team']) await go(hash);
        assert.deepEqual(r.calls, [], 'no request on a return');
        assert.equal(panels.team!.innerHTML, teamDrawn, 'and the tab is not drawn again');
    });

    it('the You tab costs nothing, and opening it draws language and theme', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { panels, go } = withPanels(r);
        r.calls.length = 0;
        await go('#/settings?s=you');
        assert.deepEqual(r.calls, []);
        assert.ok(panels.you!.innerHTML.includes('data-settings-card="appearance"'));
    });

    it('a tab opened twice at once is read once', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        withPanels(r);
        r.calls.length = 0;
        r.h.location.hash = '#/settings?s=team';
        r.Settings.applyView();
        r.Settings.applyView();
        await settle();
        assert.deepEqual(r.calls, ['getTeam']);
    });

    it('a failed read on a tab stays that card\'s Retry: the other cards of the tab are still drawn', async () => {
        const r = rig('admin', '#/settings?s=channels', { api: { getSiteSettings: () => Promise.reject(new Error('site down')) } });
        await r.Settings.render();
        await settle();
        const { panels, go } = withPanels(r);
        await go('#/settings?s=platform');
        const html: string = panels.platform!.innerHTML;
        assert.ok(html.includes('data-settings-card="site"') && html.includes('data-settings-card="storage"'));
        assert.match(html.slice(html.indexOf('data-settings-card="site"')), /data-action="settings:render"/);
    });
});

// ─── Addresses that link into Settings ─────────────────────────────────────────────────────────

describe('Settings: every kind of address still lands, on its card once it is drawn (R4-S1)', () => {
    /** A page whose container turns the ids it is given into elements, so a link can only scroll to a card that has been drawn. */
    async function arrive(role: Role, hash: string, options: { files?: string[]; api?: Json } = {}) {
        const r = rig(role, hash, options);
        const scrolled: string[] = [];
        let inner = '';
        Object.defineProperty(r.container, 'innerHTML', {
            get: () => inner,
            set: (value: string) => {
                inner = value;
                for (const match of String(value).matchAll(/\sid="([^"]+)"/g)) {
                    const id = match[1]!;
                    r.h.el(id, { scrollIntoView: () => { scrolled.push(id); } } as Json);
                }
            },
        });
        await r.Settings.render();
        await settle();
        return { ...r, scrolled, tabs: () => Array.from<Json>(r.Settings.visibleGroups()).map((g) => g.id) };
    }
    const open = (r: { container: Json }): string | undefined => (/<div class="settings-panel" data-group="([^"]+)"\s*>/.exec(r.container.innerHTML) ?? [])[1];

    it('?s=<tab>&card=<id>: the tab is drawn, then the card is scrolled to', async () => {
        const r = await arrive('admin', '#/settings?s=platform&card=storage');
        assert.equal(open(r), 'platform');
        assert.deepEqual(r.scrolled, ['settings-media']);
        assert.deepEqual(sorted(r.calls).includes('getMediaStorage') && !r.calls.includes('getTeam'), true);
    });

    it('?s=<card> (the form alerts link with) opens the card\'s own tab', async () => {
        const r = await arrive('admin', '#/settings?s=webhook');
        assert.equal(open(r), 'advanced');
        assert.deepEqual(r.scrolled, ['settings-webhook']);
        assert.deepEqual(sorted(r.calls), ['getTokenStatus', 'getWebhookToken']);
    });

    it('the old names land on their new homes: connections, messages, appearance', async () => {
        for (const [old, home, reads] of [['connections', 'channels', 9], ['messages', 'notifications', 1], ['appearance', 'you', 0]] as const) {
            const r = await arrive('admin', `#/settings?s=${old}`);
            assert.equal(open(r), home, old);
            assert.equal(r.calls.length, reads, `${old}: the home tab's reads only`);
        }
    });

    it('?s=iceb leaves for the DM assistant page before anything is read', async () => {
        const r = rig('admin', '#/settings?s=iceb');
        await r.Settings.render();
        await settle();
        assert.deepEqual(r.calls, []);
        assert.equal(r.container.innerHTML.includes('data-settings-root'), false);
        assert.ok(r.h.replaced.includes('#/ai_settings?card=iceb'));
    });

    it('a card the viewer cannot see, or that does not exist, is the default tab: an address never leads nowhere', async () => {
        for (const hash of ['#/settings?s=platform', '#/settings?s=nothing', '#/settings?card=storage']) {
            const r = await arrive('owner', hash);
            assert.equal(open(r), 'channels', hash);
        }
    });

    it('TikTok\'s return lands on Channels, says so once, and drops the parameters', async () => {
        const r = await arrive('admin', '#/settings?tiktok=connected');
        assert.equal(open(r), 'channels');
        assert.deepEqual(r.toasts, [r.t('settings.tiktok.connectedToast')]);
        assert.equal(r.h.replaced.at(-1), '/dashboard#/settings');
        assert.ok(r.container.innerHTML.includes('data-settings-card="tiktok"'), 'the TikTok card is there to read it');
        const failed = await arrive('admin', '#/settings?tiktok=error&reason=denied');
        assert.deepEqual(failed.toasts, [failed.t('settings.tiktok.return.denied')]);
    });

    it('YouTube\'s return lands on Channels with its own toast', async () => {
        const r = await arrive('admin', '#/settings?youtube=connected');
        assert.equal(open(r), 'channels');
        assert.deepEqual(r.toasts, [r.t('settings.youtube.connectedToast')]);
        const failed = await arrive('admin', '#/settings?youtube=error&reason=no_channel');
        assert.deepEqual(failed.toasts, [failed.t('settings.youtube.return.no_channel')]);
        assert.ok(r.container.innerHTML.includes('data-settings-card="youtube"'));
    });

    it('Meta\'s return lands on Channels, where the Page picker and the card are', async () => {
        const r = rig('admin', '#/settings?meta=connected', { files: ['dashboard/js/pages/meta_connect.js'] });
        r.h.App.loadPageModule = async () => r.h.run('MetaConnect');
        const said: unknown[] = [];
        r.h.run<Json>('MetaConnect').announce = (ret: unknown) => { said.push(ret); };
        await r.Settings.render();
        await settle();
        assert.ok(/data-group="channels"\s*>/.test(r.container.innerHTML));
        assert.ok(r.container.innerHTML.includes('data-settings-card="meta"'));
        assert.equal(said.length, 1);
        assert.equal(JSON.parse(JSON.stringify(said[0])).outcome, 'connected');
    });

    it('a card in another tab, opened from this one (a row, the go-live checklist, Help): the tab is drawn, then the card is reached', async () => {
        const r = rig('admin', '#/settings?s=channels');
        await r.Settings.render();
        await settle();
        const { panels, scrolled, go } = withPanels(r);
        assert.equal(panels.advanced!.innerHTML, '');
        r.Settings.openCard('token');
        assert.equal(r.h.location.hash, '#/settings?s=advanced&card=token', 'the address changes, so Back returns');
        // Before the tab has read its cards, there is nothing to scroll to: the reveal waits for them.
        r.Settings.applyView();
        assert.deepEqual(scrolled, [], 'no scroll to a card that is not there yet');
        await settle();
        assert.ok(panels.advanced!.innerHTML.includes('data-settings-card="token"'));
        assert.deepEqual(scrolled, ['settings-token'], 'then it is scrolled to, once');
        await go('#/settings?s=advanced&card=account');
        assert.deepEqual(scrolled, ['settings-token', 'settings-account'], 'a card of a tab already drawn is reached at once');
    });

    it('the card links of the other tabs (Team, a notifications card, the Platform apps) each wait for their own tab', async () => {
        const r = rig('admin', '#/settings?s=you');
        await r.Settings.render();
        await settle();
        const { scrolled, go } = withPanels(r);
        for (const [hash, id] of [['#/settings?s=team&card=team', 'settings-team'], ['#/settings?s=notifications&card=cleanup', 'settings-cleanup'], ['#/settings?s=platform&card=monitoring', 'settings-monitoring'], ['#/settings?s=platform&card=dm-followup', 'settings-dm-followup']] as const) {
            scrolled.length = 0;
            await go(hash);
            assert.deepEqual(scrolled, [id], hash);
        }
    });
});

// ─── An action redraws only its card ───────────────────────────────────────────────────────────

describe('Settings: an action redraws the card it was made in, not the page (R4-S1)', () => {
    /** A page on screen whose card wrappers record what is written into them. */
    async function onScreen(role: Role, hash: string, ids: string[]) {
        const r = rig(role, hash);
        await r.Settings.render();
        await settle();
        r.calls.length = 0;
        const written: string[] = [];
        const live: Record<string, Json> = {};
        for (const id of ids) {
            let inner = 'OLD';
            live[id] = { dataset: { settingsCard: id }, hidden: false, get innerHTML() { return inner; }, set innerHTML(value: string) { inner = value; written.push(id); }, querySelectorAll: () => [] };
        }
        r.container.querySelector = (selector: string) => {
            if (selector === '[data-settings-root]') return {};
            const wrap = /^\[data-settings-card="([^"]+)"\]$/.exec(selector);
            return wrap ? live[wrap[1]!] ?? null : null;
        };
        r.container.querySelectorAll = () => [];
        const click = (control: Json) => (r.container.listeners.get('click')![0] as unknown as (e: Json) => void)({ target: control });
        const change = (control: Json) => (r.container.listeners.get('change')![0] as unknown as (e: Json) => void)({ target: control });
        const inCard = (id: string, extra: Json = {}): Json => ({ getAttribute: (name: string) => extra[name] ?? null, dataset: {}, closest: () => ({ getAttribute: (name: string) => extra[name] ?? null, dataset: { settingsCard: id }, closest: () => ({ dataset: { settingsCard: id } }) }) });
        return { ...r, live, written, click, change, inCard };
    }

    it('a click in a card, then the page\'s refresh: that card is read again and redrawn, nothing else', async () => {
        const r = await onScreen('admin', '#/settings?s=platform', ['site', 'storage', 'alerts']);
        r.click(r.inCard('site', { 'data-action': 'settings:saveSiteSettings' }));
        await r.Settings.render();
        await settle();
        assert.deepEqual(r.written, ['site']);
        assert.deepEqual(r.calls, ['getSiteSettings']);
        assert.equal(r.live.storage!.innerHTML, 'OLD');
    });

    it('a switch that acts the moment it is touched (data-change) names its card too; the page\'s own language and theme do not', async () => {
        const r = await onScreen('admin', '#/settings?s=platform', ['site', 'storage']);
        r.change(r.inCard('storage', { 'data-change': 'settings:setMediaBackend' }));
        await r.Settings.render();
        await settle();
        assert.deepEqual(r.written, ['storage']);
        assert.deepEqual(sorted(r.calls), ['getMediaCleanup', 'getMediaStorage'], 'what the storage card owns');
        r.change(r.inCard('site', { 'data-change': 'app:setLanguage' }));
        assert.equal(r.Settings._acted, null, 'the shell\'s own actions are not an act on a card');
    });

    it('Retry on a failed card names that card, and only its read is made again', async () => {
        const r = await onScreen('admin', '#/settings?s=platform', ['site', 'monitoring']);
        r.click(r.inCard('monitoring', { 'data-action': 'settings:render' }));
        await r.Settings.render();
        await settle();
        assert.deepEqual(r.written, ['monitoring']);
        assert.deepEqual(r.calls, ['getMonitoringSettings']);
    });

    it('the explicit calls name their card: Team, the Page picker and the Meta events', async () => {
        const team = await onScreen('owner', '#/settings?s=team', ['team']);
        await team.Settings.refreshCard('team');
        assert.deepEqual(team.calls, ['getTeam']);
        assert.deepEqual(team.written, ['team']);
        const meta = await onScreen('owner', '#/settings?s=channels', ['meta', 'ads', 'tiktok']);
        await meta.Settings.refreshAfterMeta();
        assert.deepEqual(sorted(meta.calls), ['getMetaConnection', 'getTenantHealth', 'getTokenStatus'], 'the connection, its health and the token check');
        assert.deepEqual(sorted(meta.written), ['ads', 'meta'], 'the card and Boost, which draws from it; TikTok is not touched');
    });

    it('with no card named, the open tab is read again (and only that tab)', async () => {
        const r = await onScreen('admin', '#/settings?s=platform', ['site', 'storage']);
        await r.Settings.render();
        await settle();
        assert.ok(r.calls.includes('getSiteSettings'));
        assert.equal(r.calls.includes('getTeam') || r.calls.includes('getAutoArchive') || r.calls.includes('getWebhookToken'), false);
    });

    it('a save never moves the page: no skeleton, no scroll', async () => {
        const r = await onScreen('admin', '#/settings?s=platform', ['site']);
        let skeletons = 0;
        const begin = r.h.Motion.beginLoad.bind(r.h.Motion);
        r.h.Motion.beginLoad = (...args: unknown[]) => { skeletons += 1; return begin(...args); };
        r.h.scrolls.length = 0;
        await r.Settings.refreshCard('site');
        assert.equal(skeletons, 0);
        assert.equal(r.h.scrolls.length, 0);
    });
});
