/**
 * Settings: tabs by job, one open at a time, so nothing here is a ten-screen scroll (UX US10; audit SE-02, SE-04, SE-05, ST-02; U3 SA-10, WA-3).
 *
 *   Channels        a health summary first (one row per integration: one status, one detail, one action), then Instagram & Facebook,
 *                   TikTok, YouTube, WhatsApp and Ads. A channel whose module is off for the workspace has no row and no card (U3)
 *   Team            (the workspace owner) who is in the workspace: invite, change a role, remove, reset link
 *   Notifications   how YOU are told (`notify_card.js`), who covers handoffs (the owner), the 30-day clean-up (the owner)
 *   You             language and theme, your password, sign out everywhere
 *   Advanced        (platform admin) the access token, the webhook verify token, the page ids
 *   Platform        (platform admin) what every workspace shares: the platform's own handoff alerts, where Meta sends each kind of event,
 *                   the provider apps, media storage, the public site, onboarding
 *
 * Three scopes (WA-3): YOU (Notifications → "You", You), THIS WORKSPACE (Channels, Team, Notifications → "This workspace", Advanced) and
 * THE PLATFORM (Platform, badged «لكل مساحات العمل»). The old tabs still resolve (`LEGACY_GROUPS`): `?s=connections`, `?s=messages`,
 * `?s=appearance`, and `?s=iceb`, which now lives on the DM assistant page (`resolveView` answers a `redirect`).
 *
 * The tab is the address: `#/settings?s=<tab>` (`App.route` writes it, `App.hashParams` reads it), so it survives a reload, Back works and
 * another screen can link to a tab, or to a card: `?s=meta` and `?s=<tab>&card=<id>` both open the card and put focus on it.
 *
 * ─── Only the open tab is read and drawn (R4-S1) ────────────────────────────
 * Arriving on Settings reads what the OPEN tab's cards draw from (`CARD_READS`) and draws that tab; the other tabs are empty panels, `hidden`,
 * until they are opened: then that tab's reads are made once (`drawGroup`), and going back to a tab shows what was drawn, typed fields and
 * all (a dot on its tab says it holds unsaved edits). A read that two tabs share (the token check, the connections) is made once.
 * Each card's own markup, handlers and save payloads are what they were; the cards are wrapped in `[data-settings-card]` so the page can
 * tell which one a field belongs to.
 *
 * ─── A save redraws its own card, not the page (R4-S1, SE-02) ───────────────
 * A save, a Retry or a Disconnect ends in `refreshCard(id)`: it reads again what that card OWNS (`CARD_OWNS`) and redraws the cards that
 * draw from it (the Instagram & Facebook card and the health summary, say), in place: the page keeps its scroll and its tab, and every other
 * card, typed secrets and all, is not touched. A tab drawn earlier that draws from the same read is redrawn when it is opened. `render()` on
 * a page already on screen (a Retry that named no card) reads the open tab again. `canLeave()` is true only while no card holds unsaved
 * edits, which is what the router's leave guard and the shared `beforeunload` ask.
 *
 * Every credential shown here is a Latin string sitting inside Arabic prose,
 * which is exactly where bidi goes wrong: an unisolated token preview drags
 * the sentence's punctuation to the wrong end. They all go through UI.ltr().
 */
const SettingsPage = {
    REQUIRED_SCOPES: [
        'pages_manage_engagement',
        'pages_messaging',
        'instagram_manage_comments',
        'instagram_manage_messages',
        'instagram_content_publish',
        // Growth reads insights with these two (src/services/growth/common.ts);
        // without them the Growth screen reports numbers as missing.
        'instagram_manage_insights',
        'read_insights',
    ],

    /** The scopes above that only the Growth screen needs, tagged «للنمو». */
    GROWTH_SCOPES: ['instagram_manage_insights', 'read_insights'],

    /**
     * `t(key, params)` with ONE value isolated as Latin text, and the rest of
     * the sentence left to flow in the page's direction. `UI.ltr()` around the
     * whole translated sentence isolated the Arabic words too, so the sentence's
     * own punctuation landed at the wrong end.
     */
    ltrIn(key, params, name) {
        const MARK = '\u0000';
        const parts = t(key, Object.assign({}, params, { [name]: MARK })).split(MARK);
        if (parts.length !== 2) return t(key, params);
        return html`${parts[0]}${UI.ltr(params[name])}${parts[1]}`;
    },

    /** `ltrIn` for several values: each named value is isolated as Latin text, and the rest of the sentence flows in the page's direction. */
    ltrMany(key, params, names) {
        const probe = Object.assign({}, params);
        names.forEach((name, i) => { probe[name] = `\u0000${i}\u0000`; });
        const pieces = t(key, probe).split(/\u0000(\d+)\u0000/);
        // pieces: text, index, text, index ..., text
        return html`${pieces.map((piece, i) => (i % 2 === 1 ? UI.ltr(params[names[Number(piece)]]) : piece))}`;
    },

    // ─── The map: tabs and the cards in them ─────────────────────────────────

    /** The tabs, in order. A tab is shown only to a viewer who has a card in it. `platform`: what it holds applies to every workspace. */
    GROUPS: Object.freeze([
        Object.freeze({ id: 'channels' }),
        Object.freeze({ id: 'team' }),
        Object.freeze({ id: 'notifications' }),
        Object.freeze({ id: 'you' }),
        Object.freeze({ id: 'advanced' }),
        Object.freeze({ id: 'platform', platform: true }),
    ]),

    DEFAULT_GROUP: 'channels',

    /** The tabs before U3, and where an old address goes (`?s=connections` in an old alert or bookmark). */
    LEGACY_GROUPS: Object.freeze({ connections: 'channels', messages: 'notifications', appearance: 'you' }),

    /** A card that moved to another PAGE: `?s=iceb` and `?card=iceb` open it there. */
    MOVED_CARDS: Object.freeze({ iceb: '#/ai_settings?card=iceb' }),

    /**
     * Every card, in the order it is drawn inside its tab.
     *   id      the address (`?card=meta`, and `?s=meta`) and `data-settings-card`
     *   who     'all' | 'owner' (the workspace owner: `App.canAdminister()`) | 'admin' (the platform admin: `App.isAdmin()`) | 'user' (a person with
     *           an account of their own: `App.canChangeOwnPassword()`)
     *   module  the workspace module that draws it (`App.hasModule`, fail-open: no module list means on)
     *   dom     the element a deep link scrolls to; the card's own `<section id>` when `inner`, else the wrapper this page draws
     *   focus   the control a row's Connect / Reconnect puts focus on, when the card has one
     *   platform  deployment-wide: it carries the «لكل المساحات» badge
     *   note    a small scope line above the card, for a tab that mixes scopes (Notifications): 'you' | 'workspace'
     *   details   the card is a collapsed `<details>`, opened when it is the target
     */
    CARDS: Object.freeze([
        Object.freeze({ id: 'meta', group: 'channels', who: 'all', dom: 'settings-meta', inner: true, focus: 'meta-connect' }),
        Object.freeze({ id: 'tiktok', group: 'channels', who: 'all', module: 'tiktok', dom: 'settings-tiktok', focus: 'settings-tiktok-connect' }),
        Object.freeze({ id: 'youtube', group: 'channels', who: 'all', module: 'youtube', dom: 'settings-youtube', focus: 'settings-youtube-connect' }),
        Object.freeze({ id: 'whatsapp', group: 'channels', who: 'all', module: 'whatsapp', dom: 'wa-card', inner: true, focus: 'wa-waba' }),
        Object.freeze({ id: 'ads', group: 'channels', who: 'owner', module: 'ads', dom: 'settings-ads' }),
        Object.freeze({ id: 'team', group: 'team', who: 'owner', dom: 'settings-team' }),
        Object.freeze({ id: 'notify-me', group: 'notifications', who: 'all', module: 'inbox', dom: 'settings-notify-me', note: 'you' }),
        Object.freeze({ id: 'notify-routing', group: 'notifications', who: 'owner', module: 'inbox', dom: 'settings-notify-routing', note: 'workspace' }),
        Object.freeze({ id: 'cleanup', group: 'notifications', who: 'owner', dom: 'settings-cleanup', note: 'workspace' }),
        Object.freeze({ id: 'appearance', group: 'you', who: 'all', dom: 'settings-appearance', focus: 'settings-lang' }),
        Object.freeze({ id: 'signin', group: 'you', who: 'user', dom: 'settings-signin' }),
        Object.freeze({ id: 'token', group: 'advanced', who: 'admin', dom: 'settings-token' }),
        Object.freeze({ id: 'webhook', group: 'advanced', who: 'admin', dom: 'settings-webhook' }),
        Object.freeze({ id: 'account', group: 'advanced', who: 'admin', dom: 'settings-account' }),
        Object.freeze({ id: 'alerts', group: 'platform', who: 'admin', dom: 'settings-notify', platform: true }),
        Object.freeze({ id: 'meta-events', group: 'platform', who: 'admin', dom: 'settings-meta-events', platform: true }),
        Object.freeze({ id: 'meta-app', group: 'platform', who: 'admin', dom: 'settings-meta-app', platform: true, details: true }),
        Object.freeze({ id: 'tiktok-app', group: 'platform', who: 'admin', dom: 'settings-tiktok-app', platform: true, details: true }),
        Object.freeze({ id: 'youtube-app', group: 'platform', who: 'admin', dom: 'settings-youtube-app', platform: true, details: true }),
        Object.freeze({ id: 'explainers', group: 'platform', who: 'admin', dom: 'settings-explainers', platform: true }),
        Object.freeze({ id: 'storage', group: 'platform', who: 'admin', dom: 'settings-media', platform: true }),
        Object.freeze({ id: 'site', group: 'platform', who: 'admin', dom: 'settings-site', platform: true }),
        Object.freeze({ id: 'monitoring', group: 'platform', who: 'admin', dom: 'settings-monitoring', platform: true }),
        Object.freeze({ id: 'dm-followup', group: 'platform', who: 'admin', module: 'dm_assistant', dom: 'settings-dm-followup', platform: true }),
        Object.freeze({ id: 'onboarding', group: 'platform', who: 'admin', dom: 'settings-onboarding', platform: true }),
    ]),

    /** Is the workspace's module on? `App.hasModule` (the shell's) is fail-open itself; the `typeof` only keeps a page drawn where `App` is a bare stand-in. */
    moduleOn(id) {
        return !id || typeof App.hasModule !== 'function' || App.hasModule(id);
    },

    cardById(id) {
        return this.CARDS.find((card) => card.id === id) || null;
    },

    /** May this viewer see the card? The rules the cards always had (the owner's, the platform admin's, everyone's), and now the workspace's modules. */
    cardVisible(card) {
        if (card.module && !this.moduleOn(card.module)) return false;
        if (card.who === 'admin') return App.isAdmin();
        if (card.who === 'owner') return App.canAdminister();
        if (card.who === 'user') return typeof App.canChangeOwnPassword === 'function' && App.canChangeOwnPassword();
        return true;
    },

    visibleCards(groupId) {
        return this.CARDS.filter((card) => card.group === groupId && this.cardVisible(card));
    },

    /** The tabs this viewer has cards in. */
    visibleGroups() {
        return this.GROUPS.filter((group) => this.visibleCards(group.id).length > 0);
    },

    /**
     * What the address asks for, as `{ group, card }` (plus `redirect`, when the card now lives on another page). `?s=` names a tab, or a card
     * (`?s=meta`, the form the alerts link with); `?card=` names a card inside the tab. An OLD tab name (`connections`, `messages`,
     * `appearance`) is its new tab. A name this viewer cannot see, or that does not exist, is the default tab: an address never leads nowhere.
     */
    resolveView(params) {
        const p = params || {};
        const groups = this.visibleGroups().map((group) => group.id);
        const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : '');
        const s = String(p.s || '');
        const wanted = String(p.card || '');
        const moved = own(this.MOVED_CARDS, wanted) || own(this.MOVED_CARDS, s);
        if (moved) return { group: groups.includes(this.DEFAULT_GROUP) ? this.DEFAULT_GROUP : (groups[0] || this.DEFAULT_GROUP), card: '', redirect: moved };
        const visibleCard = (id) => {
            const card = id ? this.cardById(id) : null;
            return card && this.cardVisible(card) ? card : null;
        };
        const named = groups.includes(s) ? s : (groups.includes(own(this.LEGACY_GROUPS, s)) ? own(this.LEGACY_GROUPS, s) : '');
        let group = named;
        let card = visibleCard(wanted);
        if (!group && !card) card = visibleCard(s);
        if (card && !group) group = card.group;
        if (card && card.group !== group) card = null;
        if (!groups.includes(group)) group = groups.includes(this.DEFAULT_GROUP) ? this.DEFAULT_GROUP : (groups[0] || this.DEFAULT_GROUP);
        return { group, card: card ? card.id : '' };
    },

    // ─── Page lifecycle ──────────────────────────────────────────────────────

    /**
     * Guards the write against landing after the operator has navigated away.
     * This page awaits its requests, so it owns the container for
     * longer than any other — and `#page-container` is refilled, never
     * replaced, so a late write lands on whatever page is there now. Same
     * `_seq`/`live()` shape as OverviewPage.
     */
    _seq: 0,

    /** The tab and card on screen: `{ group, card }`, or null before the first paint. */
    _view: null,

    destroy() {
        this._seq++;
        this._view = null;
        this._acted = null;
        this._adsView = null;
        this._adsTest = null;
        this._adsWarnings = [];
        this.resetState();
        this.unbindEdits();
        // The Page picker may still be open over the next screen; what it repaints on a change must not be this one.
        if (typeof MetaConnect !== 'undefined' && this._afterMeta && MetaConnect.afterChange === this._afterMeta) MetaConnect.afterChange = null;
    },

    skeleton() {
        return html`
            ${Motion.cardGrid(2, 5)}
            ${Motion.busy()}
        `;
    },

    /**
     * Everything one tab shows, and nothing else (R4-S1). A "read" is one named request (or pair of requests) the cards draw from:
     * `UNIT_LOADERS` below. `CARD_READS` says which reads each card draws from, so opening a tab asks only for its own cards' reads, and
     * a read that another tab already made is not asked for again. `CARD_OWNS` says which reads a card's OWN actions change (a save of the
     * Instagram & Facebook card changes Meta's answer, the token check and the health summary), so an action re-reads exactly those and
     * redraws the cards that draw from them, never the page. A card with no entry in `CARD_OWNS` owns what it reads.
     */
    CARD_READS: Object.freeze({
        meta: Object.freeze(['meta', 'health']),
        tiktok: Object.freeze(['tiktok']),
        youtube: Object.freeze(['youtube']),
        whatsapp: Object.freeze(['whatsapp']),
        ads: Object.freeze(['ads', 'meta']),
        team: Object.freeze(['team']),
        'notify-me': Object.freeze(['notifyCard']),
        'notify-routing': Object.freeze(['notifyCard']),
        cleanup: Object.freeze(['autoArchive']),
        appearance: Object.freeze([]),
        signin: Object.freeze([]),
        token: Object.freeze(['token']),
        webhook: Object.freeze(['webhookToken']),
        account: Object.freeze(['token']),
        alerts: Object.freeze(['notify']),
        'meta-events': Object.freeze(['metaEvents']),
        'meta-app': Object.freeze(['metaApp']),
        'tiktok-app': Object.freeze(['tiktokApp', 'tiktok']),
        'youtube-app': Object.freeze(['youtubeApp', 'youtube']),
        explainers: Object.freeze(['explainers']),
        storage: Object.freeze(['media', 'mediaCleanup']),
        site: Object.freeze(['site']),
        monitoring: Object.freeze(['monitoring']),
        'dm-followup': Object.freeze(['followup']),
        onboarding: Object.freeze(['onboarding']),
    }),

    /** The reads a card's own actions change, where that is not just what it reads. */
    CARD_OWNS: Object.freeze({
        meta: Object.freeze(['meta', 'token', 'health']),
        ads: Object.freeze(['ads']),
        'notify-me': Object.freeze([]),
        'notify-routing': Object.freeze([]),
        token: Object.freeze(['token', 'meta', 'health']),
        'meta-app': Object.freeze(['metaApp', 'meta']),
    }),

    /** What the health summary on Channels draws from. The last two are the platform admin's rows (storage, alerts); for anyone else they are not asked. */
    SUMMARY_READS: Object.freeze(['token', 'health', 'meta', 'tiktok', 'youtube', 'whatsapp', 'media', 'notify']),

    /** Cards whose body is a host that `NotifyCard` fills and keeps (its own reads, its own Retry, its table's unsaved choices): a refresh never redraws them. */
    SELF_MANAGED: Object.freeze(['notify-me', 'notify-routing']),

    /** The id the summary has in a list of things to redraw, beside the card ids. */
    SUMMARY: '__summary',

    readsOf(id) {
        return id === this.SUMMARY ? this.SUMMARY_READS : (this.CARD_READS[id] || []);
    },

    ownsOf(id) {
        return Object.prototype.hasOwnProperty.call(this.CARD_OWNS, id) ? this.CARD_OWNS[id] : this.readsOf(id);
    },

    /** The reads a tab needs: its cards' (the ones this viewer sees), and the summary's on Channels. */
    unitsOfGroup(groupId) {
        const units = this.visibleCards(groupId).flatMap((card) => Array.from(this.readsOf(card.id)));
        if (groupId === 'channels') units.push(...this.SUMMARY_READS);
        return Array.from(new Set(units));
    },

    /** Everything a read has produced so far, kept for the visit: `null` before the first paint and after the page is left. */
    _ctx: null,
    /** The reads made (and not invalidated), the ones in flight, the tabs drawn, and what a tab that is not open must redraw when it is. */
    _loaded: new Set(),
    _inflight: new Map(),
    _drawn: new Set(),
    _drawing: new Map(),
    _stale: new Map(),
    _cardSeq: {},

    resetState() {
        this._ctx = null;
        this._loaded = new Set();
        this._inflight = new Map();
        this._drawn = new Set();
        this._drawing = new Map();
        this._stale = new Map();
        this._cardSeq = {};
    },

    /** The page's data before anything is read. */
    newCtx() {
        return {
            now: Date.now(),
            canAdmin: App.canAdminister(),
            isAdmin: App.isAdmin(),
            tokenStatus: null, tokenError: null,
            // The webhook verify token is the platform admin's. A failure to load it used to render "Not set" for a token that IS set,
            // inviting the creator to re-enter the one credential this project's docs say has already cost hours of debugging.
            webhookToken: null, webhookError: null,
            // The last webhook's age, for the Instagram & Facebook row. Optional: without it the row just does not say.
            health: null,
            // TikTok, YouTube, media storage, the public site, handoff alerts, onboarding and the provider apps: isolated like the rest.
            // The platform's own (storage, site, alerts, onboarding, the apps) are platform admins only.
            tiktok: null, tiktokError: null, tiktokApp: null, tiktokAppError: null,
            media: null, mediaError: null, cleanup: null,
            site: null, siteError: null,
            notify: null, notifyError: null,
            monitoring: null, monitoringError: null,
            // The DM assistant's follow-up delay (R1-A2): ONE value for the whole deployment (`app_settings`), moved here from the DM assistant page.
            followup: null, followupError: null,
            youtube: null, youtubeError: null, youtubeApp: null, youtubeAppError: null,
            onboarding: null, onboardingError: null,
            // Explainers (v59): the platform admin's switch and the picture provider. A 404 here is a server that does not have the routes yet.
            explainers: null, explainersError: null,
            // Instagram & Facebook (P28), with the module that draws the card (loaded on first use, and shared with the wizard).
            meta: null, metaError: null, metaApp: null, metaAppError: null,
            // Where Meta sends each kind of event (src/services/metaWebhooks.ts): a LIVE read of the Meta app's subscriptions, platform admin only.
            metaEvents: null, metaEventsError: null,
            // Team (U3): the workspace OWNER's people and invites, so nobody else is asked (the server refuses it anyway).
            team: null, teamError: null,
            // The Notifications tab's cards are `notify_card.js` (PR D): null until it is on this deployment, and the tab then says so in one line.
            notifyCard: null,
            autoArchive: null, autoArchiveError: null,
            // WhatsApp (T025): any member reads it (the owner writes), with the module that draws the card (loaded on first use).
            whatsapp: null, whatsappError: null,
            // Boost (Meta ads): the tenant OWNER's, so nobody else is asked. A 403 or a 404 (not deployed here) hides the card: no error panel for a
            // thing this person was never offered.
            ads: null, adsError: null, adsHidden: false,
            // The ad accounts the last connection test found (stored, no Meta call): null = not asked (no token), [] = none yet; `adsAccountsFailed` = asked and refused.
            adsAccounts: null, adsAccountsFailed: false,
        };
    },

    /**
     * Make one read into `ctx`. Each answer is its own: one that failed is that card's error with a Retry, never a blank page and never the
     * end of the others. (The access token's live check used to be asked FIRST and alone, and a failure of it replaced the whole screen:
     * SE-09.) A read the viewer is not offered (a platform admin's, a module that is off) asks nothing.
     */
    async loadUnit(unit, ctx) {
        const admin = ctx.isAdmin;
        const on = (id) => this.moduleOn(id);
        const read = async (field, errField, ask) => {
            try { ctx[field] = await ask(); ctx[errField] = null; } catch (err) { ctx[field] = null; ctx[errField] = err; }
        };
        // An extra: if it fails the card shows without it.
        const quiet = async (field, ask) => {
            try { ctx[field] = await ask(); } catch (_) { /* the card is drawn without it */ }
        };
        switch (unit) {
            case 'token': return read('tokenStatus', 'tokenError', () => API.getTokenStatus());
            case 'webhookToken': return read('webhookToken', 'webhookError', () => (admin ? API.getWebhookToken() : null));
            case 'health': return quiet('health', () => API.getTenantHealth());
            case 'meta': {
                const [mc, module] = await Promise.allSettled([API.getMetaConnection(), App.loadPageModule('meta_connect')]);
                ctx.meta = mc.status === 'fulfilled' ? mc.value : null;
                ctx.metaError = mc.status === 'fulfilled' ? null : mc.reason;
                // A card whose module could not be fetched is a card that says so, with Retry: never a blank section.
                if (!ctx.metaError && !(module.status === 'fulfilled' && module.value)) ctx.metaError = new Error(t('meta.moduleFailed'));
                return undefined;
            }
            case 'tiktok': return read('tiktok', 'tiktokError', () => (on('tiktok') ? API.getTikTokConnection() : null));
            case 'youtube': return read('youtube', 'youtubeError', () => (on('youtube') ? API.getYouTubeConnection() : null));
            case 'whatsapp': {
                if (!on('whatsapp')) { ctx.whatsapp = null; ctx.whatsappError = null; return undefined; }
                const [wa, module] = await Promise.allSettled([API.getWhatsAppConnection(), App.loadPageModule('whatsapp_card')]);
                ctx.whatsapp = wa.status === 'fulfilled' ? wa.value : null;
                ctx.whatsappError = wa.status === 'fulfilled' ? null : wa.reason;
                if (!ctx.whatsappError && !(module.status === 'fulfilled' && module.value)) ctx.whatsappError = new Error(t('wa.moduleFailed'));
                return undefined;
            }
            case 'ads': {
                // A connection test describes the page that was read before it; a fresh read makes it history.
                this._adsTest = null;
                ctx.ads = null; ctx.adsError = null; ctx.adsHidden = false; ctx.adsAccounts = null; ctx.adsAccountsFailed = false;
                if (!ctx.canAdmin || !on('ads')) { ctx.adsHidden = true; return undefined; }
                try {
                    const settings = await API.getAdsSettings();
                    // Asked only with a token to ask with. A failure is the free-text field, never a broken card.
                    if (settings && settings.token && settings.token.set) {
                        try {
                            const res = await API.getAdsAccounts();
                            ctx.adsAccounts = Array.isArray(res && res.accounts) ? res.accounts : [];
                        } catch (_) { ctx.adsAccountsFailed = true; }
                    }
                    ctx.ads = settings;
                } catch (err) {
                    if (err && (err.status === 403 || err.status === 404)) ctx.adsHidden = true; // 404: ADS_DISABLED for this workspace
                    else ctx.adsError = err;
                }
                return undefined;
            }
            case 'team': {
                if (!ctx.canAdmin) { ctx.team = null; ctx.teamError = null; return undefined; }
                // The invite card draws the Team's open invites (and makes the links): its module is fetched in the same breath.
                const [tm, invite] = await Promise.allSettled([API.getTeam(), App.loadPageModule('invite_card')]);
                ctx.team = tm.status === 'fulfilled' ? tm.value : null;
                ctx.teamError = tm.status === 'rejected' ? tm.reason : (invite.status === 'rejected' ? invite.reason : null);
                return undefined;
            }
            case 'notifyCard':
                try { ctx.notifyCard = (await App.loadPageModule('notify_card')) || null; } catch (_) { ctx.notifyCard = null; }
                return undefined;
            case 'autoArchive': return read('autoArchive', 'autoArchiveError', () => (ctx.canAdmin ? API.getAutoArchive() : null));
            case 'media': return read('media', 'mediaError', () => (admin ? API.getMediaStorage() : null));
            case 'mediaCleanup': return quiet('cleanup', () => (admin ? API.getMediaCleanup() : null));
            case 'notify': return read('notify', 'notifyError', () => (admin ? API.getNotifySettings() : null));
            // The Meta module draws these two cards as well as the Instagram & Facebook one, and is fetched by whichever tab needs it first.
            case 'metaEvents': return this.withMetaModule(() => read('metaEvents', 'metaEventsError', () => (admin ? API.getMetaWebhooks() : null)));
            case 'metaApp': return this.withMetaModule(() => read('metaApp', 'metaAppError', () => (admin ? API.getMetaAppSettings() : null)));
            case 'tiktokApp': return read('tiktokApp', 'tiktokAppError', () => (admin ? API.getTikTokAppSettings() : null));
            case 'youtubeApp': return read('youtubeApp', 'youtubeAppError', () => (admin ? API.getYouTubeAppSettings() : null));
            case 'explainers': return read('explainers', 'explainersError', () => (admin ? API.getAdminExplainers() : null));
            case 'site': return read('site', 'siteError', () => (admin ? API.getSiteSettings() : null));
            case 'monitoring': return read('monitoring', 'monitoringError', () => (admin ? API.getMonitoringSettings() : null));
            // The route is the DM assistant module's: asked only where the module is on, so a workspace without it is not sent a 404 for a card it hides.
            case 'followup': return read('followup', 'followupError', () => (admin && on('dm_assistant') ? API.getSalesFollowup() : null));
            case 'onboarding': return read('onboarding', 'onboardingError', () => (admin ? API.getOnboardingSettings() : null));
            default: return undefined;
        }
    },

    /** Run a read while the Meta module (`meta_connect.js`) is being fetched, so the card that needs it can be drawn when the read lands. */
    async withMetaModule(read) {
        const module = Promise.resolve(App.loadPageModule('meta_connect')).catch(() => null);
        await Promise.all([read(), module]);
        return undefined;
    },

    /**
     * Make these reads (at the same time), skipping the ones already made for this visit and joining the ones in flight. `force` asks
     * again, after waiting for any read of the same name that was already on its way (so an older answer cannot land after a newer one).
     */
    async ensureUnits(units, options) {
        if (!this._ctx) this._ctx = this.newCtx();
        const ctx = this._ctx;
        const force = !!(options && options.force);
        const waits = [];
        for (const unit of new Set(units)) {
            if (force) {
                const running = this._inflight.get(unit);
                this._loaded.delete(unit);
                waits.push((async () => {
                    if (running) { try { await running; } catch (_) { /* its answer is being replaced */ } }
                    return this.startUnit(unit, ctx);
                })());
            } else if (!this._loaded.has(unit)) {
                waits.push(this.startUnit(unit, ctx));
            }
        }
        await Promise.all(waits);
        return ctx;
    },

    startUnit(unit, ctx) {
        const running = this._inflight.get(unit);
        if (running) return running;
        const promise = Promise.resolve(this.loadUnit(unit, ctx)).catch((err) => console.warn(`Settings could not read ${unit}:`, err)).then(() => {
            if (this._ctx === ctx) this._loaded.add(unit);
            if (this._inflight.get(unit) === promise) this._inflight.delete(unit);
        });
        this._inflight.set(unit, promise);
        return promise;
    },

    /** Read what these tabs need (all of them with no argument) and hand back the page's data. */
    async load(groups) {
        const list = groups || this.GROUPS.map((group) => group.id);
        const ctx = await this.ensureUnits(list.flatMap((group) => this.unitsOfGroup(group)));
        ctx.now = Date.now();
        return ctx;
    },

    /**
     * Draw the page for the first time (the router's entry), or REFRESH it when it is already on screen. A refresh keeps the page where it is:
     * the same scroll, the tab (it is the address), and every other card exactly as it is, typed secrets and all (SE-02).
     */
    async render() {
        const container = document.getElementById('page-container');
        if (!container) return;
        const painted = typeof container.querySelector === 'function' ? container.querySelector('[data-settings-root]') : null;
        if (painted && this._ctx) return this.refresh();
        return this.paint(container);
    },

    /** The first draw: a skeleton, then the open tab (its reads only), then the other tabs as empty panels that are drawn when they are opened. */
    async paint(container) {
        this.resetState();
        this._acted = null;
        let view = this.resolveView(App.hashParams());
        if (view.redirect) { this.followRedirect(view.redirect); return; }
        const focus = UI.captureFocus(container);
        const gate = Motion.beginLoad(container, () => this.skeleton());
        const seq = ++this._seq;
        const live = () => seq === this._seq && !!document.getElementById('page-container');

        let ctx = await this.load([view.group]);
        if (!live()) return;
        // The address may have moved on to another tab while the first one was being read: draw the one it names now.
        const now = this.resolveView(App.hashParams());
        if (!now.redirect && now.group !== view.group) {
            view = now;
            ctx = await this.load([view.group]);
            if (!live()) return;
        }
        gate.done();
        this._view = view;
        this._drawn.add(view.group);

        container.innerHTML = esc(this.shell(ctx, view));
        UI.icons(container);
        this.bindEdits(container);
        this.mountPanel(container, view.group, ctx);
        this.syncDirtyDots();
        UI.restoreFocus(focus);
        Motion.announce(`${t('nav.settings')} — ${t('common.loaded')}`);
        if (view.card) this.revealCard(view.card);
        else this.scrollTabIntoView();
        this.announceTikTokReturn();
        this.announceYouTubeReturn();
        this.announceMetaReturn().catch((err) => console.warn('Could not show the Meta return:', err));
    },

    /** A refresh from something that did not name its card: the card the person last acted on, else the open tab. */
    async refresh() {
        const acted = this.takeActed();
        if (acted && this.cardById(acted)) return this.refreshCard(acted);
        return this.refreshGroup((this._view && this._view.group) || this.DEFAULT_GROUP);
    },

    /**
     * After a card's own action (a save, a Retry, a Disconnect): read again what the card owns and redraw the cards that draw from it, in the
     * open tab at once and in a tab drawn earlier when it is opened. Nothing else is read and nothing else is redrawn.
     */
    async refreshCard(id) {
        const spec = this.cardById(id);
        const container = document.getElementById('page-container');
        if (!spec || !container || !this._ctx) return;
        const seq = this._seq;
        const mine = (this._cardSeq[id] = (this._cardSeq[id] || 0) + 1);
        const focus = UI.captureFocus(container);
        const units = Array.from(this.ownsOf(id));
        await this.ensureUnits(units, { force: true });
        if (seq !== this._seq || mine !== this._cardSeq[id]) return;
        this.redrawAffected(units, id);
        this.syncDirtyDots();
        UI.restoreFocus(focus);
    },

    /** "Check again" and Retry on the summary: read what the summary draws from, and redraw the summary alone. */
    async recheck() {
        const container = document.getElementById('page-container');
        if (!container || !this._ctx) return this.render();
        const seq = this._seq;
        const focus = UI.captureFocus(container);
        await this.ensureUnits(this.SUMMARY_READS, { force: true });
        if (seq !== this._seq) return;
        this.redrawCards([this.SUMMARY]);
        this.markStale(this.SUMMARY_READS, [this.SUMMARY]);
        UI.restoreFocus(focus);
    },

    /** Read the whole open tab again (a refresh that named no card, such as the Page picker closing). */
    async refreshGroup(groupId) {
        if (!this._ctx) return;
        const seq = this._seq;
        const container = document.getElementById('page-container');
        const focus = UI.captureFocus(container);
        const units = this.unitsOfGroup(groupId);
        await this.ensureUnits(units, { force: true });
        if (seq !== this._seq) return;
        this.redrawCards([...(groupId === 'channels' ? [this.SUMMARY] : []), ...this.visibleCards(groupId).map((card) => card.id).filter((id) => !this.SELF_MANAGED.includes(id))]);
        this.markStale(units, [], groupId);
        this.syncDirtyDots();
        UI.restoreFocus(focus);
    },

    /** The ids (cards, and the summary) of a tab that draw from any of these reads. */
    affectedIn(groupId, units) {
        const changed = new Set(units);
        const draws = (id) => this.readsOf(id).some((unit) => changed.has(unit));
        const ids = this.visibleCards(groupId).filter((card) => draws(card.id)).map((card) => card.id);
        if (groupId === 'channels' && draws(this.SUMMARY)) ids.unshift(this.SUMMARY);
        return ids;
    },

    /** Redraw what draws from these reads: now in the open tab, and when it is next opened in any other tab already drawn. */
    redrawAffected(units, actedId) {
        const open = (this._view && this._view.group) || this.DEFAULT_GROUP;
        const acted = actedId ? this.cardById(actedId) : null;
        const ids = this.affectedIn(open, units);
        if (acted && acted.group === open && !ids.includes(acted.id)) ids.push(acted.id);
        this.redrawCards(ids, actedId);
        this.markStale(units, acted && acted.group !== open ? [acted.id] : [], open);
    },

    /** Note, for each tab that is drawn but not open, what it must redraw when it is opened because these reads changed. */
    markStale(units, extra, skipGroup) {
        const open = skipGroup || (this._view && this._view.group);
        for (const groupId of this._drawn) {
            if (groupId === open) continue;
            const ids = new Set(this._stale.get(groupId) || []);
            this.affectedIn(groupId, units).forEach((id) => ids.add(id));
            (extra || []).forEach((id) => { if ((id === this.SUMMARY && groupId === 'channels') || (this.cardById(id) && this.cardById(id).group === groupId)) ids.add(id); });
            if (ids.size > 0) this._stale.set(groupId, ids);
        }
    },

    /**
     * Put fresh markup into these cards (and the summary) of the tab, in place: each card's own wrapper keeps its place, and a card that holds
     * unsaved edits, and is not the one just acted on, is not touched at all, so what was typed in it is still there.
     */
    redrawCards(ids, actedId) {
        const container = document.getElementById('page-container');
        const ctx = this._ctx;
        if (!container || !ctx || typeof container.querySelector !== 'function') return;
        ctx.now = Date.now();
        const dirty = new Set(this.dirtyCards(container));
        let adsRedrawn = false;
        for (const id of ids) {
            if (id === this.SUMMARY) {
                const lead = container.querySelector('[data-settings-lead]');
                if (lead) { lead.innerHTML = esc(this.connectionsLead(ctx)); UI.icons(lead); }
                continue;
            }
            const spec = this.cardById(id);
            if (!spec || !this.cardVisible(spec)) continue;
            if (dirty.has(id) && id !== actedId) continue;
            const wrap = container.querySelector(`[data-settings-card="${id}"]`);
            if (!wrap) continue;
            const body = this.renderCard(id, ctx);
            wrap.innerHTML = String(body).trim() ? esc(this.cardBody(spec, body)) : '';
            wrap.hidden = !String(body).trim();
            UI.icons(wrap);
            if (id === 'ads') adsRedrawn = true;
        }
        if (adsRedrawn && !ctx.adsHidden) this.mountAdsClient();
    },

    /** The Meta module repaints "the screen that hosts it" when a Page is chosen, Meta is disconnected or events are sent back: that is the card acted on, whatever tab it is in. */
    bindMetaChange() {
        if (typeof MetaConnect === 'undefined') return;
        this._afterMeta = this._afterMeta || (() => SettingsPage.refreshAfterMeta());
        MetaConnect.afterChange = this._afterMeta;
    },

    mountAdsClient() {
        App.loadPageModule('ads_client_card').then((card) => card && card.mount()).catch(() => {}); // A11: the account manager's ceiling + share-spend switch
    },

    /** What a tab does after it is drawn: the cards that fill a host of their own once it is on the page. */
    mountPanel(root, groupId, ctx) {
        this.bindMetaChange();
        if (groupId === 'notifications') this.mountNotifications(root, ctx);
        if (groupId === 'channels' && !ctx.adsHidden) this.mountAdsClient();
    },

    /**
     * A tab opened for the first time: a skeleton in its panel, its reads, then its cards. A tab drawn before shows at once, with only what
     * changed since (`_stale`) redrawn. One call per tab at a time.
     */
    drawGroup(groupId) {
        if (!this._ctx) return Promise.resolve();
        if (this._drawn.has(groupId)) {
            const ids = Array.from(this._stale.get(groupId) || []);
            this._stale.delete(groupId);
            if (ids.length > 0) this.redrawCards(ids);
            return Promise.resolve();
        }
        const running = this._drawing.get(groupId);
        if (running) return running;
        const seq = this._seq;
        const container = document.getElementById('page-container');
        const panel = container && typeof container.querySelector === 'function' ? container.querySelector(`.settings-panel[data-group="${groupId}"]`) : null;
        if (!panel) return Promise.resolve();
        panel.setAttribute('aria-busy', 'true');
        panel.innerHTML = esc(html`${Motion.cardGrid(1, 3)}`);
        const promise = (async () => {
            const ctx = await this.load([groupId]);
            if (seq !== this._seq) return;
            const group = this.GROUPS.find((g) => g.id === groupId);
            panel.innerHTML = esc(this.panelBody(group, ctx));
            panel.removeAttribute('aria-busy');
            UI.icons(panel);
            this._drawn.add(groupId);
            this._stale.delete(groupId);
            this.mountPanel(container, groupId, ctx);
            this.syncDirtyDots();
        })().finally(() => this._drawing.delete(groupId));
        this._drawing.set(groupId, promise);
        return promise;
    },

    /** The whole page: the tab bar, then every tab's panel (only the open one has its cards: the others are filled in when they are opened). */
    shell(ctx, view) {
        const groups = this.visibleGroups();
        return html`
            <div data-settings-root>
                <div class="settings-tabbar" id="settings-tabbar">${this.tabsMarkup(view.group)}</div>
                ${groups.map((group) => html`
                    <div class="settings-panel" data-group="${group.id}" ${group.id === view.group ? '' : html.raw('hidden')}>
                        ${group.id === view.group ? this.panelBody(group, ctx) : ''}
                    </div>
                `)}
            </div>
        `;
    },

    /** What is inside one tab's panel: its lead, then its cards. */
    panelBody(group, ctx) {
        return html`
            ${group.id === 'channels' ? html`<div data-settings-lead>${this.connectionsLead(ctx)}</div>` : ''}
            ${group.platform ? html`<p class="form-hint settings-lead">${t('settings.platform.lead')}</p>` : ''}
            ${this.visibleCards(group.id).map((card) => this.cardItem(card, this.renderCard(card.id, ctx)))}
        `;
    },

    /** A card's wrapper and what is in it. */
    cardItem(card, inner) {
        // A card that has nothing to draw for this viewer (a provider's app, when its settings did not come) leaves no badge hanging over nothing.
        if (!String(inner).trim()) return '';
        return html`
            <div class="settings-item" data-settings-card="${card.id}"${card.inner ? '' : html` id="${card.dom}"`}>
                ${this.cardBody(card, inner)}
            </div>
        `;
    },

    /** What is inside a card's wrapper: its scope badge and note, then the card. This is what a refresh replaces. */
    cardBody(card, inner) {
        return html`
            ${card.platform ? html`<p class="settings-scope"><span class="badge badge-neutral">${t('settings.scope.platform')}</span></p>` : ''}
            ${card.note ? html`<p class="settings-scope-note">${t(`settings.scopeNote.${card.note}`)}</p>` : ''}
            ${inner}
        `;
    },

    renderCard(id, ctx) {
        switch (id) {
            case 'meta': return this.metaSection({ meta: ctx.meta, metaError: ctx.metaError, metaApp: null, metaAppError: null, health: ctx.health });
            case 'tiktok': return this.tiktokSection({ tiktok: ctx.tiktok, tiktokError: ctx.tiktokError });
            case 'youtube': return this.youtubeSection({ youtube: ctx.youtube, youtubeError: ctx.youtubeError });
            case 'whatsapp': return this.whatsappSection(ctx.whatsapp, ctx.whatsappError);
            case 'ads': return ctx.adsHidden ? '' : this.adsSection(ctx.ads, ctx.adsError, { accounts: ctx.adsAccounts, failed: ctx.adsAccountsFailed }, this.metaConnectable(ctx));
            case 'team': return this.teamSection(ctx.team, ctx.teamError);
            case 'notify-me': return this.notifyMeSection(ctx.notifyCard);
            case 'notify-routing': return ctx.notifyCard ? this.notifyRoutingSection() : '';
            case 'cleanup': return this.cleanupSection(ctx.autoArchive, ctx.autoArchiveError);
            case 'alerts': return this.notifySection(ctx.notify, ctx.notifyError);
            case 'appearance': return this.appearanceSection();
            case 'signin': return this.signInSection();
            case 'token': return this.accessTokenSection(ctx);
            case 'webhook': return this.webhookSection(ctx);
            case 'account': return this.accountSection(ctx);
            case 'meta-events': return this.metaEventsSection(ctx);
            case 'meta-app': return this.metaAppSection(ctx);
            case 'tiktok-app': return this.tiktokAppSection(ctx);
            case 'youtube-app': return this.youtubeAppSection(ctx);
            case 'explainers': return this.explainersSection(ctx);
            case 'storage': return this.mediaStorageSection(ctx.media, ctx.mediaError, ctx.cleanup);
            case 'site': return this.siteSection(ctx.site, ctx.siteError);
            case 'monitoring': return this.monitoringSection(ctx.monitoring, ctx.monitoringError);
            case 'dm-followup': return this.followupSection(ctx.followup, ctx.followupError);
            case 'onboarding': return this.onboardingSection(ctx.onboarding, ctx.onboardingError);
            default: return '';
        }
    },

    // ─── The tab bar, and which tab is open ──────────────────────────────────

    tabsMarkup(active) {
        const items = this.visibleGroups().map((group) => ({
            key: group.id,
            href: App.route('settings', { s: group.id }),
            // The dot is drawn hidden on every tab; `syncDirtyDots` shows it on a tab that holds unsaved edits. Its words are for a screen reader.
            label: html`${t(`settings.group.${group.id}`)}${group.platform ? html` <span class="badge badge-neutral settings-tab-badge">${t('settings.scope.platform')}</span>` : ''}<span class="settings-tab-dot" data-settings-dot="${group.id}" role="img" aria-label="${t('settings.tab.unsaved')}" hidden></span>`,
        }));
        return UI.tabs(items, { mode: 'link', current: active, label: t('settings.nav.label'), tablist: true });
    },

    /**
     * A change of address inside the page (a tab, or a deep link to a card): the panels and the tab marks follow it, and nothing is drawn
     * again, so what was typed in any tab is still there. The router calls this instead of tearing the page down.
     */
    onHashChange() {
        this.applyView();
    },

    /** A card that moved to another page (`?s=iceb`): go there, replacing this address, so Back does not return to a link that only redirects. */
    followRedirect(hash) {
        if (typeof location === 'undefined') return;
        if (typeof history !== 'undefined' && typeof history.replaceState === 'function') history.replaceState(null, '', hash);
        if (typeof App.navigate === 'function') App.navigate(String(hash).replace(/^#\/?/, '').split('?')[0]);
        else location.hash = hash;
    },

    applyView() {
        const view = this.resolveView(App.hashParams());
        if (view.redirect) { this.followRedirect(view.redirect); return view; }
        const before = this._view;
        this._view = view;
        const container = document.getElementById('page-container');
        if (!container || typeof container.querySelectorAll !== 'function') return view;
        container.querySelectorAll('.settings-panel').forEach((panel) => { panel.hidden = panel.dataset.group !== view.group; });
        const ids = this.visibleGroups().map((group) => group.id);
        container.querySelectorAll('.settings-tabbar a.ui-tab').forEach((link, i) => {
            if (ids[i] === view.group) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
            link.setAttribute('aria-selected', ids[i] === view.group ? 'true' : 'false');
        });
        const changed = !before || before.group !== view.group;
        // A tab opened for the first time reads and draws its own cards now (once, then it is kept for the visit); a card link into it
        // scrolls to its card when the card is there, never before.
        const fresh = !!this._ctx && !this._drawn.has(view.group);
        const drawn = this._ctx ? this.drawGroup(view.group) : null;
        if (view.card) {
            if (fresh && drawn) drawn.then(() => { if (this._view && this._view.group === view.group) this.revealCard(view.card); });
            else this.revealCard(view.card);
        } else if (changed && typeof window.scrollTo === 'function') {
            window.scrollTo({ top: 0 });
        }
        this.scrollTabIntoView();
        if (changed) Motion.announce(t(`settings.group.${view.group}`));
        return view;
    },

    /** On a phone the tabs are a row that scrolls sideways: keep the open one in it. */
    scrollTabIntoView() {
        const current = typeof document.querySelector === 'function' ? document.querySelector('.settings-tabbar a.ui-tab[aria-current="page"]') : null;
        if (current && typeof current.scrollIntoView === 'function') current.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
    },

    /**
     * Open a card from wherever the person is: a row of the health summary, a Connect button on another tab, an address. In another tab,
     * the address changes (so Back returns), and `applyView` does the rest; in this one, scroll to it and focus it.
     */
    openCard(id) {
        const card = id ? this.cardById(id) : null;
        if (!card || !this.cardVisible(card)) return;
        const here = this._view && this._view.group === card.group;
        if (!here) {
            location.hash = App.route('settings', { s: card.group, card: card.id });
            return;
        }
        this.revealCard(card.id);
    },

    /**
     * Scroll to a card and put focus on its main control (its Connect button, say), else on its title. The scroll offset that keeps the card
     * clear of the sticky header and tab bar is the card's `scroll-margin`. A collapsed card that is only a `<details>` is opened first.
     */
    revealCard(id) {
        const spec = this.cardById(id);
        const el = spec ? document.getElementById(spec.dom) : null;
        if (!el) return;
        if (spec.details && typeof el.querySelector === 'function') {
            const fold = el.querySelector('details');
            if (fold && !fold.open) fold.open = true;
        }
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start', behavior: Motion.reduced() ? 'auto' : 'smooth' });
        let target = spec.focus ? document.getElementById(spec.focus) : null;
        if (!target && typeof el.querySelector === 'function') target = el.querySelector('h2, summary, button, a[href]');
        if (target && typeof target.focus === 'function') {
            // A title is not a control: give it a place in the focus order only for this, so a screen reader announces where it landed.
            if (target.tagName === 'H2' && typeof target.setAttribute === 'function') target.setAttribute('tabindex', '-1');
            target.focus({ preventScroll: true });
        }
    },

    // ─── Unsaved edits (SE-02) ───────────────────────────────────────────────

    /** Fields that never count as an edit: they hold no setting. */
    UNTRACKED_TYPES: Object.freeze(['file', 'hidden', 'button', 'submit', 'reset', 'image']),

    /**
     * Does this field differ from what the page drew? A text field against its `value` attribute, a box against `checked`, a select against
     * its default option. Pure: it reads the element and nothing else.
     */
    fieldIsDirty(el) {
        if (!el) return false;
        const type = String(el.type || '').toLowerCase();
        if (this.UNTRACKED_TYPES.includes(type)) return false;
        if (type === 'checkbox' || type === 'radio') return Boolean(el.checked) !== Boolean(el.defaultChecked);
        if (el.options) {
            const options = Array.from(el.options);
            // A select with no option marked as the default shows its first one: that is the default.
            const marked = options.findIndex((option) => option.defaultSelected);
            return el.selectedIndex !== (marked === -1 ? 0 : marked);
        }
        return String(el.value === undefined || el.value === null ? '' : el.value) !== String(el.defaultValue === undefined || el.defaultValue === null ? '' : el.defaultValue);
    },

    /**
     * The cards (by id) with unsaved edits in `root`: a changed field inside a `<form>`. A control that applies the moment it is touched (the
     * language and theme, the clean-up switch) is not in a form, so it never counts.
     */
    dirtyCards(root) {
        const host = root || document.getElementById('page-container');
        if (!host || typeof host.querySelectorAll !== 'function') return [];
        const out = [];
        host.querySelectorAll('[data-settings-card]').forEach((card) => {
            const id = card.dataset && card.dataset.settingsCard;
            if (!id || typeof card.querySelectorAll !== 'function') return;
            if (Array.from(card.querySelectorAll('form input, form select, form textarea')).some((field) => this.fieldIsDirty(field))) out.push(id);
        });
        return out;
    },

    /** The router's leave guard, and the shared `beforeunload` (a reload, a closed tab, the language switch): is any card holding edits? */
    canLeave() {
        if (typeof NotifyCard !== 'undefined' && NotifyCard && typeof NotifyCard.canLeave === 'function' && NotifyCard.canLeave() === false) return false;
        return this.dirtyCards().length === 0;
    },

    /** Show the dot on each tab that holds unsaved edits, hide it on the rest. */
    syncDirtyDots() {
        if (typeof document.querySelectorAll !== 'function') return;
        const groups = new Set(this.dirtyCards().map((id) => (this.cardById(id) || {}).group));
        document.querySelectorAll('[data-settings-dot]').forEach((dot) => {
            dot.hidden = !groups.has(dot.dataset.settingsDot);
        });
    },

    /** The card a control sits in, or ''. */
    cardOfElement(el) {
        const wrap = el && typeof el.closest === 'function' ? el.closest('[data-settings-card]') : null;
        return wrap && wrap.dataset ? wrap.dataset.settingsCard || '' : '';
    },

    /**
     * How long, in ms, "the card they just acted on" stays that. A button that asks first (Disconnect, Remove) is pressed in the card and its
     * answer comes from a dialog, so this has to outlast somebody reading the question; two minutes does, and no longer than that.
     */
    ACTED_MS: 120000,
    _acted: null,
    /** A button or a form in a card was used: that card is the one being saved, so its own edits are not the ones to keep. */
    noteActed(el) {
        const id = this.cardOfElement(el);
        this._acted = id ? { id, at: Date.now() } : null;
    },

    takeActed() {
        const acted = this._acted;
        this._acted = null;
        return acted && Date.now() - acted.at < this.ACTED_MS ? acted.id : '';
    },

    _editHost: null,
    _onEdit: null,
    _onAct: null,
    _onSubmit: null,
    _onChangeAct: null,

    /** Listen on the page container, once: typing moves the dots, and a click or submit says which card is acting. */
    bindEdits(container) {
        this.unbindEdits();
        if (!container || typeof container.addEventListener !== 'function') return;
        this._editHost = container;
        this._onEdit = () => this.syncDirtyDots();
        this._onAct = (event) => {
            const target = event && event.target;
            const control = target && typeof target.closest === 'function' ? target.closest('[data-action], button[type="submit"]') : null;
            if (!control) { this._acted = null; return; }
            // Copying a value is not an act on the card.
            if (String(control.getAttribute('data-action') || '').startsWith('app:')) return;
            this.noteActed(control);
        };
        this._onSubmit = (event) => this.noteActed(event && event.target);
        // A switch or a picker that acts the moment it is touched (`data-change`) is an act on its card too.
        this._onChangeAct = (event) => {
            const target = event && event.target;
            const control = target && typeof target.closest === 'function' ? target.closest('[data-change]') : null;
            if (!control || String(control.getAttribute('data-change') || '').startsWith('app:')) return;
            this.noteActed(control);
        };
        container.addEventListener('change', this._onChangeAct, true);
        container.addEventListener('input', this._onEdit);
        container.addEventListener('change', this._onEdit);
        container.addEventListener('click', this._onAct, true);
        container.addEventListener('submit', this._onSubmit, true);
    },

    unbindEdits() {
        const host = this._editHost;
        if (host && typeof host.removeEventListener === 'function') {
            host.removeEventListener('input', this._onEdit);
            host.removeEventListener('change', this._onEdit);
            host.removeEventListener('change', this._onChangeAct, true);
            host.removeEventListener('click', this._onAct, true);
            host.removeEventListener('submit', this._onSubmit, true);
        }
        this._editHost = null;
        this._onEdit = null;
        this._onAct = null;
        this._onSubmit = null;
        this._onChangeAct = null;
    },

    // ─── Connections health: one row per integration (SE-04, SE-08) ──────────

    /**
     * ONE rule for every connection that runs out (SE-08): amber at 14 days or fewer, red at 3 or fewer (or once it has passed). It was a
     * different number on every card: 7, 14, 30 days, or never.
     */
    EXPIRY: Object.freeze({ amber: 14, red: 3 }),

    /** Order of the rows: what is broken first, what is fine last. A check that could not run sits above "not set up": it is unanswered, not absent. */
    SEVERITY: Object.freeze({ broken: 0, expiring: 1, unknown: 2, not_set_up: 3, fine: 4 }),

    /** Rows in these states are what the headline counts. */
    NEEDS_ATTENTION: Object.freeze(['broken', 'expiring', 'unknown']),

    /** Media storage is "nearly full" from this share of its tier. */
    STORAGE_NEAR_FULL: 0.9,

    /** Whole days from `now` to `value`, rounded up, or null when `value` is empty or not a date. */
    daysUntil(value, now) {
        if (!value) return null;
        const at = new Date(value);
        if (Number.isNaN(at.getTime())) return null;
        return Math.ceil((at.getTime() - now) / 86400000);
    },

    /** The state a number of days left means: `broken` (red) at 3 or fewer, `expiring` (amber) at 14 or fewer, else `fine`. No date is `fine`. */
    expiryState(days) {
        if (days === null || days === undefined) return 'fine';
        if (days <= this.EXPIRY.red) return 'broken';
        if (days <= this.EXPIRY.amber) return 'expiring';
        return 'fine';
    },

    /** The nearest of several dates, as `{ days, at }`, or null when none is a date. */
    soonest(values, now) {
        let best = null;
        values.forEach((value) => {
            const days = this.daysUntil(value, now);
            if (days !== null && (best === null || days < best.days)) best = { days, at: new Date(value) };
        });
        return best;
    },

    /** The one sentence for "this runs out": the same words on every row. */
    within(days, at) {
        return days <= 0 ? t('settings.health.expired') : t('settings.health.within', { count: days, date: UI.formatDay(at) });
    },

    /** Parts of a detail line, with a dot between the ones that are there; `fallback` when none is. */
    joinDetail(parts, fallback) {
        const list = parts.filter(Boolean);
        if (list.length === 0) return fallback || '';
        return html`${list.map((part, i) => html`${i > 0 ? ' · ' : ''}${part}`)}`;
    },

    /** How long ago the last webhook arrived, as words, or '' when it is not known. */
    webhookAge(health) {
        const at = health && (health.lastWebhookAt || health.last_webhook_at);
        if (!at || Number.isNaN(new Date(at).getTime())) return '';
        return UI.relativeAge(at).text;
    },

    bytesText(n) {
        return typeof Admin !== 'undefined' && typeof Admin.bytes === 'function' ? Admin.bytes(n) : String(n);
    },

    /**
     * A row. Only the workspace owner can connect or reconnect, so anyone else is given the card to read, not a button the server would
     * refuse. `kind` is 'connect' | 'reconnect' | 'open'; every one only OPENS the card (and puts focus on its button): nothing here starts
     * an authorisation or changes a setting by itself.
     */
    healthRow(ctx, id, name, state, detail, kind, extra) {
        const action = (kind === 'connect' || kind === 'reconnect') && !ctx.canAdmin ? 'open' : kind;
        return Object.assign({ id, name, state, detail, action, target: id, platform: false }, extra || {});
    },

    /**
     * The rows, worst first: `{ id, name, state, detail, action, target, platform }`, state one of `broken | expiring | unknown | not_set_up
     * | fine`. Derived from what the page already loaded. Three rules hold for every row:
     *   - "not connected yet" is `not_set_up` (grey), never red (SE-01);
     *   - a failed request is `unknown` (it could not be checked), never `broken`: a network error is not a verdict on the account;
     *   - a date that runs out follows `expiryState`, the same for all.
     * A provider the platform has not set up is not a row for a tenant (the wizard hides it the same way); the platform admin sees it, with
     * the way to the app settings.
     */
    connectionRows(ctx) {
        const now = typeof ctx.now === 'number' ? ctx.now : Date.now();
        // A channel whose module is off is not a row: there is nothing of it to connect, and its card is not on the page either.
        const rows = [
            this.metaRow(ctx, now),
            this.moduleOn('tiktok') ? this.tiktokRow(ctx, now) : null,
            this.moduleOn('youtube') ? this.youtubeRow(ctx, now) : null,
            this.moduleOn('whatsapp') ? this.whatsappRow(ctx, now) : null,
        ];
        if (ctx.isAdmin) rows.push(this.storageRow(ctx), this.alertsRow(ctx));
        return rows.filter(Boolean)
            .map((row, order) => ({ row, order }))
            .sort((a, b) => this.SEVERITY[a.row.state] - this.SEVERITY[b.row.state] || a.order - b.order)
            .map((entry) => entry.row);
    },

    metaRow(ctx, now) {
        const name = t('meta.title');
        const row = (state, detail, kind) => this.healthRow(ctx, 'meta', name, state, detail, kind);
        const c = ctx.meta && ctx.meta.connection;
        const connected = !!(c && c.connected);
        const state = ctx.tokenError ? 'unknown' : this.tokenState(ctx.tokenStatus);
        // Meta rejected the token, live; or Meta could not be asked and the stored status says it was rejected.
        if (state === 'invalid' || (state === 'unknown' && !!c && c.tokenStatus === 'invalid')) return row('broken', t('settings.health.meta.invalid'), 'reconnect');
        if (state === 'not_connected' && !connected) return row('not_set_up', t('settings.health.meta.notConnected'), 'connect');
        if (state !== 'valid') return row('unknown', t('settings.health.meta.unknown'), 'open');
        const status = ctx.tokenStatus;
        const due = this.soonest([status.dataAccessExpiresAt, status.expiresAt, c && c.dataAccessExpiresAt, c && c.tokenExpiresAt], now);
        const dueState = due ? this.expiryState(due.days) : (c && c.reconnectDue === true ? 'expiring' : 'fine');
        if (dueState !== 'fine') return row(dueState, due ? this.within(due.days, due.at) : t('settings.health.reconnectSoon'), 'reconnect');
        if (c && c.via === 'login' && c.webhookSubscribed === false) return row('expiring', t('settings.health.meta.webhookOff'), 'open');
        const age = this.webhookAge(ctx.health);
        return row('fine', this.joinDetail([
            c && c.instagramUsername ? UI.ltr(`@${c.instagramUsername}`) : '',
            age ? t('settings.health.lastWebhook', { age }) : '',
        ], t('settings.health.meta.connected')), 'open');
    },

    /** TikTok and YouTube answer alike: an app the platform set up, a connection that is there, broken or not, and an end date. */
    providerRow(ctx, now, spec) {
        const row = (state, detail, kind, target) => this.healthRow(ctx, spec.id, spec.name, state, detail, kind, target ? { target } : null);
        if (spec.error) return row('unknown', t('settings.health.unknown'), 'open');
        const data = spec.data;
        if (!data) return null;
        if (!data.appConfigured) return ctx.isAdmin ? row('not_set_up', t('settings.health.platformNotSet'), 'open', spec.appCard) : null;
        const c = data.connection;
        const needsReconnect = !!(c && c.status === 'invalid');
        if (needsReconnect) return row('broken', t('settings.health.invalid'), 'reconnect');
        if (!(c && c.connected)) return row('not_set_up', t('settings.health.notConnected'), 'connect');
        const due = this.soonest([c.refreshExpiresAt], now);
        const dueState = due ? this.expiryState(due.days) : 'fine';
        if (dueState !== 'fine') return row(dueState, this.within(due.days, due.at), 'reconnect');
        if (spec.cannotPost(c)) return row('expiring', t('settings.health.cannotPost'), 'reconnect');
        const who = spec.who(c) ? html`<bdi dir="auto">${spec.who(c)}</bdi>` : '';
        return row('fine', this.joinDetail([who, due ? t('settings.health.reconnectBy', { date: UI.formatDay(due.at) }) : ''], t('settings.health.connected')), 'open');
    },

    tiktokRow(ctx, now) {
        return this.providerRow(ctx, now, {
            id: 'tiktok', name: t('settings.tiktok.title'), data: ctx.tiktok, error: ctx.tiktokError, appCard: 'tiktok-app',
            who: (c) => c.displayName || '',
            cannotPost: (c) => !c.canUpload && !c.canDirectPost,
        });
    },

    youtubeRow(ctx, now) {
        return this.providerRow(ctx, now, {
            id: 'youtube', name: t('settings.youtube.title'), data: ctx.youtube, error: ctx.youtubeError, appCard: 'youtube-app',
            who: (c) => c.channelTitle || '',
            cannotPost: (c) => !c.canUpload,
        });
    },

    whatsappRow(ctx, now) {
        const row = (state, detail, kind) => this.healthRow(ctx, 'whatsapp', t('wa.title'), state, detail, kind);
        if (ctx.whatsappError) return row('unknown', t('settings.health.unknown'), 'open');
        const wa = ctx.whatsapp;
        if (!wa) return null;
        if (!wa.connected && wa.status === 'invalid') return row('broken', t('settings.health.invalid'), 'reconnect');
        if (!wa.connected) return row('not_set_up', t('settings.health.notConnected'), 'connect');
        const due = this.soonest([wa.token_expires_at], now);
        const dueState = due ? this.expiryState(due.days) : 'fine';
        if (dueState !== 'fine') return row(dueState, this.within(due.days, due.at), 'reconnect');
        return row('fine', this.joinDetail([
            wa.display_phone_number ? UI.ltr(wa.display_phone_number) : '',
            wa.verified_name ? html`<bdi dir="auto">${wa.verified_name}</bdi>` : '',
        ], t('settings.health.connected')), 'open');
    },

    storageRow(ctx) {
        const row = (state, detail) => this.healthRow(ctx, 'storage', t('settings.media.title'), state, detail, 'open', { platform: true });
        if (ctx.mediaError) return row('unknown', t('settings.health.unknown'));
        const ms = ctx.media;
        if (!ms) return null;
        // New uploads go to Cloudflare R2 in production (`storage.backend = r2`, src/services/r2Usage.ts keeps the month's usage). "Database" is
        // only the answer when neither store is the backend (UX U1, SA-02: this row said "kept in the database" while 449 MB sat in R2).
        if (ms.backend === 'r2' && ms.r2 && ms.r2.configured) return this.r2StorageRow(ms.r2, row);
        if (ms.backend !== 'supabase') return row('not_set_up', t('settings.health.media.database'));
        const c = ms.connection;
        if (!(c && c.ok)) return row('broken', t('settings.health.media.failed'));
        if (c.bucketExists === false) return row('broken', t('settings.health.media.bucketMissing'));
        const u = ms.usage;
        if (u && Number(u.tierBytes) > 0 && u.storage) {
            const used = this.bytesText(u.storage.bytes);
            const total = this.bytesText(u.tierBytes);
            const near = Number(u.storage.bytes) / Number(u.tierBytes) >= this.STORAGE_NEAR_FULL;
            return row(near ? 'expiring' : 'fine', this.ltrMany(near ? 'settings.health.media.nearFull' : 'settings.health.media.used', { used, total }, ['used', 'total']));
        }
        return row('fine', t('settings.health.media.ok'));
    },

    /** The storage row when R2 holds the files: "R2 · 449 MB of 9.0 GB", amber from 80% of any free-tier meter, red once one is used up. */
    r2StorageRow(r2, row) {
        if (!(r2.connection && r2.connection.ok)) return row('broken', t('settings.health.media.failed'));
        const summary = r2.summary;
        const storage = summary && (summary.items || []).find((i) => i.kind === 'storage');
        if (!storage) return row('fine', t('settings.health.media.r2Ok'));
        const level = summary.level === 'full' || summary.level === 'warn' ? summary.level : 'ok';
        const hottest = (summary.items || []).slice().sort((a, b) => b.pct - a.pct)[0];
        const used = this.ltrMany('settings.health.media.r2Used', { used: this.bytesText(storage.used), total: this.bytesText(storage.limit) }, ['used', 'total']);
        const parts = [used];
        if (level !== 'ok' && hottest) parts.push(`${t(`settings.media.r2.meter.${hottest.kind}`)} ${UI.formatNumber(hottest.pct)}%`);
        if (level === 'full') parts.push(t('settings.health.media.r2Full', { date: UI.formatDate(summary.resetsAt) }));
        return row(level === 'full' ? 'broken' : level === 'warn' ? 'expiring' : 'fine', this.joinDetail(parts));
    },

    alertsRow(ctx) {
        const row = (state, detail) => this.healthRow(ctx, 'alerts', t('settings.notify.title'), state, detail, 'open', { platform: true });
        if (ctx.notifyError) return row('unknown', t('settings.health.unknown'));
        const nt = ctx.notify;
        if (!nt) return null;
        const tg = nt.telegram || {};
        const em = nt.email || {};
        const telegramReady = !!(tg.enabled && tg.botToken && tg.botToken.set && tg.chatId);
        const emailReady = !!(em.ready && em.to);
        const channels = [telegramReady ? t('settings.health.alerts.telegram') : '', emailReady ? t('settings.health.alerts.email') : ''].filter(Boolean);
        if (channels.length > 0) return row('fine', t('settings.health.alerts.on', { channels: channels.join(' · ') }));
        // A channel switched on that cannot send is worse than none: the owner believes they will be told.
        if ((tg.enabled && !telegramReady) || (em.enabled && !emailReady)) return row('expiring', t('settings.health.alerts.incomplete'));
        return row('not_set_up', t('settings.health.alerts.none'));
    },

    /** The summary and, under it, the missing-permissions warning this tab has always carried. */
    connectionsLead(ctx) {
        return html`${this.healthMarkup(this.connectionRows(ctx))}${this.scopesWarning(ctx)}`;
    },

    healthRowMarkup(row) {
        const pill = UI.statusPill('connection', row.state, row.state === 'unknown' ? { label: t('settings.tokenUnknown') } : undefined);
        const verb = t(`settings.health.${row.action}`);
        return html`
            <li class="settings-row" data-row="${row.id}" data-state="${row.state}">
                <div class="settings-row-head">
                    <strong class="settings-row-name">${row.name}</strong>
                    ${row.platform ? html`<span class="badge badge-neutral settings-row-badge">${t('settings.scope.platform')}</span>` : ''}
                    ${pill}
                </div>
                <p class="settings-row-detail" dir="auto">${row.detail}</p>
                <div class="settings-row-action">
                    ${UI.button({
                        variant: 'secondary', size: 'sm', label: verb,
                        ariaLabel: t('settings.health.actionFor', { action: verb, name: row.name }),
                        action: 'settings:openCard', data: { card: row.target },
                    })}
                </div>
            </li>
        `;
    },

    /**
     * The panel itself. Everything fine is one line («كل الاتصالات تعمل») with the rows behind «عرض التفاصيل»; anything that needs the owner
     * shows the rows, worst first, under a headline that counts them. Nothing connected yet says that, with the rows (and their Connect).
     */
    healthMarkup(rows) {
        const needs = rows.filter((row) => this.NEEDS_ATTENTION.includes(row.state));
        const fine = rows.filter((row) => row.state === 'fine');
        const list = html`<ul class="settings-rows">${rows.map((row) => this.healthRowMarkup(row))}</ul>`;
        let body;
        if (needs.length === 0 && fine.length > 0) {
            body = html`
                <details class="settings-health-fold">
                    <summary class="settings-health-head is-fine">
                        <span class="settings-health-glyph" aria-hidden="true">●</span>
                        <strong>${t('settings.health.allFine')}</strong>
                        <span class="settings-health-more">${t('settings.health.showDetails')}<i data-lucide="chevron-down" aria-hidden="true"></i></span>
                    </summary>
                    ${list}
                </details>
            `;
        } else if (needs.length === 0) {
            body = html`
                <p class="settings-health-head"><span class="settings-health-glyph" aria-hidden="true">○</span> <strong>${t('settings.health.nothing')}</strong></p>
                ${list}
            `;
        } else {
            body = html`
                <p class="settings-health-head ${needs.some((row) => row.state === 'broken') ? html.raw('is-broken') : html.raw('is-attention')}" role="status">
                    <span class="settings-health-glyph" aria-hidden="true">${needs.some((row) => row.state === 'broken') ? '✕' : '▲'}</span>
                    <strong>${t('settings.health.needs', { count: needs.length })}</strong>
                </p>
                ${list}
            `;
        }
        return html`
            <section class="section settings-summary" id="settings-summary" aria-labelledby="settings-summary-title">
                <div class="settings-summary-top">
                    <h2 class="section-title" id="settings-summary-title">${t('settings.health.title')}</h2>
                    ${UI.button({ variant: 'ghost', size: 'sm', icon: 'rotate-cw', label: t('settings.health.recheck'), action: 'settings:recheck', id: 'settings-recheck' })}
                </div>
                <div class="settings-card surface">${body}</div>
            </section>
        `;
    },

    /** The permissions Meta did not grant: a warning card, only while the token is valid and some are missing. */
    scopesWarning(ctx) {
        const status = ctx.tokenStatus;
        const missingScopes = status && this.tokenState(status) === 'valid' && Array.isArray(status.scopes)
            ? this.REQUIRED_SCOPES.filter((scope) => !status.scopes.includes(scope))
            : [];
        if (missingScopes.length === 0) return '';
        return html`
            <div class="warning-card" role="alert">
                <div class="row row--start gap-4">
                    <span class="stat-icon warning shrink-0"><i data-lucide="alert-triangle" aria-hidden="true"></i></span>
                    <div>
                        <h3 class="warning-card-title">${t('settings.missingScopesTitle')}</h3>
                        <p class="mbe-3">${t('settings.missingScopesBody')}</p>
                        <ul class="warning-card-list">
                            ${missingScopes.map((s) => html`<li>${this.ltrIn('settings.scopeRequired', {
                                name: s, desc: t(`settings.scope.${s}`),
                            }, 'name')}${this.GROWTH_SCOPES.includes(s) ? html` <span class="badge badge-info">${t('settings.scopeForGrowth')}</span>` : ''}</li>`)}
                        </ul>
                    </div>
                </div>
            </div>
        `;
    },

    // ─── Advanced (platform admin): the access token, the webhook, the page ids ─────────────────────────

    /**
     * Why a card could not load, for a sentence that already names the card ("The team could not be loaded."): the reason when this
     * dashboard can say it, and the server's or Meta's own text only behind Details. Never the raw text as a line (R4-S7).
     */
    whyFailed(err) {
        const parts = UI.failureParts(err);
        return html`${parts.translated ? html`<span class="inline-error-hint" dir="auto">${parts.sentence}</span>` : ''}${UI.failureDetails(err)}`;
    },

    /** A card that could not load: its title, why, and Retry. The same shape every card has always had. `message` is the card's own sentence, `err` the failure behind it. */
    cardError(id, title, message, err) {
        return html`
            <section class="section" id="${id}">
                <h2 class="section-title">${title}</h2>
                <div class="settings-card surface">
                    <div class="inline-error" role="alert">
                        <i data-lucide="alert-circle" aria-hidden="true"></i>
                        <div><strong dir="auto">${message}</strong>${this.whyFailed(err)}</div>
                    </div>
                    ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                </div>
            </section>
        `;
    },

    accessTokenSection(ctx) {
        const { tokenStatus } = ctx;
        if (ctx.tokenError || !tokenStatus) {
            return this.cardError('settings-token-card', t('settings.accessToken'), t('settings.token.loadFailed'), ctx.tokenError);
        }
        // Four states, not two (SE-01, OV-08): what Meta said (`valid`, `invalid`), a tenant that never connected, and a check
        // that could not run. Everything but `invalid` used to be drawn as the red "Invalid / expired".
        const tokenState = this.tokenState(tokenStatus);
        const isValid = tokenState === 'valid';
        const expiresAt = tokenStatus.expiresAt ? new Date(tokenStatus.expiresAt) : null;
        const daysLeft = expiresAt ? Math.ceil((expiresAt - Date.now()) / 86400000) : null;
        // The 90-day data-access window is the date that actually lapses on a
        // never-expiring page token. It was fetched and never shown.
        const dataAccessAt = tokenStatus.dataAccessExpiresAt ? new Date(tokenStatus.dataAccessExpiresAt) : null;
        const dataAccessDays = dataAccessAt && !Number.isNaN(dataAccessAt.getTime())
            ? Math.ceil((dataAccessAt - Date.now()) / 86400000) : null;
        // The token, extend and verify-token routes are owner-only on the server
        // (`canAdminister`); an operator who could see the forms only learned that
        // from a 403 after pasting a 200-character token.
        const canAdmin = ctx.canAdmin;
        // Only a token Meta rejected has a reason of Meta's to show. The other two states say their own sentence: the server's
        // `message` for them is English, and was being printed inside the Arabic page (SE-01).
        const tokenReason = tokenState === 'invalid' ? (tokenStatus.error || tokenStatus.message || '') : '';

        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.accessToken')}</h2>
                <div class="settings-card surface">
                    <div class="token-status">
                        ${this.tokenPill(tokenState)}
                        ${tokenStatus.type ? html`<span class="text-meta">${t('settings.tokenType', { type: tokenStatus.type })}</span>` : ''}
                    </div>
                    ${tokenState === 'not_connected' ? this.notConnectedNote(canAdmin) : ''}
                    ${tokenState === 'unknown' ? this.tokenUnknownNote() : ''}
                    ${tokenReason ? html`<div class="mbe-4">${UI.errorStrip(t('settings.tokenProblem'), UI.failure({ message: tokenReason }))}</div>` : ''}
                    <p class="form-hint mbe-4">${UI.helpLink('connect-meta#token-health', t('help.link.tokenHealth'), { newTab: true })}</p>

                    ${expiresAt ? html`
                        <div class="row row--wrap gap-3 mbe-4">
                            <p class="token-info">
                                ${t('settings.expires', { date: UI.formatDay(expiresAt) })}
                                ${daysLeft !== null ? html`
                                    <span class="${daysLeft < 7 ? html.raw('text-warning') : ''}">
                                        ${daysLeft > 0
                                            ? t('settings.daysLeft', { count: daysLeft })
                                            : t('settings.expired')}
                                    </span>
                                ` : ''}
                            </p>
                            ${canAdmin ? UI.button({
                                variant: 'secondary', size: 'sm', icon: 'refresh-cw',
                                label: t('settings.extend'),
                                action: 'settings:extendToken', id: 'settings-extend',
                            }) : ''}
                        </div>
                    ` : (isValid ? html`
                        <p class="token-info mbe-4">${t('settings.expiresNever')}</p>
                    ` : '')}
                    ${dataAccessAt && dataAccessDays !== null ? html`
                        <p class="token-info mbe-4">
                            ${t('settings.dataAccessExpires', { date: UI.formatDay(dataAccessAt) })}
                            <span class="${dataAccessDays < 14 ? html.raw('text-warning') : ''}">
                                ${dataAccessDays > 0 ? t('settings.daysLeft', { count: dataAccessDays }) : t('settings.expired')}
                            </span>
                            <span class="form-hint">${t('settings.dataAccessHint')}</span>
                        </p>
                    ` : ''}

                    ${tokenStatus.scopes ? html`
                        <div class="mbe-4">
                            <p class="form-label">${t('settings.permissions')}</p>
                            <div class="scope-list">
                                ${tokenStatus.scopes.map((s) => html`<span class="chip">${UI.ltr(s)}</span>`)}
                            </div>
                        </div>
                    ` : ''}

                    ${canAdmin ? html`
                    <div class="settings-block">
                        <label class="form-label" for="settings-token-input">${t('settings.updateToken')}</label>
                        <p class="form-hint mbe-3">${t('settings.updateTokenHint')}</p>
                        <form id="token-form" data-submit="settings:handleTokenUpdate">
                            <!-- autocomplete/spellcheck off, matching the webhook
                                 field below and the confirm dialog's echo input.
                                 This one carried a live, never-expiring Meta Page
                                 Access Token in a plain spellchecked textarea:
                                 browsers with enhanced spell check send field
                                 contents to a remote service, and autofill will
                                 happily remember and re-offer a 200-character
                                 credential. The value is the one thing on this
                                 screen that must not leave the page by any route
                                 but the submit. -->
                            <textarea class="field-textarea field-mono" id="settings-token-input" name="token" dir="ltr"
                                      autocomplete="off" spellcheck="false" autocapitalize="off"
                                      placeholder="${t('settings.tokenPlaceholder')}" required></textarea>
                            <div class="form-actions">
                                ${UI.button({
                                    variant: 'primary', size: 'sm', type: 'submit', icon: 'key',
                                    label: t('settings.validateSave'), id: 'settings-token-submit',
                                })}
                            </div>
                        </form>
                    </div>
                    ` : html`<p class="form-hint">${t('settings.ownerOnlyMeta')}</p>`}
                </div>
            </section>
        `;
    },

    webhookSection(ctx) {
        const { webhookToken, webhookError } = ctx;
        const canAdmin = ctx.canAdmin;
        const webhookUrl = (webhookToken && webhookToken.webhookUrl) || `${location.origin}/webhook`;
        // When the fetch failed we do not know whether the token is set in the
        // environment, and the sentence that says so was being rendered with a
        // bare "." interpolated where the answer should be. There is no copy
        // for "unknown", so the sentence is simply not claimed.
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.webhookTitle')}</h2>
                <div class="settings-card surface">
                    ${webhookError || !webhookToken ? html`
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div>
                                <strong dir="auto">${t('settings.webhookUnknown')}</strong>${this.whyFailed(webhookError)}
                                <span class="inline-error-hint">${t('settings.webhookUnknownHint')}</span>
                            </div>
                        </div>
                        ${UI.button({
                            variant: 'secondary', size: 'sm', className: 'mbe-4',
                            icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render',
                        })}
                    ` : html`
                        <div class="token-status">
                            <span class="status-pill ${webhookToken.configuredInDatabase ? html.raw('sent') : html.raw('failed')}">
                                ${webhookToken.configuredInDatabase ? t('settings.webhookConfigured') : t('settings.webhookNotSet')}
                            </span>
                            ${webhookToken.configuredInDatabase ? html`
                                <span class="text-meta">${this.ltrIn('settings.webhookPreview', {
                                    preview: webhookToken.preview, count: Number(webhookToken.length) || 0,
                                }, 'preview')}</span>
                            ` : ''}
                        </div>
                    `}

                    <!-- The address Meta calls, beside the token Meta checks it
                         with: the two values pasted into the same Meta form. It
                         used to sit three sections down, under TikTok. -->
                    <div class="settings-copy-row mbe-4">
                        <span class="form-label">${t('settings.webhookUrl')}</span>
                        <code dir="ltr">${UI.ltr(webhookUrl)}</code>
                        ${UI.button({
                            variant: 'ghost', size: 'sm', icon: 'copy',
                            ariaLabel: t('setup.copyUrl'), title: t('setup.copyUrl'),
                            action: 'app:copyValue', data: { copy: webhookUrl },
                        })}
                    </div>

                    ${canAdmin && webhookToken && webhookToken.configuredInDatabase ? html`
                        <div class="row row--wrap gap-3 mbe-2">
                            ${UI.button({
                                variant: 'secondary', size: 'sm', icon: 'plug-zap',
                                label: t('settings.webhookTest'),
                                action: 'settings:testWebhook', id: 'settings-webhook-test',
                            })}
                            <span class="form-hint">${t('settings.webhookTestHint')}</span>
                            ${UI.button({
                                variant: 'ghost', size: 'sm', icon: 'plug-zap',
                                label: t('settings.webhookTestSeeEvents'),
                                action: 'settings:openCard', data: { card: 'meta-events' },
                            })}
                        </div>
                        <div id="settings-webhook-test-result" class="mbe-4" aria-live="polite"></div>
                    ` : ''}

                    <p class="form-hint">${t('settings.webhookBody')} ${UI.helpLink('connect-meta#where', t('help.link.connectMetaWhere'), { newTab: true })}</p>
                    <p class="form-hint mbe-4">${t('settings.webhookBody2')}</p>

                    ${canAdmin ? html`
                    <form id="webhook-token-form" data-submit="settings:handleWebhookTokenUpdate">
                        <label class="form-label" for="settings-webhook-input">${t('settings.webhookLabel')}</label>
                        <input class="field field-mono" id="settings-webhook-input" name="token" type="text" dir="ltr"
                               autocomplete="off" spellcheck="false"
                               placeholder="${t('settings.webhookPlaceholder')}" required>
                        <div class="form-actions">
                            <!-- Stable id: after a successful save the page
                                 re-renders and this button is destroyed, so it
                                 is what restoreFocus() re-finds. -->
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'shield-check',
                                label: t('settings.webhookSave'), id: 'settings-webhook-submit',
                            })}
                        </div>
                    </form>
                    ` : html`<p class="form-hint">${t('settings.ownerOnlyMeta')}</p>`}
                </div>
            </section>
        `;
    },

    /** The page ids Meta's subscription screens ask about next. */
    accountSection(ctx) {
        const tokenStatus = ctx.tokenStatus || {};
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.accountInfo')}</h2>
                <div class="settings-card surface stack gap-2">
                    <p class="token-info">${t('settings.igPageId')}: <strong>${UI.ltr(tokenStatus.instagramPageId || tokenStatus.pageId || '—')}</strong></p>
                    <p class="token-info">${t('settings.fbPageId')}: <strong>${UI.ltr(tokenStatus.facebookPageId || '—')}</strong></p>
                    <p class="token-info">${t('settings.accountStatus')}:
                        <strong class="${tokenStatus.isActive ? html.raw('text-success') : html.raw('text-danger')}">
                            ${tokenStatus.isActive ? t('settings.statusActive') : t('settings.statusInactive')}
                        </strong>
                    </p>
                </div>
            </section>
        `;
    },

    appearanceSection() {
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.appearance')}</h2>
                <div class="settings-card surface">
                    <div class="form-grid">
                        <div class="form-group">
                            <label class="form-label" for="settings-lang">${t('app.language')}</label>
                            <!-- Each option carries its own lang attribute so
                                 العربية is shaped by the Arabic face and "English" set in
                                 Inter, whichever language the interface is in. -->
                            <select class="select" id="settings-lang" data-change="app:setLanguage">
                                ${Object.keys(I18N.LANGS).map((code) => html`
                                    <option value="${code}" lang="${I18N.LANGS[code].htmlLang}"
                                            ${code === I18N.lang ? html.raw('selected') : ''}>${I18N.LANGS[code].label}</option>
                                `)}
                            </select>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="settings-theme">${t('app.theme')}</label>
                            <select class="select" id="settings-theme" data-change="app:setTheme">
                                ${['auto', 'dark', 'light'].map((value) => html`
                                    <option value="${value}" ${value === App.currentTheme() ? html.raw('selected') : ''}>${t(`app.theme.${value}`)}</option>
                                `)}
                            </select>
                        </div>
                    </div>
                    <p class="form-hint">${t('settings.appearanceHint')}</p>
                </div>
            </section>
        `;
    },

    // ─── You: language and theme, your password, sign out everywhere (U3) ───────────────────────────────

    signInSection() {
        return html`
            <section class="section" id="settings-signin-card">
                <h2 class="section-title">${t('settings.you.signin.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.you.signin.intro')}</p>
                    <div class="form-actions">
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'key-round', label: t('password.change'), action: 'app:showPasswordModal', id: 'settings-change-password' })}
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'log-out', label: t('settings.you.signin.everywhere'), action: 'settings:signOutEverywhere', id: 'settings-sign-out-everywhere' })}
                    </div>
                    <p class="form-hint mbs-3">${t('settings.you.signin.everywhereHint')}</p>
                </div>
            </section>
        `;
    },

    /** Sign out everywhere: every OTHER session of this account ends; the answer's token keeps this one. Asked first: it ends the session on their phone too. */
    signOutEverywhere() {
        UI.confirm({
            title: t('settings.you.signin.confirmTitle'),
            body: t('settings.you.signin.confirmBody'),
            hint: t('settings.you.signin.confirmHint'),
            confirmLabel: t('settings.you.signin.everywhere'),
            confirmIcon: 'log-out',
            onConfirm: async () => {
                const result = await API.signOutEverywhere();
                if (result && result.token) API.setToken(result.token);
                UI.toast(t('settings.you.signin.done'), 'success');
            },
        });
    },

    // ─── Notifications: how you are told, and who covers a customer (U3; the cards are `notify_card.js`, PR D) ──────────

    /** The card's host. Until `notify_card.js` is on this deployment, one line says where the notices are (the Inbox and Today), which is always true. */
    notifyMeSection(card) {
        if (!card || typeof card.mountMine !== 'function') {
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.notify.meTitle')}</h2>
                    <div class="settings-card surface"><p class="form-hint" id="settings-notify-inapp">${t('settings.notify.inApp')}</p></div>
                </section>
            `;
        }
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.notify.meTitle')}</h2>
                <div class="settings-card surface" id="notify-me-host"></div>
            </section>
        `;
    },

    notifyRoutingSection() {
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.notify.routingTitle')}</h2>
                <div class="settings-card surface" id="notify-routing-host"></div>
            </section>
        `;
    },

    /** Hand the two hosts to `NotifyCard`, once the page is painted. Fail-open: no module, no mount, and the card above said so. */
    mountNotifications(container, ctx) {
        const card = ctx && ctx.notifyCard;
        if (!card || !container || typeof container.querySelector !== 'function') return;
        const me = container.querySelector('#notify-me-host');
        if (me && typeof card.mountMine === 'function') card.mountMine(me, { hasAccount: App.canChangeOwnPassword() });
        const routing = container.querySelector('#notify-routing-host');
        if (routing && App.canAdminister() && typeof card.mountRouting === 'function') card.mountRouting(routing, { canAdminister: App.canAdminister() });
    },

    // ─── Team: the workspace owner's people (U3, CO-2; src/routes/team.ts) ───────────────────────────────

    /** A refusal of a Team call, in the interface language by its code; the server's English only as a last resort. */
    teamError(err) {
        const code = (err && (err.code || (err.body && err.body.code))) || '';
        if (['LAST_OWNER', 'MEMBER_IS_ADMIN', 'MEMBER_NOT_FOUND', 'ROLE_INVALID', 'NO_USER_ACCOUNT'].includes(code)) return t(`settings.team.err.${code}`);
        return UI.errorText(err).sentence;
    },

    /** One person: who, their role (a picker for anyone but the account manager), when they last came in, and what can be done. */
    teamMemberRow(member) {
        const seen = member.lastLoginAt ? t('settings.team.lastSeen', { age: UI.relativeAge(member.lastLoginAt).text }) : t('settings.team.neverSeen');
        const status = [member.you ? t('settings.team.you') : '', member.isActive ? seen : t('settings.team.inactive')].filter(Boolean).join(' · ');
        const who = html`<strong class="team-member-email" dir="ltr">${member.email}</strong>`;
        if (member.accountManager) {
            return html`
                <li class="team-member" data-member="${member.userId}">
                    <div class="team-member-main">${who}<span class="chip">${t('settings.team.accountManager')}</span></div>
                    <p class="team-member-meta">${t('settings.team.accountManagerNote')}</p>
                </li>
            `;
        }
        const selectId = `team-role-${member.userId}`;
        return html`
            <li class="team-member" data-member="${member.userId}">
                <div class="team-member-main">${who}</div>
                <p class="team-member-meta">${status}</p>
                <div class="team-member-actions">
                    <label class="sr-only" for="${selectId}">${t('settings.team.roleFor', { email: member.email })}</label>
                    <select class="select team-role-select" id="${selectId}" data-change="settings:teamRole" data-user="${member.userId}" data-current="${member.role}" data-email="${member.email}">
                        ${Admin.roleOptions(member.role)}
                    </select>
                    ${UI.button({ variant: 'secondary', size: 'sm', icon: 'key-round', label: t('settings.team.reset'), ariaLabel: t('settings.team.resetFor', { email: member.email }), action: 'settings:teamReset', data: { user: member.userId } })}
                    ${UI.button({ variant: 'danger', size: 'sm', icon: 'trash-2', label: t('settings.team.remove'), ariaLabel: t('settings.team.removeFor', { email: member.email }), action: 'settings:teamRemove', data: { user: member.userId, email: member.email, you: member.you ? '1' : '' } })}
                </div>
            </li>
        `;
    },

    /** The Team card: the people, a legend of what each role is, and the invites that have not been used. */
    teamSection(data, error) {
        if (error || !data) {
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.team.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.team.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        const members = Array.isArray(data.members) ? data.members : [];
        const open = (Array.isArray(data.invites) ? data.invites : []).filter((invite) => invite.status !== 'used' && invite.status !== 'revoked');
        const card = typeof InviteCard !== 'undefined' ? InviteCard : null;
        return html`
            <section class="section">
                <div class="row row--between row--wrap gap-3 mbe-3">
                    <h2 class="section-title">${t('settings.team.title')} <span class="team-count">· ${members.length === 0 ? t('settings.team.countNone') : t('settings.team.count', { count: members.length })}</span></h2>
                    ${UI.button({ variant: 'primary', size: 'sm', icon: 'user-plus', label: t('settings.team.invite'), action: 'settings:teamInvite', id: 'team-invite-btn' })}
                </div>
                <div class="settings-card surface">
                    <p class="form-hint mbe-3">${t('settings.team.intro')}</p>
                    <ul class="team-list">${members.map((member) => this.teamMemberRow(member))}</ul>
                    ${open.length > 0 && card ? html`
                        <h3 class="subsection-title mbs-5 mbe-3">${t('settings.team.pending')}</h3>
                        <ul class="invite-list">${open.map((invite) => card.itemView(invite))}</ul>
                    ` : ''}
                    <h3 class="subsection-title mbs-5 mbe-3">${t('settings.team.roles')}</h3>
                    ${Admin.roleLegend()}
                </div>
            </section>
        `;
    },

    /** What the invite card needs to act for the Team: its endpoints (`scope`), the workspace's name, and a repaint when anything changed. */
    teamContext() {
        const current = typeof App.currentTenant === 'function' ? App.currentTenant() : null;
        const context = { scope: 'team', tenantName: (current && current.name) || '', onChange: () => this.refreshCard('team') };
        if (typeof InviteCard !== 'undefined') InviteCard.listContext = context;
        return context;
    },

    async teamInvite() {
        const card = await App.loadPageModule('invite_card');
        if (!card) { UI.toast(t('settings.team.err.generic'), 'error'); return; }
        card.openCreate(this.teamContext());
    },

    async teamReset(el) {
        const card = await App.loadPageModule('invite_card');
        if (!card) { UI.toast(t('settings.team.err.generic'), 'error'); return; }
        await card.openReset(this.teamContext(), { userId: el.dataset.user });
    },

    /**
     * A new role applies when it is picked, and says so with an Undo (a role is easy to give back, so no question first). The server refuses the
     * last owner's demotion and the account manager; the picker then goes back to what it was, and the refusal is said in words.
     */
    async teamRole(el) {
        const userId = el.dataset.user;
        const from = el.dataset.current;
        const to = el.value;
        if (!userId || to === from) return;
        const email = el.dataset.email || '';
        el.disabled = true;
        try {
            await API.changeTeamRole(userId, to);
        } catch (err) {
            el.value = from;
            el.disabled = false;
            UI.toast(this.teamError(err), 'error');
            return;
        }
        UI.toast(t('settings.team.roleChanged', { email, role: t(`roles.${to}`) }), {
            type: 'success',
            action: {
                label: t('ui.undo'),
                onClick: async () => {
                    try { await API.changeTeamRole(userId, from); } catch (err) { UI.toast(this.teamError(err), 'error'); }
                    this.refreshCard('team');
                },
            },
        });
        this.refreshCard('team');
    },

    /** Remove asks first, with a verb on the button. Removing yourself ends your access to this workspace, so it is said, and afterwards you are taken out of it. */
    teamRemove(el) {
        const userId = el.dataset.user;
        const you = el.dataset.you === '1';
        const email = el.dataset.email || '';
        UI.confirm({
            title: you ? t('settings.team.leaveTitle') : t('settings.team.removeTitle'),
            body: you ? t('settings.team.leaveBody') : t('settings.team.removeBody', { email }),
            hint: t('settings.team.removeHint'),
            confirmLabel: you ? t('settings.team.leave') : t('settings.team.remove'),
            confirmIcon: 'trash-2',
            onConfirm: async () => {
                const result = await API.removeTeamMember(userId);
                UI.toast(t('settings.team.removed'), 'success');
                if (result && result.you) await this.afterLeaving();
                else this.refreshCard('team');
            },
        });
    },

    /** The person removed THEMSELVES: this workspace no longer answers them. Another workspace if they have one, else the sign-in. */
    async afterLeaving() {
        await App.refreshSession();
        const here = App.session && App.session.tenantId;
        const others = ((App.session && App.session.tenants) || []).filter((tenant) => String(tenant.id) !== String(here));
        if (others.length === 0) { App.logout(); return; }
        await App.switchTenant(others[0].id);
    },

    // ─── The provider apps (platform admin): drawn in the Platform tab ───────────────────────────────────

    /** A provider's app block as a card of its own. It is a `<details>` that opens when it is the target, so it names itself: no extra title. */
    appCard(id, block) {
        if (!block) return '';
        return html`
            <section class="section" id="${id}">
                <div class="settings-card surface">${block}</div>
            </section>
        `;
    },

    /**
     * "Where Meta sends your events": one row per Meta object (Instagram, Facebook Page, WhatsApp, anything else the Meta app subscribes), where each goes, and the
     * button that sends everything back to AutoReply. The words and the markup are `MetaConnect.eventsBlock`; this only gives it a card and what `load()` read.
     */
    metaEventsSection(ctx) {
        if (typeof MetaConnect === 'undefined' || typeof MetaConnect.eventsBlock !== 'function') return '';
        const body = MetaConnect.eventsBlock(ctx.metaEvents, ctx.metaEventsError);
        if (!body) return '';
        return html`
            <section class="section">
                <h2 class="section-title">${t('meta.events.title')}</h2>
                <div class="settings-card surface">${body}</div>
            </section>
        `;
    },

    metaAppSection(ctx) {
        if (typeof MetaConnect === 'undefined') return '';
        return this.appCard('settings-meta-app-card', MetaConnect.appBlock(ctx.metaApp, ctx.metaAppError));
    },

    tiktokAppSection(ctx) {
        const c = ctx.tiktok && ctx.tiktok.connection;
        return this.appCard('settings-tiktok-app-card', this.tiktokAppBlock(
            ctx.tiktokApp, ctx.tiktokAppError, !!(ctx.tiktok && ctx.tiktok.appConfigured), !!(c && (c.connected || c.status === 'invalid')),
        ));
    },

    youtubeAppSection(ctx) {
        return this.appCard('settings-youtube-app-card', this.youtubeAppBlock(ctx.youtubeApp, ctx.youtubeAppError, !!(ctx.youtube && ctx.youtube.appConfigured)));
    },

    // ─── Explainers (v59): the platform admin's switch and the picture provider ───
    /** What the server accepts for the provider (src/services/explainers/pictures/provider.ts and cloudflare.ts): the card checks the same, to say so in its own words. */
    EXPLAINERS_LIMITS: Object.freeze({ ACCOUNT_ID: /^[A-Za-z0-9]{8,64}$/, ACCOUNT_MIN: 8, ACCOUNT_MAX: 64, TOKEN_MIN: 20, TOKEN_MAX: 200, CAP_MAX: 1000, UNITS_MAX: 10000 }),

    /** The workspace the switch is for: the one this session acts as. (In this version only the platform owner's can be switched on.) */
    explainersTenantId() {
        return App.session && App.session.tenantId ? String(App.session.tenantId) : '';
    },

    /**
     * The card under Settings → Platform → Explainers: whether Explainers are on for the workspace, and the Cloudflare account that draws the
     * pictures. The token is write-only: the server answers with its last four characters and nothing more, and the field is never filled.
     */
    explainersSection(ctx) {
        const ex = ctx.explainers;
        let body = '';
        if (ctx.explainersError) {
            body = html`${UI.errorBox(ctx.explainersError)}
                ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}`;
        } else if (ex && typeof ex === 'object') {
            body = html`${this.explainersSwitch(ex)}${this.explainersProviderForm(ex)}`;
        }
        if (!body) return '';
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.explainers.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.explainers.intro')} ${UI.helpLink('explainers#settings', t('explainers.help.settings'))}</p>
                    ${body}
                </div>
            </section>
        `;
    },

    explainersSwitch(ex) {
        const tenantId = this.explainersTenantId();
        // The server keys the map by tenant id as stored; an id is a UUID, so the match ignores case.
        const key = tenantId && ex.enabled && typeof ex.enabled === 'object' ? Object.keys(ex.enabled).find((k) => k.toLowerCase() === tenantId.toLowerCase()) : undefined;
        const on = key !== undefined && ex.enabled[key] === true;
        return html`
            <div class="settings-block mbe-4">
                <div class="switch-row">
                    <label class="switch" for="explainers-on">
                        <span class="sr-only">${t('settings.explainers.switch')}</span>
                        <input type="checkbox" id="explainers-on" data-change="settings:toggleExplainers" aria-describedby="explainers-on-hint"
                               ${on ? html.raw('checked') : ''}${tenantId ? '' : html.raw(' disabled')}>
                        <span class="switch-track"></span>
                    </label>
                    <span class="switch-text">
                        <span class="switch-label">${t('settings.explainers.switch')}</span>
                        <span class="form-hint" id="explainers-on-hint">${t('settings.explainers.switchHint')}</span>
                        <span class="form-hint switch-saved" id="explainers-on-saved" role="status"></span>
                    </span>
                </div>
            </div>
        `;
    },

    explainersProviderForm(ex) {
        const p = ex.provider && typeof ex.provider === 'object' ? ex.provider : {};
        const last4 = typeof p.token_last4 === 'string' ? p.token_last4.slice(-4) : '';
        const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? String(Number(v)) : '');
        return html`
            <form id="explainers-provider-form" data-submit="settings:saveExplainers" data-saved="${ex.provider && typeof ex.provider === 'object' ? 'true' : 'false'}" novalidate>
                <p class="form-hint mbe-3">${t('settings.explainers.setup')}</p>
                <div class="form-group">
                    <label class="form-label" for="explainers-account-id">${t('settings.explainers.accountId')}</label>
                    <input class="field field-mono" id="explainers-account-id" name="account_id" type="text" dir="ltr"
                           autocomplete="off" spellcheck="false" autocapitalize="off" value="${p.account_id || ''}">
                </div>
                <div class="form-group">
                    <!-- Never prefilled: the token is never sent back, only its last four characters. Blank means "keep what is saved". -->
                    <label class="form-label" for="explainers-token">${t('settings.explainers.token')}</label>
                    <input class="field field-mono" id="explainers-token" name="token" type="password" dir="ltr"
                           autocomplete="new-password" spellcheck="false" autocapitalize="off" aria-describedby="explainers-token-state">
                    <p class="form-hint" id="explainers-token-state">${last4
                        ? this.ltrIn('settings.explainers.tokenSaved', { mask: `••••${last4}` }, 'mask')
                        : t('settings.explainers.tokenNone')}</p>
                    <p class="form-hint">${t('settings.explainers.tokenHint')}</p>
                </div>
                <div class="row row--wrap gap-3">
                    <div class="form-group">
                        <label class="form-label" for="explainers-daily-cap">${t('settings.explainers.dailyCap')}</label>
                        <input class="field" id="explainers-daily-cap" name="daily_cap" type="number" min="0" max="1000" step="1" inputmode="numeric" dir="ltr"
                               value="${num(p.daily_cap)}" aria-describedby="explainers-daily-cap-hint">
                        <p class="form-hint" id="explainers-daily-cap-hint">${t('settings.explainers.dailyCapHint')}</p>
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="explainers-units">${t('settings.explainers.units')}</label>
                        <input class="field" id="explainers-units" name="units_per_picture" type="number" min="1" max="10000" step="any" inputmode="decimal" dir="ltr"
                               value="${num(p.units_per_picture)}" aria-describedby="explainers-units-hint">
                        <p class="form-hint" id="explainers-units-hint">${t('settings.explainers.unitsHint')}</p>
                    </div>
                </div>
                ${p.model ? html`<p class="form-hint">${this.ltrIn('settings.explainers.model', { model: String(p.model) }, 'model')}</p>` : ''}
                <p class="form-hint text-warning">${t('settings.explainers.freeNote')}</p>
                <div class="form-actions">
                    ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.explainers.save'), id: 'explainers-submit' })}
                    ${UI.button({ variant: 'secondary', size: 'sm', icon: 'wand-sparkles', label: t('settings.explainers.test'), action: 'settings:testExplainers', id: 'explainers-test' })}
                </div>
                <p class="form-hint">${t('settings.explainers.testHint')}</p>
                <p class="form-hint" id="explainers-test-result" role="status" aria-live="polite"></p>
            </form>
        `;
    },

    /** What a platform admin sees on a connection card whose provider app is not set up yet: the sentence, and the way to the app's own card. */
    openAppNote(sentence, appCard) {
        return html`
            <p class="form-hint mbe-3">${sentence}</p>
            ${UI.button({
                variant: 'secondary', size: 'sm', icon: 'settings', label: t('settings.platform.openApp'),
                action: 'settings:openCard', data: { card: appCard },
            })}
        `;
    },

    /** The "danger zone" row at the end of a connection's card: Disconnect, away from Reconnect, so a mis-tap on a phone costs nothing (SE-13). */
    dangerZone(button) {
        return html`
            <div class="settings-danger">
                <p class="form-label settings-danger-title"><i data-lucide="alert-triangle" aria-hidden="true"></i> ${t('settings.dangerZone')}</p>
                <div class="row row--wrap gap-2 mbs-3">${button}</div>
            </div>
        `;
    },

    // ─── Instagram ice breakers and persistent menu (DM plan S13) ─────────────

    // ─── The access token's state (SE-01, OV-08) ─────────────────────────────

    /**
     * `GET /settings/token/status` as one of four states: `valid`, `invalid` (Meta rejected the token), `not_connected` (this
     * tenant never connected: there is no token, and nothing is wrong) and `unknown` (Meta did not answer, so nothing is known).
     * Any other status is `invalid`, as before: an answer this screen does not know is not a healthy one.
     */
    tokenState(tokenStatus) {
        const status = tokenStatus && tokenStatus.status;
        if (status === 'valid' || status === 'not_connected' || status === 'unknown') return status;
        return 'invalid';
    },

    /** The state's pill. A tenant that never connected, and a check that could not run, are neutral: only a rejected token is red. */
    tokenPill(state) {
        if (state === 'not_connected') return UI.statusPill('connection', 'not_set_up', { label: t('settings.notConnected') });
        if (state === 'unknown') return UI.statusPill('connection', 'unknown', { label: t('settings.tokenUnknown') });
        const valid = state === 'valid';
        return html`<span class="health-pill ${valid ? html.raw('health-fresh') : html.raw('health-stale')}">
            <i data-lucide="${valid ? 'check-circle' : 'alert-triangle'}" aria-hidden="true"></i>
            ${valid ? t('settings.valid') : t('settings.invalid')}
        </span>`;
    },

    /**
     * What to do about a tenant that never connected: one sentence of this screen's own (never the server's English `message`)
     * and the way there. Connect lives in the Connections card further down, so the button takes the owner to it. Only the
     * workspace owner can connect; anyone else is told so.
     */
    notConnectedNote(canAdmin) {
        return html`
            <div class="mbe-4 stack gap-3" data-token-state="not_connected">
                <p class="token-info">${t('settings.notConnectedBody')}</p>
                ${canAdmin
                    ? UI.button({ variant: 'primary', size: 'sm', icon: 'link', label: t('settings.connectAction'), action: 'settings:goConnect', id: 'settings-connect' })
                    : html`<p class="form-hint">${t('settings.ownerOnlyMeta')}</p>`}
            </div>
        `;
    },

    /** A check that could not run: said as that, with a way to run it again. It is not a verdict on the token. */
    tokenUnknownNote() {
        return html`
            <div class="mbe-4 stack gap-3" data-token-state="unknown">
                <p class="token-info">${t('settings.tokenUnknownBody')}</p>
                ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
            </div>
        `;
    },

    /**
     * The Page picker closed, or Meta's events were sent back to AutoReply: read again what the card the person acted on owns (the Instagram &
     * Facebook card when no card was acted on, such as a picker opened from the wizard's return), nothing else.
     */
    refreshAfterMeta() {
        const acted = this.takeActed();
        return this.refreshCard(acted && this.cardById(acted) ? acted : 'meta');
    },

    /** Open the Instagram & Facebook card, in whichever tab it is, and put focus on its Connect button, which is where the owner connects. */
    goConnect() {
        this.openCard('meta');
    },

    // ─── Instagram & Facebook (P28) ──────────────────────────────────────────

    /**
     * The Connections card. The words, the Page picker and the actions are `MetaConnect`'s (`meta_connect.js`, shared with the wizard);
     * this only hands it what it needs and says what to repaint when something changed. The operator's own block (the switch and the
     * configuration id) is not in it: a platform admin finds that in the Platform tab (`metaAppSection`).
     */
    metaSection({ meta, metaError, metaApp, metaAppError, health }) {
        if (typeof MetaConnect === 'undefined') return this.metaFallback(metaError || new Error(t('meta.moduleFailed')));
        // After a Page is chosen or Meta is disconnected, this screen is read again. Dropped when the screen is left (`destroy`).
        this.bindMetaChange();
        return MetaConnect.settingsSection({
            meta, metaError, app: metaApp, appError: metaAppError, canAdminister: App.canAdminister(), isAdmin: false,
            // The workspace's own health (newest event) and whether the viewer is the platform admin (the one who sees the Token card).
            health, operator: typeof App.isAdmin === 'function' && App.isAdmin(),
        });
    },

    /** The card when its module could not be fetched: a sentence and Retry, never a blank section. */
    metaFallback(error) {
        return html`
            <section class="section" id="settings-meta">
                <h2 class="section-title">${t('meta.title')}</h2>
                <div class="settings-card surface">
                    <div class="inline-error" role="alert">
                        <i data-lucide="alert-circle" aria-hidden="true"></i>
                        <div><strong dir="auto">${t('meta.loadFailed')}</strong>${this.whyFailed(error)}</div>
                    </div>
                    ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                </div>
            </section>
        `;
    },

    /**
     * Back from Facebook's dialog: `#/settings?meta=connected|error|pick`. A pick opens the Page picker over this screen; the others
     * are said once, as a toast. The parameters are dropped from the address either way, so a reload does not say it again.
     */
    async announceMetaReturn() {
        if (typeof MetaConnect === 'undefined') return;
        const ret = MetaConnect.readReturn((name) => App.hashParam(name));
        if (!ret) return;
        try {
            history.replaceState(null, '', `${location.pathname}#/settings`);
        } catch {
            // Only the repeat-on-reload is lost.
        }
        if (ret.outcome === 'pick') {
            await MetaConnect.openPicker(ret.pick, 'settings');
            return;
        }
        MetaConnect.announce(ret);
    },

    /** Reasons Google's callback can send back, each with its own sentence. */
    YOUTUBE_RETURN_REASONS: ['denied', 'state_mismatch', 'state_expired', 'channel_in_use', 'no_channel', 'scope_missing',
        'redirect_mismatch', 'bad_client', 'exchange_failed', 'no_base_url'],

    /** Back from Google's consent screen: `#/settings?youtube=connected|error&reason=…`, said once. */
    announceYouTubeReturn() {
        const outcome = App.hashParam('youtube');
        if (!outcome) return;
        if (outcome === 'connected') {
            UI.toast(t('settings.youtube.connectedToast'), 'success');
        } else {
            const reason = App.hashParam('reason');
            const known = this.YOUTUBE_RETURN_REASONS.includes(reason);
            UI.toast(known ? t(`settings.youtube.return.${reason}`) : t('settings.youtube.return.generic'), 'error');
        }
        try {
            history.replaceState(null, '', `${location.pathname}#/settings`);
        } catch {
            // Only the repeat-on-reload is lost.
        }
    },

    youtubeSection({ youtube, youtubeError }) {
        const isAdmin = App.isAdmin();
        const canAdminister = App.canAdminister();
        const c = youtube && youtube.connection;
        const connected = !!(c && c.connected);
        const needsReconnect = !!(c && c.status === 'invalid');
        const thumb = c ? safeUrl(c.thumbnailUrl) : '';
        // Only a Google app still in Testing hands out a refresh token with an end date (7 days).
        const refreshExpires = c && c.refreshExpiresAt ? new Date(c.refreshExpiresAt) : null;

        let body;
        let danger = '';
        if (youtubeError) {
            body = html`
                <div class="inline-error" role="alert">
                    <i data-lucide="alert-circle" aria-hidden="true"></i>
                    <div><strong dir="auto">${t('settings.youtube.loadFailed')}</strong>${this.whyFailed(youtubeError)}</div>
                </div>
                ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
            `;
        } else if (!youtube.appConfigured) {
            body = isAdmin ? this.openAppNote(t('settings.youtube.notConfiguredAdmin'), 'youtube-app')
                : html`<p class="form-hint">${t('settings.youtube.notConfiguredMember')}</p>`;
        } else if (connected || needsReconnect) {
            body = html`
                <div class="row row--start gap-3 mbe-4">
                    ${UI.remoteAvatar({ src: thumb, name: c.channelTitle, icon: 'youtube' })}
                    <div class="stack gap-1">
                        <strong dir="auto">${c.channelTitle || t('settings.youtube.unnamed')}</strong>
                        <span class="health-pill ${needsReconnect ? html.raw('health-stale') : html.raw('health-fresh')}">
                            <i data-lucide="${needsReconnect ? 'alert-triangle' : 'check-circle'}" aria-hidden="true"></i>
                            ${needsReconnect ? t('settings.youtube.statusInvalid') : t('settings.youtube.statusActive')}
                        </span>
                    </div>
                </div>
                ${needsReconnect && c.lastError ? html`
                    <div class="form-hint text-warning mbe-3"><span>${t('settings.youtube.lastError')}</span> ${UI.failure(c.lastError)}</div>
                ` : ''}
                ${connected && !c.canUpload ? html`<p class="form-hint text-warning mbe-3">${t('settings.youtube.cannotUpload')}</p>` : ''}
                <p class="token-info mbe-2">${youtube.publicUploads ? t('settings.youtube.privacyPublic') : t('settings.youtube.privacyPrivate')}</p>
                ${this.youtubeVisibilityLine(youtube.visibility)}
                ${refreshExpires ? html`
                    <p class="form-hint text-warning mbe-3">${t('settings.youtube.testingExpiry', { date: UI.formatDay(refreshExpires) })}</p>
                ` : ''}
                ${canAdminister ? html`
                    <div class="row row--wrap gap-2">
                        ${UI.button({
                            variant: needsReconnect ? 'primary' : 'secondary', size: 'sm', icon: 'refresh-cw',
                            label: t('settings.youtube.reconnect'), action: 'settings:connectYouTube', id: 'settings-youtube-connect',
                        })}
                    </div>
                ` : html`<p class="form-hint">${t('settings.youtube.ownerOnly')}</p>`}
            `;
            // Disconnect is the last thing in the card, apart from Reconnect (SE-13).
            danger = canAdminister ? this.dangerZone(UI.button({
                variant: 'danger', size: 'sm', icon: 'unlink',
                label: t('settings.youtube.disconnect'), action: 'settings:disconnectYouTube', id: 'settings-youtube-disconnect',
            })) : '';
        } else {
            body = html`
                ${canAdminister ? UI.button({
                    variant: 'primary', size: 'sm', icon: 'link',
                    label: t('settings.youtube.connect'), action: 'settings:connectYouTube', id: 'settings-youtube-connect',
                }) : html`<p class="form-hint">${t('settings.youtube.ownerOnly')}</p>`}
                ${canAdminister ? html`<p class="form-hint mbs-2">${t('settings.youtube.unverifiedHint')}</p>` : ''}
            `;
        }

        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.youtube.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.youtube.intro')} ${UI.helpLink('youtube', t('help.link.youtube'), { className: 'settings-youtube-help' })}</p>
                    ${body}
                    ${danger}
                </div>
            </section>
        `;
    },

    // ─── WhatsApp (T025) ─────────────────────────────────────────────────────

    /**
     * The card's words, form, editor and buttons are `WhatsAppCard`'s (`whatsapp_card.js`, loaded on first use); this hands it the server's
     * answer, or says why there is none. Any member sees it (the owner's controls are hidden from the rest by the card itself).
     */
    whatsappSection(data, error) {
        // The error card is drawn HERE, not by the module: a module that could not be fetched is the very case it is for.
        if (error || !data || typeof WhatsAppCard === 'undefined') {
            const known = error && typeof WhatsAppCard !== 'undefined' ? WhatsAppCard.describe(error).message : '';
            return html`
                <section class="section" id="wa-card">
                    <h2 class="section-title">${t('wa.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('wa.loadFailed')}</strong>${known ? html`<span class="inline-error-hint" dir="auto">${known}</span>` : this.whyFailed(error || { message: t('wa.moduleFailed') })}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        return WhatsAppCard.section(data);
    },

    /** The daily check's verdict on the published Shorts (src/services/youtubeVisibility.ts). */
    youtubeVisibilityLine(v) {
        if (!v || !v.total) return '';
        if (v.flagged > 0) {
            return html`<p class="form-hint text-warning mbe-2">
                <i data-lucide="alert-triangle" aria-hidden="true"></i>
                ${t('settings.youtube.visibilityFlagged', { flagged: UI.formatNumber(v.flagged), total: UI.formatNumber(v.total) })}
            </p>`;
        }
        return html`<p class="token-info mbe-2">${v.checkedAt
            ? t('settings.youtube.visibilityOk', { total: UI.formatNumber(v.total), date: UI.formatDay(new Date(v.checkedAt)) })
            : t('settings.youtube.visibilityPending', { total: UI.formatNumber(v.total) })}</p>`;
    },

    /** The Google OAuth client — one for the whole deployment, so platform admins only. */
    youtubeAppBlock(app, error, configured) {
        if (error) {
            return html`<p class="form-hint text-warning" dir="auto">${t('settings.youtube.app.loadFailed')}</p>${this.whyFailed(error)}`;
        }
        if (!app) return '';
        const secretHint = app.clientSecret.source === 'env'
            ? t('settings.tiktok.app.secretFromEnv')
            : (app.clientSecret.preview ? t('settings.tiktok.app.secretSet', { preview: app.clientSecret.preview }) : '');
        const reg = app.register;
        const row = (label, value) => html`
            <li>
                <span class="form-label">${label}</span>
                <code dir="ltr">${UI.ltr(value)}</code>
                ${UI.button({
                    variant: 'ghost', size: 'sm', icon: 'copy',
                    ariaLabel: t('setup.copyUrl'), title: t('setup.copyUrl'),
                    action: 'app:copyValue', data: { copy: value },
                })}
            </li>
        `;
        return html`
            <details class="settings-block" ${configured ? '' : html.raw('open')}>
                <summary class="form-label tiktok-app-summary">
                    <i data-lucide="chevron-down" aria-hidden="true"></i>
                    ${t('settings.youtube.app.title')}
                </summary>
                <p class="form-hint mbe-3">${t('settings.youtube.app.hint')}</p>
                ${reg ? html`
                    <p class="form-label">${t('settings.youtube.app.register')}</p>
                    <ul class="tiktok-register mbe-4">
                        ${row(t('settings.youtube.app.redirectUri'), reg.redirectUri)}
                        ${row(t('settings.tiktok.app.websiteUrl'), reg.homepageUrl)}
                        ${row(t('settings.tiktok.app.privacyUrl'), reg.privacyUrl)}
                        ${row(t('settings.tiktok.app.termsUrl'), reg.termsUrl)}
                        ${row(t('settings.tiktok.app.scopes'), (app.scopes || []).join(' '))}
                    </ul>
                ` : ''}
                <form id="youtube-app-form" data-submit="settings:saveYouTubeApp" data-redirect="${reg ? reg.redirectUri : ''}">
                    <div class="form-group">
                        <label class="form-label" for="youtube-json">${t('settings.youtube.app.json')}</label>
                        <input class="field" id="youtube-json" type="file" accept=".json,application/json" data-change="settings:readYouTubeJson">
                        <p class="form-hint" id="youtube-json-note" aria-live="polite">${t('settings.youtube.app.jsonHint')}</p>
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="youtube-client-id">${t('settings.youtube.app.clientId')}</label>
                        <input class="field field-mono" id="youtube-client-id" name="clientId" type="text" dir="ltr"
                               autocomplete="off" spellcheck="false" placeholder="123456789-abc.apps.googleusercontent.com"
                               value="${app.clientId.value || ''}">
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="youtube-client-secret">${t('settings.youtube.app.clientSecret')}</label>
                        <input class="field field-mono" id="youtube-client-secret" name="clientSecret" type="password" dir="ltr"
                               autocomplete="new-password" spellcheck="false" placeholder="GOCSPX-…">
                        ${secretHint ? html`<p class="form-hint">${secretHint}</p>` : ''}
                    </div>
                    <div class="form-group">
                        <label class="check-row" for="youtube-public">
                            <input type="checkbox" id="youtube-public" name="publicUploads" ${app.publicUploads ? html.raw('checked') : ''}>
                            <span class="check-label">${t('settings.youtube.app.publicUploads')}</span>
                        </label>
                        <p class="form-hint">${t('settings.youtube.app.publicUploadsHint')}</p>
                    </div>
                    <div class="form-actions">
                        ${UI.button({
                            variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                            label: t('settings.youtube.app.save'), id: 'youtube-app-submit',
                        })}
                    </div>
                </form>
            </details>
        `;
    },

    /**
     * The JSON Google Cloud downloads for an OAuth client, read here in the browser: its client ID
     * and secret fill the two fields, and nothing is sent until Save. Says when the file's
     * redirect URIs do not include ours, which is the one mistake that fails every connect.
     */
    async readYouTubeJson(input) {
        const note = document.getElementById('youtube-json-note');
        const file = input && input.files && input.files[0];
        if (!file || !note) return;
        try {
            const parsed = JSON.parse(await file.text());
            const web = parsed.web || parsed.installed;
            if (!web || !web.client_id || !web.client_secret) throw new Error('shape');
            document.getElementById('youtube-client-id').value = web.client_id;
            document.getElementById('youtube-client-secret').value = web.client_secret;
            const form = document.getElementById('youtube-app-form');
            const expected = form ? form.dataset.redirect : '';
            const uris = Array.isArray(web.redirect_uris) ? web.redirect_uris : [];
            if (!parsed.web) note.textContent = t('settings.youtube.app.jsonNotWeb');
            else if (expected && !uris.includes(expected)) note.textContent = t('settings.youtube.app.jsonNoRedirect', { uri: expected });
            else note.textContent = t('settings.youtube.app.jsonRead');
        } catch {
            note.textContent = t('settings.youtube.app.jsonBad');
        } finally {
            // The file's contents are in the two fields now; the picker keeps nothing.
            input.value = '';
        }
    },

    async connectYouTube(btn) {
        if (!btn || btn.disabled) return;
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        try {
            const { url } = await API.startYouTubeConnect();
            window.location.href = url;
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    disconnectYouTube(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.youtube.disconnectTitle'),
            body: t('settings.youtube.disconnectBody'),
            hint: t('settings.youtube.disconnectHint'),
            confirmLabel: t('settings.youtube.disconnect'),
            confirmIcon: 'unlink',
            onConfirm: () => SettingsPage.disconnectYouTubeConfirmed(),
        });
    },

    async disconnectYouTubeConfirmed() {
        await API.disconnectYouTube();
        UI.toast(t('settings.youtube.disconnected'), 'success');
        await this.refreshCard('youtube');
    },

    async saveYouTubeApp(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const payload = {
            clientId: (data.get('clientId') || '').toString().trim(),
            publicUploads: data.get('publicUploads') === 'on',
        };
        // Blank means "leave it": the saved secret is never sent back to the page.
        const secret = (data.get('clientSecret') || '').toString().trim();
        if (secret) payload.clientSecret = secret;
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveYouTubeAppSettings(payload);
            UI.toast(t('settings.youtube.app.saved'), 'success');
            await this.refreshCard('youtube-app');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    /** Reasons the OAuth callback can send back, each with its own sentence. */
    TIKTOK_RETURN_REASONS: ['denied', 'state_mismatch', 'state_expired', 'account_in_use', 'exchange_failed', 'no_base_url'],

    /**
     * Coming back from TikTok's consent screen: the callback redirects to
     * `#/settings?tiktok=connected|error&reason=…`. Say what happened once,
     * then drop the parameters so a reload does not say it again.
     */
    announceTikTokReturn() {
        const outcome = App.hashParam('tiktok');
        if (!outcome) return;
        if (outcome === 'connected') {
            UI.toast(t('settings.tiktok.connectedToast'), 'success');
        } else {
            const reason = App.hashParam('reason');
            const known = this.TIKTOK_RETURN_REASONS.includes(reason);
            UI.toast(known ? t(`settings.tiktok.return.${reason}`) : t('settings.tiktok.return.generic'), 'error');
        }
        try {
            history.replaceState(null, '', `${location.pathname}#/settings`);
        } catch {
            // Only the repeat-on-reload is lost.
        }
    },

    tiktokSection({ tiktok, tiktokError }) {
        const isAdmin = App.isAdmin();
        const canAdminister = App.canAdminister();
        const c = tiktok && tiktok.connection;
        const connected = !!(c && c.connected);
        const needsReconnect = !!(c && c.status === 'invalid');
        const refreshExpires = c && c.refreshExpiresAt ? new Date(c.refreshExpiresAt) : null;
        const daysToReconnect = refreshExpires ? Math.ceil((refreshExpires - Date.now()) / 86400000) : null;
        const avatar = c ? safeUrl(c.avatarUrl) : '';
        // Direct Post is switched on for the app but this connection predates
        // it, so it lacks `video.publish` — posts stay inbox drafts until reconnect.
        const needsDirectScope = !!(c && c.directPostEnabled && !c.canDirectPost);

        let body;
        let danger = '';
        if (tiktokError) {
            body = html`
                <div class="inline-error" role="alert">
                    <i data-lucide="alert-circle" aria-hidden="true"></i>
                    <div><strong dir="auto">${t('settings.tiktok.loadFailed')}</strong>${this.whyFailed(tiktokError)}</div>
                </div>
                ${UI.button({
                    variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render',
                })}
            `;
        } else if (!tiktok.appConfigured) {
            body = isAdmin ? this.openAppNote(t('settings.tiktok.notConfiguredAdmin'), 'tiktok-app')
                : html`<p class="form-hint">${t('settings.tiktok.notConfiguredMember')}</p>`;
        } else if (connected || needsReconnect) {
            body = html`
                <div class="row row--start gap-3 mbe-4">
                    ${UI.remoteAvatar({ src: avatar, name: c.displayName, icon: 'music-2' })}
                    <div class="stack gap-1">
                        <strong dir="auto">${c.displayName || t('settings.tiktok.unnamed')}</strong>
                        <span class="health-pill ${needsReconnect ? html.raw('health-stale') : html.raw('health-fresh')}">
                            <i data-lucide="${needsReconnect ? 'alert-triangle' : 'check-circle'}" aria-hidden="true"></i>
                            ${needsReconnect ? t('settings.tiktok.statusInvalid') : t('settings.tiktok.statusActive')}
                        </span>
                    </div>
                </div>
                ${needsReconnect && c.lastError ? html`
                    <div class="form-hint text-warning mbe-3"><span>${t('settings.tiktok.lastError')}</span> ${UI.failure(c.lastError)}</div>
                ` : ''}
                <p class="token-info mbe-2">${t('settings.tiktok.modeLine', { mode: this.tiktokModeLabel(c) })}</p>
                ${needsDirectScope ? html`
                    <p class="form-hint text-warning mbe-3">
                        <i data-lucide="alert-triangle" aria-hidden="true"></i>
                        ${t('settings.tiktok.reconnectForDirect')}
                    </p>
                ` : ''}
                ${connected && c.directPostEnabled && !c.audited && c.canDirectPost && !c.canUpload ? html`
                    <p class="form-hint mbe-3">${t('settings.tiktok.reconnectForDrafts')}</p>
                ` : ''}
                ${connected && !c.canUpload && !c.canDirectPost ? html`
                    <p class="form-hint text-warning mbe-3">${t('settings.tiktok.cannotUpload')}</p>
                ` : ''}
                ${refreshExpires ? html`
                    <p class="token-info mbe-2">
                        ${t('settings.tiktok.reconnectBy', { date: UI.formatDay(refreshExpires) })}
                        ${daysToReconnect !== null && daysToReconnect < 30 ? html`
                            <span class="text-warning">${t('settings.daysLeft', { count: Math.max(daysToReconnect, 0) })}</span>
                        ` : ''}
                    </p>
                ` : ''}
                ${tiktok.inbox ? html`
                    <p class="token-info mbe-4 ${tiktok.inbox.pending >= tiktok.inbox.limit ? html.raw('text-warning') : ''}">
                        ${t('posts.tiktok.inboxUsage', { pending: tiktok.inbox.pending, limit: tiktok.inbox.limit })}
                    </p>
                ` : ''}
                ${c.scopes && c.scopes.length ? html`
                    <div class="mbe-4">
                        <p class="form-label">${t('settings.permissions')}</p>
                        <div class="scope-list">${c.scopes.map((sc) => html`<span class="chip" title="${sc}">${UI.tiktokScopeLabel(sc)}</span>`)}</div>
                    </div>
                ` : ''}
                ${canAdminister ? html`
                    <div class="row row--wrap gap-2">
                        ${UI.button({
                            variant: needsReconnect ? 'primary' : 'secondary', size: 'sm', icon: 'refresh-cw',
                            label: t('settings.tiktok.reconnect'), action: 'settings:connectTikTok', id: 'settings-tiktok-connect',
                        })}
                    </div>
                ` : html`<p class="form-hint">${t('settings.tiktok.ownerOnly')}</p>`}
            `;
            // Disconnect is the last thing in the card, apart from Reconnect (SE-13).
            danger = canAdminister ? this.dangerZone(UI.button({
                variant: 'danger', size: 'sm', icon: 'unlink',
                label: t('settings.tiktok.disconnect'), action: 'settings:disconnectTikTok', id: 'settings-tiktok-disconnect',
            })) : '';
        } else {
            body = html`
                ${canAdminister ? UI.button({
                    variant: 'primary', size: 'sm', icon: 'link',
                    label: t('settings.tiktok.connect'), action: 'settings:connectTikTok', id: 'settings-tiktok-connect',
                }) : html`<p class="form-hint">${t('settings.tiktok.ownerOnly')}</p>`}
            `;
        }

        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.tiktok.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${this.tiktokIntro(c)} ${UI.helpLink('tiktok', t('help.link.tiktok'), { className: 'settings-tiktok-help' })}</p>
                    ${body}
                    ${danger}
                </div>
            </section>
        `;
    },

    /**
     * The mode posts go out in right now. Only the server decides it
     * (`postMode` is 'direct' iff the connection has `video.publish` AND the
     * admin has switched Direct Post on); this only names it.
     */
    tiktokModeLabel(c) {
        if (!c || c.postMode !== 'direct') return t('settings.tiktok.mode.inbox');
        if (c.audited) return t('settings.tiktok.mode.direct');
        return c.canUpload && c.canDirectPost ? t('settings.tiktok.mode.choose') : t('settings.tiktok.mode.directUnaudited');
    },

    /**
     * The section's opening sentence, true for the mode in force. Not connected
     * yet with Direct Post switched on: connecting will ask for `video.publish`,
     * so the direct sentence is the one that will be true.
     */
    tiktokIntro(c) {
        const direct = !!(c && (c.postMode === 'direct' || (c.directPostEnabled && !c.connected)));
        return direct ? t('settings.tiktok.introDirect') : t('settings.tiktok.introInbox');
    },

    /**
     * The TikTok app's own credentials — one set for the whole deployment, so
     * platform admins only. Open by default until the app is configured, since
     * until then it is the only thing in the section that does anything.
     */
    tiktokAppBlock(app, error, configured, accountConnected) {
        if (error) {
            return html`<p class="form-hint text-warning" dir="auto">${t('settings.tiktok.app.loadFailed')}</p>${this.whyFailed(error)}`;
        }
        if (!app) return '';
        const reg = app.register;
        const secretNote = app.clientSecret.source === 'env'
            ? t('settings.tiktok.app.secretFromEnv')
            : (app.clientSecret.preview ? t('settings.tiktok.app.secretSet', { preview: app.clientSecret.preview }) : '');
        const row = (label, value) => html`
            <li>
                <span class="form-label">${label}</span>
                <code dir="ltr">${UI.ltr(value)}</code>
                ${UI.button({
                    variant: 'ghost', size: 'sm', icon: 'copy',
                    ariaLabel: t('setup.copyUrl'), title: t('setup.copyUrl'),
                    action: 'app:copyValue', data: { copy: value },
                })}
            </li>
        `;

        return html`
            <details class="settings-block" ${configured ? '' : html.raw('open')}>
                <summary class="form-label tiktok-app-summary">
                    <i data-lucide="chevron-down" aria-hidden="true"></i>
                    ${t('settings.tiktok.app.title')}
                </summary>
                <p class="form-hint mbe-3">${t('settings.tiktok.app.hint')}</p>

                ${reg ? html`
                    <p class="form-label">${t('settings.tiktok.app.register')}</p>
                    <ul class="tiktok-register mbe-4">
                        ${row(t('settings.tiktok.app.websiteUrl'), reg.websiteUrl)}
                        ${row(t('settings.tiktok.app.termsUrl'), reg.termsUrl)}
                        ${row(t('settings.tiktok.app.privacyUrl'), reg.privacyUrl)}
                        ${row(t('settings.tiktok.app.redirectUri'), reg.redirectUri)}
                        ${row(t('settings.tiktok.app.webhookUrl'), reg.webhookUrl)}
                        ${row(t('settings.tiktok.app.scopes'), (app.scopes || []).join(','))}
                    </ul>
                ` : ''}

                <form id="tiktok-app-form" data-submit="settings:saveTikTokApp">
                    <div class="form-group">
                        <label class="form-label" for="tiktok-client-key">${t('settings.tiktok.app.clientKey')}</label>
                        <input class="field field-mono" id="tiktok-client-key" name="clientKey" type="text" dir="ltr"
                               autocomplete="off" spellcheck="false" autocapitalize="off"
                               value="${app.clientKey.value || ''}">
                    </div>
                    <div class="form-group">
                        <!-- Never prefilled: the secret is never sent back. Blank
                             means "keep what is saved". -->
                        <label class="form-label" for="tiktok-client-secret">${t('settings.tiktok.app.clientSecret')}</label>
                        <input class="field field-mono" id="tiktok-client-secret" name="clientSecret" type="password" dir="ltr"
                               autocomplete="new-password" spellcheck="false" autocapitalize="off">
                        ${secretNote ? html`<p class="form-hint">${UI.ltr(secretNote)}</p>` : ''}
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="tiktok-base-url">${t('settings.tiktok.app.baseUrl')}</label>
                        <input class="field field-mono" id="tiktok-base-url" name="publicBaseUrl" type="url" dir="ltr"
                               autocomplete="off" spellcheck="false"
                               placeholder="${app.publicBaseUrl.effective || 'https://'}"
                               value="${app.publicBaseUrl.saved || ''}">
                        <p class="form-hint">${t('settings.tiktok.app.baseUrlHint')}</p>
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="tiktok-verify-name">
                            ${t('settings.tiktok.app.verifyName')} <span class="label-optional">${t('common.optional')}</span>
                        </label>
                        <input class="field field-mono" id="tiktok-verify-name" name="verificationFilename" type="text" dir="ltr"
                               autocomplete="off" spellcheck="false" placeholder="tiktokXXXXXXXX.txt"
                               value="${app.verification.filename || ''}">
                        <label class="form-label mbs-3" for="tiktok-verify-content">${t('settings.tiktok.app.verifyContent')}</label>
                        <input class="field field-mono" id="tiktok-verify-content" name="verificationContent" type="text" dir="ltr"
                               autocomplete="off" spellcheck="false" placeholder="tiktok-developers-site-verification=…">
                        <p class="form-hint">${t('settings.tiktok.app.verifyHint')}</p>
                        ${app.verification.url ? html`<p class="form-hint">${UI.ltr(app.verification.url)}</p>` : ''}
                    </div>
                    <!-- Two facts only the admin can know, because they live in
                         TikTok's portal: whether Direct Post is on for the app,
                         and whether TikTok's audit has passed. -->
                    <fieldset class="form-group fieldset-plain">
                        <legend class="form-label">${t('settings.tiktok.app.directPostTitle')}</legend>
                        <div class="stack gap-3">
                            <div class="check-row">
                                <input type="checkbox" id="tiktok-direct-enabled" name="directPostEnabled"
                                       data-change="settings:previewDirectPost"
                                       data-saved="${app.directPostEnabled === true ? 'on' : 'off'}"
                                       data-connected="${accountConnected ? 'yes' : 'no'}"
                                       aria-describedby="tiktok-direct-consequence"
                                       ${app.directPostEnabled === true ? html.raw('checked') : ''}>
                                <span class="check-text">
                                    <label class="check-label" for="tiktok-direct-enabled">${t('settings.tiktok.app.directPostEnabled')}</label>
                                </span>
                            </div>
                            <div class="check-row">
                                <input type="checkbox" id="tiktok-audited" name="audited"
                                       ${app.audited === true ? html.raw('checked') : ''}>
                                <span class="check-text">
                                    <label class="check-label" for="tiktok-audited">${t('settings.tiktok.app.audited')}</label>
                                </span>
                            </div>
                        </div>
                        <!-- What saving THIS change will do, before it is saved.
                             Empty until the switch moves away from what is saved. -->
                        <p class="form-hint text-warning" id="tiktok-direct-consequence" aria-live="polite"></p>
                        <p class="form-hint">${t('settings.tiktok.app.directPostHint')}</p>
                    </fieldset>
                    <!-- A third fact only the admin can know, because it lives in
                         TikTok's portal: whether user.info.profile is approved. Off
                         keeps the authorise request exactly as it was. -->
                    <fieldset class="form-group fieldset-plain">
                        <legend class="form-label">${t('settings.tiktok.app.profileTitle')}</legend>
                        <div class="check-row">
                            <input type="checkbox" id="tiktok-profile-scope" name="profileScopeEnabled"
                                   aria-describedby="tiktok-profile-hint"
                                   ${app.profileScopeEnabled === true ? html.raw('checked') : ''}>
                            <span class="check-text">
                                <label class="check-label" for="tiktok-profile-scope">${t('settings.tiktok.app.profileScopeEnabled')}</label>
                            </span>
                        </div>
                        <p class="form-hint" id="tiktok-profile-hint">${t('settings.tiktok.app.profileHint')}</p>
                    </fieldset>
                    <div class="form-actions">
                        ${UI.button({
                            variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                            label: t('settings.tiktok.app.save'), id: 'tiktok-app-submit',
                        })}
                    </div>
                </form>
            </details>
        `;
    },

    /**
     * Where uploads are kept: one Supabase project for the whole deployment,
     * so platform admins only. The pill is Supabase's live answer, not the
     * saved config — a key that stopped working shows as not connected.
     */
    mediaStorageSection(ms, error, cleanup) {
        let body = '';
        if (error) {
            body = html`
                <div class="inline-error" role="alert">
                    <i data-lucide="alert-circle" aria-hidden="true"></i>
                    <div><strong dir="auto">${t('settings.media.loadFailed')}</strong>${this.whyFailed(error)}</div>
                </div>
                ${UI.button({
                    variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render',
                })}
            `;
        } else if (ms) {
            body = html`${this.mediaR2Banner(ms)}${this.mediaBackendChoice(ms)}${this.mediaStorageStatus(ms)}${cleanup ? this.mediaCleanupBlock(cleanup) : ''}${this.mediaStorageForm(ms)}${this.mediaR2Block(ms)}`;
        }
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.media.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.media.intro')} ${UI.helpLink('media-storage', t('help.link.mediaStorage'))}</p>
                    ${body}
                </div>
            </section>
        `;
    },

    /**
     * "Delete files once posted": the switch the daily sweep reads, and a button that applies the
     * same rule now. Instagram, Facebook and YouTube keep their own copy of what was posted.
     */
    mediaCleanupBlock(cleanup) {
        const p = cleanup.preview || { files: 0, bytes: 0 };
        return html`
            <div class="settings-block mbe-4">
                <div class="switch-row">
                    <label class="switch" for="media-cleanup-on">
                        <span class="sr-only">${t('settings.media.cleanupOn')}</span>
                        <input type="checkbox" id="media-cleanup-on" data-change="settings:toggleMediaCleanup"
                               aria-describedby="media-cleanup-hint" ${cleanup.on ? html.raw('checked') : ''}>
                        <span class="switch-track"></span>
                    </label>
                    <span class="switch-text">
                        <span class="switch-label">${t('settings.media.cleanupOn')}</span>
                        <span class="form-hint" id="media-cleanup-hint">${t('settings.media.cleanupHint')}</span>
                        <span class="form-hint switch-saved" id="media-cleanup-on-saved" role="status"></span>
                    </span>
                </div>
                <p class="token-info mbs-2">
                    ${p.files > 0
                        ? t('settings.media.cleanupPreview', { files: UI.formatNumber(p.files), size: Admin.bytes(p.bytes) })
                        : t('settings.media.cleanupNothing')}
                </p>
                ${p.files > 0 ? UI.button({
                    variant: 'secondary', size: 'sm', icon: 'trash-2',
                    label: t('settings.media.cleanupNow'), action: 'settings:cleanUpMedia', id: 'media-cleanup-now',
                }) : ''}
            </div>
        `;
    },

    /** "Saved" next to a switch that acts at once (R4-S11): a live region that clears itself. */
    markSwitchSaved(box) {
        const note = box && document.getElementById(`${box.id}-saved`);
        if (!note) return;
        note.textContent = t('settings.savedInline');
        setTimeout(() => { if (note.textContent === t('settings.savedInline')) note.textContent = ''; }, 4000);
    },

    async toggleMediaCleanup(box) {
        if (!box) return;
        const on = box.checked;
        box.disabled = true;
        try {
            await API.setMediaCleanup(on);
            UI.toast(on ? t('settings.media.cleanupSavedOn') : t('settings.media.cleanupSavedOff'), 'success');
            this.markSwitchSaved(box);
        } catch (err) {
            box.checked = !on;
            UI.toast(UI.errorText(err).sentence, 'error');
        } finally {
            box.disabled = false;
        }
    },

    cleanUpMedia(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.media.cleanupTitle'),
            body: t('settings.media.cleanupBody'),
            hint: t('settings.media.cleanupConfirmHint'),
            confirmLabel: t('settings.media.cleanupNow'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.cleanUpMediaConfirmed(),
        });
    },

    /** A failure shows inside the confirm dialog, which stays open (Admin.runConfirm). */
    async cleanUpMediaConfirmed() {
        const out = await API.runMediaCleanup();
        UI.toast(t('settings.media.cleanupDone', { files: UI.formatNumber(out.files), size: Admin.bytes(out.bytes) }), 'success');
        await this.refreshCard('storage');
    },

    // ─── Cloudflare R2: where new uploads go, the keys, the free-tier meters (src/services/r2Usage.ts), the copy ───────────

    /** The free-tier warning (80% and 100%): from the live summary the server just read. Empty while all is well or R2 is not set up. */
    mediaR2Banner(ms) {
        const r2 = ms && ms.r2;
        const summary = r2 && r2.summary;
        if (!summary || (summary.level !== 'warn' && summary.level !== 'full')) return '';
        const hot = (summary.items || []).filter((i) => i.pct >= 80);
        const lines = hot.map((i) => t(`settings.media.r2.meter.${i.kind}`) + ': ' + this.r2Amount(i.kind, i.used) + ' / ' + this.r2Amount(i.kind, i.limit) + ' (' + UI.formatNumber(i.pct) + '%)');
        return html`
            <div class="inline-error" role="${summary.level === 'full' ? 'alert' : 'status'}">
                <i data-lucide="${summary.level === 'full' ? 'alert-circle' : 'alert-triangle'}" aria-hidden="true"></i>
                <div>
                    <strong dir="auto">${t(summary.level === 'full' ? 'settings.media.r2.bannerFull' : 'settings.media.r2.bannerWarn')}</strong>
                    ${lines.map((line) => html`<p class="form-hint" dir="auto">${line}</p>`)}
                    <p class="form-hint" dir="auto">${t('settings.media.r2.bannerReset', { date: UI.formatDate ? UI.formatDate(summary.resetsAt) : String(summary.resetsAt).slice(0, 10) })}</p>
                </div>
            </div>
        `;
    },

    r2Amount(kind, n) {
        return kind === 'storage' ? Admin.bytes(n) : UI.formatNumber(n);
    },

    /** "Where new uploads go": one choice, shown once R2 is set up (until then Supabase or the database is the only place). */
    mediaBackendChoice(ms) {
        const r2 = ms && ms.r2;
        if (!r2 || !r2.configured) return '';
        const supabaseOn = !!(ms.connection);
        const now = ms.backend;
        const radio = (value, labelKey, disabled) => html`
            <label class="check-row" for="media-backend-${value}">
                <input type="radio" name="media-backend" id="media-backend-${value}" value="${value}"
                       ${now === value ? html.raw('checked') : ''} ${disabled ? html.raw('disabled') : ''}>
                <span class="check-label">${t(labelKey)}</span>
            </label>
        `;
        return html`
            <fieldset class="settings-block mbe-4" id="media-backend-group">
                <legend class="form-label">${t('settings.media.backend.title')}</legend>
                ${radio('supabase', 'settings.media.backend.supabase', !supabaseOn)}
                ${radio('r2', 'settings.media.backend.r2', false)}
                <p class="form-hint">${t('settings.media.backend.hint')}</p>
                ${UI.button({ variant: 'primary', size: 'sm', icon: 'check-circle', label: t('settings.media.saveChoice'), action: 'settings:setMediaBackend', id: 'media-backend-save' })}
            </fieldset>
            ${this.mediaDirectChoice(r2.direct || 'apps')}
        `;
    },

    /** Who downloads R2 files straight from Cloudflare (`storage.r2_direct`), which keeps the bytes off Vercel's monthly transfer allowance. */
    mediaDirectChoice(now) {
        const labels = { apps: t('settings.media.direct.apps'), all: t('settings.media.direct.all'), off: t('settings.media.direct.off') };
        const radio = (value) => html`
            <label class="check-row" for="media-direct-${value}">
                <input type="radio" name="media-direct" id="media-direct-${value}" value="${value}"
                       ${now === value ? html.raw('checked') : ''}>
                <span class="check-label">${labels[value]}</span>
            </label>
        `;
        return html`
            <fieldset class="settings-block mbe-4" id="media-direct-group">
                <legend class="form-label">${t('settings.media.direct.title')}</legend>
                ${radio('apps')}
                ${radio('all')}
                ${radio('off')}
                <p class="form-hint">${t('settings.media.direct.hint')}</p>
                ${UI.button({ variant: 'primary', size: 'sm', icon: 'check-circle', label: t('settings.media.saveChoice'), action: 'settings:setMediaDirect', id: 'media-direct-save' })}
            </fieldset>
        `;
    },

    mediaR2Block(ms) {
        const r2 = ms && ms.r2;
        if (!r2) return '';
        const c = r2.connection;
        const connected = !!(c && c.ok);
        const pill = !r2.configured
            ? { cls: 'health-stale', icon: 'cloud', text: t('settings.media.r2.statusOff') }
            : connected
                ? { cls: 'health-fresh', icon: 'check-circle', text: t('settings.media.r2.statusConnected') }
                : { cls: 'health-stale', icon: 'alert-triangle', text: t('settings.media.statusFailed') };
        const u = ms.usage;
        return html`
            <div class="settings-block mbs-4">
                <h3 class="section-subtitle">${t('settings.media.r2.title')}</h3>
                <p class="form-hint mbe-3">${t('settings.media.r2.intro')}</p>
                <div class="token-status">
                    <span class="health-pill ${html.raw(pill.cls)}"><i data-lucide="${pill.icon}" aria-hidden="true"></i> ${pill.text}</span>
                    ${r2.configured ? html`<span class="text-meta">${UI.ltr(r2.bucket)}</span>` : ''}
                </div>
                ${c && !c.ok ? html`<p class="form-hint text-warning mbe-3" dir="auto">${c.error}</p>` : ''}
                ${u && r2.configured ? html`<dl class="ops-facts mbe-4">${Admin.field(t('settings.media.r2.files'), UI.num(u.r2.files))}${Admin.field(t('settings.media.r2.size'), UI.ltr(Admin.bytes(u.r2.bytes)))}</dl>` : ''}
                ${r2.configured ? this.mediaR2Usage(r2) : ''}
                ${r2.configured ? this.mediaR2Cors(r2) : ''}
                ${this.mediaR2Form(r2)}
                ${r2.configured ? this.mediaR2Limits(r2) : ''}
                ${r2.configured ? this.mediaR2Copy(ms, r2) : ''}
            </div>
        `;
    },

    /** This month's R2 use against each limit, and when it starts again. Cloudflare's own dashboard is the final word. */
    mediaR2Usage(r2) {
        const summary = r2.summary;
        if (!summary) {
            return html`<div class="form-hint text-warning mbe-4"><span>${t('settings.media.r2.usageFailed')}</span> ${UI.failure(r2.summaryError || '')}</div>`;
        }
        return html`
            <h4 class="form-label">${t('settings.media.r2.usageTitle', { month: summary.month })}</h4>
            ${(summary.items || []).map((i) => html`
                <div class="mbe-2">
                    <label class="form-hint" for="r2-meter-${i.kind}" dir="auto">${t(`settings.media.r2.meter.${i.kind}`)}: ${this.r2Amount(i.kind, i.used)} / ${this.r2Amount(i.kind, i.limit)} (${UI.formatNumber(i.pct)}%)</label>
                    <progress id="r2-meter-${i.kind}" value="${Math.min(i.used, i.limit)}" max="${i.limit}"></progress>
                </div>
            `)}
            <p class="form-hint mbe-4" dir="auto">${t('settings.media.r2.usageNote', { date: UI.formatDate ? UI.formatDate(summary.resetsAt) : String(summary.resetsAt).slice(0, 10) })}</p>
        `;
    },

    /** When the token could not set the bucket's CORS rules itself: the policy to paste in Cloudflare (browser uploads of ad media only). */
    mediaR2Cors(r2) {
        const cors = r2.cors || {};
        if (cors.status !== 'refused' || !cors.policy) return '';
        return html`
            <div class="settings-block mbe-4">
                <p class="form-hint text-warning" dir="auto">${t('settings.media.r2.corsNotice')}</p>
                <textarea class="field field-mono" id="r2-cors-policy" rows="12" readonly dir="ltr" spellcheck="false">${cors.policy}</textarea>
                ${UI.button({ variant: 'secondary', size: 'sm', icon: 'copy', label: t('settings.media.r2.corsCopy'), action: 'settings:copyR2Cors', id: 'r2-cors-copy' })}
            </div>
        `;
    },

    mediaR2Form(r2) {
        const note = (field, saved) => (saved && saved.set ? t('settings.media.r2.savedHint', { preview: saved.preview || '' }) : '');
        return html`
            <form id="r2-storage-form" data-submit="settings:saveR2Storage">
                <div class="form-group">
                    <label class="form-label" for="r2-account">${t('settings.media.r2.account')}</label>
                    <input class="field field-mono" id="r2-account" name="accountId" type="text" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="off" required
                           placeholder="0123456789abcdef0123456789abcdef" value="${r2.accountId || ''}">
                </div>
                <div class="form-group">
                    <label class="form-label" for="r2-bucket">${t('settings.media.r2.bucket')}</label>
                    <input class="field field-mono" id="r2-bucket" name="bucket" type="text" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="off" required
                           placeholder="media" value="${r2.bucket || 'media'}">
                    <p class="form-hint">${t('settings.media.r2.bucketHint')}</p>
                </div>
                <div class="form-group">
                    <label class="form-label" for="r2-key-id">${t('settings.media.r2.accessKeyId')}</label>
                    <input class="field field-mono" id="r2-key-id" name="accessKeyId" type="text" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="off"
                           value="${(r2.accessKeyId && r2.accessKeyId.set) ? '' : ''}">
                    ${note('accessKeyId', r2.accessKeyId) ? html`<p class="form-hint" dir="auto">${note('accessKeyId', r2.accessKeyId)}</p>` : ''}
                </div>
                <div class="form-group">
                    <!-- Never prefilled: the secret is never sent back. Blank means "keep what is saved". -->
                    <label class="form-label" for="r2-secret">${t('settings.media.r2.secret')}</label>
                    <input class="field field-mono" id="r2-secret" name="secretAccessKey" type="password" dir="ltr" autocomplete="new-password" spellcheck="false" autocapitalize="off">
                    ${note('secretAccessKey', r2.secretAccessKey) ? html`<p class="form-hint" dir="auto">${note('secretAccessKey', r2.secretAccessKey)}</p>` : ''}
                    <p class="form-hint">${t('settings.media.r2.help')}</p>
                </div>
                <div class="form-actions">
                    ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.media.r2.save'), id: 'r2-storage-submit' })}
                    ${r2.configured ? UI.button({ variant: 'secondary', size: 'sm', icon: 'trash-2', label: t('settings.media.remove'), action: 'settings:removeR2Storage', id: 'r2-storage-remove' }) : ''}
                </div>
            </form>
        `;
    },

    /** The owner's own limits: lower than Cloudflare's free tier, never above it. */
    mediaR2Limits(r2) {
        const summary = r2.summary;
        if (!summary) return '';
        const l = summary.limits;
        const c = summary.ceilings;
        const gb = (n) => (Math.round(n / 1e7) / 100);
        return html`
            <form id="r2-limits-form" class="mbs-4" data-submit="settings:saveR2Limits">
                <h4 class="form-label">${t('settings.media.r2.limitsTitle')}</h4>
                <p class="form-hint mbe-3" dir="auto">${t('settings.media.r2.limitsHint', { storage: Admin.bytes(c.storage_bytes), a: UI.formatNumber(c.class_a), b: UI.formatNumber(c.class_b) })}</p>
                <div class="form-group">
                    <label class="form-label" for="r2-limit-storage">${t('settings.media.r2.limitStorage')}</label>
                    <input class="field" id="r2-limit-storage" name="storage_gb" type="number" inputmode="decimal" dir="ltr" min="0.01" max="${gb(c.storage_bytes)}" step="0.01" value="${gb(l.storage_bytes)}" required>
                </div>
                <div class="form-group">
                    <label class="form-label" for="r2-limit-a">${t('settings.media.r2.limitA')}</label>
                    <input class="field" id="r2-limit-a" name="class_a" type="number" inputmode="numeric" dir="ltr" min="1" max="${c.class_a}" step="1" value="${l.class_a}" required>
                </div>
                <div class="form-group">
                    <label class="form-label" for="r2-limit-b">${t('settings.media.r2.limitB')}</label>
                    <input class="field" id="r2-limit-b" name="class_b" type="number" inputmode="numeric" dir="ltr" min="1" max="${c.class_b}" step="1" value="${l.class_b}" required>
                </div>
                <div class="form-actions">
                    ${UI.button({ variant: 'secondary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.media.r2.limitsSave'), id: 'r2-limits-submit' })}
                </div>
            </form>
        `;
    },

    /** "Copy existing files to R2": the drain copies a few at a time; this shows "N of M" and the last reason it stopped. */
    mediaR2Copy(ms, r2) {
        const copy = r2.copy;
        const canCopy = !!ms.connection;
        return html`
            <div class="settings-block mbs-4">
                <h4 class="form-label">${t('settings.media.r2.copyTitle')}</h4>
                <p class="form-hint mbe-2" dir="auto">${t('settings.media.r2.copyHint')}</p>
                ${copy ? html`<p class="token-info" dir="auto">${t('settings.media.r2.copyProgress', { done: UI.formatNumber(copy.inR2), total: UI.formatNumber(copy.total) })}${copy.active ? ' ' + t('settings.media.r2.copyRunning') : (copy.doneAt ? ' ' + t('settings.media.r2.copyDone') : '')}${copy.skipped > 0 ? ' ' + t('settings.media.r2.copySkipped', { n: UI.formatNumber(copy.skipped) }) : ''}</p>` : ''}
                ${copy && copy.lastError ? html`<div class="form-hint text-warning"><span>${t('settings.media.r2.copyError')}</span> ${UI.failure(copy.lastError)}</div>` : ''}
                ${canCopy ? UI.button({ variant: 'secondary', size: 'sm', icon: 'copy', label: t('settings.media.r2.copyButton'), action: 'settings:copyToR2', id: 'r2-copy-start', disabled: !!(copy && copy.active) }) : html`<p class="form-hint">${t('settings.media.r2.copyNeedsSupabase')}</p>`}
            </div>
        `;
    },

    /** The radio that is ticked in a storage group right now: an arrow key only moves it, the Save button is what sends it (R4-S11). */
    pickedStorage(name) {
        const picked = document.querySelector(`input[name="${name}"]:checked`);
        return picked ? picked.value : '';
    },

    async setMediaDirect(btn) {
        const value = this.pickedStorage('media-direct');
        if (!value) return;
        const restore = UI.actionBusy(btn);
        if (restore === null) return;
        try {
            await API.setMediaDirect(value);
            UI.toast(t('settings.media.direct.saved'), 'success');
            await this.refreshCard('storage');
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    async setMediaBackend(btn) {
        const value = this.pickedStorage('media-backend');
        if (!value) return;
        const restore = UI.actionBusy(btn);
        if (restore === null) return;
        try {
            await API.setMediaBackend(value);
            UI.toast(t(value === 'r2' ? 'settings.media.backend.savedR2' : 'settings.media.backend.savedSupabase'), 'success');
            await this.refreshCard('storage');
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    async saveR2Storage(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const payload = {};
        for (const field of ['accountId', 'bucket', 'accessKeyId', 'secretAccessKey']) {
            const value = (data.get(field) || '').toString().trim();
            // A blank key means "leave it": the saved ones are never sent back to the page.
            if (value) payload[field] = value;
        }
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            const out = await API.saveR2Storage(payload);
            const refused = out && out.r2 && out.r2.cors && out.r2.cors.status === 'refused';
            UI.toast(t(refused ? 'settings.media.r2.savedNoCors' : 'settings.media.r2.saved'), 'success');
            await this.refreshCard('storage');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    async saveR2Limits(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const payload = {
            storage_bytes: Math.round(Number(data.get('storage_gb')) * 1e9),
            class_a: Math.round(Number(data.get('class_a'))),
            class_b: Math.round(Number(data.get('class_b'))),
        };
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveR2Limits(payload);
            UI.toast(t('settings.media.r2.limitsSaved'), 'success');
            await this.refreshCard('storage');
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    copyToR2(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.media.r2.copyConfirmTitle'),
            body: t('settings.media.r2.copyConfirmBody'),
            hint: t('settings.media.r2.copyConfirmHint'),
            confirmLabel: t('settings.media.r2.copyButton'),
            confirmIcon: 'copy',
            onConfirm: () => SettingsPage.copyToR2Confirmed(),
        });
    },

    async copyToR2Confirmed() {
        await API.copyToR2();
        UI.toast(t('settings.media.r2.copyStarted'), 'success');
        await this.refreshCard('storage');
    },

    removeR2Storage(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.media.r2.removeTitle'),
            body: t('settings.media.r2.removeBody'),
            hint: t('settings.media.r2.removeHint'),
            confirmLabel: t('settings.media.remove'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.removeR2StorageConfirmed(),
        });
    },

    async removeR2StorageConfirmed() {
        await API.removeR2Storage();
        UI.toast(t('settings.media.r2.removed'), 'success');
        await this.refreshCard('storage');
    },

    async copyR2Cors() {
        const box = document.getElementById('r2-cors-policy');
        if (!box) return;
        try {
            await navigator.clipboard.writeText(box.value);
            UI.toast(t('settings.media.r2.corsCopied'), 'success');
        } catch (err) {
            box.focus();
            box.select();
        }
    },

    mediaStorageStatus(ms) {
        const c = ms.connection;
        const connected = !!(c && c.ok);
        const pill = !c
            ? { cls: 'health-stale', icon: 'database', text: ms.backend === 'r2' ? t('settings.media.supabaseNotSetUp') : t('settings.media.statusPostgres') }
            : connected
                ? { cls: 'health-fresh', icon: 'check-circle', text: t('settings.media.statusConnected') }
                : { cls: 'health-stale', icon: 'alert-triangle', text: t('settings.media.statusFailed') };
        const u = ms.usage;
        return html`
            <div class="token-status">
                <span class="health-pill ${html.raw(pill.cls)}">
                    <i data-lucide="${pill.icon}" aria-hidden="true"></i>
                    ${pill.text}
                </span>
                ${ms.url && ms.url.value ? html`<span class="text-meta">${UI.ltr(ms.url.value)}</span>` : ''}
            </div>
            ${c && !c.ok ? html`<p class="form-hint text-warning mbe-3" dir="auto">${c.error}</p>` : ''}
            <dl class="ops-facts mbe-4">
                ${Admin.field(t('settings.media.bucket'), connected && !c.bucketExists
                    ? t('settings.media.bucketMissing')
                    : UI.ltr(ms.bucket))}
                ${u ? html`
                    ${Admin.field(t('settings.media.used', { total: Admin.bytes(u.tierBytes) }), UI.ltr(Admin.bytes(u.storage.bytes)))}
                    ${Admin.field(t('settings.media.files'), UI.num(u.storage.files))}
                    ${u.database.files > 0 ? Admin.field(t('settings.media.inDatabase'), UI.ltr(Admin.bytes(u.database.bytes))) : ''}
                    ${u.queuedDeletions > 0 ? Admin.field(t('settings.media.queued'), UI.num(u.queuedDeletions)) : ''}
                ` : ''}
            </dl>
            ${u && u.database.files > 0 ? html`<p class="form-hint mbe-4">${t('settings.media.inDatabaseHint')}</p>` : ''}
            ${ms.usageError ? html`<div class="form-hint text-warning mbe-4"><span>${t('settings.media.usageFailed')}</span> ${UI.failure(ms.usageError)}</div>` : ''}
        `;
    },

    mediaStorageForm(ms) {
        const key = ms.key || {};
        const keyNote = key.source === 'database' && key.preview
            ? t('settings.media.keySaved', { preview: key.preview })
            : (key.source === 'env' ? t('settings.media.keyFromEnv') : '');
        const savedUrl = ms.url && ms.url.source === 'database' ? ms.url.value : '';
        const envUrl = ms.url && ms.url.source === 'env' ? ms.url.value : '';
        return html`
            <form id="media-storage-form" data-submit="settings:saveMediaStorage">
                <div class="form-group">
                    <label class="form-label" for="media-storage-url">${t('settings.media.url')}</label>
                    <input class="field field-mono" id="media-storage-url" name="url" type="url" dir="ltr"
                           autocomplete="off" spellcheck="false" autocapitalize="off" required
                           placeholder="${envUrl || 'https://abcd1234.supabase.co'}"
                           value="${savedUrl || ''}">
                    ${envUrl ? html`<p class="form-hint">${t('settings.media.urlFromEnv')}</p>` : ''}
                </div>
                <div class="form-group">
                    <!-- Never prefilled: the key is never sent back. Blank means
                         "keep what is saved". -->
                    <label class="form-label" for="media-storage-key">${t('settings.media.key')}</label>
                    <input class="field field-mono" id="media-storage-key" name="key" type="password" dir="ltr"
                           autocomplete="new-password" spellcheck="false" autocapitalize="off"
                           placeholder="sb_secret_…">
                    ${keyNote ? html`<p class="form-hint" dir="auto">${keyNote}</p>` : ''}
                    ${key.kind === 'legacy_jwt' ? html`<p class="form-hint text-warning">${t('settings.media.keyLegacy')}</p>` : ''}
                    <p class="form-hint">${t('settings.media.help')}</p>
                </div>
                <div class="form-actions">
                    ${UI.button({
                        variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                        label: t('settings.media.save'), id: 'media-storage-submit',
                    })}
                    ${savedUrl || key.source === 'database' ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'trash-2',
                        label: t('settings.media.remove'), action: 'settings:removeMediaStorage', id: 'media-storage-remove',
                    }) : ''}
                </div>
            </form>
        `;
    },

    /**
     * SE9: the Direct Post switch's consequence, live. Switching it on while an
     * account is connected means that account must reconnect to grant
     * `video.publish`; switching it off sends posts back to drafts at once.
     */
    previewDirectPost(box) {
        const out = document.getElementById('tiktok-direct-consequence');
        if (!out || !box) return;
        const wasOn = box.dataset.saved === 'on';
        const connected = box.dataset.connected === 'yes';
        let text = '';
        if (box.checked && !wasOn && connected) text = t('settings.tiktok.app.reconnectAfterSave');
        else if (!box.checked && wasOn) text = t('settings.tiktok.app.draftsAfterSave');
        out.textContent = text;
    },

    // ─── Webhook handshake ──────────────────────────────────────────────────
    /** Every reason the check route can answer with; anything else reads as unexpected. */
    HANDSHAKE_REASONS: ['ok', 'no_token', 'no_base_url', 'rejected', 'mismatch', 'unexpected', 'unreachable'],

    handshakeResult(r) {
        const result = r || {};
        const reason = this.HANDSHAKE_REASONS.includes(result.reason) ? result.reason : 'unexpected';
        const where = result.url ? this.ltrIn('settings.webhookTest.checked', { url: result.url }, 'url') : '';
        if (result.ok) {
            return html`
                <span class="health-pill health-fresh">
                    <i data-lucide="check-circle" aria-hidden="true"></i>
                    ${t('settings.webhookTest.ok')}
                </span>
                ${where ? html`<p class="form-hint">${where}</p>` : ''}
            `;
        }
        const status = Number.isFinite(Number(result.status)) && result.status !== null ? Number(result.status) : '';
        return UI.errorStrip(t(`settings.webhookTest.${reason}`, { status }), where, 'settings-webhook-test-strip');
    },

    /** «اختبر التحقق»: the server performs Meta's GET against the public webhook URL. */
    async testWebhook(btn) {
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        const host = document.getElementById('settings-webhook-test-result');
        if (host) host.innerHTML = '';
        try {
            const result = await API.checkWebhookHandshake();
            if (host) { host.innerHTML = esc(this.handshakeResult(result)); UI.icons(host); }
        } catch (err) {
            if (host) {
                host.innerHTML = esc(UI.errorStrip(t('settings.webhookTest.requestFailed'), err ? UI.failure(err) : '', 'settings-webhook-test-strip'));
                UI.icons(host);
            }
        } finally {
            restore();
        }
    },

    // ─── Public site ────────────────────────────────────────────────────────
    /**
     * The digits wa.me wants, exactly as the server normalises them
     * (src/services/appSettings.ts normaliseWhatsappNumber): Arabic-Indic
     * digits become Latin, spaces/dashes/brackets/dots go, a leading `+` or
     * `00` goes. '' when nothing is left; null when what is left is not a phone
     * number.
     */
    normaliseWhatsapp(value) {
        let digits = String(value || '')
            .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
            .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
            .replace(/[\s\-().]/g, '');
        if (!digits) return '';
        if (digits.startsWith('+')) digits = digits.slice(1);
        else if (digits.startsWith('00')) digits = digits.slice(2);
        return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null;
    },

    /** The line under the number field: the link the site will print, or why there is none. */
    whatsappPreview(value, fallback) {
        const typed = this.normaliseWhatsapp(value);
        if (typed === null) return html`<span class="text-warning">${t('settings.site.whatsappInvalid')}</span>`;
        const digits = typed || this.normaliseWhatsapp(fallback) || '';
        if (!digits) return t('settings.site.whatsappNone');
        const url = `https://wa.me/${digits}`;
        return html`${t('settings.site.whatsappPreview')} <a href="${url}" target="_blank" rel="noopener noreferrer">${UI.ltr(`wa.me/${digits}`)}</a>`;
    },

    previewWhatsapp(input) {
        const out = document.getElementById('site-whatsapp-preview');
        if (!out || !input) return;
        out.innerHTML = esc(this.whatsappPreview(input.value, input.dataset.fallback || ''));
    },

    /** Where a value comes from, when it is not saved here: the note under its field. */
    siteSourceNote(kind, value, source) {
        if (!value || source === 'database') return '';
        const key = source === 'default' ? `settings.site.${kind}FromDefault` : `settings.site.${kind}FromFallback`;
        return html`<p class="form-hint">${this.ltrIn(key, { value }, 'value')}</p>`;
    },

    siteSection(site, error) {
        if (error) {
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.site.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.site.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({
                            variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render',
                        })}
                    </div>
                </section>
            `;
        }
        if (!site) return '';
        const src = site.source || {};
        const saved = (field) => (src[field] === 'database' && site[field]) || '';
        const fallbackNumber = src.whatsappNumber && src.whatsappNumber !== 'database' ? (site.whatsappNumber || '') : '';
        const fallbackEmail = src.contactEmail && src.contactEmail !== 'database' ? (site.contactEmail || '') : '';
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.site.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.site.intro')}</p>
                    <div id="site-settings-error"></div>
                    <form id="site-settings-form" data-submit="settings:saveSiteSettings" novalidate>
                        <div class="form-group">
                            <label class="form-label" for="site-whatsapp">${t('settings.site.whatsapp')}</label>
                            <input class="field field-mono" id="site-whatsapp" name="whatsappNumber" type="tel" dir="ltr"
                                   inputmode="tel" autocomplete="off" spellcheck="false"
                                   placeholder="${fallbackNumber || '9665XXXXXXXX'}"
                                   value="${saved('whatsappNumber')}" data-fallback="${fallbackNumber}"
                                   data-input="settings:previewWhatsapp"
                                   aria-describedby="site-whatsapp-hint site-whatsapp-preview">
                            <p class="form-hint" id="site-whatsapp-hint">${t('settings.site.whatsappHint')}</p>
                            <p class="form-hint" id="site-whatsapp-preview" aria-live="polite">${this.whatsappPreview(saved('whatsappNumber'), fallbackNumber)}</p>
                            ${this.siteSourceNote('whatsapp', fallbackNumber, src.whatsappNumber)}
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="site-email">${t('settings.site.email')}</label>
                            <input class="field field-mono" id="site-email" name="contactEmail" type="email" dir="ltr"
                                   autocomplete="off" spellcheck="false" autocapitalize="off"
                                   placeholder="${fallbackEmail || 'name@example.com'}"
                                   value="${saved('contactEmail')}">
                            ${this.siteSourceNote('email', fallbackEmail, src.contactEmail)}
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="site-eid">
                                ${t('settings.site.eidExpire')} <span class="label-optional">${t('common.optional')}</span>
                            </label>
                            <input class="field" id="site-eid" name="eidCouponsExpire" type="date" dir="ltr"
                                   value="${saved('eidCouponsExpire')}" aria-describedby="site-eid-hint">
                            <p class="form-hint" id="site-eid-hint">${t('settings.site.eidHint')}</p>
                            ${this.siteSourceNote('eid', src.eidCouponsExpire !== 'database' ? site.eidCouponsExpire : '', src.eidCouponsExpire)}
                        </div>
                        <p class="form-hint">${t('settings.site.delayHint')}</p>
                        <div class="form-actions">
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                                label: t('settings.site.save'), id: 'site-settings-submit',
                            })}
                        </div>
                    </form>
                </div>
            </section>
        `;
    },

    /** The field each input maps to, for marking the one a refusal names. */
    SITE_FIELDS: { whatsappNumber: 'site-whatsapp', contactEmail: 'site-email', eidCouponsExpire: 'site-eid' },

    showSiteError(field, message) {
        const host = document.getElementById('site-settings-error');
        const form = document.getElementById('site-settings-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'site-settings-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field && this.SITE_FIELDS[field] ? document.getElementById(this.SITE_FIELDS[field]) : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async saveSiteSettings(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const read = (name) => (data.get(name) || '').toString().trim();
        const whatsapp = this.normaliseWhatsapp(read('whatsappNumber'));
        const email = read('contactEmail');
        const host = document.getElementById('site-settings-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);

        // Checked here first so the answer is in Arabic and on the field; the
        // server checks again and has the last word.
        if (whatsapp === null) { this.showSiteError('whatsappNumber', t('settings.site.invalid.whatsappNumber')); return; }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { this.showSiteError('contactEmail', t('settings.site.invalid.contactEmail')); return; }

        // All three are always sent: an emptied field is a real "clear it",
        // which hands the value back to its fallback.
        const payload = { whatsappNumber: whatsapp, contactEmail: email, eidCouponsExpire: read('eidCouponsExpire') };

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveSiteSettings(payload);
            UI.toast(t('settings.site.saved'), 'success');
            await this.refreshCard('site');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            const field = err && err.body && err.body.field;
            const known = field && this.SITE_FIELDS[field];
            this.showSiteError(field, known ? t(`settings.site.invalid.${field}`) : UI.errorText(err).sentence);
        }
    },

    // ─── Clean-up (owner): the 30-day auto-archive (U2, src/services/autoArchive.ts) ──────────────────────────────

    cleanupSection(setting, error) {
        const title = t('settings.cleanup.title');
        if (error) {
            return html`
                <section class="section">
                    <h2 class="section-title">${title}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.cleanup.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        if (!setting) return '';
        const min = Number(setting.minDays) || 7;
        const max = Number(setting.maxDays) || 365;
        return html`
            <section class="section">
                <h2 class="section-title">${title}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.cleanup.intro')}</p>
                    <div id="cleanup-error"></div>
                    <form id="cleanup-form" data-submit="settings:saveAutoArchive" novalidate>
                        <div class="form-group">
                            <label class="check-row" for="cleanup-enabled">
                                <input type="checkbox" id="cleanup-enabled" name="enabled" ${setting.enabled ? html.raw('checked') : ''}>
                                <span class="check-label">${t('settings.cleanup.enabled')}</span>
                            </label>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="cleanup-days">${t('settings.cleanup.days')}</label>
                            <input class="field" id="cleanup-days" name="days" type="number" inputmode="numeric" dir="ltr"
                                   min="${min}" max="${max}" step="1" value="${Number(setting.days) || 30}" aria-describedby="cleanup-days-hint">
                            <p class="form-hint" id="cleanup-days-hint">${t('settings.cleanup.daysHint', { min: UI.formatNumber(min), max: UI.formatNumber(max), def: UI.formatNumber(Number(setting.defaultDays) || 30) })}</p>
                        </div>
                        <div class="form-actions">
                            ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.cleanup.save'), id: 'cleanup-submit' })}
                        </div>
                    </form>
                </div>
            </section>
        `;
    },

    async saveAutoArchive(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const host = document.getElementById('cleanup-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);
        const days = Number((data.get('days') || '').toString().trim());
        const input = document.getElementById('cleanup-days');
        const min = input && Number(input.min) ? Number(input.min) : 7;
        const max = input && Number(input.max) ? Number(input.max) : 365;
        // Checked here first so the answer is in the page's language and on the field; the server checks again and has the last word.
        if (!Number.isInteger(days) || days < min || days > max) {
            const message = t('settings.cleanup.invalidDays', { min: UI.formatNumber(min), max: UI.formatNumber(max) });
            if (host) {
                const stripId = 'cleanup-error-strip';
                host.innerHTML = esc(UI.errorStrip(message, '', stripId));
                UI.icons(host);
                if (input) UI.markInvalid(input, stripId);
            } else UI.toast(message, 'error');
            return;
        }
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveAutoArchive({ enabled: data.get('enabled') === 'on', days });
            UI.toast(t('settings.cleanup.saved'), 'success');
            await this.refreshCard('cleanup');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    // ─── Monitoring (platform admin): the dead-man ping URL ───────────────────────────────────────────────

    monitoringSection(monitoring, error) {
        if (error || !monitoring) {
            if (!error) return '';
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.monitoring.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.monitoring.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        const ping = monitoring.pingUrl || {};
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.monitoring.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.monitoring.intro')}</p>
                    <div id="monitoring-settings-error"></div>
                    <form id="monitoring-settings-form" data-submit="settings:saveMonitoring" novalidate>
                        <div class="form-group">
                            <!-- Never prefilled: the address is a secret and is never sent back. Blank means "keep what is saved". -->
                            <label class="form-label" for="monitoring-ping">${t('settings.monitoring.pingUrl')}</label>
                            <input class="field field-mono" id="monitoring-ping" name="pingUrl" type="password" dir="ltr" maxlength="300"
                                   autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="https://hc-ping.com/…"
                                   aria-describedby="monitoring-ping-hint">
                            <p class="form-hint" id="monitoring-ping-hint">${ping.set
                                ? (ping.last4 ? this.ltrIn('settings.monitoring.pingUrlSaved', { last4: ping.last4 }, 'last4') : t('settings.monitoring.pingUrlSavedShort'))
                                : t('settings.monitoring.pingUrlNone')}</p>
                        </div>
                        <p class="form-hint">${t('settings.monitoring.hint')}</p>
                        <div class="form-actions">
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                                label: t('settings.monitoring.save'), id: 'monitoring-settings-submit',
                            })}
                            ${ping.set ? UI.button({
                                variant: 'secondary', size: 'sm', icon: 'trash-2',
                                label: t('settings.monitoring.remove'), action: 'settings:removeMonitoringPing', id: 'monitoring-remove-ping',
                            }) : ''}
                        </div>
                    </form>
                </div>
            </section>
        `;
    },

    showMonitoringError(field, message) {
        const host = document.getElementById('monitoring-settings-error');
        const form = document.getElementById('monitoring-settings-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'monitoring-settings-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field === 'pingUrl' ? document.getElementById('monitoring-ping') : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async saveMonitoring(form, event) {
        event.preventDefault();
        const pingUrl = ((new FormData(form)).get('pingUrl') || '').toString().trim();
        const host = document.getElementById('monitoring-settings-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);
        // A blank field is "keep it": the saved address is never sent back to this page, so it cannot be re-sent.
        if (!pingUrl) return;
        // Checked here first so the answer is on the field; the server checks again and has the last word.
        if (!/^https:\/\/[^\s/]+\S*$/i.test(pingUrl)) { this.showMonitoringError('pingUrl', t('settings.monitoring.invalid.pingUrl')); return; }
        await this.sendMonitoring(form, pingUrl, 'settings.monitoring.saved');
    },

    /** Removing the address is one click: it only stops a ping, and saving a new one brings it back. */
    async removeMonitoringPing(btn) {
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        try {
            await this.sendMonitoring(null, '', 'settings.monitoring.removed');
        } finally {
            restore();
        }
    },

    async sendMonitoring(form, pingUrl, toastKey) {
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = form ? UI.formBusy(form, t('common.saving')) : () => {};
        if (form && !restore) return;
        try {
            await API.saveMonitoringSettings({ pingUrl });
            UI.toast(t(toastKey), 'success');
            await this.refreshCard('monitoring');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            const field = err && err.body && err.body.field;
            this.showMonitoringError(field, field === 'pingUrl' ? t('settings.monitoring.invalid.pingUrl') : UI.errorText(err).sentence);
        }
    },

    // ─── The DM assistant's follow-up delay (platform admin) ─────────────────────────────────────────────

    /** The whole number of minutes in the field: from `min` to `max` (0 turns follow-ups off), or `null` for anything else (empty, a decimal, out of range). */
    followupMinutes(text, limits) {
        const raw = String(text === undefined || text === null ? '' : text).trim();
        if (!/^\d{1,4}$/.test(raw)) return null;
        const minutes = Number(raw);
        const { min, max } = limits || { min: 0, max: 1320 };
        return minutes >= min && minutes <= max ? minutes : null;
    },

    /** What the delay on screen needs said: a warning for a value the server would refuse, a note for 0 (off), nothing otherwise. Pure over its arguments. */
    followupHint(minutes, max) {
        if (minutes === null) return { tone: 'warning', text: t('ai.salesFollowupInvalid', { max }) };
        if (minutes === 0) return { tone: 'muted', text: t('ai.salesFollowupOff') };
        return null;
    },

    followupSection(followup, error) {
        const heading = html`<h2 class="section-title">${t('settings.followup.title')}</h2>`;
        if (error || !followup) {
            if (!error) return '';
            return html`
                <section class="section">
                    ${heading}
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.followup.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        const min = Number.isInteger(followup.min) ? followup.min : 0;
        const max = Number.isInteger(followup.max) ? followup.max : 1320;
        return html`
            <section class="section">
                ${heading}
                <div class="settings-card surface">
                    <p class="form-hint mbe-2">${t('settings.followup.scope')}</p>
                    <div id="followup-settings-error"></div>
                    <form id="followup-settings-form" data-submit="settings:saveFollowup" data-input="settings:followupInput" data-min="${min}" data-max="${max}" novalidate>
                        <div class="form-group">
                            <label class="form-label" for="settings-followup-minutes">${t('ai.salesFollowup')}</label>
                            <span class="field-desc" id="settings-followup-desc">${t('ai.salesFollowupDesc')}</span>
                            <input class="field" id="settings-followup-minutes" name="minutes" type="number" inputmode="numeric" dir="ltr" lang="en"
                                   min="${min}" max="${max}" step="1" autocomplete="off" value="${followup.minutes}"
                                   aria-describedby="settings-followup-desc settings-followup-hint">
                            <p class="form-hint hidden" id="settings-followup-hint" role="status" aria-live="polite"></p>
                        </div>
                        <div class="form-actions">
                            ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('common.saveChanges'), id: 'followup-settings-submit' })}
                        </div>
                    </form>
                </div>
            </section>
        `;
    },

    /** The hint under the field while it is typed in. Written as text. */
    followupInput(form) {
        const input = document.getElementById('settings-followup-minutes');
        const hintEl = document.getElementById('settings-followup-hint');
        if (!input || !hintEl) return;
        const limits = this.followupLimits(form);
        const hint = this.followupHint(this.followupMinutes(input.value, limits), limits.max);
        hintEl.textContent = hint ? hint.text : '';
        hintEl.classList.toggle('hidden', !hint);
        hintEl.classList.toggle('text-warning', !!hint && hint.tone === 'warning');
    },

    followupLimits(form) {
        const ds = (form && form.dataset) || {};
        const min = Number.parseInt(ds.min, 10);
        const max = Number.parseInt(ds.max, 10);
        return { min: Number.isInteger(min) ? min : 0, max: Number.isInteger(max) ? max : 1320 };
    },

    async saveFollowup(form, event) {
        event.preventDefault();
        const input = document.getElementById('settings-followup-minutes');
        const limits = this.followupLimits(form);
        const minutes = this.followupMinutes(input ? input.value : '', limits);
        const host = document.getElementById('followup-settings-error');
        if (host) host.innerHTML = '';
        // Checked here first so the answer is on the field; the server checks again and has the last word.
        if (minutes === null) {
            UI.toast(this.followupHint(null, limits.max).text, 'error');
            return;
        }
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        const focus = UI.captureFocus(document.getElementById('page-container'));
        try {
            await API.saveSalesFollowup({ minutes });
            UI.toast(t('settings.followup.saved'), 'success');
            await this.refreshCard('dm-followup');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    // ─── Handoff alerts and echo takeover (platform admin) ───────────────────────────────────────────────

    /** The field each input maps to, for marking the one a refusal names. */
    NOTIFY_FIELDS: {
        botToken: 'notify-token', chatId: 'notify-chat', enabled: 'notify-enabled', hotLeads: 'notify-hot', takeover: 'notify-echo', ownerAppIds: 'notify-app-ids',
        emailApiKey: 'notify-email-key', emailTo: 'notify-email-to', emailFrom: 'notify-email-from', emailEnabled: 'notify-email-enabled', emailHotLeads: 'notify-email-hot',
    },

    /**
     * What the email part of the card showed when it was drawn: a save sends only what the owner CHANGED from this, so pasting a key is all it
     * takes (an untouched switch is not sent, and the server switches email on with a new key), and an address still following the site contact
     * email keeps following it. A card never drawn (a test, or a page not yet rendered) has nothing on and nothing typed.
     */
    _emailLoaded: { enabled: false, hotLeads: false, to: '', from: '' },
    /** The test email the server sent right after a save carried a new key: it survives the re-draw that follows the save, and is shown once. */
    _pendingEmailTest: null,

    /**
     * The four steps that make the bot, in the order the owner does them. @BotFather is a name typed in Latin letters, so it goes through
     * `ltrIn`: in an Arabic sentence a bare «@BotFather» would have its @ jump to the other end.
     */
    notifyHelp() {
        return html`
            <details class="settings-block mbe-4">
                <summary class="form-label">${t('settings.notify.help.title')}</summary>
                <ol class="stack gap-2 mbs-4">
                    <li>${this.ltrIn('settings.notify.help.step1', { bot: '@BotFather' }, 'bot')}</li>
                    <li>${t('settings.notify.help.step2')}</li>
                    <li>${t('settings.notify.help.step3')}</li>
                    <li>${this.ltrIn('settings.notify.help.step4', { bot: '@userinfobot' }, 'bot')}</li>
                </ol>
            </details>
        `;
    },

    /** The three steps that set email up. `resend.com` is Latin text, so it goes through `ltrIn`. */
    notifyEmailHelp() {
        return html`
            <details class="settings-block mbe-4">
                <summary class="form-label">${t('settings.notify.email.help.title')}</summary>
                <ol class="stack gap-2 mbs-4">
                    <li>${this.ltrIn('settings.notify.email.help.step1', { site: 'resend.com' }, 'site')}</li>
                    <li>${t('settings.notify.email.help.step2')}</li>
                    <li>${t('settings.notify.email.help.step3')}</li>
                </ol>
            </details>
        `;
    },

    /** Where email stands, in one pill: on and where to, off, or not set up. The address is an isolated left-to-right run. */
    notifyEmailState(em) {
        const key = em.apiKey || {};
        if (em.ready && em.to) {
            return html`
                <span class="health-pill health-fresh" id="notify-email-state">
                    <i data-lucide="check-circle" aria-hidden="true"></i>
                    ${this.ltrIn('settings.notify.email.stateOn', { address: em.to }, 'address')}
                </span>
            `;
        }
        return html`
            <span class="health-pill health-off" id="notify-email-state">
                ${key.set ? t('settings.notify.email.stateOff') : t('settings.notify.email.stateNone')}
            </span>
        `;
    },

    /** The Email block of the card: the switch, the address, the key (never filled in), hot leads, an optional own domain, and its test. */
    notifyEmailBlock(em) {
        const key = em.apiKey || {};
        const pending = this._pendingEmailTest;
        this._pendingEmailTest = null;
        this._emailLoaded = { enabled: Boolean(em.enabled), hotLeads: Boolean(em.hotLeads), to: em.to || '', from: em.from || '' };
        return html`
            <fieldset class="form-group fieldset-plain">
                <legend class="form-label">${t('settings.notify.email.title')}</legend>
                <p class="form-hint mbe-4">${t('settings.notify.email.intro')}</p>
                ${this.notifyEmailHelp()}
                <p class="mbe-4">${this.notifyEmailState(em)}</p>
                <div class="form-group">
                    <div class="check-row">
                        <input type="checkbox" id="notify-email-enabled" name="emailEnabled" ${em.enabled ? html.raw('checked') : ''}>
                        <span class="check-text"><label class="check-label" for="notify-email-enabled">${t('settings.notify.email.enabled')}</label></span>
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label" for="notify-email-to">${t('settings.notify.email.to')}${em.toIsDefault ? html` <span class="label-optional">${t('settings.notify.email.fromContact')}</span>` : ''}</label>
                    <input class="field field-mono" id="notify-email-to" name="emailTo" type="email" dir="ltr" maxlength="254"
                           autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="you@example.com"
                           value="${em.to || ''}" aria-describedby="notify-email-to-hint">
                    <p class="form-hint" id="notify-email-to-hint">${em.toIsDefault ? t('settings.notify.email.toHintDefault') : t('settings.notify.email.toHint')}</p>
                </div>
                <div class="form-group">
                    <!-- Never prefilled: the key is never sent back. Blank means "keep what is saved". -->
                    <label class="form-label" for="notify-email-key">${t('settings.notify.email.key')}</label>
                    <input class="field field-mono" id="notify-email-key" name="emailApiKey" type="password" dir="ltr" maxlength="160"
                           autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="re_…"
                           aria-describedby="notify-email-key-hint">
                    <p class="form-hint" id="notify-email-key-hint">${key.set
                        ? (key.last4 ? this.ltrIn('settings.notify.email.keySaved', { mask: `••••${key.last4}` }, 'mask') : t('settings.notify.email.keySavedShort'))
                        : t('settings.notify.email.keyNone')}</p>
                </div>
                <div class="form-group">
                    <div class="check-row">
                        <input type="checkbox" id="notify-email-hot" name="emailHotLeads" ${em.hotLeads ? html.raw('checked') : ''}>
                        <span class="check-text"><label class="check-label" for="notify-email-hot">${t('settings.notify.email.hotLeads')}</label></span>
                    </div>
                </div>
                <details class="settings-block mbe-4">
                    <summary class="form-label">${t('settings.notify.email.advanced')}</summary>
                    <div class="form-group mbs-4">
                        <label class="form-label" for="notify-email-from">${t('settings.notify.email.from')} <span class="label-optional">${t('common.optional')}</span></label>
                        <input class="field field-mono" id="notify-email-from" name="emailFrom" type="text" dir="ltr" maxlength="200"
                               autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="${em.defaultFrom || ''}"
                               value="${em.from || ''}" aria-describedby="notify-email-from-hint">
                        <p class="form-hint" id="notify-email-from-hint">${t('settings.notify.email.fromHint')}</p>
                    </div>
                </details>
                <div class="form-actions">
                    ${UI.button({
                        variant: 'secondary', size: 'sm', icon: 'mail',
                        label: t('settings.notify.email.test'), action: 'settings:testNotifyEmail', id: 'notify-email-test',
                    })}
                    ${key.set ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'trash-2',
                        label: t('settings.notify.email.removeKey'), action: 'settings:removeNotifyEmailKey', id: 'notify-email-remove-key',
                    }) : ''}
                </div>
                <p class="form-hint">${t('settings.notify.email.testHint')}</p>
                <div id="notify-email-test-result" aria-live="polite">${pending ? this.notifyEmailTestResult(pending) : ''}</div>
            </fieldset>
        `;
    },

    notifySection(notify, error) {
        if (error || !notify) {
            if (!error) return '';
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.notify.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.notify.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        const tg = notify.telegram || {};
        const em = notify.email || {};
        const echo = notify.echo || {};
        const token = tg.botToken || {};
        const documented = (Array.isArray(echo.documentedAppIds) ? echo.documentedAppIds : []).join(', ');
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.notify.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.notify.intro')}</p>
                    ${this.notifyHelp()}
                    <div id="notify-settings-error"></div>
                    <form id="notify-settings-form" data-submit="settings:saveNotify" novalidate>
                        <div class="form-group">
                            <div class="check-row">
                                <input type="checkbox" id="notify-enabled" name="enabled" ${tg.enabled ? html.raw('checked') : ''}>
                                <span class="check-text"><label class="check-label" for="notify-enabled">${t('settings.notify.enabled')}</label></span>
                            </div>
                        </div>
                        <div class="form-group">
                            <!-- Never prefilled: the token is never sent back. Blank means "keep what is saved". -->
                            <label class="form-label" for="notify-token">${t('settings.notify.token')}</label>
                            <input class="field field-mono" id="notify-token" name="botToken" type="password" dir="ltr" maxlength="128"
                                   autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="123456789:AA…"
                                   aria-describedby="notify-token-hint">
                            <p class="form-hint" id="notify-token-hint">${token.set
                                ? (token.last4 ? this.ltrIn('settings.notify.tokenSaved', { last4: token.last4 }, 'last4') : t('settings.notify.tokenSavedShort'))
                                : t('settings.notify.tokenNone')}</p>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="notify-chat">${t('settings.notify.chatId')}</label>
                            <input class="field field-mono" id="notify-chat" name="chatId" type="text" dir="ltr" maxlength="40"
                                   inputmode="numeric" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="123456789"
                                   value="${tg.chatId || ''}" aria-describedby="notify-chat-hint">
                            <p class="form-hint" id="notify-chat-hint">${t('settings.notify.chatIdHint')}</p>
                        </div>
                        <div class="form-group">
                            <div class="check-row">
                                <input type="checkbox" id="notify-hot" name="hotLeads" ${tg.hotLeads !== false ? html.raw('checked') : ''}>
                                <span class="check-text"><label class="check-label" for="notify-hot">${t('settings.notify.hotLeads')}</label></span>
                            </div>
                        </div>

                        ${this.notifyEmailBlock(em)}

                        <fieldset class="form-group fieldset-plain">
                            <legend class="form-label">${t('settings.notify.echo.title')}</legend>
                            <div class="check-row">
                                <input type="checkbox" id="notify-echo" name="takeover" aria-describedby="notify-echo-hint" ${echo.takeover ? html.raw('checked') : ''}>
                                <span class="check-text"><label class="check-label" for="notify-echo">${t('settings.notify.echo.takeover')}</label></span>
                            </div>
                            <p class="form-hint" id="notify-echo-hint">${t('settings.notify.echo.hint')}</p>
                            <div class="form-group mbs-4">
                                <label class="form-label" for="notify-app-ids">${t('settings.notify.echo.appIds')} <span class="label-optional">${t('common.optional')}</span></label>
                                <input class="field field-mono" id="notify-app-ids" name="ownerAppIds" type="text" dir="ltr" maxlength="300"
                                       autocomplete="off" spellcheck="false" placeholder="1217981644879628"
                                       value="${(Array.isArray(echo.ownerAppIds) ? echo.ownerAppIds : []).join(', ')}" aria-describedby="notify-app-ids-hint">
                                <p class="form-hint" id="notify-app-ids-hint">${this.ltrIn('settings.notify.echo.appIdsHint', { documented }, 'documented')}</p>
                            </div>
                        </fieldset>

                        <div class="form-actions">
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                                label: t('settings.notify.save'), id: 'notify-settings-submit',
                            })}
                            ${UI.button({
                                variant: 'secondary', size: 'sm', icon: 'send',
                                label: t('settings.notify.test'), action: 'settings:testNotify', id: 'notify-test',
                            })}
                            ${token.set ? UI.button({
                                variant: 'secondary', size: 'sm', icon: 'trash-2',
                                label: t('settings.notify.removeToken'), action: 'settings:removeNotifyToken', id: 'notify-remove-token',
                            }) : ''}
                        </div>
                        <p class="form-hint">${t('settings.notify.testHint')}</p>
                        <div id="notify-test-result" aria-live="polite"></div>
                    </form>
                </div>
            </section>
        `;
    },

    showNotifyError(field, message) {
        const host = document.getElementById('notify-settings-error');
        const form = document.getElementById('notify-settings-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'notify-settings-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field && this.NOTIFY_FIELDS[field] ? document.getElementById(this.NOTIFY_FIELDS[field]) : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async saveNotify(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const read = (name) => (data.get(name) || '').toString().trim();
        const host = document.getElementById('notify-settings-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);

        // A blank token is "keep it": it is never sent back to this page, so it cannot be re-sent. The two switches are always sent (a
        // cleared box is a real off), and so are the chat id and the app ids (an emptied field clears them).
        const telegram = { chatId: read('chatId'), enabled: data.get('enabled') !== null, hotLeads: data.get('hotLeads') !== null };
        const token = read('botToken');
        if (token) telegram.botToken = token;
        const payload = { telegram, echo: { takeover: data.get('takeover') !== null, ownerAppIds: read('ownerAppIds') } };
        const email = this.emailChanges(data, read);
        if (Object.keys(email).length > 0) payload.email = email;

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            const saved = await API.saveNotifySettings(payload);
            // A new key was tried by the server with one test email: keep its result for the card that is drawn next.
            this._pendingEmailTest = saved && saved.emailTest ? saved.emailTest : null;
            UI.toast(t('settings.notify.saved'), 'success');
            await this.refreshCard('alerts');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            const field = err && err.body && err.body.field;
            const known = field && this.NOTIFY_FIELDS[field];
            this.showNotifyError(field, known ? t(`settings.notify.invalid.${field}`) : UI.errorText(err).sentence);
        }
    },

    /**
     * The email part of a save: only what differs from what the card showed (see `_emailLoaded`), so a Telegram-only save sends no `email` at
     * all and pasting a key sends the key alone (the server switches email on with it). A blank key is "keep it": it is never sent back here.
     */
    emailChanges(data, read) {
        const was = this._emailLoaded;
        const email = {};
        const key = read('emailApiKey');
        if (key) email.apiKey = key;
        const enabled = data.get('emailEnabled') !== null;
        if (enabled !== was.enabled) email.enabled = enabled;
        const hotLeads = data.get('emailHotLeads') !== null;
        if (hotLeads !== was.hotLeads) email.hotLeads = hotLeads;
        // An address left as the card filled it in (the contact email) is not sent: it keeps following the contact email. Emptied, it is cleared.
        if (read('emailTo') !== was.to) email.to = read('emailTo');
        if (read('emailFrom') !== was.from) email.from = read('emailFrom');
        return email;
    },

    /** What the server found when it tried the saved token and chat id: a strip that says so, in words, never the token. */
    notifyTestResult(r) {
        const result = r || {};
        if (result.ok) {
            return html`
                <span class="health-pill health-fresh">
                    <i data-lucide="check-circle" aria-hidden="true"></i>
                    ${t('settings.notify.test.ok')}
                </span>
            `;
        }
        const reason = ['not_configured', 'rejected', 'unreachable'].includes(result.reason) ? result.reason : 'unreachable';
        const status = Number.isFinite(Number(result.status)) && result.status !== null ? Number(result.status) : '';
        return UI.errorStrip(t(`settings.notify.test.${reason}`, { status }), result.description || '', 'notify-test-strip');
    },

    /** «أرسل رسالة تجريبية»: the server sends the message with what is SAVED, so a change has to be saved first (the card says so). */
    async testNotify(btn) {
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        const host = document.getElementById('notify-test-result');
        if (host) host.innerHTML = '';
        try {
            const result = await API.testNotify(I18N.lang === 'en' ? 'en' : 'ar');
            if (host) { host.innerHTML = esc(this.notifyTestResult(result)); UI.icons(host); }
        } catch (err) {
            if (host) {
                host.innerHTML = esc(UI.errorStrip(t('settings.notify.test.requestFailed'), err ? UI.failure(err) : '', 'notify-test-strip'));
                UI.icons(host);
            }
        } finally {
            restore();
        }
    },

    /** The email test's answer: a pill when it went, and each refusal in words with Resend's own (escaped) reason, never the key. */
    notifyEmailTestResult(r) {
        const result = r || {};
        if (result.ok) {
            return html`
                <span class="health-pill health-fresh">
                    <i data-lucide="check-circle" aria-hidden="true"></i>
                    ${t('settings.notify.email.test.ok')}
                </span>
            `;
        }
        const reason = ['not_configured', 'rejected', 'unreachable'].includes(result.reason) ? result.reason : 'unreachable';
        const status = Number.isFinite(Number(result.status)) && result.status !== null ? Number(result.status) : '';
        return UI.errorStrip(t(`settings.notify.email.test.${reason}`, { status }), result.description || '', 'notify-email-test-strip');
    },

    /** «أرسل بريدًا تجريبيًا»: the server sends with what is SAVED, so a change has to be saved first (the card says so). */
    async testNotifyEmail(btn) {
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        const host = document.getElementById('notify-email-test-result');
        if (host) host.innerHTML = '';
        try {
            const result = await API.testNotifyEmail(I18N.lang === 'en' ? 'en' : 'ar');
            if (host) { host.innerHTML = esc(this.notifyEmailTestResult(result)); UI.icons(host); }
        } catch (err) {
            if (host) {
                host.innerHTML = esc(UI.errorStrip(t('settings.notify.email.test.requestFailed'), err ? UI.failure(err) : '', 'notify-email-test-strip'));
                UI.icons(host);
            }
        } finally {
            restore();
        }
    },

    removeNotifyEmailKey(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.notify.email.removeTitle'),
            body: t('settings.notify.email.removeBody'),
            hint: t('settings.notify.email.removeHint'),
            confirmLabel: t('settings.notify.email.removeKey'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.removeNotifyEmailKeyConfirmed(),
        });
    },

    /** Email is switched off with the key: "on" with nothing to send with is refused by the server. */
    async removeNotifyEmailKeyConfirmed() {
        await API.saveNotifySettings({ email: { apiKey: null, enabled: false } });
        UI.toast(t('settings.notify.email.keyRemoved'), 'success');
        await this.refreshCard('alerts');
    },

    removeNotifyToken(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.notify.removeTitle'),
            body: t('settings.notify.removeBody'),
            hint: t('settings.notify.removeHint'),
            confirmLabel: t('settings.notify.removeToken'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.removeNotifyTokenConfirmed(),
        });
    },

    /** Alerts are switched off with the token: "on" with nothing to send with is refused by the server. */
    async removeNotifyTokenConfirmed() {
        await API.saveNotifySettings({ telegram: { botToken: null, enabled: false } });
        UI.toast(t('settings.notify.tokenRemoved'), 'success');
        await this.refreshCard('alerts');
    },

    // ─── Boost: Meta ads (the tenant's owner) ─────────────────────────────────────────────────────────────

    /** The field each input maps to, for marking the one a refusal names. */
    ADS_FIELDS: { adAccountId: 'ads-account', token: 'ads-token', maxDailyBudget: 'ads-max-daily', monthlyCap: 'ads-monthly-cap' },
    ADS_ALERT_FIELDS: { telegramChatId: 'ads-alert-chat', email: 'ads-alert-email', lang: 'ads-alert-lang' },

    /** The four steps the server counts (`settings.steps`), in its order. */
    ADS_STEP_IDS: Object.freeze(['token', 'account', 'payment', 'limits']),

    /**
     * What this card last drew from, so a connection test or a spending-limit change can redraw its own regions with the server's new answer
     * (`{ ads, list, connectable }`), what the last connection test said (`null` until one runs on this read), and the warnings the last save
     * came back with (`will_pause_all`), which stay on the card until the next save or until the page is left.
     */
    _adsView: null,
    _adsTest: null,
    _adsWarnings: [],

    /** `12.5 USD` as one isolated run, so the currency code never reorders an Arabic sentence. */
    adsMoney(amount, currency) {
        const n = Number(amount);
        if (amount === null || amount === undefined || !Number.isFinite(n)) return '—';
        return `⁦${UI.formatNumber(n)}${currency ? ` ${currency}` : ''}⁩`;
    },

    /**
     * The ad account as the server stored it at the last check (not a live read, and the block says when that was): name, currency, status,
     * how it is paid for, what it has spent, Meta's minimum daily budget. Then the one live action, "Test connection", and what it found.
     */
    adsAccountBlock(ads) {
        const token = ads.token || {};
        const account = ads.account;
        const currency = account && account.currency ? account.currency : '';
        const none = t('boost.settings.accountMinUnknown');
        const has = (v) => v !== null && v !== undefined;
        let details = '';
        if (ads.accountError) {
            details = html`<div class="mbe-4">${UI.errorStrip(t('boost.settings.accountError'), ads.accountError, 'ads-account-error-strip')}</div>`;
        } else if (account) {
            const label = ['active', 'disabled', 'unsettled', 'pending_review', 'closed'].includes(account.statusLabel) ? account.statusLabel : 'other';
            let payment = none;
            if (account.hasPaymentMethod === true) payment = t('ads.payment.on');
            else if (account.hasPaymentMethod === false) payment = t('ads.payment.off');
            const billing = account.isPrepay === true ? t('settings.ads.account.prepaid') : (account.isPrepay === false ? t('settings.ads.account.postpaid') : none);
            details = html`
                <div class="settings-block mbe-4" id="ads-account-probe">
                    <p class="form-label">${t('settings.ads.account.title')}</p>
                    <p class="form-hint" id="ads-checked-at">${account.syncedAt ? t('settings.ads.account.checkedAt', { time: `⁦${UI.formatDateTime(account.syncedAt)}⁩` }) : t('settings.ads.account.neverChecked')}</p>
                    <dl class="stack gap-2 mbs-4">
                        <div><dt class="form-hint">${t('boost.settings.accountName')}</dt><dd dir="auto">${account.name || '—'}</dd></div>
                        <div><dt class="form-hint">${t('boost.settings.accountCurrency')}</dt><dd>${UI.ltr(currency || '—')}</dd></div>
                        <div><dt class="form-hint">${t('boost.settings.accountStatus')}</dt><dd dir="auto">${t(`ads.account.status.${label}`)}${account.disableReason ? html` <span class="form-hint" dir="auto">${account.disableReason}</span>` : ''}</dd></div>
                        <div><dt class="form-hint">${t('ads.account.payment')}</dt><dd id="ads-payment-state">${payment}</dd></div>
                        <div><dt class="form-hint">${t('settings.ads.account.billing')}</dt><dd>${billing}</dd></div>
                        <div><dt class="form-hint">${t('settings.ads.account.amountSpent')}</dt><dd>${has(account.amountSpent) ? UI.ltr(this.adsMoney(account.amountSpent, currency)) : none}</dd></div>
                        <div><dt class="form-hint">${t('boost.settings.accountMin')}</dt><dd>${has(account.minDailyBudget) ? UI.ltr(this.adsMoney(account.minDailyBudget, currency)) : none}</dd></div>
                    </dl>
                    <p class="form-hint mbs-3">${t('settings.ads.account.taxNote')}</p>
                </div>
            `;
        }
        return html`
            ${details}
            <div class="mbe-4" id="ads-test">
                <div class="form-actions">
                    ${token.set ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'plug-zap', label: t('settings.ads.test.button'),
                        action: 'settings:testAdsConnection', id: 'ads-test-btn',
                    }) : ''}
                    ${UI.helpLink('ads#account-health', t('help.link.adsAccountHealth'))}
                </div>
                <p class="form-hint mbs-3">${token.set ? t('settings.ads.test.hint') : t('settings.ads.test.needToken')}</p>
                <div id="ads-test-result" role="status" aria-live="polite">${this.adsTestResult()}</div>
            </div>
        `;
    },

    /**
     * What the last "Test connection" found: that it worked, the permissions the token has and the ones it lacks (each a Latin name, so an
     * isolated run), the access level and the Meta version it was answered on. Nothing before a test has run on this read.
     */
    adsTestResult() {
        const r = this._adsTest;
        if (!r) return '';
        const scopes = Array.isArray(r.scopes) ? r.scopes : [];
        const missing = Array.isArray(r.missingScopes) ? r.missingScopes : [];
        return html`
            <p class="mbs-3"><span class="health-pill health-fresh"><i data-lucide="check-circle" aria-hidden="true"></i> ${t('settings.ads.test.ok')}</span></p>
            <p class="form-hint mbs-3">${t('settings.ads.test.scopes', { count: scopes.length })}</p>
            ${missing.length ? html`
                <div class="mbs-3" id="ads-missing-scopes">
                    <div class="inline-error" role="alert">
                        <i data-lucide="alert-triangle" aria-hidden="true"></i>
                        <div>
                            <strong dir="auto">${t('settings.ads.test.missing', { count: missing.length })}</strong>
                            <ul>${missing.map((scope) => html`<li>${UI.ltr(scope)}</li>`)}</ul>
                            <span class="inline-error-hint">${t('settings.ads.test.missingHint')}</span>
                        </div>
                    </div>
                </div>
            ` : ''}
            ${r.tier ? html`<p class="form-hint mbs-3">${this.ltrIn('settings.ads.test.tier', { tier: String(r.tier) }, 'tier')}</p>` : ''}
            ${r.servedVersion ? html`<p class="form-hint mbs-3">${this.ltrIn('settings.ads.test.version', { version: String(r.servedVersion) }, 'version')}</p>` : ''}
        `;
    },

    /** The days left on a Connect token, or null when there is no expiry to speak of. Zero or less once it is past. */
    adsDaysLeft(iso, now) {
        const at = iso ? Date.parse(iso) : NaN;
        if (!Number.isFinite(at)) return null;
        return Math.ceil((at - (Number.isFinite(now) ? now : Date.now())) / 86400000);
    },

    /** One option's text: `Name · 1234 · USD`, the id and currency as isolated Latin runs; an inactive account says why it cannot be chosen. */
    adsAccountLabel(a) {
        const bare = String(a.id || '').replace(/^act_/, '');
        const parts = [a.name || '', `\u2066${bare}\u2069`];
        if (a.currency) parts.push(`\u2066${a.currency}\u2069`);
        let text = parts.filter(Boolean).join(' · ');
        if (a.status !== 1) text += ` (${t('boost.settings.accountInactive', { status: a.status === null || a.status === undefined ? '—' : String(a.status) })})`;
        return text;
    },

    /**
     * The Ad account control: a select of what the token can reach, or (no token, no list, or the list failed) the free-text field it always was.
     * Either way it is `name="adAccountId"`, so saving is the same.
     */
    adsAccountField(ads, list) {
        const saved = String(ads.adAccountId || '').replace(/^act_/, '');
        const accounts = list && Array.isArray(list.accounts) ? list.accounts : null;
        if (accounts && accounts.length) {
            const known = accounts.some((a) => String(a.id).replace(/^act_/, '') === saved);
            return html`
                <div class="form-group">
                    <label class="form-label" for="ads-account">${t('boost.settings.accountPick')}</label>
                    <select class="select" id="ads-account" name="adAccountId" dir="auto" aria-describedby="ads-account-hint">
                        <option value="" ${saved ? '' : html.raw('selected')}>${t('boost.settings.accountPick')}</option>
                        ${saved && !known ? html`<option value="${saved}" selected>${UI.ltr(saved)}</option>` : ''}
                        ${accounts.map((a) => {
                            const bare = String(a.id).replace(/^act_/, '');
                            return html`<option value="${bare}" ${a.status === 1 ? '' : html.raw('disabled')} ${bare === saved ? html.raw('selected') : ''}>${this.adsAccountLabel(a)}</option>`;
                        })}
                    </select>
                    <p class="form-hint" id="ads-account-hint">${t('boost.settings.accountPickHint')}</p>
                </div>
            `;
        }
        const note = list && list.failed ? t('boost.settings.accountsFailed') : (accounts ? t('boost.settings.accountsNone') : t('boost.settings.accountIdHint'));
        return html`
            <div class="form-group">
                <label class="form-label" for="ads-account">${t('boost.settings.accountId')}</label>
                <input class="field field-mono" id="ads-account" name="adAccountId" type="text" dir="ltr" maxlength="40"
                       autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="act_1234567890"
                       value="${ads.adAccountId || ''}" aria-describedby="ads-account-hint">
                <p class="form-hint" id="ads-account-hint">${note}</p>
            </div>
        `;
    },

    /**
     * Does the Instagram & Facebook card have a Connect / Reconnect button to send the owner to? Only when Facebook Connect is switched on
     * and set up (`MetaConnect.canStart`). Without it, "Go to the Instagram & Facebook card" scrolled to a card with nothing to press.
     */
    metaConnectable(ctx) {
        return typeof MetaConnect !== 'undefined' && !!ctx.meta && MetaConnect.canStart(ctx.meta);
    },

    /**
     * Where the ads access comes from: the lead-in to Connect, or a Connect's state and how long it lasts. A pasted token has no block,
     * and neither does a deployment where Connect is off: there the token form below is the way in.
     */
    adsConnectBlock(ads, connectable) {
        const token = ads.token || {};
        const openMeta = html`
            <div class="form-actions mbs-3">
                ${UI.button({
                    variant: 'secondary', size: 'sm', icon: 'link', label: t('boost.settings.connect.go'),
                    action: 'settings:openCard', data: { card: 'meta' }, id: 'ads-go-meta',
                })}
            </div>
        `;
        if (token.set && token.source === 'connect') {
            const days = this.adsDaysLeft(token.expiresAt);
            const date = token.expiresAt ? UI.formatDay(token.expiresAt) : '';
            const warn = days !== null && days <= 14;
            return html`
                <div class="settings-block mbe-4" id="ads-connect-block">
                    <p class="form-label"><span class="health-pill health-fresh"><i data-lucide="link" aria-hidden="true"></i> ${t('boost.settings.connect.via')}</span></p>
                    ${date ? html`<p class="form-hint ${warn ? 'text-warning' : ''} mbs-3" id="ads-expiry">${
                        days <= 0 ? t('boost.settings.connect.expired', { date })
                            : (warn ? t('boost.settings.connect.soon', { date }) : t('boost.settings.connect.until', { date }))}</p>` : ''}
                    ${warn && connectable ? openMeta : ''}
                </div>
            `;
        }
        if (token.set || !connectable) return '';
        return html`
            <div class="settings-block mbe-4" id="ads-connect-block">
                <p class="form-label">${t('boost.settings.connect.title')}</p>
                <p class="form-hint mbs-3">${t('boost.settings.connect.body')}</p>
                ${openMeta}
            </div>
        `;
    },

    /**
     * What Boost needs, as the server's four steps (`settings.steps`: token, account, payment, limits) that are each done or not, so a
     * first-time owner sees which one is missing and what to do about it (the step's own hint). Done is a check mark AND a word, never
     * colour alone. When all are done: the way to the Ads screen. The payment method is Meta's alone to add, so its step says where.
     */
    adsSteps(ads) {
        const steps = (Array.isArray(ads.steps) ? ads.steps : []).filter((step) => step && this.ADS_STEP_IDS.includes(step.id));
        const ready = Boolean(ads.configured);
        return html`
            <div class="mbe-4" id="ads-readiness">
                <ul class="ads-checklist" id="ads-checklist" aria-label="${t('boost.settings.check.label')}">
                    ${steps.map((step) => html`
                        <li class="ads-check ads-step ${step.done ? html.raw('ads-check--done') : ''}" data-check="${step.id}">
                            <i data-lucide="${step.done ? 'check-circle' : 'circle-dashed'}" aria-hidden="true"></i>
                            <span class="ads-step-text">
                                <span>${t(`ads.step.${step.id}`)}</span>
                                ${!step.done && step.hintCode ? html`<span class="form-hint">${t(`ads.stepHint.${step.hintCode}`)}</span>` : ''}
                            </span>
                            <span class="sr-only">${step.done ? t('boost.settings.check.done') : t('boost.settings.check.todo')}</span>
                        </li>
                    `)}
                </ul>
                ${ready ? html`
                    <p class="mbs-3" id="ads-ready-note"><span class="health-pill health-fresh"><i data-lucide="check-circle" aria-hidden="true"></i> ${t('boost.settings.ready')}</span></p>
                    <div class="form-actions mbs-3">${UI._anchorButton({ href: '#/ads', label: t('boost.settings.openAds'), icon: 'megaphone', variant: 'secondary', size: 'sm' })}</div>
                ` : html`<p class="form-hint mbs-3">${t('boost.settings.notReady')}</p>`}
                <p class="mbs-3">${UI.helpLink('ads#connect', t('help.link.adsConnect'))}</p>
            </div>
        `;
    },

    /**
     * The part of the card that a connection test redraws: the steps, the warning a save left, where the access comes from, the account as
     * stored and the test's own answer. (`connectable` is whether Facebook Connect is on, which a test does not change.)
     */
    adsTop(ads, connectable) {
        return html`
            ${this.adsSteps(ads)}
            ${this._adsWarnings.includes('will_pause_all') ? html`<div class="mbe-4">${UI.errorStrip(t('settings.ads.pauseAll.title'), t('settings.ads.pauseAll.body'), 'ads-pause-warning')}</div>` : ''}
            ${this.adsConnectBlock(ads, connectable)}
            ${this.adsAccountBlock(ads)}
        `;
    },

    /** "Your limit cannot exceed ...": the platform administrator's ceiling for this workspace, or nothing when there is none. */
    adsCeilingLine(ads, currency) {
        const c = ads.ceiling;
        if (!c) return '';
        const has = (v) => v !== null && v !== undefined;
        let text = '';
        if (has(c.maxDailyBudget) && has(c.monthlyCap)) text = t('settings.ads.ceiling', { daily: this.adsMoney(c.maxDailyBudget, currency), monthly: this.adsMoney(c.monthlyCap, currency) });
        else if (has(c.maxDailyBudget)) text = t('settings.ads.ceilingDaily', { daily: this.adsMoney(c.maxDailyBudget, currency) });
        else if (has(c.monthlyCap)) text = t('settings.ads.ceilingMonthly', { monthly: this.adsMoney(c.monthlyCap, currency) });
        return text ? html`<p class="form-hint mbe-3" id="ads-ceiling">${text}</p>` : '';
    },

    /**
     * Meta's own spending limit on the ad account: a second net under ours. The current value, how many changes Meta still allows today, and
     * one amount to set it to (or Remove). Both go through a question first: this changes the account at Meta, not only here.
     */
    adsSpendCapBlock(ads) {
        const token = ads.token || {};
        if (!token.set || !ads.adAccountId) return '';
        const cap = ads.spendCap || {};
        const currency = ads.account && ads.account.currency ? ads.account.currency : '';
        const has = cap.amount !== null && cap.amount !== undefined;
        const left = Number.isFinite(Number(cap.changesLeftToday)) ? Number(cap.changesLeftToday) : null;
        return html`
            <div class="settings-block mbe-4" id="ads-spendcap">
                <p class="form-label">${t('settings.ads.spendCap.title')}</p>
                <p class="form-hint">${t('settings.ads.spendCap.intro')}</p>
                <p class="mbs-3" id="ads-spendcap-current"><strong>${has ? t('settings.ads.spendCap.current', { amount: this.adsMoney(cap.amount, currency) }) : t('settings.ads.spendCap.none')}</strong></p>
                ${left === null ? '' : html`<p class="form-hint" id="ads-spendcap-left">${t('settings.ads.spendCap.left', { count: left })}</p>`}
                <div id="ads-spendcap-error"></div>
                <form id="ads-spendcap-form" class="mbs-3" data-submit="settings:setAdsSpendCap" novalidate>
                    <div class="form-group">
                        <label class="form-label" for="ads-spendcap-amount">${t('settings.ads.spendCap.amount')}${currency ? html` <span class="label-optional">${UI.ltr(currency)}</span>` : ''}</label>
                        <input class="field field-mono" id="ads-spendcap-amount" name="amount" type="number" dir="ltr" inputmode="decimal"
                               min="0" step="any" aria-describedby="ads-spendcap-hint">
                        <p class="form-hint" id="ads-spendcap-hint">${t('settings.ads.spendCap.hint')}</p>
                    </div>
                    <div class="form-actions">
                        ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'check', label: t('settings.ads.spendCap.set'), id: 'ads-spendcap-set' })}
                        ${has ? UI.button({ variant: 'secondary', size: 'sm', icon: 'x', label: t('settings.ads.spendCap.clear'), action: 'settings:clearAdsSpendCap', id: 'ads-spendcap-clear' }) : ''}
                        ${UI.helpLink('ads#limits', t('help.link.adsSpendCap'))}
                    </div>
                </form>
            </div>
        `;
    },

    /** The wording of an alert kind: the catalogue's, else the server's own identifier. */
    adsAlertKindLabel(kind) {
        const key = `settings.ads.alert.kind.${kind}`;
        const said = t(key);
        return said === key ? String(kind) : said;
    },

    /**
     * Who is told when ads need attention: a Telegram chat, an email, the language, and which kinds. The kinds the server will not let go
     * silent (`alerts.required`) are drawn checked and locked, with the word, not only the look. "Send test" saves what is typed, then sends.
     */
    adsAlertsBlock(ads) {
        const alerts = ads.alerts || {};
        const kinds = alerts.kinds && typeof alerts.kinds === 'object' ? alerts.kinds : {};
        const required = Array.isArray(alerts.required) ? alerts.required : [];
        const lang = alerts.lang === 'en' ? 'en' : 'ar';
        return html`
            <div class="settings-block mbe-4" id="ads-alerts">
                <p class="form-label">${t('settings.ads.alerts.title')}</p>
                <p class="form-hint">${t('settings.ads.alerts.intro')}</p>
                <div id="ads-alerts-error"></div>
                <form id="ads-alerts-form" class="mbs-3" data-submit="settings:saveAdsAlerts" novalidate>
                    <div class="form-grid">
                        <div class="form-group">
                            <label class="form-label" for="ads-alert-chat">${t('settings.ads.alerts.chat')}</label>
                            <input class="field field-mono" id="ads-alert-chat" name="telegramChatId" type="text" dir="ltr" maxlength="40"
                                   autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="123456789"
                                   value="${alerts.telegramChatId || ''}" aria-describedby="ads-alert-chat-hint">
                            <p class="form-hint" id="ads-alert-chat-hint">${t('settings.ads.alerts.chatHint')}</p>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="ads-alert-email">${t('settings.ads.alerts.email')}</label>
                            <input class="field field-mono" id="ads-alert-email" name="email" type="email" dir="ltr" maxlength="254"
                                   autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="name@example.com"
                                   value="${alerts.email || ''}">
                        </div>
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="ads-alert-lang">${t('settings.ads.alerts.lang')}</label>
                        <select class="select" id="ads-alert-lang" name="lang">
                            <option value="ar" lang="ar" ${lang === 'ar' ? html.raw('selected') : ''}>${t('tenants.lang.ar')}</option>
                            <option value="en" lang="en" ${lang === 'en' ? html.raw('selected') : ''}>${t('tenants.lang.en')}</option>
                        </select>
                    </div>
                    <fieldset class="form-group fieldset-plain">
                        <legend class="form-label">${t('settings.ads.alerts.kinds')}</legend>
                        <div class="ads-kinds">
                            ${Object.keys(kinds).map((kind) => {
                                const locked = required.includes(kind);
                                const on = locked || kinds[kind] === true;
                                return html`
                                    <div class="check-row">
                                        <input type="checkbox" id="ads-kind-${kind}" name="kind_${kind}" ${on ? html.raw('checked') : ''} ${locked ? html.raw('disabled') : ''}>
                                        <span class="check-text"><label class="check-label" for="ads-kind-${kind}">${this.adsAlertKindLabel(kind)}${locked ? html` <span class="form-hint">${t('settings.ads.alerts.required')}</span>` : ''}</label></span>
                                    </div>
                                `;
                            })}
                        </div>
                    </fieldset>
                    <div class="form-actions">
                        ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.ads.alerts.save'), id: 'ads-alerts-save' })}
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'send', label: t('settings.ads.alerts.test'), action: 'settings:testAdsAlerts', id: 'ads-alerts-test' })}
                        ${UI.helpLink('ads#alerts', t('help.link.adsAlerts'))}
                    </div>
                </form>
                <div id="ads-alerts-result" role="status" aria-live="polite"></div>
            </div>
        `;
    },

    /**
     * A3: the two switches for conversations that began from an ad, both off until the owner turns them on. "Give the bot the ad's context"
     * (the bot is told which ad and offer the person came from) and Meta's longer reply window, per platform (turned on only after the day-2
     * check; it switches itself off if Meta refuses a reply for being outside the window).
     */
    adsSwitchesBlock(ads) {
        const sw = ads.switches && typeof ads.switches === 'object' ? ads.switches : {};
        const win = sw.extendedWindow && typeof sw.extendedWindow === 'object' ? sw.extendedWindow : {};
        const check = (id, name, on, label) => html`
            <div class="check-row">
                <input type="checkbox" id="${id}" name="${name}" ${on ? html.raw('checked') : ''}>
                <span class="check-text"><label class="check-label" for="${id}">${label}</label></span>
            </div>`;
        return html`
            <div class="settings-block mbe-4" id="ads-switches">
                <p class="form-label">${t('settings.ads.switches.title')}</p>
                <p class="form-hint">${t('settings.ads.switches.intro')}</p>
                <div id="ads-switches-error"></div>
                <form id="ads-switches-form" class="mbs-3" data-submit="settings:saveAdsSwitches" novalidate>
                    <fieldset class="form-group fieldset-plain">
                        <legend class="form-label">${t('settings.ads.switches.botContext')}</legend>
                        ${check('ads-switch-bot', 'botContext', sw.botContext === true, t('settings.ads.switches.botContextOn'))}
                        <p class="form-hint">${t('settings.ads.switches.botContextHint')} ${UI.helpLink('ads#bot-and-ads', t('help.link.adsBotContext'))}</p>
                    </fieldset>
                    <fieldset class="form-group fieldset-plain">
                        <legend class="form-label">${t('settings.ads.switches.window')}</legend>
                        ${check('ads-switch-window-ig', 'windowInstagram', win.instagram === true, t('settings.ads.switches.windowInstagram'))}
                        ${check('ads-switch-window-fb', 'windowMessenger', win.messenger === true, t('settings.ads.switches.windowMessenger'))}
                        <p class="form-hint">${t('settings.ads.switches.windowHint')} ${UI.helpLink('ads#reply-window', t('help.link.adsReplyWindow'))}</p>
                    </fieldset>
                    <div class="form-actions">
                        ${UI.button({ variant: 'primary', size: 'sm', type: 'submit', icon: 'save', label: t('settings.ads.switches.save'), id: 'ads-switches-save' })}
                    </div>
                </form>
            </div>
        `;
    },

    async saveAdsSwitches(form, event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return undefined;
        const host = document.getElementById('ads-switches-error');
        if (host) host.innerHTML = '';
        try {
            const data = new FormData(form);
            const answer = await API.saveAdsSwitches({
                botContext: data.get('botContext') !== null,
                extendedWindow: { instagram: data.get('windowInstagram') !== null, messenger: data.get('windowMessenger') !== null },
            });
            const view = this._adsView;
            if (view && answer && answer.switches) this._adsView = { ads: Object.assign({}, view.ads, { switches: answer.switches }), list: view.list, connectable: view.connectable };
            UI.toast(t('settings.ads.switches.saved'), 'success');
        } catch (err) {
            if (host) { host.innerHTML = esc(UI.errorStrip(this.adsFailure(err), '', 'ads-switches-error-strip')); UI.icons(host); } else UI.toast(this.adsFailure(err), 'error');
        } finally {
            restore();
        }
        return undefined;
    },

    adsSection(ads, error, list, connectable) {
        if (error || !ads) {
            return this.cardError('settings-ads-card', t('boost.settings.title'), t('boost.settings.loadFailed'), error);
        }
        this._adsView = { ads, list, connectable };
        const currency = ads.account && ads.account.currency ? ads.account.currency : '';
        const token = ads.token || {};
        const limits = ads.limits || {};
        const num = (v) => (v === null || v === undefined ? '' : String(v));
        const unit = currency ? html` <span class="label-optional">${UI.ltr(currency)}</span>` : '';
        const fromConnect = Boolean(token.set && token.source === 'connect');
        return html`
            <section class="section" id="settings-ads-card">
                <h2 class="section-title">${t('boost.settings.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('boost.settings.intro')}</p>
                    <div id="ads-top">${this.adsTop(ads, connectable)}</div>
                    <div id="ads-settings-error"></div>
                    <form id="ads-settings-form" data-submit="settings:saveAds" novalidate>
                        <div id="ads-account-region">${token.set ? this.adsAccountField(ads, list) : ''}</div>
                        ${fromConnect ? '' : html`
                            <details class="settings-block mbe-4" id="ads-advanced" ${token.set || !connectable ? html.raw('open') : ''}>
                                <summary class="form-label tiktok-app-summary">
                                    <i data-lucide="chevron-down" aria-hidden="true"></i>
                                    ${connectable ? t('boost.settings.advanced') : t('boost.settings.tokenTitle')}
                                </summary>
                                ${connectable || token.set ? '' : html`<p class="form-hint mbs-3" id="ads-token-how">${t('boost.settings.tokenHow')}</p>`}
                                ${token.set ? '' : html`<div class="mbs-4">${this.adsAccountField(ads, null)}</div>`}
                                <div class="form-group mbs-4">
                                    <!-- Never prefilled: the token is never sent back. Blank means "keep what is saved". -->
                                    <label class="form-label" for="ads-token">${t('boost.settings.token')}</label>
                                    <input class="field field-mono" id="ads-token" name="token" type="password" dir="ltr" maxlength="512"
                                           autocomplete="new-password" spellcheck="false" autocapitalize="off" placeholder="EAA…"
                                           aria-describedby="ads-token-hint">
                                    <p class="form-hint" id="ads-token-hint">${token.set
                                        ? (token.last4 ? this.ltrIn('boost.settings.tokenSaved', { mask: `••••${token.last4}` }, 'mask') : t('boost.settings.tokenSavedShort'))
                                        : t('boost.settings.tokenNone')}</p>
                                </div>
                            </details>
                        `}
                        <p class="form-hint mbe-3" id="ads-limits-why">${t('boost.settings.limitsWhy')} ${UI.helpLink('ads#limits', t('help.link.adsLimits'))}</p>
                        ${this.adsCeilingLine(ads, currency)}
                        <div class="form-grid">
                            <div class="form-group">
                                <label class="form-label" for="ads-max-daily">${t('boost.settings.maxDaily')}${unit}</label>
                                <input class="field field-mono" id="ads-max-daily" name="maxDailyBudget" type="number" dir="ltr" inputmode="decimal"
                                       min="0" step="any" value="${num(limits.maxDailyBudget)}" aria-describedby="ads-max-daily-hint">
                                <p class="form-hint" id="ads-max-daily-hint">${t('boost.settings.maxDailyHint')}</p>
                            </div>
                            <div class="form-group">
                                <label class="form-label" for="ads-monthly-cap">${t('boost.settings.monthlyCap')}${unit}</label>
                                <input class="field field-mono" id="ads-monthly-cap" name="monthlyCap" type="number" dir="ltr" inputmode="decimal"
                                       min="0" step="any" value="${num(limits.monthlyCap)}" aria-describedby="ads-monthly-cap-hint">
                                <p class="form-hint" id="ads-monthly-cap-hint">${t('boost.settings.monthlyCapHint')}</p>
                            </div>
                        </div>
                        <div class="form-actions">
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                                label: t('boost.settings.save'), id: 'ads-settings-submit',
                            })}
                            ${token.set ? UI.button({
                                variant: 'secondary', size: 'sm', icon: 'trash-2',
                                label: t('boost.settings.clearToken'), action: 'settings:clearAdsToken', id: 'ads-clear-token',
                            }) : ''}
                        </div>
                    </form>
                    <div class="mbs-4" id="ads-spendcap-region">${this.adsSpendCapBlock(ads)}</div>
                    ${this.adsAlertsBlock(ads)}
                    ${this.adsSwitchesBlock(ads)}
                    <p class="form-hint mbs-4">${t('boost.settings.safety')}</p>
                    <div id="ads-client-block"></div>
                </div>
            </section>
        `;
    },

    /**
     * The sentence for a refusal. Meta-side limits say when to try again (`retryAt`, in the interface language); a dead token and a limit over
     * the platform's ceiling say what to do. Anything else is the server's own sentence.
     */
    adsFailure(err) {
        const code = err && err.code;
        const body = (err && err.body) || {};
        const at = body.retryAt ? UI.formatTime(body.retryAt) : '';
        if (at && code === 'RATE_LIMITED') return t('ads.err.rateLimited', { time: `⁦${at}⁩` });
        if (at && code === 'EDIT_LIMIT') return t('ads.err.editLimit', { time: `⁦${at}⁩` });
        if (code === 'TOKEN_INVALID') return t('settings.ads.err.tokenInvalid');
        if (code === 'OVER_CEILING') {
            const view = this._adsView;
            const ceiling = view && view.ads && view.ads.ceiling ? view.ads.ceiling : null;
            const limit = ceiling && (body.field === 'maxDailyBudget' || body.field === 'monthlyCap') ? ceiling[body.field] : null;
            if (limit !== null && limit !== undefined) {
                const currency = view.ads.account && view.ads.account.currency ? view.ads.account.currency : '';
                return t(`settings.ads.err.overCeiling.${body.field}`, { limit: this.adsMoney(limit, currency) });
            }
        }
        return UI.errorText(err).sentence;
    },

    /**
     * Redraw what a new SettingsView changes without redrawing the card, so what the owner has typed into the limits form is kept: the top
     * (steps, account, test result), the account picker and the spending-limit row. `accounts` is the picker's new list, when there is one.
     */
    adsRepaint(settings, accounts) {
        const view = this._adsView;
        if (!view || !settings) return;
        const picked = document.getElementById('ads-account');
        const typed = picked && picked.options && picked.value ? picked.value : '';
        const list = Array.isArray(accounts) ? { accounts, failed: false } : view.list;
        this._adsView = { ads: settings, list, connectable: view.connectable };
        const draw = (id, markup) => {
            const host = document.getElementById(id);
            if (!host) return;
            host.innerHTML = esc(markup);
            UI.icons(host);
        };
        draw('ads-top', this.adsTop(settings, view.connectable));
        draw('ads-account-region', settings.token && settings.token.set ? this.adsAccountField(typed ? Object.assign({}, settings, { adAccountId: typed }) : settings, list) : '');
        draw('ads-spendcap-region', this.adsSpendCapBlock(settings));
        this.syncDirtyDots();
    },

    /** «اختبر الاتصال»: the one live check (one or two Meta calls). It redraws the steps, the account, the picker and the spending limit from the answer. */
    async testAdsConnection(btn) {
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        const host = document.getElementById('ads-test-result');
        if (host) host.innerHTML = '';
        try {
            const result = await API.testAdsSettings();
            this._adsTest = result && typeof result === 'object' ? result : null;
            this.adsRepaint(result && result.settings, result && result.assets && result.assets.adAccounts);
            Motion.announce(t('settings.ads.test.done'));
        } catch (err) {
            const now = document.getElementById('ads-test-result');
            if (now) {
                now.innerHTML = esc(UI.errorStrip(this.adsFailure(err), '', 'ads-test-strip'));
                UI.icons(now);
            }
        } finally {
            restore();
        }
    },

    showAdsError(field, message) {
        const host = document.getElementById('ads-settings-error');
        const form = document.getElementById('ads-settings-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'ads-settings-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field && this.ADS_FIELDS[field] ? document.getElementById(this.ADS_FIELDS[field]) : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async saveAds(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const read = (name) => (data.get(name) || '').toString().trim();
        const host = document.getElementById('ads-settings-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);

        // The id is always sent (an emptied field clears it); a blank token is "keep it", since it is never sent back; a blank limit is left alone.
        const payload = { adAccountId: read('adAccountId') };
        const token = read('token');
        if (token) payload.token = token;
        for (const name of ['maxDailyBudget', 'monthlyCap']) {
            const raw = read(name);
            if (raw === '') continue;
            const n = Number(raw);
            if (!Number.isFinite(n) || n <= 0) {
                this.showAdsError(name, t(`boost.settings.invalid.${name}`));
                return;
            }
            payload[name] = n;
        }

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            const answer = await API.saveAdsSettings(payload);
            // A cap at or below this month's spend saved fine, and the guard ran at once: every active campaign is paused. Said on the card
            // (until the next save) and as a toast, because "Saved" alone would hide the biggest thing that just happened.
            this._adsWarnings = answer && Array.isArray(answer.warnings) ? answer.warnings : [];
            UI.toast(t('boost.settings.saved'), 'success');
            if (this._adsWarnings.includes('will_pause_all')) UI.toast(t('settings.ads.pauseAll.toast'), 'warning');
            await this.refreshCard('ads');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            const field = err && err.body && err.body.field;
            // The sentence says what to do; the field the server names is the one that is marked.
            this.showAdsError(field, this.adsFailure(err));
        }
    },

    clearAdsToken(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('boost.settings.clearTitle'),
            body: t('boost.settings.clearBody'),
            hint: t('boost.settings.clearHint'),
            confirmLabel: t('boost.settings.clearToken'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.clearAdsTokenConfirmed(),
        });
    },

    async clearAdsTokenConfirmed() {
        await API.saveAdsSettings({ token: '' });
        UI.toast(t('boost.settings.tokenCleared'), 'success');
        await this.refreshCard('ads');
    },

    // ─── Meta's spending limit on the account (owner) ──────────────────────────────────────────────────

    showAdsSpendCapError(message) {
        const host = document.getElementById('ads-spendcap-error');
        const input = document.getElementById('ads-spendcap-amount');
        if (input) UI.clearInvalid(input.form || input);
        if (!host) { UI.toast(message, 'error'); return; }
        host.innerHTML = esc(UI.errorStrip(message, '', 'ads-spendcap-error-strip'));
        UI.icons(host);
        if (input) UI.markInvalid(input, 'ads-spendcap-error-strip');
    },

    /** The amount is typed, then asked about: this changes the ad account at Meta, so it is never one click. */
    setAdsSpendCap(form, event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        const host = document.getElementById('ads-spendcap-error');
        if (host) host.innerHTML = '';
        const input = document.getElementById('ads-spendcap-amount');
        const raw = String(input ? input.value : '').trim();
        const amount = raw === '' ? NaN : Number(raw);
        if (!Number.isFinite(amount) || amount <= 0) { this.showAdsSpendCapError(t('settings.ads.spendCap.invalid')); return; }
        const view = this._adsView;
        const currency = view && view.ads.account && view.ads.account.currency ? view.ads.account.currency : '';
        const left = view && view.ads.spendCap ? view.ads.spendCap.changesLeftToday : null;
        Admin.confirm({
            title: t('settings.ads.spendCap.setTitle'),
            body: t('settings.ads.spendCap.setBody', { amount: this.adsMoney(amount, currency) }),
            hint: Number.isFinite(Number(left)) ? t('settings.ads.spendCap.setHint', { count: Number(left) }) : t('settings.ads.spendCap.setHintNoCount'),
            tone: 'primary',
            confirmLabel: t('settings.ads.spendCap.set'),
            confirmIcon: 'check',
            onConfirm: () => SettingsPage.applyAdsSpendCap(amount),
        });
    },

    clearAdsSpendCap(btn) {
        if (!btn || btn.disabled) return;
        const view = this._adsView;
        const left = view && view.ads.spendCap ? view.ads.spendCap.changesLeftToday : null;
        Admin.confirm({
            title: t('settings.ads.spendCap.clearTitle'),
            body: t('settings.ads.spendCap.clearBody'),
            hint: Number.isFinite(Number(left)) ? t('settings.ads.spendCap.setHint', { count: Number(left) }) : t('settings.ads.spendCap.setHintNoCount'),
            tone: 'primary',
            confirmLabel: t('settings.ads.spendCap.clear'),
            confirmIcon: 'x',
            onConfirm: () => SettingsPage.applyAdsSpendCap(null),
        });
    },

    /** The question was answered yes. A refusal is thrown, so the dialog stays open and says why (and when to try again, on EDIT_LIMIT). */
    async applyAdsSpendCap(amount) {
        let answer;
        try {
            answer = await API.setAdsSpendCap({ amount, confirm: true });
        } catch (err) {
            throw new Error(this.adsFailure(err));
        }
        const view = this._adsView;
        if (view && answer && answer.spendCap) {
            const next = Object.assign({}, view.ads, { spendCap: answer.spendCap });
            this.adsRepaint(next, null);
        }
        UI.toast(amount === null ? t('settings.ads.spendCap.cleared') : t('settings.ads.spendCap.saved'), 'success');
        // Meta took the change but a read-back did not show it: say so rather than let "saved" stand for something unconfirmed.
        if (answer && answer.verified === false) UI.toast(t('settings.ads.spendCap.unverified'), 'warning');
    },

    // ─── Who is told when ads need attention (owner) ───────────────────────────────────────────────────

    showAdsAlertsError(field, message) {
        const host = document.getElementById('ads-alerts-error');
        const form = document.getElementById('ads-alerts-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'ads-alerts-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field && this.ADS_ALERT_FIELDS[field] ? document.getElementById(this.ADS_ALERT_FIELDS[field]) : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    /** What the alerts form says: a blank recipient clears it, the language, and each kind that can be switched (the locked ones are the server's). */
    readAdsAlerts(form) {
        const data = new FormData(form);
        const read = (name) => (data.get(name) || '').toString().trim();
        const view = this._adsView;
        const alerts = (view && view.ads.alerts) || {};
        const required = Array.isArray(alerts.required) ? alerts.required : [];
        const kinds = {};
        Object.keys(alerts.kinds || {}).forEach((kind) => {
            if (!required.includes(kind)) kinds[kind] = data.get(`kind_${kind}`) !== null;
        });
        return { telegramChatId: read('telegramChatId') || null, email: read('email') || null, lang: read('lang') === 'en' ? 'en' : 'ar', kinds };
    },

    /** What the test message did, per channel, in words: sent, failed, or off (no recipient saved for it). */
    adsAlertsTestResult(test) {
        const row = (channel) => {
            const outcome = test && ['sent', 'failed', 'off'].includes(test[channel]) ? test[channel] : 'off';
            const icon = outcome === 'sent' ? 'check-circle' : (outcome === 'failed' ? 'alert-circle' : 'circle-dashed');
            const tone = outcome === 'sent' ? 'health-fresh' : (outcome === 'failed' ? 'health-stale' : '');
            return html`<li><span class="health-pill ${html.raw(tone)}" data-channel="${channel}" data-outcome="${outcome}"><i data-lucide="${icon}" aria-hidden="true"></i> ${t(`settings.ads.alerts.channel.${channel}`)}: ${t(`settings.ads.alerts.result.${outcome}`)}</span></li>`;
        };
        return html`<ul class="stack gap-2 mbs-3">${row('telegram')}${row('email')}</ul>`;
    },

    /** Save the recipients and kinds, and with `test` send a test message to what is now saved; the answer's `alerts` is what the card holds from here. */
    async sendAdsAlerts(form, test, restore) {
        const host = document.getElementById('ads-alerts-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);
        const result = document.getElementById('ads-alerts-result');
        if (result) result.innerHTML = '';
        try {
            const body = this.readAdsAlerts(form);
            const answer = await API.saveAdsAlerts(test ? Object.assign({}, body, { test: true }) : body);
            const view = this._adsView;
            if (view && answer && answer.alerts) this._adsView = { ads: Object.assign({}, view.ads, { alerts: answer.alerts }), list: view.list, connectable: view.connectable };
            UI.toast(t('settings.ads.alerts.saved'), 'success');
            if (test && result) { result.innerHTML = esc(this.adsAlertsTestResult(answer && answer.test)); UI.icons(result); }
        } catch (err) {
            this.showAdsAlertsError(err && err.body && err.body.field, this.adsFailure(err));
        } finally {
            if (restore) restore();
        }
    },

    saveAdsAlerts(form, event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return undefined;
        return this.sendAdsAlerts(form, false, restore);
    },

    testAdsAlerts(btn) {
        const form = document.getElementById('ads-alerts-form');
        const restore = form ? UI.actionBusy(btn) : null;
        if (!restore) return undefined;
        return this.sendAdsAlerts(form, true, restore);
    },

    // ─── Onboarding (platform admin): how invite links behave ─────────────────────────────────────────

    /** The field each input maps to, for marking the one a refusal names. */
    ONBOARDING_FIELDS: {
        inviteTtlDays: 'onboarding-ttl', resetTtlHours: 'onboarding-reset-ttl', sessionDays: 'onboarding-session-days',
        defaultRole: 'onboarding-role', inviterName: 'onboarding-inviter', whatsappText: 'onboarding-whatsapp', defaultRules: 'onboarding-rule-women',
        discoveryCreatorId: 'onboarding-discovery', youtubeApiKey: 'onboarding-yt-key',
    },

    onboardingSection(data, error) {
        if (error || !data) {
            return html`
                <section class="section">
                    <h2 class="section-title">${t('settings.onboarding.title')}</h2>
                    <div class="settings-card surface">
                        <div class="inline-error" role="alert">
                            <i data-lucide="alert-circle" aria-hidden="true"></i>
                            <div><strong dir="auto">${t('settings.onboarding.loadFailed')}</strong>${this.whyFailed(error)}</div>
                        </div>
                        ${UI.button({ variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'), action: 'settings:render' })}
                    </div>
                </section>
            `;
        }
        const v = data.settings || {};
        const saved = data.saved || {};
        const limits = data.limits || {};
        const range = (key) => limits[key] || { min: 1, max: 90, fallback: 7 };
        const shown = (name, value) => (saved[name] ? value : '');
        const womenRule = Array.isArray(v.defaultRules) && v.defaultRules.includes('no_women_imagery');
        const defaults = data.whatsappDefaults || {};
        return html`
            <section class="section">
                <h2 class="section-title">${t('settings.onboarding.title')}</h2>
                <div class="settings-card surface">
                    <p class="form-hint mbe-4">${t('settings.onboarding.intro')}</p>
                    <div id="onboarding-settings-error"></div>
                    <form id="onboarding-settings-form" data-submit="settings:saveOnboardingSettings" novalidate>
                        <div class="form-grid">
                            <div class="form-group">
                                <label class="form-label" for="onboarding-ttl">${t('settings.onboarding.inviteTtl')}</label>
                                <input class="field" id="onboarding-ttl" name="inviteTtlDays" type="number" inputmode="numeric" dir="ltr"
                                       min="${range('inviteTtlDays').min}" max="${range('inviteTtlDays').max}" step="1"
                                       placeholder="${range('inviteTtlDays').fallback}" value="${shown('inviteTtlDays', v.inviteTtlDays)}"
                                       aria-describedby="onboarding-ttl-hint">
                                <p class="form-hint" id="onboarding-ttl-hint">${t('settings.onboarding.inviteTtlHint', { days: range('inviteTtlDays').fallback })}</p>
                            </div>
                            <div class="form-group">
                                <label class="form-label" for="onboarding-reset-ttl">${t('settings.onboarding.resetTtl')}</label>
                                <input class="field" id="onboarding-reset-ttl" name="resetTtlHours" type="number" inputmode="numeric" dir="ltr"
                                       min="${range('resetTtlHours').min}" max="${range('resetTtlHours').max}" step="1"
                                       placeholder="${range('resetTtlHours').fallback}" value="${shown('resetTtlHours', v.resetTtlHours)}"
                                       aria-describedby="onboarding-reset-ttl-hint">
                                <p class="form-hint" id="onboarding-reset-ttl-hint">${t('settings.onboarding.resetTtlHint', { hours: range('resetTtlHours').fallback })}</p>
                            </div>
                            <div class="form-group">
                                <label class="form-label" for="onboarding-session-days">${t('settings.onboarding.sessionDays')}</label>
                                <input class="field" id="onboarding-session-days" name="sessionDays" type="number" inputmode="numeric" dir="ltr"
                                       min="${range('sessionDays').min}" max="${range('sessionDays').max}" step="1"
                                       placeholder="${range('sessionDays').fallback}" value="${shown('sessionDays', v.sessionDays)}"
                                       aria-describedby="onboarding-session-days-hint">
                                <p class="form-hint" id="onboarding-session-days-hint">${t('settings.onboarding.sessionDaysHint', { days: range('sessionDays').fallback })}</p>
                            </div>
                            <div class="form-group">
                                <label class="form-label" for="onboarding-role">${t('settings.onboarding.role')}</label>
                                <select class="select" id="onboarding-role" name="defaultRole">
                                    ${Admin.TENANT_ROLES.map((role) => html`<option value="${role}" ${role === (v.defaultRole || 'owner') ? html.raw('selected') : ''}>${t(`roles.${role}`)}</option>`)}
                                </select>
                                <p class="form-hint">${t('settings.onboarding.roleHint')}</p>
                            </div>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="onboarding-inviter">
                                ${t('settings.onboarding.inviter')} <span class="label-optional">${t('common.optional')}</span>
                            </label>
                            <input class="field" id="onboarding-inviter" name="inviterName" type="text" dir="auto" maxlength="80" autocomplete="off"
                                   value="${shown('inviterName', v.inviterName || '')}" aria-describedby="onboarding-inviter-hint">
                            <p class="form-hint" id="onboarding-inviter-hint">${t('settings.onboarding.inviterHint')}</p>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="onboarding-whatsapp">
                                ${t('settings.onboarding.whatsapp')} <span class="label-optional">${t('common.optional')}</span>
                            </label>
                            <textarea class="field-textarea" id="onboarding-whatsapp" name="whatsappText" rows="3" maxlength="600" dir="auto"
                                      placeholder="${defaults[I18N.lang] || defaults.ar || ''}" aria-describedby="onboarding-whatsapp-hint">${shown('whatsappText', v.whatsappText || '')}</textarea>
                            <p class="form-hint" id="onboarding-whatsapp-hint">${t('settings.onboarding.whatsappHint')}</p>
                        </div>
                        <fieldset class="onboarding-rules">
                            <legend class="form-label">${t('settings.onboarding.rules')}</legend>
                            <div class="check-row">
                                <input type="checkbox" id="onboarding-rule-women" name="rule" value="no_women_imagery" ${womenRule ? html.raw('checked') : ''}>
                                <div class="check-text">
                                    <label class="check-label" for="onboarding-rule-women">${t('settings.onboarding.ruleWomen')}</label>
                                    <p class="form-hint">${t('settings.onboarding.rulesHint')}</p>
                                </div>
                            </div>
                        </fieldset>
                        ${this.draftSourcesGroup(data.draftSources)}
                        <div class="form-actions">
                            ${UI.button({
                                variant: 'primary', size: 'sm', type: 'submit', icon: 'save',
                                label: t('settings.onboarding.save'), id: 'onboarding-settings-submit',
                            })}
                        </div>
                    </form>
                </div>
            </section>
        `;
    },

    /**
     * What reads a new tenant's public accounts (the profile draft, docs/onboarding/03 §1): the tenant whose connected Instagram account reads other
     * people's profiles, and the YouTube Data API key. The key is a secret and the server never sends it back: only whether one is set, where it
     * comes from and its last four characters. An empty key field means "leave it"; the tick removes it. Nothing is rendered for a server that
     * does not describe them (an older deployment), so the rest of the card works as before.
     */
    draftSourcesGroup(sources) {
        if (!sources || !sources.youtubeApiKey || !sources.discovery) return '';
        const key = sources.youtubeApiKey;
        const discovery = sources.discovery;
        const tenants = Array.isArray(sources.tenants) ? sources.tenants : [];
        const chosen = discovery.source === 'setting' ? discovery.creatorId : '';
        const keyHint = key.set
            ? t(key.source === 'env' ? 'settings.onboarding.ytKeyEnv' : 'settings.onboarding.ytKeySaved', { last4: key.last4 || '••••' })
            : t('settings.onboarding.ytKeyNone');
        return html`
            <fieldset class="onboarding-rules onboarding-sources">
                <legend class="form-label">${t('settings.onboarding.sources.title')}</legend>
                <p class="form-hint mbe-3">${t('settings.onboarding.sources.intro')}</p>
                <div class="form-group">
                    <label class="form-label" for="onboarding-discovery">${t('settings.onboarding.discovery')}</label>
                    <select class="select" id="onboarding-discovery" name="discoveryCreatorId" aria-describedby="onboarding-discovery-hint">
                        <option value="" ${chosen === '' ? html.raw('selected') : ''}>${t('settings.onboarding.discoveryOwner')}</option>
                        ${tenants.map((tenant) => html`<option value="${tenant.id}" ${tenant.id === chosen ? html.raw('selected') : ''}>${tenant.name || tenant.id}${tenant.connected ? '' : html` · ${t('settings.onboarding.notConnected')}`}</option>`)}
                    </select>
                    <p class="form-hint" id="onboarding-discovery-hint">${t('settings.onboarding.discoveryHint')}</p>
                    ${discovery.creatorId && !discovery.connected ? html`<p class="form-hint text-warning" role="status">${t('settings.onboarding.discoveryUnconnected')}</p>` : ''}
                </div>
                <div class="form-group">
                    <label class="form-label" for="onboarding-yt-key">${t('settings.onboarding.ytKey')}</label>
                    <input class="field field-mono" id="onboarding-yt-key" name="youtubeApiKey" type="password" dir="ltr" maxlength="256"
                           autocomplete="new-password" spellcheck="false" placeholder="AIza…" aria-describedby="onboarding-yt-key-hint">
                    <p class="form-hint" id="onboarding-yt-key-hint">${keyHint}</p>
                    <p class="form-hint">${t('settings.onboarding.ytKeyHint')}</p>
                    ${key.set && key.source === 'database' ? html`
                        <div class="check-row">
                            <input type="checkbox" id="onboarding-yt-key-clear" name="clearYoutubeApiKey">
                            <div class="check-text"><label class="check-label" for="onboarding-yt-key-clear">${t('settings.onboarding.ytKeyClear')}</label></div>
                        </div>
                    ` : ''}
                </div>
            </fieldset>
        `;
    },

    showOnboardingError(field, message) {
        const host = document.getElementById('onboarding-settings-error');
        const form = document.getElementById('onboarding-settings-form');
        if (form) UI.clearInvalid(form);
        if (!host) { UI.toast(message, 'error'); return; }
        const stripId = 'onboarding-settings-error-strip';
        host.innerHTML = esc(UI.errorStrip(message, '', stripId));
        UI.icons(host);
        const input = field && this.ONBOARDING_FIELDS[field] ? document.getElementById(this.ONBOARDING_FIELDS[field]) : null;
        if (input) UI.markInvalid(input, stripId);
        else if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async saveOnboardingSettings(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const read = (name) => (data.get(name) || '').toString().trim();
        const host = document.getElementById('onboarding-settings-error');
        if (host) host.innerHTML = '';
        UI.clearInvalid(form);

        // Every field is always sent: an emptied one is a real "back to the default". The rules are an explicit list, so an
        // unticked box is a deliberate "none" and not a missing field. The server checks again and has the last word.
        const payload = {
            inviteTtlDays: read('inviteTtlDays'),
            resetTtlHours: read('resetTtlHours'),
            sessionDays: read('sessionDays'),
            defaultRole: read('defaultRole'),
            inviterName: read('inviterName'),
            whatsappText: read('whatsappText'),
            defaultRules: data.getAll('rule').map((value) => value.toString()),
        };
        // The draft's sources (when the card has them): the reading tenant is always sent (empty is "the owner's tenant"); the key only when typed,
        // or `null` when the tick removes the saved one. A blank key field means "leave it": the saved key is never sent to the page, so never back.
        if (form.elements.discoveryCreatorId) payload.discoveryCreatorId = read('discoveryCreatorId');
        const youtubeKey = read('youtubeApiKey');
        if (youtubeKey) payload.youtubeApiKey = youtubeKey;
        else if (data.get('clearYoutubeApiKey')) payload.youtubeApiKey = null;
        if (payload.whatsappText && !payload.whatsappText.includes('{link}')) {
            this.showOnboardingError('whatsappText', t('settings.onboarding.invalid.whatsappText'));
            return;
        }

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveOnboardingSettings(payload);
            UI.toast(t('settings.onboarding.saved'), 'success');
            await this.refreshCard('onboarding');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            const field = err && err.body && err.body.field;
            const known = field && this.ONBOARDING_FIELDS[field];
            this.showOnboardingError(field, known ? t(`settings.onboarding.invalid.${field}`) : UI.errorText(err).sentence);
        }
    },

    async saveMediaStorage(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const payload = { url: (data.get('url') || '').toString().trim() };
        // A blank key means "leave it" — it is never sent back to the page.
        const key = (data.get('key') || '').toString().trim();
        if (key) payload.key = key;

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveMediaStorage(payload);
            UI.toast(t('settings.media.saved'), 'success');
            await this.refreshCard('storage');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    removeMediaStorage(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.media.removeTitle'),
            body: t('settings.media.removeBody'),
            hint: t('settings.media.removeHint'),
            confirmLabel: t('settings.media.remove'),
            confirmIcon: 'trash-2',
            onConfirm: () => SettingsPage.removeMediaStorageConfirmed(),
        });
    },

    /** A refusal (409: files still in Storage) is shown inside the dialog, which stays open. */
    async removeMediaStorageConfirmed() {
        await API.removeMediaStorage();
        UI.toast(t('settings.media.removed'), 'success');
        await this.refreshCard('storage');
    },

    /**
     * The session lives in localStorage, so the connect flow cannot be a plain
     * link: this asks the server (authenticated) for TikTok's authorise URL,
     * which also sets the single-use state cookie, and only then navigates.
     */
    async connectTikTok(btn) {
        if (!btn || btn.disabled) return;
        const restore = UI.actionBusy(btn);
        if (!restore) return;
        try {
            const { url } = await API.startTikTokConnect();
            window.location.href = url;
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    disconnectTikTok(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.tiktok.disconnectTitle'),
            body: t('settings.tiktok.disconnectBody'),
            hint: t('settings.tiktok.disconnectHint'),
            confirmLabel: t('settings.tiktok.disconnect'),
            confirmIcon: 'unlink',
            onConfirm: () => SettingsPage.disconnectTikTokConfirmed(),
        });
    },

    /**
     * A rejection here is shown inside the confirm dialog, which stays open
     * (Admin.runConfirm) — so no toast of its own on failure.
     */
    async disconnectTikTokConfirmed() {
        await API.disconnectTikTok();
        UI.toast(t('settings.tiktok.disconnected'), 'success');
        await this.refreshCard('tiktok');
    },

    async saveTikTokApp(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const payload = {
            clientKey: (data.get('clientKey') || '').toString().trim(),
            publicBaseUrl: (data.get('publicBaseUrl') || '').toString().trim(),
            // Always sent, as booleans: an unticked box is a real "no", and
            // FormData would otherwise omit it.
            directPostEnabled: data.get('directPostEnabled') === 'on',
            audited: data.get('audited') === 'on',
            profileScopeEnabled: data.get('profileScopeEnabled') === 'on',
        };
        // A blank secret means "leave it", not "clear it" — it is never sent
        // back to the page, so the field is always blank on load.
        const secret = (data.get('clientSecret') || '').toString().trim();
        if (secret) payload.clientSecret = secret;
        const verifyName = (data.get('verificationFilename') || '').toString().trim();
        const verifyContent = (data.get('verificationContent') || '').toString().trim();
        if (verifyContent) {
            payload.verificationFilename = verifyName;
            payload.verificationContent = verifyContent;
        }

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveTikTokAppSettings(payload);
            UI.toast(t('settings.tiktok.app.saved'), 'success');
            await this.refreshCard('tiktok-app');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    /**
     * Explainers: the provider's account, token and caps. A blank token means "keep it" (it is never sent back, so the field is always
     * blank on load), and a failure is read as its sentence, never as the server's raw text.
     */
    async saveExplainers(form, event) {
        event.preventDefault();
        const val = (name) => String((form.elements[name] && form.elements[name].value) || '').trim();
        const refuse = (message, field) => {
            UI.toast(message, 'error');
            const el = form.elements[field];
            if (el && typeof el.focus === 'function') el.focus();
        };
        // The server's own rules (provider.ts, cloudflare.ts), checked first so a typo is said in the interface language and no request is made.
        const L = this.EXPLAINERS_LIMITS;
        const account = val('account_id');
        if (!account) return refuse(t('settings.explainers.accountMissing'), 'account_id');
        if (!L.ACCOUNT_ID.test(account)) return refuse(t('settings.explainers.accountInvalid', { min: UI.formatNumber(L.ACCOUNT_MIN), max: UI.formatNumber(L.ACCOUNT_MAX) }), 'account_id');
        const payload = { account_id: account };
        const token = val('token');
        // Nothing saved yet: the first save needs the token. After that a blank one keeps what is stored.
        if (!token && !(form.dataset && form.dataset.saved === 'true')) return refuse(t('settings.explainers.tokenMissing'), 'token');
        if (token) {
            if (/\s/.test(token) || token.length < L.TOKEN_MIN || token.length > L.TOKEN_MAX) {
                return refuse(t('settings.explainers.tokenInvalid', { min: UI.formatNumber(L.TOKEN_MIN), max: UI.formatNumber(L.TOKEN_MAX) }), 'token');
            }
            payload.token = token;
        }
        if (val('daily_cap') !== '') {
            const cap = Number(val('daily_cap'));
            if (!Number.isInteger(cap) || cap < 0 || cap > L.CAP_MAX) return refuse(t('settings.explainers.capInvalid', { min: UI.formatNumber(0), max: UI.formatNumber(L.CAP_MAX) }), 'daily_cap');
            payload.daily_cap = cap;
        }
        if (val('units_per_picture') !== '') {
            const units = Number(val('units_per_picture'));
            if (!Number.isFinite(units) || units <= 0 || units > L.UNITS_MAX) return refuse(t('settings.explainers.unitsInvalid', { max: UI.formatNumber(L.UNITS_MAX) }), 'units_per_picture');
            payload.units_per_picture = units;
        }
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.saveAdminExplainersProvider(payload);
            UI.toast(t('settings.explainers.saved'), 'success');
            await this.refreshCard('explainers');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            // A refusal of the fields names every problem it found; its `error` line only counts them ("3 problems with the provider settings.").
            const problems = err && err.body && Array.isArray(err.body.problems) ? err.body.problems.filter((p) => typeof p === 'string' && p) : [];
            UI.toast(problems.length > 1 ? problems.join(' ') : UI.errorLine(err), 'error');
        }
    },

    /** Draws one 256 px test picture with what is saved, and says how it went where the button is. */
    async testExplainers(btn) {
        const out = document.getElementById('explainers-test-result');
        const say = (text, ok) => {
            if (!out) return;
            out.textContent = text;
            out.className = `form-hint ${ok ? 'text-success' : 'text-warning'}`;
        };
        const restore = UI.actionBusy(btn, t('settings.explainers.testing'));
        if (!restore) return;
        try {
            const res = await API.testAdminExplainersProvider();
            if (res && res.ok) {
                say(t('settings.explainers.testOk', { ms: UI.formatNumber(Number(res.ms) || 0) }), true);
            } else {
                const said = UI.errorText(UI.failureError(res && res.error)).sentence;
                say(t('settings.explainers.testFail', { error: said }), false);
            }
        } catch (err) {
            say(t('settings.explainers.testFail', { error: UI.errorLine(err) }), false);
        } finally {
            restore();
        }
    },

    /** The switch applies the moment it is touched (it is not in the form), and goes back to what it was when the server refuses. */
    async toggleExplainers(box) {
        const tenantId = this.explainersTenantId();
        if (!box || !tenantId) return;
        const on = box.checked;
        box.disabled = true;
        try {
            await API.setAdminExplainersEnabled({ tenant_id: tenantId, enabled: on });
            UI.toast(t(on ? 'settings.explainers.switchedOn' : 'settings.explainers.switchedOff'), 'success');
            this.markSwitchSaved(box);
        } catch (err) {
            box.checked = !on;
            UI.toast(UI.errorLine(err), 'error');
        } finally {
            box.disabled = false;
        }
    },

    /**
     * Both token forms were unguarded: submit twice on a cold serverless start
     * and the second POST overwrote the first with the same credential — or,
     * worse, raced the extend endpoint. `UI.formBusy` disables the button and
     * returns null if it was ALREADY disabled, which is the double-submit.
     */
    async handleWebhookTokenUpdate(form, event) {
        event.preventDefault();
        const token = (new FormData(form).get('token') || '').toString().trim();
        if (!token) return;

        // Captured BEFORE the button is disabled: disabling the focused element
        // blurs it, so by the time render() runs there is nothing to remember.
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return; // a submit is already in flight

        try {
            const result = await API.updateWebhookToken(token);
            UI.toast(result.message || t('settings.webhookSaved'), 'success');
            // render() replaces the form, so the restore would be writing to a
            // detached button — and it must not run before the re-render puts
            // a fresh, enabled one on screen.
            await this.refreshCard('webhook');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    async handleTokenUpdate(form, event) {
        event.preventDefault();
        const token = (new FormData(form).get('token') || '').toString().trim();
        if (!token) return;

        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return; // a submit is already in flight

        try {
            const result = await API.updateToken(token);
            UI.toast(t('settings.tokenUpdated', {
                date: result.expiresAt ? UI.formatDay(result.expiresAt) : t('common.never'),
            }));
            await this.refreshCard('token');
            UI.restoreFocus(focus);
        } catch (err) {
            restore();
            UI.toast(UI.errorText(err).sentence, 'error');
        }
    },

    /**
     * Ask first, in the product's own dialog — and NOT in red.
     *
     * Extending the token is consequential enough to confirm but destroys
     * nothing, so it passes tone: 'primary'. The hint carries the part that is
     * genuinely not obvious: Meta does not revoke the existing token when it
     * issues a new one.
     */
    extendToken(btn) {
        if (!btn || btn.disabled) return;
        Admin.confirm({
            title: t('settings.extendTitle'),
            body: t('settings.extendConfirm'),
            hint: t('settings.extendHint'),
            confirmLabel: t('settings.extend'),
            confirmIcon: 'key-round',
            tone: 'primary',
            onConfirm: () => SettingsPage.extendTokenConfirmed(btn),
        });
    },

    async extendTokenConfirmed(btn) {
        // Same reason as the two forms: disabling it blurs it, so the token is
        // taken first. `UI.actionBusy` replaces the hand-rolled version, which
        // set no `aria-busy` and called `buttonSpinner()` with no argument —
        // that falls back to "Loading", so the button both changed its label to
        // something meaningless and grew wide enough to shove the expiry line
        // beside it sideways. actionBusy keeps the button's own name for
        // assistive technology and pins the width it already had.
        const focus = UI.captureFocus(document.getElementById('page-container'));
        const restore = UI.actionBusy(btn);
        if (!restore) return; // already in flight

        try {
            await API.request('/settings/token/extend', { method: 'POST' });
            UI.toast(t('settings.extended'), 'success');
            await this.refreshCard('token');
            UI.restoreFocus(focus);
        } catch (err) {
            console.error(err);
            UI.toast(UI.errorText(err).sentence, 'error');
            restore();
        }
    },
};

UI.registerActions('settings', {
    render: () => SettingsPage.render(),
    recheck: () => SettingsPage.recheck(),
    openCard: (el) => SettingsPage.openCard(el && el.dataset ? el.dataset.card : ''),
    goConnect: () => SettingsPage.goConnect(),
    extendToken: (el) => SettingsPage.extendToken(el),
    handleTokenUpdate: (el, e) => SettingsPage.handleTokenUpdate(el, e),
    handleWebhookTokenUpdate: (el, e) => SettingsPage.handleWebhookTokenUpdate(el, e),
    connectTikTok: (el) => SettingsPage.connectTikTok(el),
    disconnectTikTok: (el) => SettingsPage.disconnectTikTok(el),
    saveTikTokApp: (el, e) => SettingsPage.saveTikTokApp(el, e),
    connectYouTube: (el) => SettingsPage.connectYouTube(el),
    disconnectYouTube: (el) => SettingsPage.disconnectYouTube(el),
    saveYouTubeApp: (el, e) => SettingsPage.saveYouTubeApp(el, e),
    saveExplainers: (el, e) => SettingsPage.saveExplainers(el, e),
    testExplainers: (el) => SettingsPage.testExplainers(el),
    toggleExplainers: (el) => SettingsPage.toggleExplainers(el),
    readYouTubeJson: (el) => SettingsPage.readYouTubeJson(el),
    saveMediaStorage: (el, e) => SettingsPage.saveMediaStorage(el, e),
    setMediaBackend: (el) => SettingsPage.setMediaBackend(el),
    setMediaDirect: (el) => SettingsPage.setMediaDirect(el),
    saveR2Storage: (el, e) => SettingsPage.saveR2Storage(el, e),
    saveR2Limits: (el, e) => SettingsPage.saveR2Limits(el, e),
    copyToR2: (el) => SettingsPage.copyToR2(el),
    removeR2Storage: (el) => SettingsPage.removeR2Storage(el),
    copyR2Cors: () => SettingsPage.copyR2Cors(),
    toggleMediaCleanup: (el) => SettingsPage.toggleMediaCleanup(el),
    cleanUpMedia: (el) => SettingsPage.cleanUpMedia(el),
    removeMediaStorage: (el) => SettingsPage.removeMediaStorage(el),
    testWebhook: (el) => SettingsPage.testWebhook(el),
    previewDirectPost: (el) => SettingsPage.previewDirectPost(el),
    previewWhatsapp: (el) => SettingsPage.previewWhatsapp(el),
    saveSiteSettings: (el, e) => SettingsPage.saveSiteSettings(el, e),
    saveAutoArchive: (el, e) => SettingsPage.saveAutoArchive(el, e),
    saveNotify: (el, e) => SettingsPage.saveNotify(el, e),
    saveMonitoring: (el, e) => SettingsPage.saveMonitoring(el, e),
    saveFollowup: (el, e) => SettingsPage.saveFollowup(el, e),
    followupInput: (el) => SettingsPage.followupInput(el && el.closest ? (el.closest('form') || el) : el),
    removeMonitoringPing: (el) => SettingsPage.removeMonitoringPing(el),
    saveAds: (el, e) => SettingsPage.saveAds(el, e),
    clearAdsToken: (el) => SettingsPage.clearAdsToken(el),
    testAdsConnection: (el) => SettingsPage.testAdsConnection(el),
    setAdsSpendCap: (el, e) => SettingsPage.setAdsSpendCap(el, e),
    clearAdsSpendCap: (el) => SettingsPage.clearAdsSpendCap(el),
    saveAdsAlerts: (el, e) => SettingsPage.saveAdsAlerts(el, e),
    saveAdsSwitches: (el, e) => SettingsPage.saveAdsSwitches(el, e),
    testAdsAlerts: (el) => SettingsPage.testAdsAlerts(el),
    testNotify: (el) => SettingsPage.testNotify(el),
    removeNotifyToken: (el) => SettingsPage.removeNotifyToken(el),
    testNotifyEmail: (el) => SettingsPage.testNotifyEmail(el),
    removeNotifyEmailKey: (el) => SettingsPage.removeNotifyEmailKey(el),
    saveOnboardingSettings: (el, e) => SettingsPage.saveOnboardingSettings(el, e),
    teamInvite: () => Admin.report(SettingsPage.teamInvite()),
    teamReset: (el) => Admin.report(SettingsPage.teamReset(el)),
    teamRole: (el) => Admin.report(SettingsPage.teamRole(el)),
    teamRemove: (el) => SettingsPage.teamRemove(el),
    signOutEverywhere: () => SettingsPage.signOutEverywhere(),
});
