/**
 * Posts Scheduler — create, schedule and publish to Instagram & Facebook.
 *
 * ─── Two honesty problems this screen had ───────────────────────────────────
 *
 * 1. THE MINUTE IS A LIE. `vercel.json` runs one cron a day at 00:00 UTC (a
 *    Hobby-plan limit) and it is the only thing that publishes anything today,
 *    so a `datetime-local` accepting 14:35 promises what the backend cannot
 *    deliver. The field stays — the API takes a full ISO timestamp and the date
 *    genuinely matters — but underneath it the form computes and shows the run
 *    the post will ACTUALLY go out on, live, as the operator picks a time.
 *    `publishWindow()` below carries that, and the evidence for it; a frequent
 *    sweep has been claimed by two documents and has never once run.
 *
 * 2. THE THUMBNAIL WAS A FOOTNOTE. `cover_url` is supported end to end, and
 *    without it Instagram thumbnails a reel from frame 0 — a black tile for
 *    any video that fades up from black, which is the entire reason the field
 *    exists. It is now a titled step with a side-by-side preview of the two
 *    tiles: the frame the platform would pick, and the cover chosen instead.
 *
 * ─── Three more, found by the live walkthrough of 2026-10-19 (UX US1) ───────
 *
 * 3. RED THAT NEEDED NOTHING. Four posts parked on purpose (two "failed", two held,
 *    all for 2027-01-01) sat in "Needs attention" on this screen and on Today with
 *    no way out. Archive (`archived_at`, v45) is the way out: reversible, so there
 *    is no question first and an Undo after (constitution III, FR-094), and an
 *    archived post is listed under "Archived", never in "Needs attention", and
 *    never published by the sweep.
 *
 * 4. A PROMISE OF MINUTES ON A POST FOR JANUARY. A card said "within about 5
 *    minutes" for a post scheduled months ahead, and went on saying it for one
 *    that was hours late. A card now states a fact and a next step, never a
 *    number of minutes: the time (weekday, date, clock, city), and for a post past
 *    its time by more than the grace, "Overdue" with Publish now.
 *
 * 5. THE ZONE WAS THE BROWSER'S. A card's time was formatted in whatever zone the
 *    browser was in. It is the tenant's now, the same one Studio and the Monteur
 *    read (`studio_settings.schedule.timezone`, shared through `UI.setZone`), and
 *    it names the city so "19:00" is never ambiguous.
 */
const PostsPage = {
    activeTab: 'scheduled', // 'scheduled' or 'live'
    posts: [],
    livePosts: [],
    scheduledError: null,
    liveError: null,
    /**
     * The Published feed is read when it is first opened, not with the queue: `GET /posts/live` asks Meta and took ~3 s, and the
     * queue (what the owner came for) waited for it. `liveLoaded` is false until it has answered (or failed); `render()` resets it,
     * so a refresh after a publish reads the feed again if the tab is open.
     */
    liveLoaded: false,
    liveLoading: false,
    publishError: null,
    /**
     * The tenant's TikTok connection summary (GET /tiktok/connection), or null
     * when it could not be read. Only ever decides what the composer OFFERS —
     * the server refuses a TikTok post without a connection regardless.
     */
    tiktok: null,
    /**
     * Boost (Meta ads), the tenant OWNER's. `settings` is GET /ads/settings when it says `configured`, else null: with null there is no Boost button
     * anywhere on this screen (a 403, a deployment without the route, and a half-set-up account all look the same here, silently). `boosts` is
     * GET /ads/boosts. `checked`: settings are asked once per visit (`destroy()` forgets it), the list on every render.
     */
    ads: { settings: null, boosts: [], checked: false },

    /**
     * Direct Post composer state, per open modal. `tiktokCreator` is the live
     * GET /tiktok/creator-info answer — `{ status: 'loading'|'ready'|'error',
     * data?, error? }` — fetched when TikTok becomes a target, never at page
     * load, because TikTok's guidelines want the account's CURRENT limits.
     * `_ttChoices` is what the operator has picked so far, kept outside the DOM
     * so the panel can be re-rendered from it; `_ttDurationSec` is read off the
     * preview `<video>`'s metadata.
     */
    tiktokCreator: null,
    /**
     * This post's delivery when the account can do both (until TikTok approves the app):
     * 'direct' | 'inbox', or '' before the operator has chosen. There is no default — a
     * private direct post and an inbox draft are different outcomes, so the operator picks.
     */
    _ttDelivery: '',
    _ttChoices: null,
    _ttDurationSec: null,
    _ttSeq: 0,
    /**
     * A photo post (single image or carousel) to TikTok, rather than a video: no Duet or
     * Stitch, an "Auto-add music" switch, and a title. Follows the type select.
     */
    _ttPhoto: false,
    /**
     * The TikTok title of a photo post. It follows the caption's first line until the
     * operator types in it (`_ttTitleTouched`), and emptying it hands it back to the caption.
     */
    _ttTitle: '',
    _ttTitleTouched: false,

    /**
     * Carousel slides, per open modal: `main` is the post's own images, `tiktok` the
     * optional 9:16 set for the "Also send to TikTok" sibling. Each slide is
     * `{ id, file, name, url, thumb, status, error }`, where status is one of
     * queued | preparing | uploading | ready | failed. Order in the array is slide order.
     * `_slideSeq` retires every upload a closed modal left running.
     */
    _slides: null,
    _slideSeq: 0,
    _slideCounter: 0,
    _slideQueue: [],
    _slideActive: 0,
    _slideBatch: null,

    /**
     * Guards the write against landing after the operator has navigated away.
     * This page settles two requests and then writes the whole container;
     * `#page-container` is refilled rather than replaced, so a late
     * `renderLayout()` painted the queue into whatever page had replaced this
     * one. Same `_seq`/`live()` shape as OverviewPage.
     */
    _seq: 0,

    /**
     * The queue's own refresh. A PUBLISHING / PROCESSING / IN_INBOX row, or a
     * PENDING one whose publish window has closed, is a row the server is about
     * to change under the operator; while one exists the queue is re-read every
     * 15s (never on a hidden tab), and only the queue grid is repainted, with
     * focus kept by key — the same `_seq`-guarded interval Studio's status bar uses.
     */
    _pollTimer: null,
    _refreshing: false,
    QUEUE_POLL_MS: 15000,
    /** A row still in flight (publishing, processing, in TikTok's inbox) this long after its time no longer keeps the queue's poll alive. */
    STALE_IN_FLIGHT_MS: 2 * 24 * 60 * 60 * 1000,
    /** The address whose `?filter=needs-you` has already been acted on, so a repaint of the same page does not scroll again. */
    _filterHandled: '',
    /** A TikTok video in the creator's inbox this long is a draft waiting for the owner: `TIKTOK_DRAFT_DAYS` in src/services/attention.ts, restated here because this is a lazily loaded module. A test pins both. */
    TIKTOK_DRAFT_MS: 3 * 24 * 60 * 60 * 1000,
    /** Whether the "Done" group is unfolded; kept across repaints, closed to begin with. */
    _doneOpen: false,
    /**
     * How much of a long list is drawn (QA-01, DW-S3): the queue held 326 cards, 231 `<video>` and 275 `<img>`. Upcoming draws the next
     * `UPCOMING_DAYS` days, Done and Archived the first `PAGE_STEP`; "Show more" adds `PAGE_STEP` at a time. `_extra` is what the owner has
     * asked for beyond that, per group, kept across repaints (the 15 s poll) and reset on a tenant switch. The group's chip still counts all.
     */
    UPCOMING_DAYS: 14,
    UPCOMING_MIN: 5,
    PAGE_STEP: 30,
    _extra: { upcoming: 0, done: 0, archived: 0 },
    /**
     * Which part of the queue is showing: 'active' (Upcoming, Needs attention, Done) or 'archived' (what the owner put away). Kept across
     * repaints and refreshes; a tenant switch starts on 'active'. Archived rows are never in the first.
     */
    queueView: 'active',
    /**
     * A PENDING post this long past its time is overdue: the sweeps run every few minutes, so less than this is just waiting for the next
     * one. One number for the queue, Today's attention items and the Overview alert: it is `OVERDUE_GRACE_MINUTES` in
     * src/services/attention.ts and `OverviewPage.OVERDUE_GRACE_MS`, restated here because this is a lazily loaded module. A test pins all three.
     */
    OVERDUE_GRACE_MS: 15 * 60 * 1000,
    /** Per-browser memory: the last platform and type a post was created with. Colons: not an i18n key. */
    PREFS_KEY: 'posts:prefs',
    /** Instagram's caption limit, counted in UTF-16 units as Studio's counters count. */
    IG_CAPTION_MAX: 2200,
    /** The first comment's limit (Instagram's, the stricter): the server checks it too. */
    FIRST_COMMENT_MAX: 2200,

    destroy() {
        this._seq++;
        this._filterHandled = '';
        this.stopQueuePoll();
        this.ads.checked = false;
    },

    /** Is this `render()` still the one on screen? */
    isLive(seq) {
        return seq === this._seq && !!document.getElementById('page-container');
    },

    /** Tenant switch: queue, live grid and error panels are all tenant-scoped. */
    resetTenantState() {
        this.posts = [];
        this._extra = { upcoming: 0, done: 0, archived: 0 };
        this.livePosts = [];
        this.liveLoaded = false;
        this.liveLoading = false;
        this.scheduledError = null;
        this.liveError = null;
        this.publishError = null;
        this.tiktok = null;
        this.commentSettings = null;
        this.ads = { settings: null, boosts: [], checked: false };
        this.queueView = 'active';
        // The zone is the tenant's: the next tenant's is read again by `render()`, and until it is, times are in the browser's.
        UI.setZone('');
        this._ttSeq++;
        this.tiktokCreator = null;
        this._ttChoices = null;
        this._ttDurationSec = null;
        this._ttPhoto = false;
        this._ttTitle = '';
        this._ttTitleTouched = false;
        this.resetSlides(null);
    },

    /**
     * Platform → allowed post types.
     *  - `reel` is deliberately absent: `video` maps to /videos on Facebook and
     *    to a REELS container on Instagram, so it covers both. See CLAUDE.md.
     *  - `story` is Instagram-only — Facebook page stories need the two-step
     *    /photo_stories + /video_stories upload the backend does not implement,
     *    so platform="both" cannot offer it either.
     *  - `feed` (text/link) is Facebook-only.
     *  - `carousel` is 2-10 images on Instagram/Facebook and 2-35 as a TikTok
     *    photo post; TikTok also takes a single `image`. `both` still means
     *    Instagram + Facebook; TikTok is its own row (see "Also send to TikTok").
     */
    POST_TYPES: [
        { value: 'image', labelKey: 'posts.type.image', platforms: ['instagram', 'facebook', 'both', 'tiktok'] },
        { value: 'carousel', labelKey: 'posts.type.carousel', platforms: ['instagram', 'facebook', 'both', 'tiktok'] },
        { value: 'video', labelKey: 'posts.type.video', platforms: ['instagram', 'facebook', 'both', 'tiktok', 'youtube'] },
        { value: 'story', labelKey: 'posts.type.story', platforms: ['instagram'] },
        { value: 'feed', labelKey: 'posts.type.feed', platforms: ['facebook'] },
    ],

    /** Can `type` be posted to `platform`? The one reading of the matrix above. */
    typeAllowedOn(type, platform) {
        const entry = this.POST_TYPES.find((x) => x.value === type);
        return !!(entry && entry.platforms.includes(platform));
    },

    /** A photo post — one image or a carousel — as opposed to a video, a story or text. */
    isPhotoType(type) {
        return type === 'image' || type === 'carousel';
    },

    skeleton() {
        return html`
            ${Motion.toolbar()}
            ${Motion.cardGrid(3, 4)}
            ${Motion.busy()}
        `;
    },

    async render() {
        const container = document.getElementById('page-container');
        if (!container) return;

        const seq = ++this._seq;
        const alive = () => this.isLive(seq);
        // A full render owns the queue from here; the poll restarts below if it is still needed.
        this.stopQueuePoll();

        // Already up on a navigation; scheduled behind a 150ms gate on an
        // in-place refresh, so a fast response never flashes a skeleton.
        const gate = Motion.beginLoad(container, () => this.skeleton());

        // The Published feed is not asked for here (see `liveLoaded`): the queue is drawn as soon as it answers.
        this.liveLoaded = false;
        this.liveLoading = false;
        // A workspace without TikTok or Ads is not asked about them: the server would only refuse (404 MODULE_OFF), which the shell
        // reads as "a module went off". No `modules` in the session (an older server) means every module is on, so nothing changes there.
        const has = (id) => typeof App === 'undefined' || typeof App.hasModule !== 'function' || App.hasModule(id);
        const [scheduled, tiktok, studio] = await Promise.allSettled([
            API.getScheduledPosts(),
            has('tiktok') ? API.getTikTokConnection() : Promise.resolve(null),
            API.getStudioSettings(),
            // Never rejects: no Boost is the answer to every failure.
            has('ads') ? this.loadAds() : Promise.resolve(),
        ]);
        if (!alive()) return;
        gate.done();

        // The tenant's zone, from the settings Studio and the Monteur read it from. Not an error panel either: without it times are
        // shown in the browser's zone, which the card names, so they are still unambiguous.
        this.shareZone(studio);

        // A failed fetch is an error, not an empty queue. Rendering the cheerful
        // "No Scheduled Posts" state for a 500 invited the creator to recreate
        // posts that already exist.
        if (scheduled.status === 'fulfilled') {
            this.posts = Array.isArray(scheduled.value) ? scheduled.value : [];
            this.scheduledError = null;
        } else {
            this.posts = [];
            this.scheduledError = scheduled.reason;
        }

        this.livePosts = [];
        this.liveError = null;

        // Not an error panel of its own: without it the composer simply does
        // not offer TikTok, and Settings is where a broken connection is shown.
        this.tiktok = tiktok.status === 'fulfilled' ? tiktok.value : null;

        // `#/posts?filter=needs-you` (the link in Today's items) opens the queue on the group that needs the owner.
        const wantsNeedsYou = this.wantsNeedsYou();
        if (wantsNeedsYou) { this.activeTab = 'scheduled'; this.queueView = 'active'; }

        this.renderLayout();
        this.syncQueuePoll(seq);
        if (this.activeTab === 'scheduled') {
            Motion.announce(`${t('posts.tabQueue')} — ${UI.formatNumber(this.posts.length)}`);
            if (wantsNeedsYou) this.focusNeedsYou();
        } else {
            // The feed tab was the one open: its read starts now, after the queue is already on screen.
            this.ensureLive();
        }
    },

    /** Is the address asking for the "Needs you" group, and has this address not been acted on yet? */
    wantsNeedsYou() {
        if (typeof App === 'undefined' || typeof App.hashParam !== 'function') return false;
        if (String(App.hashParam('filter') || '') !== 'needs-you') return false;
        const address = String(location.hash || '');
        if (this._filterHandled === address) return false;
        this._filterHandled = address;
        return true;
    },

    /** Scroll to the "Needs you" group and put focus on its heading; with nothing in it, say so instead of leaving the owner at the top wondering. */
    focusNeedsYou() {
        const heading = document.getElementById('posts-group-attention-title');
        if (!heading) {
            UI.toast(t('posts.needsYou.none'));
            return;
        }
        heading.scrollIntoView({ block: 'start' });
        if (typeof heading.focus === 'function') heading.focus({ preventScroll: true });
    },

    /** Read the Published feed once per render, the first time it is wanted, and paint it when it answers. */
    async ensureLive() {
        if (this.liveLoaded || this.liveLoading) return;
        const seq = this._seq;
        this.liveLoading = true;
        let live;
        try {
            [live] = await Promise.allSettled([API.getLivePosts()]);
        } finally {
            this.liveLoading = false;
        }
        // A render or a tenant switch since the request left owns the feed now: its answer is not this one's.
        if (!this.isLive(seq)) return;
        if (live.status === 'fulfilled') {
            this.livePosts = Array.isArray(live.value) ? live.value : [];
            this.liveError = null;
        } else {
            this.livePosts = [];
            this.liveError = live.reason;
        }
        this.liveLoaded = true;
        if (this.activeTab === 'live') {
            this.renderLayout();
            Motion.announce(`${t('posts.tabLive')} — ${UI.formatNumber(this.livePosts.length)}`);
        }
    },

    /**
     * Tell the shared tenant zone what Studio's settings carry (`schedule.timezone`, the mirror of the profile's `identity.timezone`):
     * the same source Studio and the Monteur read, so a time means the same on every screen. `result` is a settled `API.getStudioSettings()`.
     * A failed read, or settings with no zone, leaves the zone as it was.
     */
    shareZone(result) {
        if (!result || result.status !== 'fulfilled') return;
        const settings = result.value && result.value.settings;
        const zone = settings && settings.schedule && settings.schedule.timezone;
        if (zone) UI.setZone(zone);
    },

    // ─── The queue's own refresh ─────────────────────────────────────────────
    /** Is any row about to change under the operator? Pure: `now` is injectable for the test. */
    queueNeedsPoll(posts, now) {
        const at = typeof now === 'number' ? now : Date.now();
        return (Array.isArray(posts) ? posts : []).some((post) => {
            // An archived row is put away: it is not about to change, and nothing here should keep a poll alive for it.
            if (this.isArchived(post)) return false;
            const status = post && post.status;
            if (status === 'PUBLISHING' || status === 'PROCESSING' || status === 'IN_INBOX') {
                // A TikTok draft can wait in the inbox for weeks until it is posted by hand. Past two days it keeps no 15 s repaint alive: each
                // repaint rebuilt every card, and with it every video the browser had loaded (22 GB of storage downloads in Oct–Nov 2026).
                const since = new Date(post.scheduled_time).getTime();
                return Number.isNaN(since) || at - since < this.STALE_IN_FLIGHT_MS;
            }
            if (status !== 'PENDING') return false;
            // The window promised for the requested time, measured FROM that time:
            // asked as of now, an overdue row always gets a fresh window that has
            // not closed yet, so it would never count as late.
            const requested = new Date(post.scheduled_time).getTime();
            if (Number.isNaN(requested)) return false;
            const win = this.publishWindow(post.scheduled_time, requested);
            return !!(win && win.until.getTime() <= at);
        });
    },

    syncQueuePoll(seq) {
        if (!this.isLive(seq) || this.scheduledError || !this.queueNeedsPoll(this.posts)) {
            this.stopQueuePoll();
            return;
        }
        if (this._pollTimer) return;
        this._pollTimer = setInterval(() => {
            if (!this.isLive(seq)) { this.stopQueuePoll(); return; }
            // A hidden tab asks nothing; the next visible tick catches up.
            if (document.visibilityState === 'hidden' || document.hidden === true) return;
            this.refreshQueue(seq);
        }, this.QUEUE_POLL_MS);
    },

    stopQueuePoll() {
        if (this._pollTimer) clearInterval(this._pollTimer);
        this._pollTimer = null;
    },

    /**
     * Re-read the queue and repaint only its grid. One request at a time: a slow
     * answer must not stack behind the next tick. The poll says so only when a
     * row's status actually moved, so it never chatters at a screen reader.
     *
     * A failed re-read leaves the queue on screen as it was — it says nothing new
     * about the rows, and one dropped request must not swap the whole queue for an
     * error panel. The poll simply tries again; the Refresh button says why.
     */
    async refreshQueue(seq, opts) {
        if (this._refreshing) return false;
        this._refreshing = true;
        const manual = !!(opts && opts.manual);
        const before = new Map(this.posts.map((p) => [String(p.id), String(p.status)]));
        try {
            const [scheduled] = await Promise.allSettled([API.getScheduledPosts()]);
            if (!this.isLive(seq)) return false;
            if (scheduled.status !== 'fulfilled') {
                const reason = scheduled.reason;
                if (manual) UI.toast(t('posts.refreshFailed', { message: UI.errorText(reason || new Error(t('error.unexpected'))).sentence }), 'error');
                return false;
            }
            this.posts = Array.isArray(scheduled.value) ? scheduled.value : [];
            this.scheduledError = null;
            if (this.activeTab === 'scheduled') this.repaintQueue();
            const moved = this.posts.some((p) => before.has(String(p.id)) && before.get(String(p.id)) !== String(p.status));
            if (moved || manual) Motion.announce(`${t('posts.queueUpdated')} ${t('posts.tabQueue')} — ${UI.formatNumber(this.posts.length)}`);
            return true;
        } finally {
            this._refreshing = false;
            this.syncQueuePoll(seq);
        }
    },

    /**
     * The queue grid alone, in place, with focus put back on the control it was on. `fallbackKey` is where focus goes when that control
     * is gone (the Archive button of a card that has just left the list).
     */
    repaintQueue(fallbackKey) {
        const host = document.getElementById('posts-queue');
        if (!host) return;
        const done = document.getElementById('posts-done');
        if (done) this._doneOpen = !!done.open;
        const focus = UI.captureFocus(host);
        host.innerHTML = esc(this.renderScheduledQueue());
        UI.icons(host);
        this.hydratePosters(host);
        UI.revealClipped(host);
        UI.restoreFocus(focus, fallbackKey);
        this.wireErrorHost(host);
    },

    /** The toolbar's Refresh: busy while the queue is re-read, whichever tab is showing. */
    async refresh(el) {
        const restore = UI.actionBusy(el);
        if (!restore) return;
        try {
            await this.refreshQueue(this._seq, { manual: true });
        } finally {
            restore();
        }
    },

    /** Error panels own their Retry wiring (no inline handlers). */
    wireErrorHost(root) {
        const errorHost = root && typeof root.querySelector === 'function' ? root.querySelector('[data-error-host]') : null;
        if (errorHost) {
            UI.renderError(errorHost, JSON.parse(errorHost.dataset.errorOptions), () => this.render());
        }
    },

    renderLayout() {
        const container = document.getElementById('page-container');
        if (!container) return;
        const focus = UI.captureFocus(container);
        const done = document.getElementById('posts-done');
        if (done) this._doneOpen = !!done.open;

        container.innerHTML = esc(html`
            ${this.publishError ? this.renderPublishErrorPanel() : ''}
            <div class="page-toolbar">
                <!-- This declared role="tablist" + role="tab" + aria-selected
                     with no role="tabpanel", no aria-controls and no arrow-key
                     handling, so it promised a widget it did not implement: a
                     screen-reader user was told "tab, 1 of 2" and then arrow
                     keys did nothing. Two segmented BUTTONS with aria-pressed
                     is what this control actually is. -->
                <div class="segmented" role="group" aria-label="${t('nav.posts')}">
                    ${this.tabButton('scheduled', 'calendar', t('posts.tabQueue'))}
                    ${this.tabButton('live', 'instagram', t('posts.tabLive'))}
                </div>
                <div class="toolbar-actions">
                    <!-- Re-reads the queue, so it is offered only where the queue is shown. -->
                    ${this.activeTab === 'scheduled' ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('posts.refresh'),
                        action: 'posts:refresh', id: 'posts-refresh',
                    }) : ''}
                    ${UI.button({
                        variant: 'primary', size: 'sm', icon: 'plus', label: t('posts.new'),
                        action: 'posts:showCreateModal', id: 'posts-new',
                    })}
                </div>
            </div>

            <div id="posts-content-container">
                <!-- The only structure below the page <h1> on this screen. -->
                <h2 class="sr-only">${this.activeTab === 'scheduled' ? t('posts.tabQueue') : t('posts.tabLive')}</h2>
                ${this.activeTab === 'scheduled'
                    ? html`<div id="posts-queue">${this.renderScheduledQueue()}</div>`
                    : this.renderLiveFeed()}
            </div>
        `);

        UI.icons(container);
        this.hydratePosters(container);
        UI.revealClipped(container);
        // Switching tabs used to throw the operator out of the control they
        // were using, because the whole toolbar is rebuilt with the content.
        UI.restoreFocus(focus);
        this.wireErrorHost(container);
    },

    /**
     * One half of the segmented control.
     *
     * Written once rather than twice because the two halves have to stay in
     * step: the selected one is primary and the other is ghost, and `aria-pressed`
     * has to agree with that on BOTH — a segmented control where only the active
     * half carries the state is announced as one pressed toggle beside one
     * ordinary button, which is not what it is.
     *
     * Deliberately NOT `UI.button`. The factory has no `aria-pressed` option,
     * and routing one through its `data` map emits `data-aria-pressed` — a
     * silently inert attribute that would have undone the fix this control
     * already carries. A primitive that does not cover a case is a reason to
     * write the markup, not a reason to launder the attribute through the
     * nearest option that compiles.
     */
    tabButton(tab, icon, label) {
        const active = this.activeTab === tab;
        return html`
            <button type="button" id="posts-tab-${tab}"
                    aria-pressed="${active ? 'true' : 'false'}"
                    class="btn btn-sm btn-ghost"
                    data-action="posts:switchTab" data-tab="${tab}">
                <i data-lucide="${icon}" aria-hidden="true"></i> ${label}
            </button>
        `;
    },

    renderPublishErrorPanel() {
        return html`
            <div class="publish-error-panel" role="alert">
                <div class="publish-error-head">
                    <i data-lucide="alert-triangle" aria-hidden="true"></i>
                    <h3>${t('posts.publishFailedTitle')}</h3>
                    <button type="button" class="modal-close" data-action="posts:dismissPublishError"
                            aria-label="${t('posts.dismissError')}">
                        <i data-lucide="x" aria-hidden="true"></i>
                    </button>
                </div>
                <p class="publish-error-message" dir="auto">${this.publishError.message}</p>
                ${this.publishError.raw ? UI.failureDetails(this.publishError.raw) : ''}
                <p class="publish-error-hint">${t('posts.publishFailedHint')}</p>
            </div>
        `;
    },

    switchTab(tab) {
        this.activeTab = tab;
        this.renderLayout();
        if (tab === 'live') this.ensureLive();
    },

    errorHost(error, title) {
        // Rendered as an empty host div; renderLayout() fills it via UI.renderError
        // so the Retry button gets a real listener instead of an inline onclick.
        const options = JSON.stringify({
            title,
            message: UI.errorText(error || new Error(t('error.unexpected'))).sentence,
            hint: error && error.status ? `HTTP ${error.status}` : '',
        });
        return html`<div data-error-host data-error-options="${options}"></div>`;
    },

    renderScheduledQueue() {
        if (this.scheduledError) {
            return this.errorHost(this.scheduledError, t('posts.queueErrorTitle'));
        }

        if (this.posts.length === 0) {
            return html`
                <div class="surface pad-5 stack gap-3">
                    ${Admin.emptyState('calendar-days', t('posts.emptyQueueTitle'), this.emptyQueueBody())}
                    <div class="row row--center">
                        ${UI.button({
                            variant: 'primary', size: 'sm', icon: 'plus', label: t('posts.new'),
                            action: 'posts:showCreateModal',
                        })}
                    </div>
                </div>
            `;
        }

        const now = Date.now();
        const groups = this.groupQueue(this.posts, now);
        const activeCount = this.posts.length - groups.archived.length;
        // The Active / Archived switch is drawn only once something is archived: until then there is nothing to switch to. And the
        // view falls back to Active when the last archived post has just been restored, rather than showing an empty Archived list.
        const view = this.queueView === 'archived' && groups.archived.length > 0 ? 'archived' : 'active';
        const switcher = groups.archived.length > 0
            ? UI.tabs([
                { key: 'active', label: t('posts.view.active'), count: activeCount },
                { key: 'archived', label: t('posts.view.archived'), count: groups.archived.length, icon: 'folder-open' },
            ], { mode: 'toggle', current: view, action: 'posts:setQueueView', label: t('posts.view.label') })
            : '';

        if (view === 'archived') {
            return html`<div class="queue-groups">${switcher}${this.renderQueueGroup('archived', groups.archived)}</div>`;
        }

        // Everything is archived: say so, and where it is, rather than draw an empty list under a switch.
        if (activeCount === 0) {
            return html`
                <div class="queue-groups">
                    ${switcher}
                    <div class="surface pad-5 stack gap-3">
                        ${Admin.emptyState('calendar-days', t('posts.emptyActiveTitle'), t('posts.emptyActiveBody'))}
                        <div class="row row--center">
                            ${UI.button({
                                variant: 'primary', size: 'sm', icon: 'plus', label: t('posts.new'),
                                action: 'posts:showCreateModal',
                            })}
                        </div>
                    </div>
                </div>
            `;
        }

        return html`
            <div class="queue-groups">
                ${switcher}
                ${this.QUEUE_GROUPS.map((key) => this.renderQueueGroup(key, groups[key]))}
            </div>
        `;
    },

    // ─── The queue in groups ─────────────────────────────────────────────────
    /**
     * Needs you, Upcoming, Done — in that order: what waits for the owner comes first (it was 99 cards down, on screen 73 of a phone),
     * then what is coming, then the record. A group with nothing in it is not drawn.
     *
     * Archived is not one of them: it is the other view of the queue (`queueView`),
     * so a post the owner put away is never in the list he is working from, and
     * never in "Needs attention".
     */
    QUEUE_GROUPS: Object.freeze(['attention', 'upcoming', 'done']),

    // ─── What a row's state is: pure, so the rule is pinned by the test ──────
    /** Has the owner put this post away (Archive)? */
    isArchived(post) {
        return !!(post && post.archived_at);
    },

    /**
     * How late a PENDING post is, in ms, when it is later than the grace: else 0. A row that is waiting for its time, or only just past
     * it, is not late: the sweeps run every few minutes, so less than the grace is "waiting for the next one". `now` is injectable.
     */
    overdueMs(post, now) {
        if (!post || post.status !== 'PENDING') return 0;
        const at = new Date(post.scheduled_time).getTime();
        if (Number.isNaN(at)) return 0;
        const late = (typeof now === 'number' ? now : Date.now()) - at;
        return late > this.OVERDUE_GRACE_MS ? late : 0;
    },

    /** More than the grace past its time and still PENDING. (An archived post is put away, not overdue: callers ask `isArchived` first.) */
    isOverdue(post, now) {
        return this.overdueMs(post, now) > 0;
    },

    /**
     * A FAILED row whose note starts "Replaced:" was replaced on purpose (the owner or the Monteur made a new one): there is nothing to fix, so it is
     * not "Needs you" and offers Archive, not a republish. The same words the server reads (`failureReason`, src/services/attention.ts). Pure.
     */
    isReplaced(post) {
        return !!post && post.status === 'FAILED' && /^\s*replaced:/i.test(String(post.error_log || ''));
    },

    /** How long a TikTok draft has waited in the inbox, as a phrase ("35 days"), from the post's time. */
    draftAgeWords(post, now) {
        const at = new Date(post && post.scheduled_time).getTime();
        const days = Number.isNaN(at) ? 0 : Math.max(0, Math.floor(((typeof now === 'number' ? now : Date.now()) - at) / 86400000));
        return t('overview.age.days', { count: days });
    },

    /** In TikTok's inbox for `TIKTOK_DRAFT_MS` or more, counted from the post's time (the day it went to the inbox). */
    isStaleDraft(post, now) {
        const at = new Date(post && post.scheduled_time).getTime();
        if (Number.isNaN(at)) return false;
        return (typeof now === 'number' ? now : Date.now()) - at >= this.TIKTOK_DRAFT_MS;
    },

    /** Which group a row belongs in. */
    queueGroupOf(post, now) {
        if (this.isArchived(post)) return 'archived';
        const status = post && post.status;
        if (status === 'PUBLISHED') return 'done';
        // Replaced on purpose: nothing needs the owner, so it is listed with what is finished (SCHED-L1), not under Needs you.
        if (this.isReplaced(post)) return 'done';
        // A PENDING row with a note is one being held (TikTok's five-a-day limit,
        // an Instagram container still processing): the operator should look at it.
        // So is one that is overdue: its time has passed by more than the sweeps explain.
        if (status === 'FAILED' || (status === 'PENDING' && post.error_log) || this.isOverdue(post, now)) return 'attention';
        // A TikTok draft that has sat in the creator's inbox for days is waiting for the owner to post it by hand.
        if (status === 'IN_INBOX' && this.isStaleDraft(post, now)) return 'attention';
        return 'upcoming';
    },

    /** Upcoming and held rows soonest first; done and archived rows most recent first. */
    groupQueue(posts, now) {
        const groups = { upcoming: [], attention: [], done: [], archived: [] };
        for (const post of Array.isArray(posts) ? posts : []) groups[this.queueGroupOf(post, now)].push(post);
        const time = (p) => { const n = new Date(p && p.scheduled_time).getTime(); return Number.isNaN(n) ? 0 : n; };
        groups.upcoming.sort((a, b) => time(a) - time(b));
        groups.attention.sort((a, b) => time(a) - time(b));
        groups.done.sort((a, b) => time(b) - time(a));
        groups.archived.sort((a, b) => time(b) - time(a));
        return groups;
    },

    /** "2h" / «2 س»: how late, in the one unit that reads best. The catalogue's own short forms (`common.minutes|hours|days`), so each language writes its own unit. */
    lateText(ms) {
        const minutes = Math.max(1, Math.round(ms / 60000));
        // `count` picks the plural form, so Arabic reads «ساعتين» and «48 ساعة», not «48 س» (QA sweep 2026-11-28).
        if (minutes < 60) return t('common.minutes', { n: UI.formatNumber(minutes), count: minutes });
        const hours = Math.floor(minutes / 60);
        if (hours < 48) return t('common.hours', { n: UI.formatNumber(hours), count: hours });
        const days = Math.floor(hours / 24);
        return t('common.days', { n: UI.formatNumber(days), count: days });
    },

    /**
     * A queued post's time, as a person reads it: weekday, date, the clock, and the CITY of the tenant's zone ("Thu, 23 Oct 2026,
     * 19:00 (Riyadh)"). The tenant's zone (`UI.zone()`), not the browser's: it is what Studio and the Monteur show, and "19:00" with no
     * city does not say whose 19:00 it is.
     */
    whenText(iso) {
        return UI.formatDateTime(iso, { weekday: true, zone: true });
    },

    /**
     * What a PENDING post says about its time beyond the time itself, or null. A fact and a next step, never a number of minutes:
     *   in the future         nothing: the time is on the card, and a promise of minutes for a post months away is not true
     *   past it, within grace "due": it goes out at the next check
     *   past it by more       "overdue", by how long, and that the last check did not publish it (Publish now is on the card)
     * An archived post, a held one (its own note says why it waits), and any status but PENDING, has none.
     */
    timingNote(post, now) {
        if (!post || this.isArchived(post) || post.status !== 'PENDING' || UI.heldReason(post)) return null;
        const at = new Date(post.scheduled_time).getTime();
        if (Number.isNaN(at)) return null;
        const late = (typeof now === 'number' ? now : Date.now()) - at;
        if (late <= 0) return null;
        if (late > this.OVERDUE_GRACE_MS) return { kind: 'overdue', text: t('posts.overdue.line', { late: this.lateText(late) }) };
        return { kind: 'due', text: t('posts.due.line') };
    },

    queueGroupMeta(key) {
        if (key === 'attention') return { icon: 'alert-triangle', label: t('posts.group.attention') };
        if (key === 'done') return { icon: 'check-circle', label: t('posts.group.done') };
        if (key === 'archived') return { icon: 'folder-open', label: t('posts.group.archived') };
        return { icon: 'calendar-clock', label: t('posts.group.upcoming') };
    },

    /**
     * How many POSTS a group holds, the unit Today counts in (`COALESCE(group_id, id)` in src/services/attention.ts, QA-03): an Instagram +
     * Facebook row and its TikTok sibling share a `group_id` and are one post, though they are two cards. A TikTok draft waiting in the
     * inbox is standalone and counts once per row, as Today's own draft counter does.
     */
    postCount(list) {
        const keys = new Set();
        for (const post of Array.isArray(list) ? list : []) {
            const own = post.status === 'IN_INBOX' || !post.group_id;
            keys.add(own ? `row:${post.id}` : `group:${post.group_id}`);
        }
        return keys.size;
    },

    /**
     * The part of a group that is drawn now: `{ shown, later }`. Upcoming (sorted soonest first) draws the posts due within `UPCOMING_DAYS` (at least the nearest `UPCOMING_MIN`)
     * plus what the owner has revealed; Done and Archived draw the first `PAGE_STEP` plus what was revealed. Needs you is never cut: it is
     * the work. `later` is how many are still not drawn. Pure; `now` is the clock.
     */
    windowGroup(key, list, now) {
        const all = Array.isArray(list) ? list : [];
        if (key === 'attention') return { shown: all, later: 0 };
        const extra = Math.max(0, Number(this._extra && this._extra[key]) || 0);
        let base;
        if (key === 'upcoming') {
            const limit = (typeof now === 'number' ? now : Date.now()) + this.UPCOMING_DAYS * 24 * 60 * 60 * 1000;
            base = 0;
            while (base < all.length && new Date(all[base].scheduled_time).getTime() <= limit) base++;
            // A fortnight with nothing in it still draws the nearest few, rather than a group with a button and no card.
            base = Math.max(base, this.UPCOMING_MIN);
        } else {
            base = this.PAGE_STEP;
        }
        const count = Math.min(all.length, base + extra);
        return { shown: all.slice(0, count), later: all.length - count };
    },

    /** "Show 30 later" / "Show 30 more": reveal the next step of a group, and repaint it. */
    showMore(key) {
        if (!Object.prototype.hasOwnProperty.call(this._extra, key)) return;
        this._extra[key] += this.PAGE_STEP;
        if (this.activeTab === 'scheduled') this.repaintQueue('posts-new');
    },

    renderQueueGroup(key, list) {
        if (!list || !list.length) return '';
        const meta = this.queueGroupMeta(key);
        const titleId = `posts-group-${key}-title`;
        const part = this.windowGroup(key, list, Date.now());
        const more = part.later > 0 ? html`
            <div class="queue-group-more">
                ${UI.button({
                    variant: 'secondary', size: 'sm', icon: 'chevron-down', focusKey: `posts-more-${key}`,
                    label: t(key === 'upcoming' ? 'posts.showLater' : 'posts.showMore', { n: UI.formatNumber(Math.min(this.PAGE_STEP, part.later)) }),
                    action: 'posts:showMore', data: { key },
                })}
                <span class="text-meta">${t('posts.drawnOf', { shown: UI.formatNumber(part.shown.length), total: UI.formatNumber(list.length) })}</span>
            </div>` : '';
        const cards = html`<div class="card-grid">${part.shown.map((post) => this.renderScheduledCard(post))}</div>${more}`;
        // Needs you counts POSTS (a group of rows is one); the cards stay one per row. The other groups count rows, as their cards do.
        const count = key === 'attention' ? this.postCount(list) : list.length;
        const title = html`
            <i data-lucide="${meta.icon}" aria-hidden="true"></i>
            <span>${meta.label}</span>
            <span class="chip">${UI.formatNumber(count)}</span>
        `;
        if (key === 'done') {
            // Folded by default: what already went out is the record, not the work.
            return html`
                <details class="queue-group queue-group--done" id="posts-done" ${this._doneOpen ? html.raw('open') : ''}>
                    <summary class="queue-group-title" id="${titleId}">
                        ${title}
                        <span class="composer-chevron" aria-hidden="true"><i data-lucide="chevron-down"></i></span>
                    </summary>
                    ${cards}
                </details>
            `;
        }
        return html`
            <section class="queue-group queue-group--${html.raw(key)}" aria-labelledby="${titleId}">
                <h3 class="queue-group-title" id="${titleId}" tabindex="-1">${title}</h3>
                ${key === 'archived' ? html`<p class="form-hint">${t('posts.archived.hint')}</p>` : ''}
                ${cards}
            </section>
        `;
    },

    platformBadge(platform) {
        const value = String(platform || '');
        if (value === 'instagram') return { cls: 'badge-instagram', icon: 'instagram', label: t('common.instagram') };
        if (value === 'facebook') return { cls: 'badge-facebook', icon: 'facebook', label: t('common.facebook') };
        if (value === 'tiktok') return { cls: 'badge-tiktok', icon: 'music-2', label: t('common.tiktok') };
        if (value === 'youtube') return { cls: 'badge-youtube', icon: 'youtube', label: t('common.youtube') };
        if (value === 'both') return { cls: 'badge-neutral', icon: 'share-2', label: t('common.both') };
        // Anything else used to fall through to "Both platforms" — a label that
        // was a claim about where the post would go. Say what the row says.
        return { cls: 'badge-neutral', icon: 'help-circle', label: value || '—' };
    },

    /** Is this account's TikTok connection usable for a new post right now? */
    tiktokReady() {
        const c = this.tiktok && this.tiktok.connection;
        // Either permission can deliver a post: `video.upload` to the inbox, `video.publish`
        // straight to the profile. Direct Post connections hold only the second.
        return !!(c && c.connected && (c.canUpload || c.canDirectPost));
    },

    /** What the connection summary says: 'direct' only when the server says so. */
    tiktokConnectionMode() {
        const c = this.tiktok && this.tiktok.connection;
        return c && c.postMode === 'direct' ? 'direct' : 'inbox';
    },

    /**
     * The mode a NEW post from this composer will use. The live creator-info
     * answer wins once it is in, since it is fresher than the page-load summary.
     */
    tiktokPostMode() {
        const info = this.tiktokCreator;
        if (info && info.status === 'ready' && info.data && info.data.postMode) {
            return info.data.postMode === 'direct' ? 'direct' : 'inbox';
        }
        return this.tiktokConnectionMode();
    },

    /** A scheduled row's own mode. Rows from before v19 carry no options: inbox. */
    tiktokRowMode(row) {
        const o = row && row.platform_options;
        return o && o.mode === 'direct' ? 'direct' : 'inbox';
    },

    /**
     * Until TikTok approves the app, a direct post is private (Only me) and needs a private
     * account — so a connection holding BOTH permissions lets each post choose between that and
     * an inbox draft. Once audited, direct posts go out public and there is nothing to choose.
     */
    tiktokOffersChoice() {
        const c = this.tiktok && this.tiktok.connection;
        return !!(c && c.connected && c.canUpload && c.canDirectPost
            && this.tiktokConnectionMode() === 'direct' && c.audited !== true);
    },

    /** The mode THIS post will use: the per-post choice when one is offered ('' = not chosen). */
    tiktokEffectiveMode() {
        if (this.tiktokOffersChoice()) return this._ttDelivery || '';
        return this.tiktokPostMode();
    },

    tiktokDeliveryChoice() {
        const chosen = this._ttDelivery;
        const option = (value, label, hint) => html`
            <label class="tiktok-delivery-option" for="tiktok-delivery-${value}">
                <input type="radio" name="tiktok_delivery" id="tiktok-delivery-${value}" value="${value}"
                       data-change="posts:tiktokDelivery" ${chosen === value ? html.raw('checked') : ''}>
                <span class="stack gap-1">
                    <strong>${label}</strong>
                    <span class="form-hint">${hint}</span>
                </span>
            </label>
        `;
        return html`
            <fieldset class="tiktok-delivery" id="tiktok-delivery">
                <legend class="form-label">${t('posts.tiktok.delivery.legend')}</legend>
                ${option('direct', t('posts.tiktok.delivery.direct'), t('posts.tiktok.delivery.directHint'))}
                ${option('inbox', t('posts.tiktok.delivery.inbox'), t('posts.tiktok.delivery.inboxHint'))}
            </fieldset>
        `;
    },

    onTikTokDelivery(el) {
        const value = el && el.value;
        this._ttDelivery = value === 'direct' || value === 'inbox' ? value : '';
        const inboxBody = document.getElementById('tiktok-inbox-body');
        if (inboxBody) inboxBody.classList.toggle('hidden', this._ttDelivery !== 'inbox');
        const wrap = document.getElementById('tiktok-direct-wrap');
        if (wrap) wrap.classList.toggle('hidden', this.tiktokEffectiveMode() !== 'direct');
        this.refreshTikTokDirect();
    },

    /**
     * The fallback that never depends on TikTok's API: take the file and the caption and post
     * them from the TikTok app. Shown on every TikTok card that is not live yet.
     */
    renderTikTokManual(post, withHint = true) {
        if (post && this.isPhotoType(post.post_type)) return this.renderTikTokPhotoKit(post, withHint);
        // The file is gone (`media_missing`): no link to a download that can only answer 404. The caption stays.
        const href = post && post.media_missing ? '' : safeUrl(post && post.media_url);
        if (!href && !(post && post.caption)) return '';
        return html`
            <div class="tiktok-manual">
                ${withHint ? html`<p class="form-hint">${t('posts.tiktok.manualHint')}</p>` : ''}
                <div class="row row--wrap gap-2">
                    ${href ? html`
                        <a class="btn btn-secondary btn-sm" href="${href}" download>
                            <i data-lucide="download" aria-hidden="true"></i> ${t('posts.tiktok.download')}
                        </a>
                    ` : ''}
                    ${post.caption ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'copy', label: t('posts.tiktok.copyCaption'),
                        action: 'app:copyValue', data: { copy: post.caption },
                    }) : ''}
                </div>
            </div>
        `;
    },

    /** The images of a photo row, in slide order: its `media_urls`, or the one `media_url`. */
    rowImageUrls(post) {
        if (!post) return [];
        if (post.post_type === 'carousel') return this.rowSlideUrls(post);
        const one = safeUrl(post.media_url);
        return one ? [one] : [];
    },

    /** A carousel row's slides, each through `safeUrl`. `media_urls` is null on every other row. */
    rowSlideUrls(post) {
        const urls = post && Array.isArray(post.media_urls) ? post.media_urls : [];
        return urls.map((u) => safeUrl(u)).filter(Boolean);
    },

    /**
     * `slide-01`, `slide-02`, … so a phone's downloads sort in slide order. No extension:
     * the browser takes it from the Content-Type, and an older row may not be a JPEG.
     */
    slideFileName(index) {
        return `slide-${String(index + 1).padStart(2, '0')}`;
    },

    /**
     * The photo variant of the manual kit: every image as a real `<a download>`, in slide
     * order, plus "Download all" — which clicks those same anchors one after another, so
     * the two can never disagree about what gets downloaded.
     */
    renderTikTokPhotoKit(post, withHint = true) {
        const urls = this.rowImageUrls(post);
        if (!urls.length && !(post && post.caption)) return '';
        const many = urls.length > 1;
        // A slide the retention sweep removed (`media_missing_urls`) stays in its place with a label and no link: dropping it would
        // renumber the files of the others, and "Download all" clicks only real anchors.
        const live = urls.filter((u) => !this.urlIsMissing(post, u)).length;
        return html`
            <div class="tiktok-manual" data-photo-kit>
                ${withHint ? html`<p class="form-hint">${many ? t('posts.tiktok.manualHintPhotos') : t('posts.tiktok.manualHint')}</p>` : ''}
                <div class="row row--wrap gap-2">
                    ${live > 1 ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'download', label: t('posts.tiktok.downloadAll'),
                        action: 'posts:downloadAll',
                    }) : ''}
                    ${urls.length === 1 && live === 1 ? html`
                        <a class="btn btn-secondary btn-sm" href="${urls[0]}" download="${this.slideFileName(0)}" data-slide-download>
                            <i data-lucide="download" aria-hidden="true"></i> ${t('posts.tiktok.downloadImage')}
                        </a>
                    ` : ''}
                    ${urls.length === 1 && live === 0 ? html`<span class="form-hint" data-slide-removed>${t('posts.slideRemoved')}</span>` : ''}
                    ${post.caption ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'copy', label: t('posts.tiktok.copyCaption'),
                        action: 'app:copyValue', data: { copy: post.caption },
                    }) : ''}
                </div>
                ${many ? html`
                    <p class="form-hint">${t('posts.tiktok.downloadOneByOne')}</p>
                    <ul class="slide-downloads">
                        ${urls.map((url, i) => this.urlIsMissing(post, url) ? html`
                            <li data-slide-removed>
                                <span class="form-hint" aria-label="${t('posts.carousel.slide', { n: i + 1 })}: ${t('posts.slideRemoved')}">
                                    ${UI.formatNumber(i + 1)} · ${t('posts.slideRemoved')}
                                </span>
                            </li>
                        ` : html`
                            <li>
                                <a class="btn btn-secondary btn-sm" href="${url}" download="${this.slideFileName(i)}" data-slide-download
                                   aria-label="${t('posts.tiktok.downloadSlide', { n: i + 1 })}">
                                    <i data-lucide="download" aria-hidden="true"></i> ${UI.formatNumber(i + 1)}
                                </a>
                            </li>
                        `)}
                    </ul>
                ` : ''}
            </div>
        `;
    },

    /** Gap between the downloads "Download all" starts, so the browser takes each one. */
    DOWNLOAD_SPACING_MS: 400,

    /**
     * Click this kit's own download anchors in order. The button is held busy until the
     * last has fired: a second press mid-sequence would download everything twice.
     */
    downloadAll(el) {
        const kit = el && typeof el.closest === 'function' ? el.closest('[data-photo-kit]') : null;
        const links = kit ? Array.from(kit.querySelectorAll('a[data-slide-download]')) : [];
        if (!links.length) return;
        const restore = UI.actionBusy(el);
        if (!restore) return;
        links.forEach((a, i) => setTimeout(() => a.click(), i * this.DOWNLOAD_SPACING_MS));
        setTimeout(restore, links.length * this.DOWNLOAD_SPACING_MS);
    },

    /** TikTok's privacy levels, each with a translated label. Unknown values show as themselves. */
    privacyLabel(level) {
        switch (level) {
            case 'PUBLIC_TO_EVERYONE': return t('posts.tiktok.privacy.public');
            case 'MUTUAL_FOLLOW_FRIENDS': return t('posts.tiktok.privacy.friends');
            case 'FOLLOWER_OF_CREATOR': return t('posts.tiktok.privacy.followers');
            case 'SELF_ONLY': return t('posts.tiktok.privacy.selfOnly');
            default: return String(level || '—');
        }
    },

    privacyIcon(level) {
        if (level === 'PUBLIC_TO_EVERYONE') return 'globe';
        if (level === 'SELF_ONLY') return 'lock';
        return 'users';
    },

    /** Seconds as m:ss (h:mm:ss past an hour). Rounded UP, so 60.4s never reads as 1:00. */
    formatDuration(sec) {
        const total = Math.max(0, Math.ceil(Number(sec) || 0));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    },

    /** Did the server say this URL's upload no longer exists (`media_missing_urls`, QA-01)? */
    urlIsMissing(post, url) {
        return !!(url && post && Array.isArray(post.media_missing_urls) && post.media_missing_urls.includes(url));
    },

    /**
     * What a card shows in place of media the retention sweep has deleted: no `<video>`, no `<img>`, so no request that can only answer 404, and no
     * frame either: one line with the icon (SCHED-L2), where the 170 px grey box used to take a phone's screen.
     */
    renderMediaGone() {
        return html`
            <p class="post-card-meta post-media-gone">
                <i data-lucide="image-off" aria-hidden="true"></i>
                <span>${t('posts.mediaGone')}</span>
            </p>
        `;
    },

    /**
     * Give each queue video its poster when it nears the screen. `data-poster` holds it until then, because a `poster` attribute is fetched
     * at page load however far down the card is. Without IntersectionObserver (an old browser, the test harness) it is set at once.
     */
    hydratePosters(root) {
        const videos = root && typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll('video[data-poster]')) : [];
        if (!videos.length) return;
        const give = (v) => { v.setAttribute('poster', v.getAttribute('data-poster')); v.removeAttribute('data-poster'); };
        if (typeof IntersectionObserver !== 'function') { videos.forEach(give); return; }
        const watcher = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                watcher.unobserve(entry.target);
                give(entry.target);
            }
        }, { rootMargin: '400px 0px' });
        videos.forEach((v) => watcher.observe(v));
    },

    renderScheduledCard(post) {
        const isPending = post.status === 'PENDING';
        const isFailed = post.status === 'FAILED';
        const isPublishing = post.status === 'PUBLISHING';
        const isPublished = post.status === 'PUBLISHED';
        // TikTok is asynchronous: PROCESSING while TikTok ingests the upload,
        // IN_INBOX once it waits in the creator's TikTok inbox to be posted.
        const isProcessing = post.status === 'PROCESSING';
        const isInInbox = post.status === 'IN_INBOX';
        const isTikTok = post.platform === 'tiktok';
        // Direct Post goes straight to the profile, so there is no inbox step
        // and the privacy the operator chose is worth showing on the card.
        const isDirect = isTikTok && this.tiktokRowMode(post) === 'direct';
        const privacyLevel = isDirect ? String(post.platform_options.privacy_level || '') : '';

        let statusClass = 'pending';
        if (isFailed) statusClass = 'failed';
        if (isPublished) statusClass = 'sent';

        // Put away by the owner (Archive): a neutral pill that still says what the post's status is, no red for what needs nothing, and
        // none of the prompts to act (the TikTok kit, Publish now, Edit). Unarchive is its way back.
        const parked = this.isArchived(post);
        const replaced = !parked && this.isReplaced(post);
        const now = Date.now();
        // A held post (TikTok's five drafts, an Instagram reel still processing) is late on purpose and says so: its own pill and note
        // explain the wait, so it is not also called overdue (data-model.md: held outranks overdue).
        const overdue = !parked && !UI.heldReason(post) && this.isOverdue(post, now);
        const when = this.whenText(post.scheduled_time);
        const timing = this.timingNote(post, now);

        const badge = this.platformBadge(post.platform);
        const mediaUrl = safeUrl(post.media_url);
        const coverUrl = safeUrl(post.cover_url);
        const isVideo = post.post_type === 'video' || post.post_type === 'reel';
        const isPhoto = this.isPhotoType(post.post_type);
        // A carousel says how many slides it has on the badge, and shows the first four.
        // One whose slides the row does not carry says only what it is, never "· 0".
        const slides = post.post_type === 'carousel' ? this.rowSlideUrls(post) : [];
        const typeLabel = slides.length
            ? t('posts.carousel.badge', { n: UI.formatNumber(slides.length) })
            : this.typeLabel(post.post_type);
        let processingNote = isPhoto ? t('posts.tiktok.processingNotePhoto') : t('posts.tiktok.processingNote');
        if (isDirect) {
            processingNote = isPhoto ? t('posts.tiktok.direct.processingNotePhoto') : t('posts.tiktok.direct.processingNote');
        }

        return html`
            <!-- An <article> with no accessible name is announced as "article".
                 Named from the three facts that tell two queued posts apart:
                 where it goes, what it is, and when. All three are UI copy, so
                 the name is in whichever language the interface is in. -->
            <article class="post-card surface" data-id="${post.id}"
                     aria-label="${badge.label} · ${typeLabel} · ${t('posts.scheduledAt', { when })}">
                <div class="post-card-head">
                    <div class="post-card-badges">
                        <span class="badge ${html.raw(badge.cls)}">
                            <i data-lucide="${badge.icon}" aria-hidden="true"></i> ${badge.label}
                        </span>
                        <span class="badge badge-neutral">${typeLabel}</span>
                        ${privacyLevel ? this.tiktokPrivacyChip(privacyLevel) : ''}
                    </div>
                    ${parked
                        // "Archived · Failed": neutral, with the glyph and both words, so the status is not lost and is not red.
                        ? UI.statusPill('post', 'archived', { label: `${t('status.post.archived')} · ${UI.postStatusLabel(post)}` })
                        : replaced
                            ? // Not a state of the shared vocabulary (a FAILED row, drawn neutral): the pill is the unknown-state neutral one, with its own word.
                            UI.statusPill('post', 'replaced', { label: t('status.post.replaced') })
                        : overdue
                            ? UI.statusPill('post', 'overdue')
                            : html`<span class="status-pill ${html.raw(statusClass)}">
                                ${isPublishing || isProcessing
                                    ? html`<span class="dot-blink" aria-hidden="true"></span> ${isProcessing ? (isPhoto ? t('state.processingPhoto') : t('state.processing')) : t('posts.statusPublishing')}`
                                    : UI.postStatusLabel(post)}
                            </span>`}
                </div>

                ${slides.length ? this.renderSlideStrip(slides, post.media_missing_urls) : ''}
                ${!slides.length && mediaUrl ? (post.media_missing ? this.renderMediaGone() : html`
                    <div class="post-media-frame">
                        ${isVideo
                            // No `poster=` yet: a poster is fetched at once, whatever `preload` says, so it waits in `data-poster` until the card is
                            // near the screen (`hydratePosters`). A cover the server says is gone is not asked for at all.
                            ? html`<video src="${mediaUrl}" ${coverUrl && !this.urlIsMissing(post, post.cover_url) ? html`data-poster="${coverUrl}"` : ''} muted controls preload="none"
                                          aria-label="${t('posts.mediaPreview')}"></video>`
                            : html`<img src="${mediaUrl}" alt="${t('posts.mediaPreview')}" loading="lazy" decoding="async">`}
                    </div>
                `) : ''}

                ${isVideo && !isTikTok ? html`
                    <p class="post-card-meta">
                        <i data-lucide="${coverUrl ? 'image-plus' : 'alert-triangle'}" aria-hidden="true"></i>
                        <span class="${coverUrl ? html.raw('text-success') : html.raw('text-warning')}">
                            ${coverUrl ? t('posts.cover.set') : t('posts.cover.missingBadge')}
                        </span>
                    </p>
                ` : ''}

                <!-- The caption is clipped at 7.5em with no way to read the
                     rest. lang="ar" only when there IS a caption: the
                     "no caption" placeholder is UI copy. -->
                ${post.caption
                    ? UI.previewBlock(post.caption, { label: t('posts.caption'), arabic: true })
                    : html`<div class="template-preview user-content">${t('posts.noCaption')}</div>`}

                <!-- One time line: weekday, date, clock and the tenant's CITY. It states the time and never a number of minutes. -->
                <p class="post-card-meta">
                    <i data-lucide="clock" aria-hidden="true"></i>
                    <span>${t('posts.scheduledAt', { when })}</span>
                </p>
                ${timing ? html`
                    <p class="post-card-meta" data-timing="${timing.kind}">
                        <i data-lucide="${timing.kind === 'overdue' ? 'alert-triangle' : 'hourglass'}" aria-hidden="true"></i>
                        <span class="${timing.kind === 'overdue' ? html.raw('text-warning') : ''}">${timing.text}</span>
                    </p>
                ` : ''}

                ${replaced ? html`
                    <!-- Replaced on purpose: what the pipeline wrote, in the neutral tone. It is not an error. -->
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="info" aria-hidden="true"></i>
                        <span dir="auto">${UI.failureLine(post.error_log || '')}</span>
                    </p>
                ` : ''}

                ${isFailed && !parked && !replaced ? html`
                    <div class="post-card-error" dir="auto">
                        <strong>${t('posts.errorLabel')}</strong> ${UI.failure(post.error_log || '')}
                    </div>
                ` : ''}

                ${isPending && post.error_log && !parked ? html`
                    <!-- A PENDING row with a note is one being held, not one that
                         failed — TikTok's five-drafts-a-day limit, or a reel
                         Instagram is still processing (the pill then reads «مؤجَّل
                         حتى الفحص القادم», UI.heldReason) — so it reads as a
                         warning, not an error. -->
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="alert-triangle" aria-hidden="true"></i>
                        <span class="text-warning" dir="auto">${UI.failureLine(post.error_log)}</span>
                    </p>
                    ${UI.failureDetails(post.error_log)}
                ` : ''}

                ${parked && (isFailed || (isPending && post.error_log)) ? html`
                    <!-- What it said when the owner put it away, kept where he can read it, in the neutral tone: it needs nothing now. -->
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="info" aria-hidden="true"></i>
                        <span dir="auto">${UI.failureLine(post.error_log || '')}</span>
                    </p>
                    ${UI.failureDetails(post.error_log || '')}
                ` : ''}

                ${isTikTok && isProcessing ? html`
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="loader" aria-hidden="true"></i>
                        <span>${processingNote}</span>
                    </p>
                ` : ''}

                ${isTikTok && isInInbox ? this.renderTikTokInboxNote(post) : ''}
                ${isTikTok && !isInInbox && !isPublished && !parked ? this.renderTikTokManual(post) : ''}

                ${isPublished && post.published_post_id ? html`
                    <p class="post-card-id"><strong>${t('posts.publishedIdLabel')}</strong> ${UI.ltr(post.published_post_id)}</p>
                ` : ''}
                ${!isTikTok && post.platform !== 'youtube' ? this.renderFirstCommentStatus(post) : ''}
                ${isPublished && post.platform === 'youtube' && /^YT:[\w-]+$/.test(post.published_post_id || '') ? html`
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="youtube" aria-hidden="true"></i>
                        <a href="https://www.youtube.com/shorts/${post.published_post_id.slice(3)}" target="_blank" rel="noopener noreferrer">${t('posts.youtube.open')}</a>
                        ${post.error_log ? html`<span class="form-hint" dir="auto">${UI.failureLine(post.error_log)}</span>` : ''}
                    </p>
                    ${post.error_log ? UI.failureDetails(post.error_log) : ''}
                ` : ''}
                ${isPublished && isTikTok && (isDirect || !post.published_post_id) ? html`
                    <!-- TikTok returns a post id only for public posts that have
                         passed moderation; a private or friends-only post never
                         gets one. A direct post always says where it went, since
                         there was no inbox step the operator saw it through. -->
                    <p class="post-card-meta post-card-meta--note">
                        <i data-lucide="check-circle" aria-hidden="true"></i>
                        <span class="text-success">${t('posts.tiktok.postedNoId')}</span>
                    </p>
                ` : ''}

                ${isPublished ? this.renderBoostBlock(post) : ''}

                <div class="card-actions">
                    ${parked ? html`
                        <!-- Put away: Unarchive is the way back. No Publish now and no Edit while it is archived. -->
                        ${isPublished ? this.boostButton(post) : ''}
                        ${UI.button({
                            variant: 'secondary', size: 'sm', icon: 'rotate-ccw', label: t('posts.unarchive'),
                            action: 'posts:unarchivePost', data: { id: post.id },
                            focusKey: `post-unarchive-${post.id}`,
                        })}
                        ${UI.button({
                            variant: 'danger', size: 'sm', icon: 'trash-2', label: isPublished ? t('posts.deleteLog') : t('common.delete'),
                            action: 'posts:deletePost', data: { id: post.id },
                            focusKey: `post-delete-${post.id}`,
                        })}
                    ` : replaced ? html`
                        <!-- Replaced on purpose: Archive is the way out, Delete stays. No Publish now and no Edit (saving an edit would queue it again). -->
                        ${UI.button({
                            variant: 'primary', size: 'sm', icon: 'eye-off', label: t('posts.archive'),
                            action: 'posts:archivePost', data: { id: post.id },
                            focusKey: `post-archive-${post.id}`,
                        })}
                        ${UI.button({
                            variant: 'danger', size: 'sm', icon: 'trash-2', label: t('common.delete'),
                            action: 'posts:deletePost', data: { id: post.id },
                            focusKey: `post-delete-${post.id}`,
                        })}
                    ` : isPending || isFailed ? html`
                        <!-- Stable keys across the re-render, so closeModal()
                             can put focus back on this card's own button. -->
                        ${UI.button({
                            variant: 'primary', size: 'sm', icon: 'send', label: t('posts.publishNow'),
                            action: 'posts:publishNow', data: { id: post.id },
                            focusKey: `post-publish-${post.id}`,
                        })}
                        ${UI.button({
                            variant: 'secondary', size: 'sm', icon: 'pencil', label: t('common.edit'),
                            action: 'posts:showEditModal', data: { id: post.id },
                            focusKey: `post-edit-${post.id}`,
                        })}
                        <!-- Archive, not a question: it can be undone (the toast), and it is the way out of "Needs attention" for a post parked on purpose. -->
                        ${UI.button({
                            variant: 'secondary', size: 'sm', icon: 'eye-off', label: t('posts.archive'),
                            action: 'posts:archivePost', data: { id: post.id },
                            focusKey: `post-archive-${post.id}`,
                        })}
                        ${UI.button({
                            variant: 'danger', size: 'sm', icon: 'trash-2', label: t('common.delete'),
                            action: 'posts:deletePost', data: { id: post.id },
                            focusKey: `post-delete-${post.id}`,
                        })}
                    ` : html`
                        ${isPublished ? this.boostButton(post) : ''}
                        ${isTikTok && isInInbox && this.isStaleDraft(post, now) ? UI.button({
                            variant: 'secondary', size: 'sm', full: true, icon: 'eye-off', label: t('posts.archive'),
                            action: 'posts:archivePost', data: { id: post.id },
                            focusKey: `post-archive-${post.id}`,
                        }) : ''}
                        ${UI.button({
                            variant: 'secondary', size: 'sm', full: true,
                            icon: 'trash-2', label: t('posts.deleteLog'),
                            action: 'posts:deletePost', data: { id: post.id },
                        })}
                    `}
                </div>
            </article>
        `;
    },

    /** What the inbox note says: how to post it, or, once it has waited past the threshold, how long it has waited and that Archive puts it away (SCHED-L1). */
    inboxNoteBody(post) {
        return this.isStaleDraft(post, Date.now())
            ? t('posts.tiktok.inboxStale', { age: this.draftAgeWords(post, Date.now()) })
            : t('posts.tiktok.inboxBody');
    },

    /**
     * The one step inbox mode leaves to a person: the video is in the TikTok
     * inbox and has to be posted from the TikTok app. The caption is sent with
     * the upload, but TikTok does not document that it is kept, so it is also
     * one tap from the clipboard — the dashboard is mostly used from a phone,
     * where "copy, open TikTok, paste" is the whole flow.
     */
    renderTikTokInboxNote(post) {
        const openTikTok = html`
            <a class="btn btn-secondary btn-sm" href="https://www.tiktok.com/" target="_blank" rel="noopener noreferrer">
                <i data-lucide="external-link" aria-hidden="true"></i> ${t('posts.tiktok.openTikTok')}
            </a>
        `;
        if (this.isPhotoType(post.post_type)) {
            // The same kit as a card that is not live yet — every image and the caption —
            // with the way into the TikTok app after it.
            return html`
                <div class="tiktok-next" role="note">
                    <p class="tiktok-next-title">
                        <i data-lucide="inbox" aria-hidden="true"></i>
                        <strong>${t('posts.tiktok.inboxTitle')}</strong>
                    </p>
                    <p class="tiktok-next-body">${this.inboxNoteBody(post)}</p>
                    ${this.renderTikTokPhotoKit(post, false)}
                    <div class="row row--wrap gap-2">${openTikTok}</div>
                </div>
            `;
        }
        return html`
            <div class="tiktok-next" role="note">
                <p class="tiktok-next-title">
                    <i data-lucide="inbox" aria-hidden="true"></i>
                    <strong>${t('posts.tiktok.inboxTitle')}</strong>
                </p>
                <p class="tiktok-next-body">${this.inboxNoteBody(post)}</p>
                <div class="row row--wrap gap-2">
                    ${post.caption ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'copy', label: t('posts.tiktok.copyCaption'),
                        action: 'app:copyValue', data: { copy: post.caption },
                    }) : ''}
                    ${!post.media_missing && safeUrl(post.media_url) ? html`
                        <a class="btn btn-secondary btn-sm" href="${safeUrl(post.media_url)}" download>
                            <i data-lucide="download" aria-hidden="true"></i> ${t('posts.tiktok.download')}
                        </a>
                    ` : ''}
                    ${openTikTok}
                </div>
            </div>
        `;
    },

    /**
     * A carousel on its card: the first four slides and a "+N" for the rest. Consistent
     * cell size whatever the count, so two cards side by side compare at a glance.
     */
    renderSlideStrip(urls, missing) {
        const shown = urls.slice(0, 4);
        const more = urls.length - shown.length;
        const gone = new Set(Array.isArray(missing) ? missing : []);
        return html`
            <ol class="post-slides" aria-label="${t('posts.carousel.label')}">
                ${shown.map((url, i) => gone.has(url) ? html`
                    <li class="post-slide post-slide-gone" title="${t('posts.mediaGone')}">
                        <i data-lucide="image-off" aria-hidden="true"></i>
                        <span class="sr-only">${t('posts.carousel.slide', { n: i + 1 })}: ${t('posts.mediaGone')}</span>
                    </li>
                ` : html`
                    <li class="post-slide">
                        <img src="${url}" alt="${t('posts.carousel.slide', { n: i + 1 })}" loading="lazy" decoding="async">
                    </li>
                `)}
                ${more > 0 ? html`
                    <li class="post-slide post-slide-more">
                        <span aria-hidden="true">${UI.ltr(`+${UI.formatNumber(more)}`)}</span>
                        <span class="sr-only">${t('posts.carousel.more', { count: more })}</span>
                    </li>
                ` : ''}
            </ol>
        `;
    },

    /** Who can see a direct post, as a chip. A badge, not a status: it is the operator's choice. */
    tiktokPrivacyChip(level) {
        return html`
            <span class="badge badge-neutral" title="${t('posts.tiktok.direct.privacy')}">
                <i data-lucide="${this.privacyIcon(level)}" aria-hidden="true"></i>
                <span class="sr-only">${t('posts.tiktok.direct.privacy')}:</span>
                ${this.privacyLabel(level)}
            </span>
        `;
    },

    typeLabel(value) {
        const type = this.POST_TYPES.find((x) => x.value === (value === 'reel' ? 'video' : value));
        return type ? t(type.labelKey) : String(value || '');
    },

    renderLiveFeed() {
        // Not answered yet: say it is being read, not "nothing published".
        if (!this.liveLoaded && !this.liveError) {
            return html`<div class="surface pad-5" role="status" aria-busy="true"><p class="text-meta">${t('posts.live.loading')}</p></div>`;
        }
        if (this.liveError) {
            return this.errorHost(this.liveError, t('posts.liveErrorTitle'));
        }

        if (this.livePosts.length === 0) {
            /**
             * GET /posts/live swallows Meta's errors into `[]` server-side, so
             * an expired access token and an account with nothing published
             * arrive here as exactly the same response. The old copy ("No posts
             * detected on your Facebook Page or Instagram account") stated the
             * second as fact, which is the one reading the operator must not
             * act on — they would go looking for a publishing bug that is
             * really a credential.
             *
             * The server cannot be fixed from here, so this stops presenting an
             * empty array as certainty and points at the one screen that can
             * answer it.
             */
            return html`
                <div class="surface pad-5 stack gap-3">
                    ${Admin.emptyState('alert-circle', t('posts.emptyLiveTitle'), t('posts.liveEmptyCaveat'))}
                    <div class="row row--center">
                        ${UI.button({
                            variant: 'secondary', size: 'sm', icon: 'key-round',
                            label: t('overview.openSettings'),
                            action: 'app:navigate', data: { target: 'settings' },
                        })}
                    </div>
                </div>
            `;
        }

        return html`
            <div class="card-grid">
                ${this.livePosts.map((post) => {
                    const mediaUrl = safeUrl(post.media_url);
                    const permalink = safeUrl(post.permalink);
                    const badge = this.platformBadge(post.platform);
                    return html`
                        <article class="post-card surface"
                                 aria-label="${badge.label} · ${UI.formatDay(post.timestamp)}">
                            <div class="post-card-head">
                                <span class="badge ${html.raw(badge.cls)}">
                                    <i data-lucide="${badge.icon}" aria-hidden="true"></i> ${badge.label}
                                </span>
                                <span class="text-meta">${UI.formatDay(post.timestamp)}</span>
                            </div>

                            ${mediaUrl ? html`
                                <div class="post-media-frame">
                                    <img src="${mediaUrl}" alt="${t('posts.mediaPreview')}">
                                </div>
                            ` : ''}

                            ${post.caption
                                ? UI.previewBlock(post.caption, { label: t('posts.caption'), arabic: true })
                                : html`<div class="template-preview user-content">${t('posts.noCaption')}</div>`}
                            <p class="post-card-id">${UI.ltr(post.id)}</p>

                            ${permalink ? html`
                                <div class="card-actions">
                                    <a href="${permalink}" target="_blank" rel="noopener noreferrer"
                                       class="btn btn-secondary btn-sm btn-full">
                                        <i data-lucide="external-link" aria-hidden="true"></i> ${t('posts.viewLive')}
                                    </a>
                                </div>
                            ` : ''}
                        </article>
                    `;
                })}
            </div>
        `;
    },

    // ─── Modal ───────────────────────────────────────────────────────────────
    /**
     * Only the types this platform takes. A `hidden` <option> is not hidden on
     * an iPhone — iOS draws it greyed in the picker — so the list is rebuilt per
     * platform instead (`applyPlatformMatrix`), keeping the chosen type when it
     * is still allowed.
     */
    typeOptions(platform, selected) {
        return this.POST_TYPES.filter((type) => type.platforms.includes(platform)).map((type) => html`
            <option value="${type.value}" ${selected === type.value ? html.raw('selected') : ''}>${t(type.labelKey)}</option>
        `);
    },

    PLATFORMS: Object.freeze(['instagram', 'facebook', 'both', 'tiktok']),

    /** Does this workspace have the module? Fail-open like the shell: no `modules` in the session (an older server) means every module is on. */
    hasModule(id) {
        return typeof App === 'undefined' || typeof App.hasModule !== 'function' || App.hasModule(id);
    },

    /** The platforms a post may be MADE for here: TikTok only in a workspace that has it, because the server refuses the rest (404 MODULE_OFF). */
    offeredPlatforms() {
        return this.PLATFORMS.filter((p) => p !== 'tiktok' || this.hasModule('tiktok'));
    },

    /** The empty queue's sentence, naming only the platforms this workspace has: Instagram and Facebook, plus TikTok and YouTube when it has them. */
    emptyQueueBody() {
        const tiktok = this.hasModule('tiktok');
        const youtube = this.hasModule('youtube');
        if (tiktok && youtube) return t('posts.emptyQueueBody');
        if (tiktok) return t('posts.emptyQueueBodyTikTok');
        if (youtube) return t('posts.emptyQueueBodyYouTube');
        return t('posts.emptyQueueBodyMeta');
    },

    platformLabel(platform) {
        if (platform === 'facebook') return t('common.facebook');
        if (platform === 'both') return t('common.both');
        if (platform === 'tiktok') return t('common.tiktokOnly');
        if (platform === 'youtube') return t('common.youtubeOnly');
        return t('common.instagram');
    },

    /** The four platform options, one selected. Written once for both modals. */
    platformOptions(selected) {
        // A YouTube row (made by the Monteur) keeps its platform when edited: the composer does not
        // offer YouTube for a new post, but the select must not silently turn this one into Instagram.
        // The same for a TikTok row in a workspace that no longer has TikTok: it keeps its platform, and no NEW post is offered TikTok there.
        const offered = this.offeredPlatforms();
        const keep = (selected === 'youtube' || selected === 'tiktok') && !offered.includes(selected) ? [selected] : [];
        const list = [...offered, ...keep];
        return list.map((p) => html`
            <option value="${p}" ${p === selected ? html.raw('selected') : ''}>${this.platformLabel(p)}</option>
        `);
    },

    // ─── Browser memory ──────────────────────────────────────────────────────
    /**
     * The last platform and type a post was created with, each re-checked
     * against the matrix so a stale or hand-edited entry cannot open the
     * composer on a pair it does not offer. localStorage can be missing, full
     * or refused (private mode): every use is guarded, and optional.
     */
    prefs() {
        let stored = null;
        try {
            const raw = localStorage.getItem(this.PREFS_KEY);
            stored = raw ? JSON.parse(raw) : null;
        } catch {
            stored = null;
        }
        const p = stored && typeof stored === 'object' ? stored : {};
        const platform = this.offeredPlatforms().includes(p.platform) ? p.platform : 'instagram';
        const type = this.typeAllowedOn(p.type, platform) ? p.type : 'image';
        return { platform, type };
    },

    savePrefs(patch) {
        try {
            localStorage.setItem(this.PREFS_KEY, JSON.stringify({ ...this.prefs(), ...(patch || {}) }));
        } catch { /* private mode: not remembered, and nothing depends on it */ }
    },

    // ─── The caption against Instagram's limit ───────────────────────────────
    /** "1,240/2,200", isolated so it reads left to right inside Arabic, with a spoken form. */
    captionCountMarkup(value) {
        const n = String(value || '').length;
        const max = this.IG_CAPTION_MAX;
        return html`<span aria-hidden="true">${UI.ltr(`${UI.formatNumber(n)}/${UI.formatNumber(max)}`)}</span><span class="sr-only">${t('posts.captionCountSr', { n: UI.formatNumber(n), max: UI.formatNumber(max) })}</span>`;
    },

    /** Shown while Instagram is a target; red past the limit. */
    refreshCaptionCount() {
        const count = document.getElementById('post-caption-count');
        const caption = document.getElementById('post-caption');
        if (!count || !caption) return;
        const platformSelect = document.getElementById('post-platform-select');
        const ig = this.isInstagramTarget(platformSelect ? platformSelect.value : '');
        const value = String(caption.value || '');
        count.innerHTML = esc(this.captionCountMarkup(value));
        count.classList.toggle('hidden', !ig);
        count.classList.toggle('is-warning', ig && value.length > this.IG_CAPTION_MAX);
        // A hidden element named by aria-describedby is still read out, so the
        // caption points at the counter only while Instagram is a target. Any
        // other description (the error strip's) is kept.
        if (typeof caption.getAttribute === 'function' && typeof caption.setAttribute === 'function') {
            const ids = String(caption.getAttribute('aria-describedby') || '').split(/\s+/)
                .filter((id) => id && id !== 'post-caption-count');
            if (ig) ids.push('post-caption-count');
            if (ids.length) caption.setAttribute('aria-describedby', ids.join(' '));
            else caption.removeAttribute('aria-describedby');
        }
    },

    /** '' when the caption can go to this platform, else why. Pure. */
    captionProblem(caption, platform) {
        if (!this.isInstagramTarget(platform)) return '';
        const n = String(caption || '').length;
        if (n <= this.IG_CAPTION_MAX) return '';
        return t('posts.captionTooLong', { max: UI.formatNumber(this.IG_CAPTION_MAX), n: UI.formatNumber(n) });
    },

    /** The caption check in the submit chain's shape. @returns {{ message: string, field: string }|null} */
    checkCaption(payload) {
        const message = this.captionProblem(payload.caption, payload.platform);
        return message ? { message, field: 'post-caption' } : null;
    },

    // ─── The file the type takes ─────────────────────────────────────────────
    MEDIA_ACCEPT: Object.freeze({
        image: 'image/*', carousel: 'image/*', video: 'video/*', story: 'image/*,video/*', feed: 'image/*,video/*',
    }),

    /** The picker's `accept` for this post type. */
    mediaAccept(type) {
        return this.MEDIA_ACCEPT[type] || 'image/*,video/*';
    },

    /**
     * '' when a file of this MIME type fits the post, else one line saying why —
     * checked before the file is read, so a video picked for an image post is
     * refused here and not by Meta at publish time.
     */
    mediaTypeProblem(fileType, postType, target) {
        const mime = String(fileType || '');
        const image = mime.startsWith('image/');
        const video = mime.startsWith('video/');
        if (target === 'cover') return image ? '' : t('posts.fileNotImage');
        if (postType === 'video') return video ? '' : t('posts.fileNotVideo');
        if (postType === 'image' || postType === 'carousel') return image ? '' : t('posts.fileNotImage');
        return image || video ? '' : t('posts.fileNotMedia');
    },

    // ─── Leaving the page with the composer open ─────────────────────────────
    /** Is the composer on screen right now? */
    composerOpen() {
        const form = document.getElementById('post-schedule-form');
        const overlay = document.getElementById('modal-overlay');
        return !!(form && form.isConnected !== false && overlay && !overlay.classList.contains('hidden'));
    },

    /**
     * False while the composer holds work leaving would lose: typed-in fields (`UI.isModalDirty()`) or an upload still in flight (an
     * upload took time, and a closed tab or another page would drop it). The router asks before it changes page, and the shell's
     * `beforeunload` asks before a reload or a closed tab; the composer used to bind a `beforeunload` of its own and watch the overlay to
     * unbind it, which no other screen could share. Same rule Studio's editor and AI Settings now state as `canLeave()`.
     */
    canLeave() {
        if (!PostsPage.composerOpen()) return true;
        return !(UI.isModalDirty() || PostsPage._uploadsInFlight > 0);
    },

    /**
     * The TikTok part of the composer. `offerAlso` is the create form's
     * "Also send to TikTok" switch, which schedules a second, TikTok-only row
     * alongside an Instagram/Facebook post.
     *
     * Inbox mode: the info panel says, before the operator commits, that TikTok
     * will not post by itself. Direct mode: the panel is a host that
     * `refreshTikTokDirect()` fills once the live creator info is in — TikTok's
     * Content Sharing Guidelines move every choice its own editor would ask
     * (privacy, interactions, disclosure, consent) into this composer.
     */
    tiktokFields(offerAlso) {
        const ready = this.tiktokReady();
        const direct = ready && this.tiktokConnectionMode() === 'direct';
        return html`
            ${offerAlso ? html`
                <div class="form-group switch-row hidden" id="tiktok-also-group">
                    <label class="switch" for="post-also-tiktok">
                        <input type="checkbox" name="also_tiktok" id="post-also-tiktok"
                               data-change="posts:handleTypeChange" ${ready ? '' : html.raw('disabled')}>
                        <span class="switch-track"></span>
                    </label>
                    <label class="switch-label" for="post-also-tiktok">${t('posts.tiktok.also')}</label>
                </div>
            ` : ''}
            ${direct ? html`
                <!-- A group, not a note: this panel holds the post's controls. -->
                <div class="tiktok-panel hidden" id="tiktok-info" role="group" aria-labelledby="tiktok-direct-title">
                    ${this.tiktokOffersChoice() ? html`
                        ${this.tiktokDeliveryChoice()}
                        <div id="tiktok-inbox-body" class="stack gap-2 ${this._ttDelivery === 'inbox' ? '' : html.raw('hidden')}">
                            ${this.tiktokInboxBody()}
                        </div>
                    ` : ''}
                    <div id="tiktok-direct-wrap" class="${this.tiktokOffersChoice() && this._ttDelivery !== 'direct' ? html.raw('hidden') : ''}">
                        <h3 class="tiktok-direct-title" id="tiktok-direct-title">${t('posts.tiktok.direct.title')}</h3>
                        <div class="tiktok-direct" id="tiktok-direct"></div>
                    </div>
                </div>
            ` : html`
                <div class="tiktok-panel hidden" id="tiktok-info" role="note">
                    ${ready ? html`
                        <div id="tiktok-inbox-body" class="stack gap-2">${this.tiktokInboxBody()}</div>
                    ` : html`
                        <p class="form-hint text-warning">
                            <i data-lucide="alert-triangle" aria-hidden="true"></i>
                            ${t('posts.tiktok.notConnected')}
                        </p>
                    `}
                </div>
            `}
        `;
    },

    /**
     * The inbox explainer names what arrives — "the video" or "this post" — so it is
     * repainted when the type changes. It holds no controls, so nothing is lost.
     */
    refreshTikTokInbox() {
        const host = document.getElementById('tiktok-inbox-body');
        if (!host) return;
        host.innerHTML = esc(this.tiktokInboxBody());
        UI.icons(host);
    },

    /** Inbox mode's panel body: whose inbox, what happens, how full it is. */
    tiktokInboxBody() {
        const c = this.tiktok && this.tiktok.connection;
        const inbox = this.tiktok && this.tiktok.inbox;
        const avatar = c ? safeUrl(c.avatarUrl) : '';
        return html`
            <p class="tiktok-account">
                ${avatar ? html`<img class="tiktok-avatar" src="${avatar}" alt="" width="24" height="24">` : html`<i data-lucide="music-2" aria-hidden="true"></i>`}
                <span>${t('posts.tiktok.postingAs')}</span>
                <strong dir="auto">${(c && c.displayName) || t('settings.tiktok.unnamed')}</strong>
            </p>
            <p class="form-hint">${this._ttPhoto ? t('posts.tiktok.inboxExplainerPhoto') : t('posts.tiktok.inboxExplainer')}</p>
            ${inbox ? html`
                <p class="form-hint ${inbox.pending >= inbox.limit ? html.raw('text-warning') : ''}">
                    ${t('posts.tiktok.inboxUsage', { pending: inbox.pending, limit: inbox.limit })}
                </p>
            ` : ''}
        `;
    },

    // ─── TikTok Direct Post ──────────────────────────────────────────────────
    /**
     * Every choice starts OFF / empty. TikTok's guidelines are explicit that the
     * privacy level has no default and that no interaction is pre-ticked, so
     * "the operator did not touch it" and "the operator chose no" are the same
     * thing here, on purpose.
     */
    TIKTOK_DEFAULT_CHOICES: Object.freeze({
        privacy_level: '',
        allow_comment: false,
        allow_duet: false,
        allow_stitch: false,
        disclose: false,
        brand_organic: false,
        brand_content: false,
        is_aigc: false,
        consent: false,
        // Photo posts only, and the one choice that starts ON: it is not an
        // interaction or a disclosure, and the API's own default is true.
        auto_add_music: true,
    }),

    /** TikTok caps a photo post's title at 90 UTF-16 units — what JS `.length` counts. */
    TIKTOK_TITLE_MAX: 90,

    TIKTOK_LEGAL_LINKS: Object.freeze({
        music: 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en',
        policy: 'https://www.tiktok.com/legal/page/global/bc-policy/en',
    }),

    /**
     * An edit modal starts from what the row saved. Consent is NOT carried
     * over: it is asked again for every submission, because TikTok wants it
     * given for the upload that actually happens.
     */
    tiktokChoicesFrom(options) {
        const o = options && typeof options === 'object' && options.mode === 'direct' ? options : null;
        if (!o) return { ...this.TIKTOK_DEFAULT_CHOICES };
        const organic = o.brand_organic === true;
        const content = o.brand_content === true;
        return {
            ...this.TIKTOK_DEFAULT_CHOICES,
            privacy_level: typeof o.privacy_level === 'string' ? o.privacy_level : '',
            allow_comment: o.allow_comment === true,
            allow_duet: o.allow_duet === true,
            allow_stitch: o.allow_stitch === true,
            disclose: organic || content,
            brand_organic: organic,
            brand_content: content,
            is_aigc: o.is_aigc === true,
            auto_add_music: o.auto_add_music !== false,
        };
    },

    /**
     * Everything the Direct Post panel shows, decided in one pure function so
     * the rules — which TikTok's app audit checks one by one — are pinned by
     * tests rather than read out of a template.
     *
     * The two rules that interlock:
     *   - branded content cannot be private: while "Branded content" is ticked,
     *     SELF_ONLY is disabled; while SELF_ONLY is selected, "Branded content"
     *     is disabled;
     *   - an unaudited app can only post SELF_ONLY, so every other level is
     *     disabled — and, by the rule above, branded content always is.
     *
     * A saved choice that is no longer allowed (an edit whose level the account
     * no longer offers) resolves to "nothing selected" rather than a default.
     *
     * A photo post (`opts.photo`) has no Duet or Stitch and no length limit, and adds
     * "Auto-add music"; everything else — privacy, disclosure, consent — is the same.
     *
     * @param {object|null} creator  `creator` from GET /tiktok/creator-info
     * @param {object} choices       what the operator has picked (TIKTOK_DEFAULT_CHOICES shape)
     * @param {{ audited?: boolean, durationSec?: number|null, photo?: boolean }} [opts]
     */
    tiktokDirectState(creator, choices, opts) {
        const o = opts || {};
        const cr = creator || {};
        const c = { ...this.TIKTOK_DEFAULT_CHOICES, ...(choices || {}) };
        const photo = o.photo === true;
        // Anything other than an explicit `true` is treated as unaudited: the
        // restrictive reading is the one TikTok will enforce anyway.
        const audited = o.audited === true;
        const levels = Array.isArray(cr.privacyLevelOptions) ? cr.privacyLevelOptions.map(String) : [];

        const disclose = !!c.disclose;
        const brandOrganic = disclose && !!c.brand_organic;
        const brandContent = disclose && !!c.brand_content && audited;

        const levelDisabled = (level) => (!audited && level !== 'SELF_ONLY')
            || (brandContent && level === 'SELF_ONLY');
        const wanted = String(c.privacy_level || '');
        const privacy = levels.includes(wanted) && !levelDisabled(wanted) ? wanted : '';

        let brandContentReason = null;
        if (!audited) brandContentReason = 'unaudited';
        else if (privacy === 'SELF_ONLY') brandContentReason = 'private';

        const interaction = (flag, off) => ({ checked: !cr[off] && !!c[flag], disabled: !!cr[off] });

        // A length limit is a video's: photos have none to show or to break.
        const max = !photo && Number(cr.maxVideoPostDurationSec) > 0 ? Number(cr.maxVideoPostDurationSec) : null;
        const duration = !photo && Number.isFinite(o.durationSec) && o.durationSec > 0 ? o.durationSec : null;

        return {
            photo,
            nickname: cr.nickname || '',
            username: cr.username || '',
            avatarUrl: cr.avatarUrl || '',
            audited,
            levels,
            privacy,
            privacyOptions: levels.map((level) => ({ value: level, disabled: levelDisabled(level) })),
            selfOnlyBlocked: brandContent && levels.includes('SELF_ONLY'),
            comment: interaction('allow_comment', 'commentDisabled'),
            duet: interaction('allow_duet', 'duetDisabled'),
            stitch: interaction('allow_stitch', 'stitchDisabled'),
            music: { checked: c.auto_add_music !== false },
            disclose,
            brandOrganic,
            brandContent,
            brandContentDisabled: brandContentReason !== null,
            brandContentReason,
            needsDisclosureChoice: disclose && !brandOrganic && !brandContent,
            // TikTok: branded content (alone or with "your brand") is labelled
            // Paid partnership; "your brand" alone is Promotional content.
            label: brandContent ? 'paid' : (brandOrganic ? 'promotional' : null),
            declaration: brandContent ? 'branded' : 'music',
            isAigc: !!c.is_aigc,
            consent: !!c.consent,
            maxDurationSec: max,
            durationSec: duration,
            tooLong: max !== null && duration !== null && duration > max,
        };
    },

    /**
     * Can this be submitted, and if so with exactly which `tiktok_options`?
     * Checks the operator's RAW choices, so a combination the panel would have
     * quietly resolved (branded + Only me from an old row) is named, not hidden.
     *
     * A photo post sends no `allow_duet` / `allow_stitch` — TikTok has neither for photos —
     * and sends `auto_add_music` instead.
     *
     * @returns {{ ok: true, options: object } | { ok: false, code: string, field: string|null, message: string }}
     */
    validateTikTokOptions(creator, choices, opts) {
        const photo = !!(opts && opts.photo === true);
        const fail = (code, field, params) => ({
            ok: false, code, field, message: this.tiktokErrorText(code, { ...(params || {}), photo }),
        });
        if (!creator) return fail('notReady', null);

        const c = { ...this.TIKTOK_DEFAULT_CHOICES, ...(choices || {}) };
        const s = this.tiktokDirectState(creator, c, opts);
        const level = String(c.privacy_level || '');

        if (s.tooLong) {
            return fail('tooLong', 'post-media-url', {
                duration: this.formatDuration(s.durationSec), max: this.formatDuration(s.maxDurationSec),
            });
        }
        if (!level) return fail('privacyRequired', 'tiktok-privacy');
        if (!s.levels.includes(level)) return fail('privacyUnavailable', 'tiktok-privacy');
        if (!s.audited && level !== 'SELF_ONLY') return fail('unauditedPrivate', 'tiktok-privacy');
        if (c.disclose && !c.brand_organic && !c.brand_content) return fail('discloseChoose', 'tiktok-brand-organic');
        if (c.disclose && c.brand_content && level === 'SELF_ONLY') return fail('brandedPrivate', 'tiktok-privacy');
        if (!c.consent) return fail('consentRequired', 'tiktok-consent-check');

        if (photo) {
            return {
                ok: true,
                options: {
                    privacy_level: level,
                    allow_comment: s.comment.checked,
                    brand_organic: s.brandOrganic,
                    brand_content: s.brandContent,
                    is_aigc: s.isAigc,
                    consent: true,
                    auto_add_music: s.music.checked,
                },
            };
        }
        return {
            ok: true,
            options: {
                privacy_level: level,
                // An interaction the account has switched off is sent as off,
                // whatever the saved choice said.
                allow_comment: s.comment.checked,
                allow_duet: s.duet.checked,
                allow_stitch: s.stitch.checked,
                brand_organic: s.brandOrganic,
                brand_content: s.brandContent,
                is_aigc: s.isAigc,
                consent: true,
            },
        };
    },

    tiktokErrorText(code, params) {
        const photo = !!(params && params.photo);
        switch (code) {
            case 'tooLong': return t('posts.tiktok.direct.tooLong', params);
            case 'privacyRequired': return photo ? t('posts.tiktok.direct.privacyRequiredPhoto') : t('posts.tiktok.direct.privacyRequired');
            case 'privacyUnavailable': return t('posts.tiktok.direct.privacyUnavailable');
            case 'unauditedPrivate': return t('posts.tiktok.direct.unauditedPrivate');
            case 'discloseChoose': return t('posts.tiktok.direct.discloseChoose');
            case 'brandedPrivate': return t('posts.tiktok.direct.brandedPrivate');
            case 'consentRequired': return photo ? t('posts.tiktok.direct.consentRequiredPhoto') : t('posts.tiktok.direct.consentRequired');
            default: return t('posts.tiktok.direct.notReady');
        }
    },

    /** The panel's view model, from whatever the open modal currently holds. */
    tiktokView() {
        const info = this.tiktokCreator;
        const data = info && info.status === 'ready' && info.data ? info.data : {};
        const c = this.tiktok && this.tiktok.connection;
        return this.tiktokDirectState(data.creator || null, this._ttChoices, {
            audited: typeof data.audited === 'boolean' ? data.audited : !!(c && c.audited === true),
            durationSec: this._ttDurationSec,
            photo: this._ttPhoto,
        });
    },

    // ─── TikTok photo title ──────────────────────────────────────────────────
    /** The caption's first line, trimmed. */
    firstLine(text) {
        return String(text || '').split(/\r\n|\r|\n/)[0].trim();
    },

    /**
     * At most `max` UTF-16 units, never cutting an emoji in half: a lone high surrogate
     * at the end is dropped rather than sent as a broken character.
     */
    clipUtf16(text, max) {
        const value = String(text || '');
        if (value.length <= max) return value;
        let cut = value.slice(0, max);
        const last = cut.charCodeAt(cut.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) cut = cut.slice(0, -1);
        return cut;
    },

    /** The prefill: the caption's first line, clipped to what TikTok takes. */
    tiktokTitleFromCaption(caption) {
        return this.clipUtf16(this.firstLine(caption), this.TIKTOK_TITLE_MAX);
    },

    /**
     * Is this title sendable? Counted in UTF-16 units, as `.length` counts them and as
     * the API limits them. Empty is fine: the server then uses the caption's first line.
     *
     * @returns {{ ok: true, title: string } | { ok: false, message: string }}
     */
    validateTikTokTitle(value) {
        const title = String(value || '').trim();
        const max = this.TIKTOK_TITLE_MAX;
        if (title.length > max) {
            return { ok: false, message: t('posts.tiktok.titleTooLong', { max, n: title.length }) };
        }
        return { ok: true, title };
    },

    /** The title on screen, or the last one known when the field is not rendered. */
    readTikTokTitle() {
        const input = document.getElementById('tiktok-title');
        return input ? String(input.value || '') : String(this._ttTitle || '');
    },

    /**
     * The title field, under the caption it is taken from. Shown only while the post goes
     * to TikTok as photos; in either delivery it is the one TikTok-only thing to fill in.
     */
    tiktokTitleField() {
        if (!this.tiktokReady()) return '';
        const value = String(this._ttTitle || '');
        return html`
            <div class="form-group hidden" id="tiktok-title-group">
                <div class="field-head">
                    <label class="form-label" for="tiktok-title">${t('posts.tiktok.titleLabel')}</label>
                    <span class="field-count" id="tiktok-title-count">${this.titleCountMarkup(value)}</span>
                </div>
                <input class="field" id="tiktok-title" dir="auto" lang="ar" maxlength="${this.TIKTOK_TITLE_MAX}"
                       value="${value}" data-input="posts:tiktokTitle" data-guard-dirty
                       aria-describedby="tiktok-title-hint tiktok-title-count">
                <p class="form-hint" id="tiktok-title-hint">${t('posts.tiktok.titleHint')}</p>
            </div>
        `;
    },

    /** "12/90", isolated so it reads left to right inside Arabic, with a spoken form. */
    titleCountMarkup(value) {
        const n = String(value || '').length;
        const max = this.TIKTOK_TITLE_MAX;
        return html`<span aria-hidden="true">${UI.ltr(`${n}/${max}`)}</span><span class="sr-only">${t('posts.tiktok.titleCountSr', { n, max })}</span>`;
    },

    refreshTitleCount() {
        const count = document.getElementById('tiktok-title-count');
        if (!count) return;
        const value = this.readTikTokTitle();
        count.innerHTML = esc(this.titleCountMarkup(value));
        count.classList.toggle('is-warning', value.length > this.TIKTOK_TITLE_MAX);
    },

    /** The operator typed a title: it stops following the caption, unless they emptied it. */
    onTikTokTitle(el) {
        const value = el ? String(el.value || '') : '';
        this._ttTitle = value;
        this._ttTitleTouched = value !== '';
        this.refreshTitleCount();
    },

    /** Caption keystroke: the Instagram counter, then an untouched title keeps pace with the first line. */
    onCaptionInput(el) {
        this.refreshCaptionCount();
        if (this._ttTitleTouched) return;
        const next = this.tiktokTitleFromCaption(el ? el.value : '');
        this._ttTitle = next;
        const input = document.getElementById('tiktok-title');
        if (input && input.value !== next) input.value = next;
        this.refreshTitleCount();
    },

    /** Is the live creator info in, in direct mode, with a creator to post as? */
    tiktokCreatorUsable() {
        const info = this.tiktokCreator;
        return !!(info && info.status === 'ready' && info.data
            && info.data.postMode === 'direct' && info.data.creator);
    },

    /** The panel body for whichever state the creator-info request is in. */
    renderTikTokDirect() {
        const info = this.tiktokCreator;
        if (!info || info.status === 'loading') {
            return html`
                <p class="tiktok-loading" role="status">
                    <span class="spinner spinner-sm" aria-hidden="true"></span>
                    <span>${t('posts.tiktok.direct.loading')}</span>
                </p>
            `;
        }
        if (info.status === 'error') {
            return this.tiktokCreatorError(info.error || '');
        }
        const data = info.data || {};
        // The live answer can disagree with the page-load summary (the mode was
        // switched in Settings since). Inbox it is, then: no options, the old panel.
        if (data.postMode !== 'direct') return this.tiktokInboxBody();
        if (!data.creator) return this.tiktokCreatorError(t('posts.tiktok.direct.noCreator'), true);
        return this.tiktokDirectForm(this.tiktokView());
    },

    /**
     * A 409 (not connected) or 502 (TikTok refused), with a way to ask again. `failure` is the error as the API gave it (an Error, or its
     * text): the sentence is the translator's and the server's own words sit behind Details. `ours` marks a sentence this page already wrote.
     */
    tiktokCreatorError(failure, ours) {
        const parts = ours ? null : UI.failureParts(failure);
        const message = ours ? failure : (parts.next ? `${parts.sentence} ${parts.next}` : parts.sentence);
        return html`
            <div class="inline-error" role="alert">
                <i data-lucide="alert-circle" aria-hidden="true"></i>
                <div>
                    <strong dir="auto">${t('posts.tiktok.direct.loadFailed', { message })}</strong>
                    <span class="inline-error-hint">${t('posts.tiktok.direct.loadFailedHint')}</span>
                    ${ours ? '' : UI.failureDetails(failure)}
                </div>
            </div>
            <div>
                ${UI.button({
                    variant: 'secondary', size: 'sm', icon: 'rotate-cw', label: t('common.retry'),
                    action: 'posts:retryTikTokCreator', id: 'tiktok-creator-retry',
                })}
            </div>
        `;
    },

    /**
     * A switch with its label, and — when TikTok has it switched off for this
     * account — greyed out with the reason beside it rather than hidden.
     */
    tiktokSwitch(id, label, state) {
        const s = state || {};
        const note = s.disabled ? (s.note || t('posts.tiktok.direct.interactionOff')) : (s.hint || '');
        const noteId = `${id}-note`;
        return html`
            <div class="switch-row tiktok-switch ${s.disabled ? html.raw('is-disabled') : ''}">
                <label class="switch" for="${id}">
                    <input type="checkbox" id="${id}" data-change="posts:tiktokChange"
                           ${s.checked ? html.raw('checked') : ''}
                           ${s.disabled ? html.raw('disabled') : ''}
                           ${note ? html`aria-describedby="${noteId}"` : ''}>
                    <span class="switch-track"></span>
                </label>
                <span class="switch-text">
                    <label class="switch-label" for="${id}">${label}</label>
                    ${note ? html`<span class="form-hint" id="${noteId}">${note}</span>` : ''}
                </span>
            </div>
        `;
    },

    /** A checkbox with a visible label, an always-on hint and an optional reason it is disabled. */
    tiktokCheck(id, label, state) {
        const s = state || {};
        const described = [s.hint ? `${id}-hint` : '', s.note ? `${id}-note` : ''].filter(Boolean).join(' ');
        return html`
            <div class="check-row ${s.disabled ? html.raw('is-disabled') : ''}">
                <input type="checkbox" id="${id}" data-change="posts:tiktokChange"
                       ${s.checked ? html.raw('checked') : ''}
                       ${s.disabled ? html.raw('disabled') : ''}
                       ${s.required ? html.raw('required') : ''}
                       ${described ? html`aria-describedby="${described}"` : ''}>
                <span class="check-text">
                    <label class="check-label" for="${id}">${label}</label>
                    ${s.hint ? html`<span class="form-hint" id="${id}-hint">${s.hint}</span>` : ''}
                    ${s.note ? html`<span class="form-hint text-warning" id="${id}-note">${s.note}</span>` : ''}
                </span>
            </div>
        `;
    },

    /**
     * The Direct Post controls, in the order TikTok's guidelines list them:
     * the account, the length limit, privacy, interactions, commercial
     * disclosure, the AI label. Consent and the declaration sit by the submit
     * button instead — see `tiktokConsentBlock`.
     *
     * A photo post (`v.photo`) drops Duet, Stitch and the length limit, adds
     * "Auto-add music", and says "this post" wherever the video copy says "video".
     */
    tiktokDirectForm(v) {
        const avatar = safeUrl(v.avatarUrl);
        const photo = !!v.photo;
        let brandedNote = '';
        if (v.brandContentReason === 'unaudited') brandedNote = t('posts.tiktok.direct.brandedUnaudited');
        else if (v.brandContentReason === 'private') brandedNote = t('posts.tiktok.direct.brandedPrivate');

        let labelText = '';
        if (v.label === 'paid') labelText = photo ? t('posts.tiktok.direct.labelPaidPhoto') : t('posts.tiktok.direct.labelPaid');
        else if (v.label === 'promotional') labelText = photo ? t('posts.tiktok.direct.labelPromotionalPhoto') : t('posts.tiktok.direct.labelPromotional');

        return html`
            <p class="tiktok-account">
                ${avatar
                    ? html`<img class="tiktok-avatar" src="${avatar}" alt="" width="24" height="24">`
                    : html`<i data-lucide="music-2" aria-hidden="true"></i>`}
                <span>${t('posts.tiktok.direct.postingTo')}</span>
                <strong dir="auto">${v.nickname || t('settings.tiktok.unnamed')}</strong>
                ${v.username ? html`<span class="text-meta">${UI.ltr(`@${v.username}`)}</span>` : ''}
            </p>
            <p class="form-hint">${photo ? t('posts.tiktok.direct.explainerPhoto') : t('posts.tiktok.direct.explainer')}</p>

            ${v.audited ? '' : html`
                <p class="tiktok-note">
                    <i data-lucide="info" aria-hidden="true"></i>
                    <span>${t('posts.tiktok.direct.unaudited')}</span>
                </p>
            `}

            ${v.maxDurationSec ? html`
                <p class="form-hint ${v.tooLong ? html.raw('text-warning') : ''}" id="tiktok-duration-note">
                    ${v.tooLong
                        ? t('posts.tiktok.direct.tooLong', {
                            duration: this.formatDuration(v.durationSec), max: this.formatDuration(v.maxDurationSec),
                        })
                        : t('posts.tiktok.direct.maxDuration', { max: this.formatDuration(v.maxDurationSec) })}
                </p>
            ` : ''}

            <div class="tiktok-field">
                <label class="form-label" for="tiktok-privacy">${photo ? t('posts.tiktok.direct.privacyPhoto') : t('posts.tiktok.direct.privacy')}</label>
                <!-- No default, by TikTok's rule: the empty option is the
                     starting state and "required" refuses it. -->
                <select class="select" id="tiktok-privacy" data-change="posts:tiktokChange" required
                        ${v.selfOnlyBlocked ? html.raw('aria-describedby="tiktok-privacy-hint"') : ''}>
                    <option value="" ${v.privacy ? '' : html.raw('selected')}>${t('posts.tiktok.direct.privacyPlaceholder')}</option>
                    ${v.privacyOptions.map((o) => html`
                        <option value="${o.value}"
                                ${o.value === v.privacy ? html.raw('selected') : ''}
                                ${o.disabled ? html.raw('disabled') : ''}>${this.privacyLabel(o.value)}</option>
                    `)}
                </select>
                ${v.selfOnlyBlocked ? html`
                    <p class="form-hint" id="tiktok-privacy-hint">${t('posts.tiktok.direct.privateBlockedByBranded')}</p>
                ` : ''}
            </div>

            <p class="tiktok-subhead">${photo ? t('posts.tiktok.direct.interactionsPhoto') : t('posts.tiktok.direct.interactions')}</p>
            ${this.tiktokSwitch('tiktok-allow-comment', t('posts.tiktok.direct.allowComment'), v.comment)}
            ${photo ? '' : html`
                ${this.tiktokSwitch('tiktok-allow-duet', t('posts.tiktok.direct.allowDuet'), v.duet)}
                ${this.tiktokSwitch('tiktok-allow-stitch', t('posts.tiktok.direct.allowStitch'), v.stitch)}
            `}

            ${photo ? html`
                <p class="tiktok-subhead">${t('posts.tiktok.direct.music')}</p>
                ${this.tiktokSwitch('tiktok-auto-music', t('posts.tiktok.direct.autoMusic'), {
                    checked: v.music && v.music.checked, hint: t('posts.tiktok.direct.autoMusicHint'),
                })}
            ` : ''}

            <p class="tiktok-subhead">${t('posts.tiktok.direct.disclosureTitle')}</p>
            ${this.tiktokSwitch('tiktok-disclose', t('posts.tiktok.direct.disclose'), {
                checked: v.disclose,
                hint: photo ? t('posts.tiktok.direct.discloseHintPhoto') : t('posts.tiktok.direct.discloseHint'),
            })}
            ${v.disclose ? html`
                <div class="tiktok-disclosure" role="group" aria-label="${t('posts.tiktok.direct.disclose')}">
                    ${this.tiktokCheck('tiktok-brand-organic', t('posts.tiktok.direct.yourBrand'), {
                        checked: v.brandOrganic,
                        hint: photo ? t('posts.tiktok.direct.yourBrandHintPhoto') : t('posts.tiktok.direct.yourBrandHint'),
                    })}
                    ${this.tiktokCheck('tiktok-brand-content', t('posts.tiktok.direct.brandedContent'), {
                        checked: v.brandContent, disabled: v.brandContentDisabled,
                        hint: photo ? t('posts.tiktok.direct.brandedContentHintPhoto') : t('posts.tiktok.direct.brandedContentHint'),
                        note: brandedNote,
                    })}
                    ${v.needsDisclosureChoice ? html`
                        <p class="form-hint text-warning" id="tiktok-disclose-choose">
                            <i data-lucide="alert-triangle" aria-hidden="true"></i>
                            ${t('posts.tiktok.direct.discloseChoose')}
                        </p>
                    ` : ''}
                    ${labelText ? html`<p class="tiktok-label-preview">${labelText}</p>` : ''}
                </div>
            ` : ''}

            ${this.tiktokSwitch('tiktok-aigc', photo ? t('posts.tiktok.direct.aigcPhoto') : t('posts.tiktok.direct.aigc'), { checked: v.isAigc })}
        `;
    },

    /**
     * "By posting, you agree to …", with the policy names as links. `t()` never
     * returns markup, so the sentence carries `{music}` / `{policy}` tokens and
     * the anchors are built here, around the translated link text.
     */
    tiktokDeclaration(kind) {
        const sentence = kind === 'branded'
            ? t('posts.tiktok.declaration.branded')
            : t('posts.tiktok.declaration.music');
        const text = {
            music: t('posts.tiktok.declaration.musicLink'),
            policy: t('posts.tiktok.declaration.policyLink'),
        };
        const parts = String(sentence).split(/(\{\w+\})/).map((part) => {
            const m = part.match(/^\{(\w+)\}$/);
            if (m && Object.prototype.hasOwnProperty.call(this.TIKTOK_LEGAL_LINKS, m[1])) {
                return html`<a href="${this.TIKTOK_LEGAL_LINKS[m[1]]}" target="_blank" rel="noopener noreferrer">${text[m[1]]}</a>`;
            }
            return part;
        });
        return html`${parts}`;
    },

    /** Express consent, then the declaration — the last thing above the submit button. */
    tiktokConsentBlock(v) {
        return html`
            ${this.tiktokCheck('tiktok-consent-check', v.photo ? t('posts.tiktok.direct.consentPhoto') : t('posts.tiktok.direct.consent'), {
                checked: v.consent, required: true,
            })}
            <p class="tiktok-declaration" id="tiktok-declaration">${this.tiktokDeclaration(v.declaration)}</p>
        `;
    },

    /** '' unless the Direct Post form is actually on screen. */
    renderTikTokConsent() {
        return this.tiktokCreatorUsable() ? this.tiktokConsentBlock(this.tiktokView()) : '';
    },

    /** Does the open composer currently send anything to TikTok? */
    composerTargetsTikTok() {
        const platformSelect = document.getElementById('post-platform-select');
        const also = document.getElementById('post-also-tiktok');
        return (platformSelect && platformSelect.value === 'tiktok')
            || !!(also && also.checked && !also.disabled);
    },

    /**
     * Fresh per modal: nothing chosen, nothing fetched, no duration measured. The title
     * starts from what the row saved, else from the caption — and only a saved one counts
     * as the operator's own, so an unsaved one keeps following the caption.
     */
    resetTikTokComposer(post) {
        this._ttSeq++;
        this.tiktokCreator = null;
        this._ttDurationSec = null;
        this._ttDelivery = post && post.platform === 'tiktok' ? this.tiktokRowMode(post) : '';
        this._ttChoices = post && post.platform === 'tiktok'
            ? this.tiktokChoicesFrom(post.platform_options)
            : { ...this.TIKTOK_DEFAULT_CHOICES };
        this._ttPhoto = !!(post && this.isPhotoType(post.post_type));
        const options = post && post.platform === 'tiktok' ? post.platform_options : null;
        const saved = options && typeof options.title === 'string' ? options.title : '';
        this._ttTitle = saved || this.tiktokTitleFromCaption(post && post.caption);
        this._ttTitleTouched = saved !== '';
    },

    /**
     * GET /tiktok/creator-info, once per modal (Retry forces another). Only in
     * direct mode — inbox mode needs nothing from it, and a failure there would
     * put an error in front of a panel that has no use for the answer.
     */
    async loadTikTokCreator(force) {
        const current = this.tiktokCreator;
        if (!force && current && (current.status === 'loading' || current.status === 'ready')) return;
        const seq = ++this._ttSeq;
        this.tiktokCreator = { status: 'loading' };
        this.refreshTikTokDirect();

        let next;
        try {
            const data = await API.getTikTokCreatorInfo();
            next = { status: 'ready', data: data || {} };
        } catch (err) {
            next = { status: 'error', error: err };
        }
        // A modal closed or reopened meanwhile has its own request.
        if (seq !== this._ttSeq) return;
        this.tiktokCreator = next;
        this.refreshTikTokDirect();
    },

    /** Read the panel's controls. A control not on screen keeps its last value. */
    readTikTokChoices(prev) {
        const p = { ...this.TIKTOK_DEFAULT_CHOICES, ...(prev || {}) };
        const checked = (id, key) => {
            const el = document.getElementById(id);
            return el ? !!el.checked : !!p[key];
        };
        const privacy = document.getElementById('tiktok-privacy');
        const next = {
            privacy_level: privacy ? String(privacy.value || '') : p.privacy_level,
            allow_comment: checked('tiktok-allow-comment', 'allow_comment'),
            allow_duet: checked('tiktok-allow-duet', 'allow_duet'),
            allow_stitch: checked('tiktok-allow-stitch', 'allow_stitch'),
            disclose: checked('tiktok-disclose', 'disclose'),
            brand_organic: checked('tiktok-brand-organic', 'brand_organic'),
            brand_content: checked('tiktok-brand-content', 'brand_content'),
            is_aigc: checked('tiktok-aigc', 'is_aigc'),
            consent: checked('tiktok-consent-check', 'consent'),
            auto_add_music: checked('tiktok-auto-music', 'auto_add_music'),
        };
        // Switching disclosure off clears both ticks. Otherwise a stale
        // "Branded content" would come back with the switch and silently
        // un-select an "Only me" chosen in between.
        if (!next.disclose) {
            next.brand_organic = false;
            next.brand_content = false;
        }
        return next;
    },

    onTikTokChange() {
        this._ttChoices = this.readTikTokChoices(this._ttChoices);
        this.refreshTikTokDirect();
    },

    /**
     * Repaint the Direct Post panel and the consent block from state. Neither
     * holds a control while TikTok is not a target: a `required` field inside a
     * hidden panel would block an Instagram-only submit with an error pointing
     * at nothing.
     */
    refreshTikTokDirect() {
        const host = document.getElementById('tiktok-direct');
        const consent = document.getElementById('tiktok-consent');
        if (!host && !consent) return;
        // Only a DIRECT post has controls here; a draft is finished in TikTok's own editor.
        const on = this.composerTargetsTikTok() && this.tiktokEffectiveMode() === 'direct';

        // Every control here has an id, so focus is put back by id.
        const active = document.activeElement;
        const inside = active && ((host && host.contains(active)) || (consent && consent.contains(active)));
        const focusId = inside ? active.id : '';

        if (host) {
            host.innerHTML = esc(on ? this.renderTikTokDirect() : '');
            UI.icons(host);
        }
        if (consent) {
            const markup = esc(on ? this.renderTikTokConsent() : '');
            consent.innerHTML = markup;
            consent.classList.toggle('hidden', !markup.trim());
            UI.icons(consent);
        }

        if (focusId) {
            const el = document.getElementById(focusId);
            if (el && !el.disabled && typeof el.focus === 'function') el.focus({ preventScroll: true });
        }
    },

    /**
     * The video's length comes from the preview `<video>` the composer already
     * shows. `loadedmetadata` does not bubble, so it is caught in the capture
     * phase on the container, which outlives every preview swapped into it.
     */
    watchPreviewDuration() {
        const preview = document.getElementById('media-preview-container');
        if (!preview) return;
        preview.addEventListener('loadedmetadata', (e) => this.onPreviewMetadata(e.target), true);
        preview.addEventListener('error', (e) => {
            if (e.target && e.target.tagName === 'VIDEO') this.setPreviewDuration(null);
        }, true);
        const video = preview.querySelector('video');
        if (video && video.readyState >= 1) this.onPreviewMetadata(video);
    },

    onPreviewMetadata(video) {
        if (!video || video.tagName !== 'VIDEO' || !video.isConnected) return;
        this.setPreviewDuration(video.duration);
    },

    setPreviewDuration(seconds) {
        const d = Number(seconds);
        const next = Number.isFinite(d) && d > 0 ? d : null;
        // Repaint only on a real change: this runs on every debounced URL
        // keystroke, and a repaint closes a privacy dropdown the operator has open.
        if (next === this._ttDurationSec) return;
        this._ttDurationSec = next;
        this.refreshTikTokDirect();
    },

    /**
     * Adds `tiktok_options` when the post goes to TikTok in direct mode, or
     * says why it cannot go yet. Inbox mode sends nothing extra for a video, as
     * before; a photo post (image or carousel) carries its title in either mode,
     * and `{ mode: 'inbox', title }` is the whole of its inbox options.
     *
     * @returns {{ message: string, field: string|null }|null} null when the payload is good to send
     */
    attachTikTokOptions(payload) {
        const toTikTok = payload.platform === 'tiktok' || payload.also_tiktok === true;
        if (!toTikTok) return null;
        const choice = this.tiktokOffersChoice();
        if (choice && !this._ttDelivery) {
            return { message: t('posts.tiktok.delivery.required'), field: 'tiktok-delivery-direct' };
        }

        const photo = this.isPhotoType(payload.post_type);
        const titled = photo ? this.validateTikTokTitle(this.readTikTokTitle()) : { ok: true, title: '' };
        if (!titled.ok) return { message: titled.message, field: 'tiktok-title' };
        const withTitle = (options) => (titled.title ? { ...options, title: titled.title } : options);

        if (choice && this._ttDelivery === 'inbox') {
            payload.tiktok_options = withTitle({ mode: 'inbox' });
            return null;
        }
        if (!choice && this.tiktokPostMode() !== 'direct') {
            if (photo && titled.title) payload.tiktok_options = withTitle({ mode: 'inbox' });
            return null;
        }

        const info = this.tiktokCreator;
        if (!info || info.status !== 'ready') return { message: t('posts.tiktok.direct.notReady'), field: null };
        this._ttChoices = this.readTikTokChoices(this._ttChoices);
        const view = this.tiktokView();
        const result = this.validateTikTokOptions(info.data.creator || null, this._ttChoices, {
            audited: view.audited, durationSec: photo ? null : this._ttDurationSec, photo,
        });
        if (!result.ok) return { message: result.message, field: result.field };
        payload.tiktok_options = withTitle({ ...result.options, mode: 'direct' });
        return null;
    },

    // ─── Carousel slides ─────────────────────────────────────────────────────
    /**
     * What each target takes, as the API enforces it: an Instagram/Facebook carousel is
     * 2-10 images (and `both` must fit Instagram's 10), a TikTok photo post 2-35. The
     * `tiktok` picker is always the TikTok sibling's own set, so always 35.
     */
    CAROUSEL_MIN: 2,
    CAROUSEL_MAX_META: 10,
    CAROUSEL_MAX_TIKTOK: 35,

    slideLimits(which, platform) {
        const tiktok = which === 'tiktok' || platform === 'tiktok';
        return { min: this.CAROUSEL_MIN, max: tiktok ? this.CAROUSEL_MAX_TIKTOK : this.CAROUSEL_MAX_META, target: tiktok ? 'tiktok' : 'meta' };
    },

    /** The two pickers the composer can hold, and the id prefix each one's controls use. */
    SLIDE_PICKERS: Object.freeze({
        main: Object.freeze({ prefix: 'post-carousel', labelKey: 'posts.carousel.label' }),
        tiktok: Object.freeze({ prefix: 'post-tiktok-slides', labelKey: 'posts.carousel.tiktokLabel' }),
    }),

    pickerName(value) {
        return value === 'tiktok' ? 'tiktok' : 'main';
    },

    /** The live array for a picker — mutated in place, so its order IS the slide order. */
    slideList(which) {
        if (!this._slides) this._slides = { main: [], tiktok: [] };
        return this._slides[this.pickerName(which)];
    },

    /** Queued, being prepared, or on its way up: not ready, and not yet failed either. */
    slideWorking(slide) {
        const s = slide && slide.status;
        return s === 'queued' || s === 'preparing' || s === 'uploading';
    },

    slideStatusLabel(status) {
        switch (status) {
            case 'queued': return t('posts.carousel.status.queued');
            case 'preparing': return t('posts.carousel.status.preparing');
            case 'uploading': return t('posts.carousel.status.uploading');
            case 'failed': return t('posts.carousel.status.failed');
            default: return '';
        }
    },

    /** A slide that is already on the server — an edit's saved `media_urls`, with its saved alt text. */
    readySlide(url, alt) {
        return {
            id: `slide-${++this._slideCounter}`, file: null, name: '', url: String(url), thumb: '', status: 'ready', error: '',
            alt: typeof alt === 'string' ? alt.slice(0, this.ALT_MAX) : '',
        };
    },

    /**
     * Fresh per modal. An edit of a carousel row starts from its saved slides, in order;
     * the queue is emptied and `_slideSeq` moves, so an upload the last modal left running
     * lands nowhere — and cannot release this modal's submit button either.
     */
    resetSlides(post) {
        this._slideSeq++;
        this._slideQueue = [];
        this._slideActive = 0;
        this._slideBatch = { main: null, tiktok: null };
        const saved = post && post.post_type === 'carousel' && Array.isArray(post.media_urls) ? post.media_urls : [];
        // Paired BEFORE the filter, so a bad entry cannot shift every later slide's alt text.
        const alts = this.reachOptionsOf(post).alt_texts;
        this._slides = {
            main: saved.map((u, i) => [u, alts[i]]).filter(([u]) => typeof u === 'string' && u).map(([u, alt]) => this.readySlide(u, alt)),
            tiktok: [],
        };
    },

    /**
     * Can these slides be sent, and as which URLs? Pure, so the count rules are pinned by
     * tests rather than read out of a template. The count is checked before the uploads:
     * "remove two" is something to do now, "wait" is not.
     *
     * @param {Array} slides
     * @param {{ min: number, max: number, target: 'meta'|'tiktok' }} limits
     * @param {{ optional?: boolean, own?: boolean }} [opts]  optional: none at all is fine
     *        (the TikTok set, which then defaults to the carousel's own); own: the message
     *        is about that TikTok set rather than the carousel
     * @returns {{ ok: true, urls: string[] } | { ok: false, code: string, message: string }}
     */
    validateSlides(slides, limits, opts) {
        const o = opts || {};
        const list = Array.isArray(slides) ? slides : [];
        const n = list.length;
        const fail = (code, message) => ({ ok: false, code, message });
        if (o.optional && n === 0) return { ok: true, urls: [] };
        if (n < limits.min) {
            return fail('tooFew', o.own ? t('posts.carousel.tiktokTooFew') : t('posts.carousel.tooFew'));
        }
        if (n > limits.max) {
            return fail('tooMany', limits.target === 'tiktok'
                ? t('posts.carousel.tooManyTikTok', { max: limits.max, n })
                : t('posts.carousel.tooManyMeta', { max: limits.max, n }));
        }
        if (list.some((s) => s.status === 'failed')) return fail('failed', t('posts.carousel.hasFailed'));
        if (list.some((s) => this.slideWorking(s) || !s.url)) return fail('uploading', t('posts.carousel.stillUploading'));
        return { ok: true, urls: list.map((s) => s.url) };
    },

    /** What is wrong with the count right now, for the line under the picker ('' when nothing). */
    slideRuleText(which, platform) {
        const list = this.slideList(which);
        if (list.length === 0) return '';
        const limits = this.slideLimits(which, platform);
        if (list.length >= limits.min && list.length <= limits.max) return '';
        const result = this.validateSlides(list, limits, { own: which === 'tiktok' });
        return result.ok ? '' : result.message;
    },

    /**
     * Adds `media_urls` for a carousel — and `tiktok_media_urls` when the TikTok sibling
     * has its own images — or says why it cannot go yet. `media_url` is left out: the
     * server sets it to the first slide itself.
     *
     * @returns {{ message: string, field: string }|null} null when the payload is good to send
     */
    attachSlides(payload) {
        if (payload.post_type !== 'carousel') return null;
        const main = this.validateSlides(this.slideList('main'), this.slideLimits('main', payload.platform));
        if (!main.ok) return { message: main.message, field: `${this.SLIDE_PICKERS.main.prefix}-file` };
        delete payload.media_url;
        payload.media_urls = main.urls;
        // Aligned with media_urls by construction: the same list, read once, in slide order.
        // Instagram only: alt text is an Instagram field, and a slide left empty is sent as ''.
        if (this.isInstagramTarget(payload.platform)) {
            const alts = this.slideList('main').map((sl) => this.cleanAlt(sl.alt));
            if (alts.some(Boolean)) payload.alt_texts = alts;
        }

        if (payload.also_tiktok === true) {
            const own = this.validateSlides(this.slideList('tiktok'), this.slideLimits('tiktok'), { optional: true, own: true });
            if (!own.ok) return { message: own.message, field: `${this.SLIDE_PICKERS.tiktok.prefix}-file` };
            if (own.urls.length) payload.tiktok_media_urls = own.urls;
        }
        return null;
    },

    /** "3/10" beside the picker's label, with a spoken form. */
    slideCountMarkup(which, platform) {
        const n = this.slideList(which).length;
        const { max } = this.slideLimits(which, platform);
        return html`<span aria-hidden="true">${UI.ltr(`${n}/${max}`)}</span><span class="sr-only">${t('posts.carousel.countSr', { n, max })}</span>`;
    },

    /** "2 of 5 uploaded…" while anything is on its way; '' once nothing is. */
    slideProgressText(which) {
        const list = this.slideList(which);
        if (!list.some((s) => this.slideWorking(s))) return '';
        const done = list.filter((s) => s.status === 'ready').length;
        return t('posts.carousel.progress', { done, total: list.length });
    },

    /**
     * One picker: the multi-file input, the count against the target's limit, what is
     * wrong with it, and the slides as an ordered list. `main` is the carousel itself;
     * `tiktok` is the optional 9:16 set for the TikTok sibling.
     *
     * The hidden input carries the slide URLs and `data-guard-dirty`, so closing the modal
     * after uploading asks first, exactly as it does for an edited caption.
     */
    slidePicker(which) {
        const cfg = this.SLIDE_PICKERS[this.pickerName(which)];
        const p = cfg.prefix;
        const label = t(cfg.labelKey);
        return html`
            <div class="slide-picker" id="${p}">
                <div class="field-head">
                    <label class="form-label" for="${p}-file">${label}</label>
                    <span class="field-count" id="${p}-count">${this.slideCountMarkup(which, '')}</span>
                </div>
                <input type="file" id="${p}-file" class="field" multiple
                       accept="image/jpeg,image/png,image/webp"
                       data-change="posts:pickSlides" data-picker="${this.pickerName(which)}"
                       aria-describedby="${p}-hint ${p}-rule">
                <p class="form-hint" id="${p}-hint">${t('posts.carousel.hint')}</p>
                ${which === 'tiktok' ? '' : html`
                    <!-- Outside the hint the input is described by, and in a new tab:
                         this is a modal, and leaving it would drop the uploads. -->
                    <p class="slide-help">${UI.helpLink('scheduling#carousels', t('help.link.carousel'), { newTab: true })}</p>
                `}
                <p class="slide-rule" id="${p}-rule"></p>
                <p class="slide-progress" id="${p}-progress"></p>
                <ol class="slide-strip" id="${p}-strip" aria-label="${label}">${this.slideTiles(which)}</ol>
                <input type="hidden" id="${p}-urls" value="${this.slideGuardValue(which)}" data-guard-dirty>
            </div>
        `;
    },

    /** One line per slide, in order: a queued slide counts before it has a URL. */
    slideGuardValue(which) {
        return this.slideList(which).map((s) => `${s.url || s.id}${s.alt ? `\t${s.alt}` : ''}`).join('\n');
    },

    slideTiles(which) {
        const name = this.pickerName(which);
        const list = this.slideList(name);
        return list.map((slide, i) => this.slideTile(name, slide, i, list.length));
    },

    /**
     * One slide: its number, its state, and move earlier / move later / remove.
     *
     * "Earlier" is `arrow-left` and "later" `arrow-right`, and the stylesheet mirrors both
     * under RTL. The list flows from the inline start, so slide 1 is on the right in
     * Arabic and "earlier" points right there — each arrow points where its slide goes.
     * Every button has a focus key, so a move keeps the operator on the slide they moved.
     */
    slideTile(which, slide, index, total) {
        const n = index + 1;
        const src = safeUrl(slide.thumb || slide.url);
        const failed = slide.status === 'failed';
        const working = this.slideWorking(slide);
        let stateClass = '';
        if (failed) stateClass = 'is-failed';
        else if (working) stateClass = 'is-working';
        const earlier = t('posts.carousel.moveEarlier', { n });
        const later = t('posts.carousel.moveLater', { n });
        const remove = t('posts.carousel.remove', { n });
        return html`
            <li class="slide-tile ${html.raw(stateClass)}" data-slide="${slide.id}">
                <div class="slide-thumb">
                    ${src
                        ? html`<img src="${src}" alt="${t('posts.carousel.slide', { n })}">`
                        : html`<i data-lucide="image" aria-hidden="true"></i>`}
                    <span class="slide-num" aria-hidden="true">${UI.formatNumber(n)}</span>
                    ${failed && slide.file ? html`
                        <button type="button" class="slide-state slide-retry" data-action="posts:retrySlide"
                                data-picker="${which}" data-slide="${slide.id}" data-focus-key="${slide.id}-retry"
                                aria-label="${t('posts.carousel.retry', { n })}" title="${slide.error || ''}">
                            <i data-lucide="rotate-cw" aria-hidden="true"></i> ${t('common.retry')}
                        </button>
                    ` : ''}
                    ${failed && !slide.file ? html`
                        <span class="slide-state slide-state--failed" title="${slide.error || ''}">${this.slideStatusLabel('failed')}</span>
                    ` : ''}
                    ${working ? html`
                        <span class="slide-state">
                            <span class="spinner spinner-sm" aria-hidden="true"></span>
                            <span>${this.slideStatusLabel(slide.status)}</span>
                        </span>
                    ` : ''}
                </div>
                <div class="slide-actions">
                    <button type="button" class="icon-btn" data-action="posts:moveSlide"
                            data-picker="${which}" data-slide="${slide.id}" data-dir="-1"
                            data-focus-key="${slide.id}-earlier" aria-label="${earlier}" title="${earlier}"
                            ${index === 0 ? html.raw('disabled') : ''}>
                        <i data-lucide="arrow-left" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="icon-btn" data-action="posts:moveSlide"
                            data-picker="${which}" data-slide="${slide.id}" data-dir="1"
                            data-focus-key="${slide.id}-later" aria-label="${later}" title="${later}"
                            ${index === total - 1 ? html.raw('disabled') : ''}>
                        <i data-lucide="arrow-right" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="icon-btn icon-btn-danger" data-action="posts:removeSlide"
                            data-picker="${which}" data-slide="${slide.id}"
                            data-focus-key="${slide.id}-remove" aria-label="${remove}" title="${remove}">
                        <i data-lucide="trash-2" aria-hidden="true"></i>
                    </button>
                </div>
            </li>
        `;
    },

    /**
     * Repaint one picker from state: the tiles, the count, the rule, the progress line and
     * the guard input. `focusKey` names the control to land on afterwards; without it,
     * whatever inside the strip had focus is found again by its key.
     */
    refreshSlides(which, focusKey) {
        const name = this.pickerName(which);
        const p = this.SLIDE_PICKERS[name].prefix;
        const strip = document.getElementById(`${p}-strip`);
        if (!strip) return;
        const platformSelect = document.getElementById('post-platform-select');
        const platform = platformSelect ? platformSelect.value : '';
        const list = this.slideList(name);

        const active = document.activeElement;
        const inside = active && typeof strip.contains === 'function' && strip.contains(active);
        const keep = focusKey || (inside ? UI.focusKey(active) : null);

        strip.innerHTML = esc(this.slideTiles(name));
        UI.icons(strip);

        const count = document.getElementById(`${p}-count`);
        if (count) {
            count.innerHTML = esc(this.slideCountMarkup(name, platform));
            const limits = this.slideLimits(name, platform);
            count.classList.toggle('is-warning', list.length > 0 && (list.length < limits.min || list.length > limits.max));
        }
        const rule = document.getElementById(`${p}-rule`);
        if (rule) rule.textContent = this.slideRuleText(name, platform);
        const progress = document.getElementById(`${p}-progress`);
        if (progress) progress.textContent = this.slideProgressText(name);
        const urls = document.getElementById(`${p}-urls`);
        if (urls) urls.value = this.slideGuardValue(name);
        if (name === 'tiktok') {
            const summary = document.getElementById('post-tiktok-slides-summary');
            if (summary) summary.innerHTML = esc(list.length ? this.slideCountMarkup(name, platform) : '');
        } else {
            this.refreshSlideAlts();
        }

        if (keep) {
            const el = UI.elementByFocusKey(keep);
            if (el && !el.disabled && typeof el.focus === 'function') el.focus({ preventScroll: true });
        }
    },

    /** Formats a carousel takes. Anything else is refused at the picker, with its name. */
    SLIDE_MIME_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),

    /**
     * Picked files join the end of the list, in the order the picker gave them, and each
     * is prepared and uploaded on its own — so one bad image fails its own tile, not the
     * batch. Only as many as the target has room for are taken; the rest are named.
     */
    pickSlides(input) {
        const which = this.pickerName(input && input.dataset ? input.dataset.picker : '');
        const files = Array.from((input && input.files) || []);
        // Cleared so the same file can be picked again after a remove.
        if (input) input.value = '';
        if (!files.length) return;

        const platformSelect = document.getElementById('post-platform-select');
        const limits = this.slideLimits(which, platformSelect ? platformSelect.value : '');
        const list = this.slideList(which);

        const images = files.filter((f) => this.SLIDE_MIME_TYPES.includes(f.type));
        const refused = files.find((f) => !this.SLIDE_MIME_TYPES.includes(f.type));
        if (refused) UI.toast(t('posts.carousel.notImage', { name: refused.name || '' }), 'error');

        const room = Math.max(0, limits.max - list.length);
        const taken = images.slice(0, room);
        const skipped = images.length - taken.length;
        if (skipped > 0) UI.toast(t('posts.carousel.skipped', { count: skipped, max: limits.max }), 'error');

        if (taken.length) {
            if (!this._slideBatch) this._slideBatch = { main: null, tiktok: null };
            if (!this._slideBatch[which]) this._slideBatch[which] = { ok: 0, failed: [] };
            for (const file of taken) {
                const slide = {
                    id: `slide-${++this._slideCounter}`, file, name: file.name || '',
                    url: '', thumb: '', status: 'queued', error: '',
                };
                list.push(slide);
                this.enqueueSlide(which, slide);
            }
        }
        this.refreshSlides(which);
    },

    /** How many slides are prepared and uploaded at once: steady on a phone connection. */
    SLIDE_CONCURRENCY: 2,

    enqueueSlide(which, slide) {
        this._slideQueue.push({ which, slide, seq: this._slideSeq });
        // Counted from the moment it is queued, so a queued slide holds the submit too.
        this.setUploadBusy(1);
        this.pumpSlides();
    },

    pumpSlides() {
        while (this._slideActive < this.SLIDE_CONCURRENCY && this._slideQueue.length) {
            const job = this._slideQueue.shift();
            this._slideActive++;
            Promise.resolve(this.runSlideJob(job)).finally(() => {
                // A newer modal has reset the counters; this job is not one of its own.
                if (job.seq !== this._slideSeq) return;
                this._slideActive = Math.max(0, this._slideActive - 1);
                this.pumpSlides();
            });
        }
    },

    /**
     * One slide, start to finish: prepare it (JPEG, ≤1440px wide, under the cap), upload
     * it with the same call a single file uses, and record the URL. A slide removed, or a
     * modal closed, while this is in flight is left alone — but the busy count it took is
     * always given back, or the submit button would stay held.
     */
    async runSlideJob(job) {
        const { which, slide, seq } = job;
        const current = () => seq === this._slideSeq && this.slideList(which).includes(slide);
        try {
            if (!current()) return;
            slide.status = 'preparing';
            this.refreshSlides(which);
            const prepared = await this.prepareSlideFile(slide.file);
            if (!current()) return;
            slide.thumb = prepared.thumb || slide.thumb;
            slide.name = prepared.name || slide.name;
            slide.status = 'uploading';
            this.refreshSlides(which);
            const res = await API.uploadMedia({
                filename: prepared.name,
                mime_type: 'image/jpeg',
                base64_data: prepared.dataUrl,
            });
            if (!current()) return;
            const url = res && typeof res.url === 'string' ? res.url : '';
            if (!url) throw new Error(t('error.unexpected'));
            slide.url = url;
            slide.status = 'ready';
            slide.error = '';
            slide.file = null;
            const batch = this._slideBatch && this._slideBatch[which];
            if (batch) batch.ok++;
        } catch (err) {
            if (!current()) return;
            slide.status = 'failed';
            slide.error = this.errorLine(err, true);
            const batch = this._slideBatch && this._slideBatch[which];
            if (batch) batch.failed.push(slide.error);
        } finally {
            if (seq === this._slideSeq) {
                this.setUploadBusy(-1);
                this.refreshSlides(which);
                this.settleSlides(which);
            }
        }
    },

    /**
     * Once nothing in a picker is still on its way: one toast for the whole batch, not one
     * per image — ten failures on a dropped connection would otherwise stack ten errors.
     */
    settleSlides(which) {
        if (this.slideList(which).some((s) => this.slideWorking(s))) return;
        const batch = this._slideBatch && this._slideBatch[which];
        if (!batch) return;
        this._slideBatch[which] = null;
        if (batch.failed.length) {
            UI.toast(t('posts.uploadFailed', { message: batch.failed[0] }), 'error');
        } else if (batch.ok > 0) {
            UI.toast(t('posts.carousel.uploadedAll'));
            Motion.announce(t('posts.carousel.uploadedAll'));
        }
    },

    moveSlide(which, id, delta) {
        const list = this.slideList(which);
        const from = list.findIndex((s) => s.id === id);
        const to = from + (delta < 0 ? -1 : 1);
        if (from === -1 || to < 0 || to >= list.length) return;
        [list[from], list[to]] = [list[to], list[from]];
        // Stay on the same button of the slide that moved; at the end of the list that
        // button is disabled, so land on the one pointing back.
        const atEdge = (delta < 0 && to === 0) || (delta > 0 && to === list.length - 1);
        const side = delta < 0 ? 'earlier' : 'later';
        const back = delta < 0 ? 'later' : 'earlier';
        this.refreshSlides(which, `${id}-${atEdge ? back : side}`);
        Motion.announce(t('posts.carousel.moved', { from: from + 1, to: to + 1 }));
    },

    removeSlide(which, id) {
        const list = this.slideList(which);
        const index = list.findIndex((s) => s.id === id);
        if (index === -1) return;
        list.splice(index, 1);
        // Removing a button removes focus with it: land on the tile that took its place,
        // else the one before, else the picker's own input.
        const next = list[index] || list[index - 1];
        const focusKey = next ? `${next.id}-remove` : `${this.SLIDE_PICKERS[this.pickerName(which)].prefix}-file`;
        this.refreshSlides(which, focusKey);
        Motion.announce(t('posts.carousel.removed', { n: index + 1 }));
    },

    retrySlide(which, id) {
        const slide = this.slideList(which).find((s) => s.id === id);
        if (!slide || slide.status !== 'failed' || !slide.file) return;
        slide.status = 'queued';
        slide.error = '';
        if (!this._slideBatch) this._slideBatch = { main: null, tiktok: null };
        if (!this._slideBatch[which]) this._slideBatch[which] = { ok: 0, failed: [] };
        this.enqueueSlide(which, slide);
        this.refreshSlides(which, `${id}-remove`);
    },

    // ─── Preparing an image ──────────────────────────────────────────────────
    /** Instagram's JPEG, at no more than this width. */
    SLIDE_MAX_WIDTH: 1440,
    SLIDE_JPEG_QUALITY: 0.92,
    /** The local tile preview's short side, so a slide shows before its upload finishes. */
    SLIDE_THUMB_PX: 256,

    /** Does this file need drawing again? Only a JPEG already within width and cap goes as-is. */
    slideNeedsReencode(file, width) {
        return !file || file.type !== 'image/jpeg'
            || !(Number(width) <= this.SLIDE_MAX_WIDTH)
            || !(Number(file.size) <= API.MAX_UPLOAD_BYTES);
    },

    /** Width capped at SLIDE_MAX_WIDTH, height following. Never upscales. */
    slideTargetSize(width, height) {
        const w = Math.max(1, Math.round(Number(width) || 1));
        const h = Math.max(1, Math.round(Number(height) || 1));
        if (w <= this.SLIDE_MAX_WIDTH) return { width: w, height: h };
        return { width: this.SLIDE_MAX_WIDTH, height: Math.max(1, Math.round(h * (this.SLIDE_MAX_WIDTH / w))) };
    },

    /** `IMG_2041.PNG` → `IMG_2041.jpg`: the name says what the bytes now are. */
    jpegFileName(name) {
        const base = String(name || '').replace(/\.[^./\\]*$/, '').trim();
        return `${base || 'slide'}.jpg`;
    },

    /**
     * File → `{ dataUrl, thumb, name }`, ready for `API.uploadMedia`. Anything that is not
     * already a JPEG within 1440px and the cap is drawn onto a canvas and encoded as JPEG
     * at 0.92, stepping quality and then size down until it fits under the upload cap.
     *
     * Decoded through an `<img>`, which applies the photo's EXIF rotation, so a phone
     * picture drawn to the canvas comes out the right way up.
     */
    async prepareSlideFile(file) {
        const name = (file && file.name) || '';
        let decoded;
        try {
            decoded = await this.decodeImage(file);
        } catch {
            throw new Error(t('posts.carousel.convertFailed', { name }));
        }
        const { img, url } = decoded;
        try {
            const width = img.naturalWidth;
            const height = img.naturalHeight;
            if (!width || !height) throw new Error(t('posts.carousel.convertFailed', { name }));
            const thumb = this.slideThumb(img, width, height);
            let blob = file;
            if (this.slideNeedsReencode(file, width)) {
                const size = this.slideTargetSize(width, height);
                blob = await this.encodeSlideJpeg(img, size.width, size.height);
                if (!blob) throw new Error(t('posts.carousel.convertFailed', { name }));
            }
            if (blob.size > API.MAX_UPLOAD_BYTES) throw new Error(t('posts.carousel.stillTooBig', { name }));
            const dataUrl = await this.blobToDataUrl(blob);
            return { dataUrl, thumb, name: this.jpegFileName(name) };
        } finally {
            URL.revokeObjectURL(url);
        }
    },

    decodeImage(file) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => resolve({ img, url });
            img.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('decode'));
            };
            img.src = url;
        });
    },

    /**
     * The quality steps first, then the size: most photos fit at 0.92, and a smaller
     * image is a bigger loss than a slightly softer one. Nine encodes at most.
     */
    async encodeSlideJpeg(img, width, height) {
        let blob = null;
        for (const scale of [1, 0.8, 0.64]) {
            const w = Math.max(1, Math.round(width * scale));
            const h = Math.max(1, Math.round(height * scale));
            for (const quality of [this.SLIDE_JPEG_QUALITY, 0.82, 0.72]) {
                blob = await this.drawJpeg(img, w, h, quality);
                if (blob && blob.size <= API.MAX_UPLOAD_BYTES) return blob;
            }
        }
        return blob;
    },

    /** The canvas for one encode, filled white first: JPEG has no alpha, and a transparent PNG would come out black. */
    drawToCanvas(img, width, height) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);
        return canvas;
    },

    drawJpeg(img, width, height, quality) {
        const canvas = this.drawToCanvas(img, width, height);
        if (!canvas) return Promise.resolve(null);
        return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
    },

    /** A small JPEG data URL for the tile — `safeUrl` takes `data:image/jpeg`, and it is a few KB. */
    slideThumb(img, width, height) {
        const scale = Math.min(1, this.SLIDE_THUMB_PX / Math.min(width, height));
        const canvas = this.drawToCanvas(img, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        if (!canvas) return '';
        try {
            return canvas.toDataURL('image/jpeg', 0.8);
        } catch {
            return '';
        }
    },

    blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(reader.error || new Error('read'));
            reader.readAsDataURL(blob);
        });
    },

    mediaFields(post) {
        const mediaUrl = safeUrl(post && post.media_url);
        const isVideo = post && (post.post_type === 'video' || post.post_type === 'reel');
        const accept = this.mediaAccept(post && post.post_type === 'reel' ? 'video' : (post && post.post_type) || 'image');

        return html`
            <div class="form-group" id="media-url-group">
                <label class="form-label" for="post-media-file">${t('posts.media')}</label>
                <input type="file" id="post-media-file" class="field"
                       accept="${accept}" data-change="posts:handleFileUpload" data-target="media">
                <label class="sr-only" for="post-media-url">${t('posts.mediaUrl')}</label>
                <input class="field mbs-4" id="post-media-url" name="media_url" value="${mediaUrl}" dir="ltr"
                       placeholder="${t('posts.mediaUrlPlaceholder')}" data-input="posts:handleUrlInput" data-guard-dirty>
                <div id="media-upload-progress" class="upload-progress" role="status" aria-live="polite">
                    <span class="spinner spinner-sm"></span>
                    <span>${t('posts.uploading')}</span>
                </div>
                <div id="media-preview-container" class="media-preview ${mediaUrl ? html.raw('is-visible') : ''}">
                    ${mediaUrl
                        ? (isVideo
                            ? html`<video src="${mediaUrl}" muted controls preload="metadata" aria-label="${t('posts.mediaPreview')}"></video>`
                            : html`<img src="${mediaUrl}" alt="${t('posts.mediaPreview')}">`)
                        : ''}
                </div>
                <p class="form-hint">${t('posts.uploadHint')}</p>
            </div>

            ${this.carouselFields()}
            ${this.coverStep(post)}
            ${this.reachFields(post)}
        `;
    },

    // ─── Reach on Instagram: alt text, collaborators, trial reels (GROWTH.md §4) ─
    /**
     * Three levers the Content Publishing API offers, each optional and each validated again on
     * the server, which publishes without any field Instagram refuses for the account:
     *   - `alt_text` on an image, `alt_texts[]` on a carousel, aligned with `media_urls`;
     *   - `collaborators`: up to three usernames, invited to a collab post;
     *   - `trial_reel: { graduation }` on a reel, shown to non-followers first.
     * Shown only while Instagram is a target and the type takes the field; `applyTypeMatrix`
     * decides, and the payload builder re-checks the same rules so a hidden field is never sent.
     */
    ALT_MAX: 200,
    COLLAB_MAX: 3,
    COLLAB_RE: /^[a-z0-9._]{1,30}$/,
    TRIAL_GRADUATIONS: Object.freeze(['MANUAL', 'SS_PERFORMANCE']),

    isInstagramTarget(platform) {
        return platform === 'instagram' || platform === 'both';
    },

    /**
     * A row's reach levers as the composer's shape. The server keeps them in `meta_options`
     * (migration v22), never in `platform_options`, which is TikTok's.
     */
    reachOptionsOf(post) {
        const mo = post && post.meta_options && typeof post.meta_options === 'object' ? post.meta_options : {};
        const pick = (k) => (post && post[k] !== undefined && post[k] !== null ? post[k] : mo[k]);
        const trial = pick('trial_reel');
        return {
            alt_text: typeof pick('alt_text') === 'string' ? pick('alt_text') : '',
            alt_texts: Array.isArray(pick('alt_texts')) ? pick('alt_texts').map((a) => (typeof a === 'string' ? a : '')) : [],
            collaborators: Array.isArray(pick('collaborators')) ? pick('collaborators').map((u) => String(u || '').replace(/^@+/, '')).filter(Boolean) : [],
            trial_reel: trial && typeof trial === 'object' && this.TRIAL_GRADUATIONS.includes(trial.graduation) ? { graduation: trial.graduation } : null,
        };
    },

    cleanAlt(value) {
        return String(value || '').replace(/\s+/g, ' ').trim().slice(0, this.ALT_MAX);
    },

    /** "@a, b @c" → { list: ['a','b','c'], invalid: [], count: 3 }. Pure, so the rules are pinned by tests. */
    parseCollaborators(raw) {
        const parts = String(raw || '').split(/[\s,،]+/).map((x) => x.trim().replace(/^@+/, '').toLowerCase()).filter(Boolean);
        const unique = [...new Set(parts)];
        const invalid = unique.filter((u) => !this.COLLAB_RE.test(u));
        return { list: unique.filter((u) => this.COLLAB_RE.test(u)), invalid, count: unique.length };
    },

    collabProblem(parsed) {
        if (parsed.invalid.length) return t('posts.reach.collabInvalid', { name: `@${parsed.invalid[0]}` });
        if (parsed.count > this.COLLAB_MAX) return t('posts.reach.collabTooMany', { n: parsed.count });
        return '';
    },

    /**
     * Adds `alt_text`, `collaborators` and `trial_reel` where they apply, or says why the post
     * cannot go. `alt_texts` rides with the slides in `attachSlides`, so it cannot drift from them.
     *
     * @returns {{ message: string, field: string }|null}
     */
    attachReach(payload, form) {
        if (!this.isInstagramTarget(payload.platform)) return null;
        const data = new FormData(form);
        const type = payload.post_type;
        if (type === 'image') {
            const raw = String(data.get('alt_text') || '');
            if (raw.trim().length > this.ALT_MAX) return { message: t('posts.reach.altTooLong', { max: this.ALT_MAX }), field: 'post-alt-text' };
            const alt = this.cleanAlt(raw);
            if (alt) payload.alt_text = alt;
        }
        if (type === 'image' || type === 'carousel' || type === 'video') {
            const parsed = this.parseCollaborators(data.get('collaborators'));
            const problem = this.collabProblem(parsed);
            if (problem) return { message: problem, field: 'post-collaborators' };
            if (parsed.list.length) payload.collaborators = parsed.list;
        }
        if (type === 'video' && data.get('trial_reel') === 'on') {
            const graduation = String(data.get('trial_graduation') || '');
            payload.trial_reel = { graduation: this.TRIAL_GRADUATIONS.includes(graduation) ? graduation : 'MANUAL' };
        }
        return null;
    },

    countText(n, max) {
        return t('posts.reach.altCount', { n: UI.formatNumber(n), max: UI.formatNumber(max) });
    },

    reachFields(post) {
        const saved = this.reachOptionsOf(post);
        const alt = saved.alt_text.slice(0, this.ALT_MAX);
        const collab = saved.collaborators.map((u) => `@${u}`).join(', ');
        const trial = saved.trial_reel;
        const auto = trial && trial.graduation === 'SS_PERFORMANCE';
        // Folded unless the row already carries a value: these are levers, not steps.
        const hasValues = !!(alt || saved.alt_texts.some(Boolean) || saved.collaborators.length || trial);
        return html`
            <details class="reach-fields hidden" id="reach-fields" ${hasValues ? html.raw('open') : ''}>
                <summary class="reach-title">
                    <i data-lucide="trending-up" aria-hidden="true"></i>
                    <span>${t('posts.reach.title')} <span class="label-optional">${t('common.optional')}</span></span>
                    <span class="composer-chevron" aria-hidden="true"><i data-lucide="chevron-down"></i></span>
                </summary>
                <!-- A wrapper, because a <details> does not lay its own children out as a grid everywhere. -->
                <div class="reach-body">

                <div class="form-group hidden" id="reach-alt-group">
                    <div class="field-head">
                        <label class="form-label" for="post-alt-text">${t('posts.reach.altText')} <span class="label-optional">${t('common.optional')}</span></label>
                        <span class="field-count" id="post-alt-count">${this.countText(alt.length, this.ALT_MAX)}</span>
                    </div>
                    <textarea class="field-textarea user-content reach-alt" id="post-alt-text" name="alt_text" dir="auto" rows="2"
                              maxlength="${this.ALT_MAX}" placeholder="${t('posts.reach.altPlaceholder')}"
                              data-input="posts:altInput" data-guard-dirty aria-describedby="post-alt-hint">${alt}</textarea>
                    <p class="form-hint" id="post-alt-hint">${t('posts.reach.altHint')}</p>
                    <p class="reach-learn">${UI.helpLink('seo#alt-text', t('help.link.altText'), { newTab: true })}</p>
                </div>

                <div class="form-group hidden" id="reach-alts-group">
                    <p class="form-label" id="post-slide-alts-label">${t('posts.reach.altSlides')} <span class="label-optional">${t('common.optional')}</span></p>
                    <p class="form-hint">${t('posts.reach.altSlidesHint')}</p>
                    <ol class="slide-alts" id="post-slide-alts" aria-labelledby="post-slide-alts-label">${this.slideAltRows()}</ol>
                    <p class="reach-learn">${UI.helpLink('seo#alt-text', t('help.link.altText'), { newTab: true })}</p>
                </div>

                <div class="form-group hidden" id="reach-collab-group">
                    <div class="field-head">
                        <label class="form-label" for="post-collaborators">${t('posts.reach.collaborators')} <span class="label-optional">${t('common.optional')}</span></label>
                        <span class="field-count" id="post-collab-count">${t('posts.reach.collabCount', { n: UI.formatNumber(saved.collaborators.length) })}</span>
                    </div>
                    <input class="field" id="post-collaborators" name="collaborators" dir="ltr" autocomplete="off" spellcheck="false"
                           value="${collab}" placeholder="${t('posts.reach.collabPlaceholder')}" data-input="posts:collabInput" data-guard-dirty
                           aria-describedby="post-collab-hint post-collab-problem">
                    <p class="form-hint" id="post-collab-hint">${t('posts.reach.collabHint')}</p>
                    <p class="form-hint text-warning hidden" id="post-collab-problem" role="status"></p>
                    <p class="reach-learn">${UI.helpLink('seo#collabs', t('help.link.collabs'), { newTab: true })}</p>
                </div>

                <div class="form-group hidden" id="reach-trial-group">
                    <div class="switch-row">
                        <label class="switch" for="post-trial-reel">
                            <input type="checkbox" id="post-trial-reel" name="trial_reel" data-change="posts:trialToggle" data-guard-dirty
                                   aria-describedby="post-trial-hint" ${trial ? html.raw('checked') : ''}>
                            <span class="switch-track"></span>
                        </label>
                        <span class="switch-text">
                            <label class="switch-label" for="post-trial-reel">${t('posts.reach.trial')}</label>
                            <span class="form-hint" id="post-trial-hint">${t('posts.reach.trialHint')}</span>
                        </span>
                    </div>
                    <fieldset class="reach-trial-options ${trial ? '' : html.raw('hidden')}" id="reach-trial-options">
                        <legend class="form-label">${t('posts.reach.graduation')}</legend>
                        <label class="reach-radio"><input type="radio" name="trial_graduation" value="MANUAL" ${auto ? '' : html.raw('checked')}> ${t('posts.reach.gradManual')}</label>
                        <label class="reach-radio"><input type="radio" name="trial_graduation" value="SS_PERFORMANCE" ${auto ? html.raw('checked') : ''}> ${t('posts.reach.gradPerformance')}</label>
                    </fieldset>
                    <p class="reach-learn">${UI.helpLink('seo#trial-reels', t('help.link.trialReels'), { newTab: true })}</p>
                </div>
                </div>
            </details>
        `;
    },

    /** One alt-text field per carousel slide, in slide order, keyed by the slide (not its index). */
    slideAltRows() {
        return this.slideList('main').map((slide, i) => {
            const n = i + 1;
            const src = safeUrl(slide.thumb || slide.url);
            const alt = String(slide.alt || '');
            const id = `post-slide-alt-${slide.id}`;
            return html`
                <li class="slide-alt-row">
                    <span class="slide-alt-thumb" aria-hidden="true">${src ? html`<img src="${src}" alt="">` : UI.formatNumber(n)}</span>
                    <div class="slide-alt-body">
                        <div class="field-head">
                            <label class="form-label" for="${id}">${t('posts.reach.altSlide', { n })}</label>
                            <span class="field-count" id="${id}-count">${this.countText(alt.length, this.ALT_MAX)}</span>
                        </div>
                        <input class="field user-content" id="${id}" dir="auto" maxlength="${this.ALT_MAX}" autocomplete="off"
                               value="${alt}" data-input="posts:slideAltInput" data-slide="${slide.id}">
                    </div>
                </li>
            `;
        });
    },

    /** Repaint the rows from the slides (order, adds, removes), keeping focus and the caret. */
    refreshSlideAlts() {
        const host = document.getElementById('post-slide-alts');
        if (!host) return;
        const focus = UI.captureFocus(host);
        host.innerHTML = esc(this.slideAltRows());
        UI.icons(host);
        UI.restoreFocus(focus);
    },

    onSlideAlt(el) {
        const slide = this.slideList('main').find((x) => x.id === (el && el.dataset ? el.dataset.slide : ''));
        if (!slide) return;
        slide.alt = String(el.value || '').slice(0, this.ALT_MAX);
        const count = document.getElementById(`post-slide-alt-${slide.id}-count`);
        if (count) count.textContent = this.countText(slide.alt.length, this.ALT_MAX);
        const guard = document.getElementById(`${this.SLIDE_PICKERS.main.prefix}-urls`);
        if (guard) guard.value = this.slideGuardValue('main');
    },

    onAltInput(el) {
        const count = document.getElementById('post-alt-count');
        if (count && el) count.textContent = this.countText(String(el.value || '').length, this.ALT_MAX);
    },

    onCollabInput(el) {
        const parsed = this.parseCollaborators(el ? el.value : '');
        const count = document.getElementById('post-collab-count');
        if (count) {
            count.textContent = t('posts.reach.collabCount', { n: UI.formatNumber(parsed.count) });
            count.classList.toggle('is-warning', parsed.count > this.COLLAB_MAX || parsed.invalid.length > 0);
        }
        const problem = document.getElementById('post-collab-problem');
        if (problem) {
            const text = this.collabProblem(parsed);
            problem.textContent = text;
            problem.classList.toggle('hidden', !text);
        }
    },

    onTrialToggle(el) {
        const options = document.getElementById('reach-trial-options');
        if (options) options.classList.toggle('hidden', !(el && el.checked));
    },

    /** Which reach fields apply to this platform and type — the one reading of the rules above. */
    reachVisibility(platform, type) {
        const ig = this.isInstagramTarget(platform);
        return {
            alt: ig && type === 'image',
            alts: ig && type === 'carousel',
            collab: ig && (type === 'image' || type === 'carousel' || type === 'video'),
            trial: ig && type === 'video',
        };
    },

    applyReachMatrix(platform, type) {
        const v = this.reachVisibility(platform, type);
        const toggle = (id, on) => { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', !on); };
        toggle('reach-alt-group', v.alt);
        toggle('reach-alts-group', v.alts);
        toggle('reach-collab-group', v.collab);
        toggle('reach-trial-group', v.trial);
        toggle('reach-fields', v.alt || v.alts || v.collab || v.trial);
        if (v.alts) this.refreshSlideAlts();
    },

    /**
     * What replaces the single media field when the type is Carousel: the slide picker,
     * and — only with "Also send to TikTok" — a collapsed second picker for TikTok's own
     * 9:16 set. Both start hidden; `applyTypeMatrix()` shows whichever applies.
     */
    carouselFields() {
        return html`
            <div class="form-group hidden" id="carousel-group">
                ${this.slidePicker('main')}
            </div>
            <details class="form-group slide-alt hidden" id="tiktok-slides-group">
                <summary class="form-label tiktok-app-summary">
                    <i data-lucide="chevron-down" aria-hidden="true"></i>
                    <span>${t('posts.carousel.tiktokDifferent')}</span>
                    <span class="field-count" id="post-tiktok-slides-summary"></span>
                </summary>
                <p class="form-hint">${t('posts.carousel.tiktokDifferentHint')}</p>
                ${this.slidePicker('tiktok')}
            </details>
        `;
    },

    /**
     * The thumbnail step. Two tiles side by side: what Instagram would pick on
     * its own (literally the video element at frame 0) and what the cover will
     * make it instead. The problem this field solves is visual, so the control
     * for it is visual too.
     */
    coverStep(post) {
        const coverUrl = safeUrl(post && post.cover_url);
        const mediaUrl = safeUrl(post && post.media_url);
        const isVideo = post && (post.post_type === 'video' || post.post_type === 'reel');

        // Folded unless a cover is already chosen — but the state stays on the
        // summary line, so "no cover" is never hidden behind the fold.
        return html`
            <details class="cover-step ${isVideo ? '' : html.raw('hidden')}" id="cover-url-group" ${coverUrl ? html.raw('open') : ''}>
                <summary class="cover-step-head">
                    <i data-lucide="image-plus" aria-hidden="true"></i>
                    <h4>${t('posts.cover.step')}</h4>
                    <span class="cover-step-state" id="cover-step-state">${this.coverStateMarkup(coverUrl)}</span>
                    <span class="composer-chevron" aria-hidden="true"><i data-lucide="chevron-down"></i></span>
                </summary>
                <p class="cover-step-why">${t('posts.cover.why')}</p>

                <label class="form-label" for="post-cover-file">
                    ${t('posts.cover.upload')} <span class="label-optional">${t('common.optional')}</span>
                </label>
                <input type="file" id="post-cover-file" class="field"
                       accept="image/*" data-change="posts:handleFileUpload" data-target="cover">
                <label class="sr-only" for="post-cover-url">${t('posts.cover.url')}</label>
                <input class="field mbs-4" id="post-cover-url" name="cover_url" value="${coverUrl}" dir="ltr"
                       placeholder="${t('posts.cover.urlPlaceholder')}" data-input="posts:refreshCoverPreview" data-guard-dirty>
                <div id="cover-upload-progress" class="upload-progress" role="status" aria-live="polite">
                    <span class="spinner spinner-sm"></span>
                    <span>${t('posts.cover.uploading')}</span>
                </div>

                <div class="cover-compare" id="cover-compare">
                    ${this.coverTiles(mediaUrl, coverUrl)}
                </div>
            </details>
        `;
    },

    /** The one word on the folded step: chosen, or not. */
    coverStateMarkup(coverUrl) {
        return coverUrl
            ? html`<span class="text-success">${t('posts.cover.set')}</span>`
            : html`<span class="text-warning">${t('posts.cover.missing')}</span>`;
    },

    coverTiles(mediaUrl, coverUrl) {
        return html`
            <div class="cover-tile ${coverUrl ? '' : html.raw('is-chosen')}">
                <div class="cover-tile-frame">
                    ${mediaUrl
                        ? html`<video src="${mediaUrl}" muted preload="metadata" aria-hidden="true"></video>`
                        : html`<i data-lucide="video-off" aria-hidden="true"></i>`}
                </div>
                <p class="cover-tile-label">${t('posts.cover.frameZero')}</p>
            </div>
            <div class="cover-tile ${coverUrl ? html.raw('is-chosen') : ''}">
                <div class="cover-tile-frame">
                    ${coverUrl
                        ? html`<img src="${coverUrl}" alt="${t('posts.cover.gridPreview')}">`
                        : html`<i data-lucide="image-off" aria-hidden="true"></i>`}
                </div>
                <p class="cover-tile-label">${coverUrl ? t('posts.cover.set') : t('posts.cover.missing')}</p>
            </div>
            <p class="cover-note">${t('posts.cover.gridPreview')}</p>
        `;
    },

    refreshCoverPreview() {
        const host = document.getElementById('cover-compare');
        if (!host) return;
        const media = document.getElementById('post-media-url');
        const cover = document.getElementById('post-cover-url');
        const coverUrl = safeUrl(cover && cover.value);
        host.innerHTML = esc(this.coverTiles(safeUrl(media && media.value), coverUrl));
        UI.icons(host);
        const state = document.getElementById('cover-step-state');
        if (state) state.innerHTML = esc(this.coverStateMarkup(coverUrl));
    },

    /**
     * The scheduling block. `scheduleNoteText()` is recomputed on every change
     * of the time field, so the operator watches the answer stay on the same
     * 00:00 UTC run while they nudge the minutes — which is the point: seeing
     * it NOT move is what teaches that the minute is not what counts.
     */
    /**
     * `min` is set by the CREATE modal only: a new post cannot be scheduled in
     * the past, but the edit form must still open an overdue row without the
     * browser refusing the unchanged time.
     */
    scheduleFields(value, min, composer) {
        // `composer` is null for Edit; for the composer it says whether "Next free time" is offered: `{ offer }`.
        const zone = UI.zone();
        const device = UI.deviceZone();
        // The composer in a workspace with Studio offers "Next free time" first (the scheduling block); Edit, and a workspace without
        // Studio, keep the plain field. Either way the field is the one `handleCreate` / `handleEdit` read, named scheduled_time.
        const block = composer && composer.offer ? UI.scheduleChoice.markup({ ...this.composerOpts(), atValue: value, atMin: min, atRequired: true, atGuard: true }) : null;
        return html`
            <div class="form-group" id="schedule-time-group">
                ${block || html`
                <label class="form-label" for="post-scheduled-time">${t('posts.schedule.label', { city: UI.zoneCity(zone) })}</label>
                <input type="datetime-local" class="field" id="post-scheduled-time" name="scheduled_time"
                       value="${value}" ${min ? html`min="${min}"` : ''} data-input="${composer ? 'posts:composerAtInput' : 'posts:refreshScheduleNote'}" data-guard-dirty required>`}
                ${device !== zone ? html`<p class="form-hint" id="post-scheduled-zone-hint">${t('posts.schedule.deviceZone', { device: UI.zoneCity(device), city: UI.zoneCity(zone) })}</p>` : ''}
                <div class="schedule-truth">
                    <i data-lucide="info" aria-hidden="true"></i>
                    <div>
                        ${t('posts.schedule.truth')}
                        <span class="schedule-actual" id="schedule-actual">${this.scheduleNoteText(value)}</span>
                    </div>
                </div>
            </div>
        `;
    },

    // ─── The composer's time: "Next free time" or a time of the person's own (R2-SC-7) ───
    /**
     * What the scheduling block is filled with in the composer. The time field stays the real `scheduled_time` field, always enabled
     * and always holding the time that will be sent (the slot's while "Next free time" is chosen), so `handleCreate` reads it exactly
     * as before. "Now" is not a radio here: the Publish-now switch below already does it.
     */
    composerOpts() {
        const c = this.composer || { slotOffer: false, slot: null };
        return {
            prefix: 'post',
            zone: UI.zone(),
            slot: c.slot || { status: 'loading', next: null },
            choices: { slot: !!c.slotOffer, now: false, at: true },
            mirror: true,
            atName: 'scheduled_time',
            atId: 'post-scheduled-time',
            legend: t('posts.schedule.label', { city: UI.zoneCity(UI.zone()) }),
            handlers: { change: 'posts:composerWhen', input: 'posts:composerAtInput' },
            holdWhileLoading: true,
            submitId: 'schedule-submit-btn',
            canRelease: () => !(this._uploadsInFlight > 0),
        };
    },

    /** The words on the composer's submit button: the time it will schedule for, named. */
    composerSubmitHtml(form, iso) {
        const when = iso ? UI.scheduleChoice.when(iso, UI.zone()) : '';
        const label = form ? UI.scheduleChoice.submitLabel(form, this.composerOpts()) : (when ? t('schedule.choice.submitAt', { when }) : t('schedule.choice.submit'));
        return html`<i data-lucide="plus" aria-hidden="true"></i> <span id="post-schedule-submit-label">${label}</span>`;
    },

    /** The open composer's form, or null: Edit's form has the same id, and must never be touched by the composer's block. */
    composerForm() {
        const form = document.getElementById('post-schedule-form');
        return form && !(form.dataset && form.dataset.id) ? form : null;
    },

    /** Typing in the time field is choosing it: the radio follows at once, the button names what is typed, the note is debounced. */
    composerAtInput(el) {
        const form = el && el.closest ? el.closest('form') : this.composerForm();
        const radio = form && form.querySelector ? form.querySelector('input[name="when"][value="at"]') : null;
        if (radio && !radio.checked) radio.checked = true;
        if (form) UI.scheduleChoice.sync(form, this.composerOpts());
        debouncedScheduleNote();
    },

    /** The block changed (or its slot arrived): the field, the button and the "expected" note agree. Not while Publish now is on. */
    composerSync() {
        const form = this.composerForm();
        if (!form) return;
        UI.scheduleChoice.sync(form, this.composerOpts());
        this.refreshScheduleNote();
    },

    /** Read "the next free time" (the same read Infographics and Explainers use) and say it in the composer. Needs the Studio module. */
    async loadComposerSlot() {
        const seq = (this._composerSlotSeq = (this._composerSlotSeq || 0) + 1);
        let slot;
        try {
            // A read that hangs must not hold the Schedule button: after 5 s it counts as unreadable and the time field is the choice.
            let timer;
            const res = await Promise.race([
                API.getInfographicNextSlot(),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('slot timeout')), 5000); }),
            ]).finally(() => clearTimeout(timer));
            if (res && typeof res.timezone === 'string') UI.setZone(res.timezone);
            const next = res && typeof res.next_slot === 'string' && UI._date(res.next_slot) ? res.next_slot : null;
            slot = { status: next ? 'ready' : 'none', next };
        } catch {
            slot = { status: 'error', next: null };
        }
        // The composer may have been closed, or another opened, while the answer was on its way.
        if (seq !== this._composerSlotSeq || !this.composer) return;
        this.composer.slot = slot;
        const form = this.composerForm();
        if (!form) return;
        // The answer rewrites the field: that is not the person's edit, so a Cancel straight after opening must not ask about it.
        const wasDirty = UI.isModalDirty();
        UI.scheduleChoice.applySlot(form, this.composerOpts());
        if (!wasDirty) UI._snapshotGuard(document.getElementById('modal-content'));
        this.refreshScheduleNote();
    },

    /**
     * ── IS THERE A FREQUENT PUBLISH SWEEP? MEASURE, DO NOT READ. ──
     *
     * `publishDuePosts()` has exactly two callers (`src/routes/api.ts:352` and
     * `:714`). The first is inside `GET /api/jobs/drain`, which only the GitHub
     * Actions schedule calls; the second is inside `GET /api/cron/publish`,
     * which is the Vercel cron — once a day at 00:00 UTC, a Hobby-plan limit.
     * `drainInline()` runs after every webhook but drains the JOB QUEUE only; it
     * does not publish posts. So if the GitHub schedule is not running, the
     * daily cron is the only thing that publishes anything.
     *
     * It is not running. Measured 2026-09-22:
     *
     *     $ gh run list --workflow=drain.yml
     *     11:32:21Z  workflow_dispatch  success   <- the only green run, ever
     *     09:51:08Z  schedule           failure
     *     05:05:12Z  schedule           failure
     *     00:18:36Z  schedule           failure
     *     21:49:25Z  schedule           failure   (2026-09-21)
     *
     * Five runs in the workflow's whole history. Every `schedule` run has
     * failed, they landed 2.5-5 hours apart rather than every five minutes, and
     * in the 117 minutes after `CRON_SECRET` was finally set — which fixed the
     * failures — not one scheduled run fired, against ~23 expected at a
     * five-minute cron. The single success is a manual `workflow_dispatch`.
     * That proves the endpoint and the secret; it does not prove the schedule.
     *
     * This constant was briefly `true`, on the strength of FLOWS.md §3.2 and
     * `drain.yml`'s own header saying "every ~5-15 minutes". Both describe the
     * INTENT. Reading intent as behaviour put "publishes within ~15 minutes" in
     * front of an operator whose post would not go out until the next midnight
     * — wrong by up to 24 hours in the direction where someone schedules an
     * evening post, watches the window lapse, and concludes the product is
     * broken. The conservative answer being wrong costs an early publish; the
     * optimistic one costs trust.
     *
     * ── TO FLIP THIS, CHECK ONE OF THESE FIRST ──
     *
     *   1. `gh run list --workflow=drain.yml` shows a green row whose trigger is
     *      literally `schedule` (not `workflow_dispatch` — a manual run proves
     *      only that someone pressed the button).
     *   2. `heroku ps:scale worker=1 -a autoreply-pro-worker` has been run; the
     *      dyno polls the same endpoint every `POLL_INTERVAL_MS` (240 s since
     *      2026-12-06), on since 2026-09-22: `heroku ps -a autoreply-pro-worker`.
     *
     * Either one makes the frequent figure correct. Then this is a one-line
     * change: set it to `true`. `publishWindow()` and the copy already carry
     * both regimes, so nothing else moves.
     */
    FREQUENT_SWEEP: true,

    /**
     * The tail on a frequent sweep, used only when `FREQUENT_SWEEP` is true.
     *
     * 10 minutes, worked out from the sweep that runs: the Heroku worker
     * (`heroku-worker/worker.mjs`) polls `GET /api/jobs/drain` — the endpoint
     * that calls `publishDuePosts()` — every `POLL_INTERVAL_MS`, 240 s since
     * 2026-12-06 (120 s from 2026-11-08, 60 s before), slowed to save Vercel
     * Hobby's Active CPU. Probe jobs on 2026-09-22, under the 60 s poll, were
     * claimed after 15s, 26s and 61s: a fixed poll costs 0 to one interval,
     * depending on where the insert lands in the cycle.
     *
     * So the poll costs up to ~4 minutes. A reel Instagram is still processing
     * after the 25 s container budget (`instagram.ts`) is held and goes out on
     * the NEXT sweep, ~4 minutes more: ~8.5 minutes is the worst case, and 10
     * covers it. Move this whenever `POLL_INTERVAL_MS` moves.
     *
     * NOT 15 minutes any more. That number was the slow end of GitHub Actions'
     * "every ~5-15 minutes", and GitHub is not what runs this — its scheduled
     * runs have never once succeeded. If the worker is ever scaled back to zero
     * (`heroku ps:scale worker=0`), `FREQUENT_SWEEP` goes back to false; the
     * daily cron is the only other caller.
     */
    FREQUENT_SWEEP_LAG_MS: 10 * 60 * 1000,

    /** The tail as whole minutes, for the copy. Single source of truth with the constant above. */
    sweepLagMinutes() {
        return Math.round(this.FREQUENT_SWEEP_LAG_MS / 60000);
    },

    /**
     * When a post requested at `iso` will actually publish.
     *
     * Pure, and separated from the copy for exactly that reason: this is the
     * claim the screen makes to the operator about their own posting schedule,
     * and `src/dashboard/screens.test.ts` pins it rather than trusting a reading
     * of the template it is interpolated into.
     *
     * Two regimes, chosen by `FREQUENT_SWEEP` above:
     *
     *   - daily (today) — the Vercel cron fires at a known INSTANT, so there is
     *     no spread to express and the window collapses to a point: `until`
     *     equals `from`. `UI.nextCronRun()` computes that instant and is reused
     *     rather than reimplemented here.
     *   - frequent — the post goes out at about the requested time, with a tail.
     *
     * @param {string|Date|null} iso   the requested time
     * @param {number} [now]           epoch ms, injectable so the test has a clock
     * @returns {{ isPast: boolean, from: Date, until: Date, frequent: boolean }|null}
     */
    publishWindow(iso, now) {
        if (!iso) return null;
        const requested = iso instanceof Date ? iso : new Date(iso);
        if (Number.isNaN(requested.getTime())) return null;
        const at = typeof now === 'number' ? now : Date.now();

        // A time already past does not publish in the past: it publishes on the
        // next run, counted from NOW rather than from the requested instant.
        // Without this an overdue post claimed a moment that had already gone.
        const isPast = requested.getTime() <= at;
        const after = isPast ? new Date(at) : requested;

        if (!this.FREQUENT_SWEEP) {
            const run = UI.nextCronRun(after);
            return { isPast, from: run, until: run, frequent: false };
        }
        return {
            isPast,
            from: after,
            until: new Date(after.getTime() + this.FREQUENT_SWEEP_LAG_MS),
            frequent: true,
        };
    },

    /**
     * The window as a sentence. The ONE place a window becomes copy.
     *
     * Two callers — the note under the form field and the line on each queued
     * card — and they used to each pick their own key. They promptly diverged:
     * the note was corrected to the daily reality while the card went on
     * promising "within about 15 minutes" for the same post. That is the same
     * failure as the three hand-copied reset lists in inbox.js, so it gets the
     * same treatment.
     *
     * Four keys, not two: the regime decides which pair is used, so flipping
     * `FREQUENT_SWEEP` needs no edit here. The `isPast` split survives both —
     * "that time has already passed" is the line that stops the operator
     * waiting for something queued behind a run they have already missed.
     */
    publishWindowText(win) {
        if (!win) return '';
        const when = UI.formatDateTime(win.from, { zone: true });
        if (win.frequent) {
            return win.isPast
                // The number in the copy comes FROM the constant. It used to be
                // written into the translation string, so changing the tail left
                // the screen quoting the old figure.
                ? t('posts.schedule.pastExpected', { minutes: this.sweepLagMinutes() })
                : t('posts.schedule.expected', { when, minutes: this.sweepLagMinutes() });
        }
        return win.isPast
            ? t('posts.schedule.pastExpectedDaily', { when })
            : t('posts.schedule.expectedDaily', { when });
    },

    /** What the time field holds (wall time in the workspace's zone, `UI.zone()`) as an ISO instant; null when it is not a time. */
    readScheduleInput(value) {
        return UI.zoneInput(value, UI.zone());
    },

    scheduleNoteText(localValue) {
        return this.publishWindowText(this.publishWindow(this.readScheduleInput(localValue)));
    },

    refreshScheduleNote() {
        const input = document.getElementById('post-scheduled-time');
        const note = document.getElementById('schedule-actual');
        if (!input || !note) return;
        const window = this.publishWindow(this.readScheduleInput(input.value));
        note.textContent = this.scheduleNoteText(input.value);
        note.classList.toggle('is-warning', !!(window && window.isPast));
    },

    modalHeader(title) {
        return html`
            <div class="modal-header">
                <h2 class="modal-title">${title}</h2>
                <button type="button" class="modal-close" data-action="ui:closeModal" aria-label="${t('common.closeDialog')}">
                    <i data-lucide="x" aria-hidden="true"></i>
                </button>
            </div>
        `;
    },

    // ─── Boost: Meta ads for a published post (the owner's; created PAUSED, only Activate spends) ──────────

    /** Statuses in which a boost still holds the post's slot on its platform: a second one is not offered beside it. */
    BOOST_LIVE: Object.freeze(['creating', 'paused', 'active']),
    BOOST_OBJECTIVES: Object.freeze(['ENGAGEMENT', 'AWARENESS', 'TRAFFIC']),
    /** The countries the owner is most likely to target; any other ISO-2 code can be typed. */
    BOOST_COUNTRIES: Object.freeze(['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG', 'JO', 'IQ', 'MA', 'US', 'GB']),
    BOOST_FIELDS: Object.freeze({
        platform: 'boost-platform', dailyBudget: 'boost-daily', days: 'boost-days', objective: 'boost-objective', country: 'boost-country', link: 'boost-link',
    }),

    /**
     * Whether Boost is on offer, and the boosts that exist. Settings are asked once per visit; a failure of any kind (403 for a member who is
     * not the owner, 404 where the route is not deployed, a network error) is "no Boost": silently, with no toast and no panel.
     */
    async loadAds() {
        const state = this.ads;
        if (typeof API.getAdsSettings !== 'function') return;
        if (!state.checked) {
            try {
                const settings = await API.getAdsSettings();
                state.settings = settings && settings.configured ? settings : null;
            } catch (err) {
                state.settings = null;
            }
            state.checked = true;
        }
        if (!state.settings) { state.boosts = []; return; }
        try {
            const answer = await API.getAdsBoosts();
            state.boosts = Array.isArray(answer && answer.boosts) ? answer.boosts : [];
        } catch (err) {
            // The list on screen stays as it was; Refresh on a boost says why when it matters.
        }
    },

    /** The platforms this published row has an id on: `FB:<id> | IG:<id>`, the same reading the server makes of it. */
    boostPlatformsOf(post) {
        const raw = String((post && post.published_post_id) || '');
        const out = [];
        if (/(?:^|\s)IG:[^\s|]+/.test(raw)) out.push('instagram');
        if (/(?:^|\s)FB:[^\s|]+/.test(raw)) out.push('facebook');
        return out;
    },

    /** The row's boosts that are not deleted, newest first (the server's order). */
    boostsForPost(post) {
        const list = this.ads && Array.isArray(this.ads.boosts) ? this.ads.boosts : [];
        return list.filter((b) => b && String(b.postId) === String(post.id) && b.status !== 'deleted');
    },

    /** The platforms of this row a new boost could still go to: it has an id there and no boost already holds the slot. */
    boostFreePlatforms(post) {
        if (!this.ads || !this.ads.settings || !post || post.status !== 'PUBLISHED') return [];
        const taken = new Set(this.boostsForPost(post).filter((b) => this.BOOST_LIVE.includes(b.status)).map((b) => b.platform));
        return this.boostPlatformsOf(post).filter((p) => !taken.has(p));
    },

    boostButton(post) {
        if (!this.boostFreePlatforms(post).length) return '';
        const boost = UI.button({
            variant: 'primary', size: 'sm', icon: 'trending-up', label: t('boost.button'),
            action: 'posts:boostOpen', data: { id: post.id }, focusKey: `post-boost-${post.id}`,
        });
        // A7: Claude drafts a whole campaign from this post; it waits in Ads → Proposals for the owner's approval.
        const suggest = UI.button({
            variant: 'ghost', size: 'sm', icon: 'sparkles', label: t('ads.proposals.suggest'),
            action: 'posts:adsSuggest', data: { id: post.id }, focusKey: `post-suggest-${post.id}`,
        });
        return html`${boost}${suggest}`;
    },

    /** "Suggest a campaign" on a published post: a drafting proposal, then Ads → Proposals. */
    async adsSuggest(id) {
        const post = (this.posts || []).find((p) => String(p.id) === String(id));
        const platform = post ? this.boostFreePlatforms(post)[0] || this.boostPlatformsOf(post)[0] : undefined;
        try {
            if (typeof AdsProposalsPage === 'undefined' && typeof App !== 'undefined' && typeof App.loadPageModule === 'function') await App.loadPageModule('ads_proposals');
        } catch { /* said below */ }
        if (typeof AdsProposalsPage === 'undefined') { UI.toast(t('error.unexpected'), 'error'); return; }
        await AdsProposalsPage.suggestFromPost(String(id), platform);
    },

    /** `12.5 USD` as one isolated run: a currency code never reorders an Arabic sentence. */
    boostMoney(amount, currency) {
        const n = Number(amount);
        if (amount === null || amount === undefined || !Number.isFinite(n)) return '—';
        return `⁦${UI.formatNumber(n)}${currency ? ` ${currency}` : ''}⁩`;
    },

    /** "one day", "3 days": the count with its own plural form, so a sentence never says "1 days" (Arabic has six forms). */
    boostDays(n) {
        const count = Number(n);
        return Number.isFinite(count) ? t('boost.daysCount', { count }) : '—';
    },

    /** The ad account in a sentence: its name, else its id, isolated by its own first strong letter. */
    boostAccount() {
        const settings = this.ads.settings || {};
        const name = (settings.account && settings.account.name) || settings.adAccountId || '';
        return `⁨${String(name)}⁩`;
    },

    boostStatusChip(status) {
        const tone = { creating: 'badge-info', paused: 'badge-neutral', active: 'badge-success', completed: 'badge-info', failed: 'badge-danger' };
        const key = `boost.status.${status}`;
        const said = t(key);
        return html`<span class="badge ${html.raw(tone[status] || 'badge-neutral')}" data-boost-status="${status}">${said === key ? String(status) : said}</span>`;
    },

    boostObjectiveLabel(objective) {
        const key = `boost.objective.${objective}`;
        const said = t(key);
        return said === key ? String(objective || '') : said;
    },

    /** The boosts on a published card: a chip, what was planned, what was spent and reached, and what can be done next. */
    renderBoostBlock(post) {
        const list = this.boostsForPost(post);
        if (!list.length) return '';
        return html`<div class="boost-list">${list.map((b) => this.renderBoostBox(b))}</div>`;
    },

    renderBoostBox(b) {
        const money = (n) => this.boostMoney(n, b.currency);
        const badge = this.platformBadge(b.platform);
        const insights = b.insights && typeof b.insights === 'object' ? b.insights : null;
        const metrics = insights
            ? [['reach', insights.reach], ['impressions', insights.impressions], ['clicks', insights.clicks], ['results', insights.results]]
                .filter(([, v]) => v !== null && v !== undefined)
                .map(([name, v]) => html`<span>${t(`boost.insight.${name}`)} <strong>${UI.ltr(UI.formatNumber(v))}</strong></span>`)
            : [];
        if (insights && insights.cpm !== null && insights.cpm !== undefined) {
            metrics.push(html`<span>${t('boost.insight.cpm')} <strong>${UI.ltr(money(insights.cpm))}</strong></span>`);
        }
        const id = b.id;
        const canRefresh = b.status === 'paused' || b.status === 'active' || b.status === 'completed' || b.status === 'creating';
        return html`
            <div class="boost-box" data-boost-id="${id}">
                <div class="boost-box-head">
                    <span class="badge ${html.raw(badge.cls)}"><i data-lucide="${badge.icon}" aria-hidden="true"></i> ${badge.label}</span>
                    ${this.boostStatusChip(b.status)}
                    <span class="form-hint">${this.boostObjectiveLabel(b.objective)}</span>
                </div>
                <p class="post-card-meta">
                    <i data-lucide="info" aria-hidden="true"></i>
                    <span>${t('boost.plan', { daily: money(b.dailyBudget), days: this.boostDays(b.days), total: money(b.plannedTotal) })}</span>
                </p>
                ${b.spend !== null && b.spend !== undefined && (b.status === 'active' || b.status === 'completed' || b.status === 'paused') ? html`
                    <p class="post-card-meta">
                        <i data-lucide="bar-chart-3" aria-hidden="true"></i>
                        <span>${t('boost.spent', { spend: money(b.spend), total: money(b.plannedTotal) })}</span>
                    </p>
                ` : ''}
                ${b.status === 'active' && b.endsAt ? html`
                    <p class="post-card-meta"><i data-lucide="clock" aria-hidden="true"></i><span>${t('boost.endsAt', { when: this.whenText(b.endsAt) })}</span></p>
                ` : ''}
                ${metrics.length ? html`<p class="post-card-meta boost-metrics">${metrics}</p>` : ''}
                ${b.status === 'paused' ? html`<p class="form-hint">${t('boost.pausedNote')}</p>` : ''}
                ${b.error ? html`<div class="post-card-error" dir="auto"><strong>${t('posts.errorLabel')}</strong> ${UI.failure(b.error)}</div>` : ''}
                <div class="boost-actions">
                    ${b.status === 'paused' ? UI.button({
                        variant: 'primary', size: 'sm', icon: 'play', label: t('boost.activate'),
                        action: 'posts:boostActivate', data: { boost: id }, focusKey: `boost-activate-${id}`,
                    }) : ''}
                    ${b.status === 'active' ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'pause', label: t('boost.pause'),
                        action: 'posts:boostPause', data: { boost: id }, focusKey: `boost-pause-${id}`,
                    }) : ''}
                    ${canRefresh ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'refresh-cw', label: t('boost.refresh'),
                        action: 'posts:boostRefresh', data: { boost: id }, focusKey: `boost-refresh-${id}`,
                    }) : ''}
                    ${b.status === 'paused' || b.status === 'failed' || b.status === 'completed' ? UI.button({
                        variant: 'danger', size: 'sm', icon: 'trash-2', label: t('common.delete'),
                        action: 'posts:boostDelete', data: { boost: id }, focusKey: `boost-delete-${id}`,
                    }) : ''}
                    ${b.status !== 'failed' && b.status !== 'creating' ? html`<a class="boost-link" href="#/ads"><i data-lucide="megaphone" aria-hidden="true"></i> ${t('boost.viewAds')}</a>` : ''}
                </div>
            </div>
        `;
    },

    findBoost(id) {
        return (this.ads.boosts || []).find((b) => String(b.id) === String(id)) || null;
    },

    /** Put the server's answer for one boost in the list and repaint the queue (when it is the tab showing). */
    applyBoost(boost) {
        if (!boost || boost.id === undefined || boost.id === null) return;
        const list = this.ads.boosts || [];
        const index = list.findIndex((b) => String(b.id) === String(boost.id));
        if (index === -1) list.unshift(boost); else list[index] = boost;
        this.ads.boosts = list;
        if (this.activeTab === 'scheduled') this.repaintQueue();
    },

    /** The failure of an action on a boost, in the server's own sentence. */
    boostFailure(err) {
        // A refusal that says when to try again (`RATE_LIMITED`: Meta is limiting calls) says the time, in the interface language.
        const at = err && err.code === 'RATE_LIMITED' && err.body && err.body.retryAt ? UI.formatTime(err.body.retryAt) : '';
        if (at) return t('ads.err.rateLimited', { time: `⁦${at}⁩` });
        return UI.errorText(err || new Error(t('error.unexpected'))).sentence;
    },

    /** Activate STARTS SPENDING MONEY: never without the question, which says how much, for how long, and from which account. */
    boostActivate(id) {
        const b = this.findBoost(id);
        if (!b || b.status !== 'paused') return;
        const money = (n) => this.boostMoney(n, b.currency);
        UI.confirm({
            title: t('boost.activate.title'),
            body: t('boost.activate.body', { total: money(b.plannedTotal), days: this.boostDays(b.days), account: this.boostAccount() }),
            hint: t('boost.activate.hint', { daily: money(b.dailyBudget) }),
            confirmLabel: t('boost.activate.confirm'),
            confirmIcon: 'play',
            onConfirm: () => PostsPage.boostActivateConfirmed(id),
        });
    },

    /** The question was answered yes. A refusal is thrown, so the dialog stays open and says why. */
    async boostActivateConfirmed(id) {
        const answer = await API.activateBoost(id);
        this.applyBoost(answer && answer.boost);
        UI.toast(t('boost.activated'), 'success');
        this.refreshAdsSettings();
    },

    async boostPause(el) {
        const id = el && el.dataset ? el.dataset.boost : '';
        const restore = UI.actionBusy(el);
        if (!restore) return;
        let answer = null;
        try {
            answer = await API.pauseBoost(id);
        } catch (err) {
            UI.toast(this.boostFailure(err), 'error');
        } finally {
            restore();
        }
        if (answer && answer.boost) {
            this.applyBoost(answer.boost);
            UI.toast(t('boost.paused'), 'success');
        }
    },

    async boostRefresh(el) {
        const id = el && el.dataset ? el.dataset.boost : '';
        const restore = UI.actionBusy(el);
        if (!restore) return;
        let answer = null;
        try {
            answer = await API.refreshBoost(id);
        } catch (err) {
            UI.toast(this.boostFailure(err), 'error');
        } finally {
            restore();
        }
        if (answer && answer.boost) {
            this.applyBoost(answer.boost);
            Motion.announce(t('boost.refreshed'));
        }
    },

    boostDelete(id) {
        const b = this.findBoost(id);
        if (!b) return;
        Admin.confirm({
            title: t('boost.delete.title'),
            body: t('boost.delete.body'),
            hint: t('boost.delete.hint'),
            confirmLabel: t('common.delete'),
            confirmIcon: 'trash-2',
            onConfirm: () => PostsPage.boostDeleteConfirmed(id),
        });
    },

    async boostDeleteConfirmed(id) {
        const answer = await API.deleteBoost(id);
        this.applyBoost(answer && answer.boost ? answer.boost : { ...(this.findBoost(id) || { id }), status: 'deleted' });
        UI.toast(t('boost.deleted'), 'success');
    },

    /** The limits and the account move when they are edited or checked: ask again, quietly. A failure leaves the last answer. */
    async refreshAdsSettings() {
        if (!this.ads.settings || typeof API.getAdsSettings !== 'function') return;
        try {
            const settings = await API.getAdsSettings();
            if (settings && settings.configured) this.ads.settings = settings;
        } catch (err) { /* keep what was known */ }
    },

    // ─── The Boost dialog ────────────────────────────────────────────────────

    /**
     * Boost opens the ad builder's quick mode (`ads_builder.js`, loaded on first use) with the post chosen. The older Boost form was
     * removed at A5 (the builder has every goal it had): a module that cannot be loaded says so, so Boost never ends in nothing.
     */
    async boostOpen(id) {
        const post = this.posts.find((p) => String(p.id) === String(id));
        const settings = this.ads.settings;
        if (!post || !settings) return;
        const platforms = this.boostFreePlatforms(post);
        if (!platforms.length) return;
        let builder = typeof AdsBuilder !== 'undefined' ? AdsBuilder : null;
        if (!builder && typeof App !== 'undefined' && typeof App.loadPageModule === 'function') {
            try { builder = await App.loadPageModule('ads_builder'); } catch (err) { builder = null; }
        }
        if (builder && typeof builder.openQuick === 'function') {
            builder.openQuick({
                post, platforms, settings,
                // The monthly figure moves with a new draft: ask again, quietly.
                onCreated: () => { this.refreshAdsSettings(); },
            });
            return;
        }
        UI.toast(t('error.unexpected'), 'error');
    },

    showCreateModal() {
        // datetime-local shows and submits wall time with no zone. toISOString() is UTC, so the old prefill was off by the whole
        // UTC offset (UTC+3: two hours in the past for a "1 hour from now" default).
        // The field is read and filled in the WORKSPACE's zone (`UI.zoneInputValue`), the zone the cards show, not the device's.
        const defaultTime = UI.zoneInputValue(new Date(Date.now() + 60 * 60 * 1000), UI.zone());
        // With the Studio module the composer opens on the next free time (the Monteur's slots); without it, on now + 1 h, and says that time.
        const slotOffer = this.hasModule('studio');
        this.composer = { slotOffer, slot: slotOffer ? { status: 'loading', next: null } : null };
        this.resetTikTokComposer(null);
        this.resetSlides(null);
        // The pair the last post was created with, so a daily routine starts where it left off.
        const prefs = this.prefs();

        UI.showModal(html`
            ${this.modalHeader(t('posts.createTitle'))}
            <div id="post-form-error"></div>
            <form id="post-schedule-form" class="post-composer" data-submit="posts:handleCreate">
                <div class="form-group">
                    <label class="form-label" for="post-platform-select">${t('posts.platform')}</label>
                    <select class="select" id="post-platform-select" name="platform" data-change="posts:handlePlatformChange" data-guard-dirty required>
                        ${this.platformOptions(prefs.platform)}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label" for="post-type-select">${t('posts.type')}</label>
                    <select class="select" name="post_type" id="post-type-select" data-change="posts:handleTypeChange" data-guard-dirty required>
                        ${this.typeOptions(prefs.platform, prefs.type)}
                    </select>
                </div>
                ${this.tiktokFields(this.hasModule('tiktok'))}
                ${this.captionField('')}
                ${this.firstCommentField(null)}
                ${this.tiktokTitleField()}
                ${this.mediaFields({ post_type: prefs.type })}
                ${this.scheduleFields(defaultTime, UI.zoneInputValue(new Date(), UI.zone()), { offer: slotOffer })}
                <div class="form-group switch-row">
                    <label class="switch" for="post-publish-now">
                        <input type="checkbox" name="publish_now" id="post-publish-now" data-change="posts:toggleScheduleTime">
                        <span class="switch-track"></span>
                    </label>
                    <span class="switch-text">
                        <label class="switch-label" for="post-publish-now">${t('posts.publishNowToggle')}</label>
                        <!-- The consequence, shown the moment the switch is on: the composer has no
                             confirm dialog (Admin.confirm would replace this modal), so the switch
                             itself has to say what the submit button is about to do. -->
                        <span class="form-hint text-warning hidden" id="post-publish-now-hint" role="status">${t('posts.publishNowLive')}</span>
                    </span>
                </div>
                ${this.tiktokConsentHost()}
                <div class="modal-actions">
                    ${this.uploadWaitNote()}
                    ${UI.button({ variant: 'secondary', label: t('common.cancel'), action: 'ui:closeModal' })}
                    <button type="submit" class="btn btn-primary" id="schedule-submit-btn"${slotOffer ? html.raw(' disabled data-slot-hold="1"') : ''}>${this.composerSubmitHtml(null, slotOffer ? null : new Date(Date.now() + 60 * 60 * 1000).toISOString())}</button>
                </div>
            </form>
        `);

        // Apply the platform/type matrix on open — it used to run only on change,
        // so a Facebook post could show Instagram-only types until you touched it.
        this._uploadsInFlight = 0;
        this.watchPreviewDuration();
        this.applyPlatformMatrix();
        if (slotOffer) this.loadComposerSlot();
        else this.composerSync();
        this.loadCommentSettings();
    },

    /** The caption with its Instagram counter beside the label (shown while Instagram is a target). */
    captionField(caption) {
        const value = String(caption || '');
        return html`
            <div class="form-group">
                <div class="field-head">
                    <label class="form-label" for="post-caption">${t('posts.caption')}</label>
                    <span class="field-count hidden" id="post-caption-count">${this.captionCountMarkup(value)}</span>
                </div>
                <textarea class="field-textarea user-content" id="post-caption" name="caption" dir="auto" lang="ar"
                          placeholder="${t('posts.captionPlaceholder')}" data-input="posts:captionInput" data-guard-dirty
                          required>${value}</textarea>
            </div>
        `;
    },

    // ─── The comments under a post (v61 first comment, v63 three comments) ──
    // Up to three, in this order, each its own comment on Instagram and on Facebook: the call to action, the owner's links, the sources. The workspace's templates and
    // links text come from Brand ("Comments under your posts"); a post can write its own call to action, turn the call to action or the links off, and carry sources.
    isMetaTarget(platform) { return platform === 'instagram' || platform === 'facebook' || platform === 'both'; },

    /** The three comments, in the order they appear under the post. The sources keep the plain platform key of v61. */
    COMMENT_KINDS: ['cta', 'links', 'sources'],
    commentKey(kind, platform) { return kind === 'sources' ? platform : `${kind}_${platform}`; },

    /** Once a platform's comment of this kind is posted or being posted the text is a record of what is public: read-only here. Pure. */
    commentLocked(post, kind) {
        const status = post && post.first_comment_status && typeof post.first_comment_status === 'object' ? post.first_comment_status : {};
        return ['instagram', 'facebook'].some((p) => {
            const entry = status[this.commentKey(kind, p)];
            return entry && (entry.status === 'posted' || entry.status === 'sending');
        });
    },
    firstCommentLocked(post) { return this.commentLocked(post, 'sources'); },

    /** The workspace's settings, read once for the composer's placeholders (null until read, or when it cannot be). */
    commentSettings: null,
    async loadCommentSettings() {
        if (this.commentSettings) return this.commentSettings;
        try { this.commentSettings = await API.getPostComments(); } catch { return null; }
        const settings = this.commentSettings;
        const cta = document.getElementById('post-comment-cta');
        if (cta && !cta.value) cta.placeholder = settings.ctaPlain || t('posts.comments.cta.placeholderNone');
        const hint = document.getElementById('post-links-hint');
        if (hint && !hint.dataset.locked) hint.textContent = settings.enabled && settings.links ? t('posts.comments.links.hint', { text: settings.links.split('\n')[0] }) : t('posts.comments.links.hintNone');
        return settings;
    },

    countMarkup(value) {
        const n = String(value || '').length;
        const max = this.FIRST_COMMENT_MAX;
        return html`<span aria-hidden="true">${UI.ltr(`${UI.formatNumber(n)}/${UI.formatNumber(max)}`)}</span><span class="sr-only">${t('posts.firstComment.countSr', { n: UI.formatNumber(n), max: UI.formatNumber(max) })}</span>`;
    },
    firstCommentCountMarkup(value) { return this.countMarkup(value); },

    /**
     * The composer's three parts under the caption, posted by the comment jobs once the post is live. Hidden for a TikTok or YouTube post. Each part locks on its own
     * once its comment is posted. A switch that is off for the workspace says so beside the links.
     */
    firstCommentField(post) {
        const sources = String((post && post.first_comment) || '');
        const cta = String((post && post.comment_cta) || '');
        const skip = post && Array.isArray(post.comment_skip) ? post.comment_skip : [];
        const sourcesLocked = this.commentLocked(post, 'sources');
        const ctaLocked = this.commentLocked(post, 'cta');
        const linksLocked = this.commentLocked(post, 'links');
        const settings = this.commentSettings;
        const ctaPlaceholder = settings && settings.ctaPlain ? settings.ctaPlain : t('posts.comments.cta.placeholderNone');
        const linksHint = linksLocked ? t('posts.comments.locked')
            : settings && settings.enabled && settings.links ? t('posts.comments.links.hint', { text: settings.links.split('\n')[0] }) : t('posts.comments.links.hintNone');
        return html`
            <div class="form-group" id="first-comment-group" role="group" aria-labelledby="post-comments-legend">
                <p class="form-label" id="post-comments-legend">${t('posts.comments.legend')}</p>
                <p class="form-hint">${t('posts.comments.intro')}</p>
                <div class="form-group">
                    <div class="field-head">
                        <label class="form-label" for="post-comment-cta">${t('posts.comments.cta.label')} <span class="label-optional">${t('common.optional')}</span></label>
                        <span class="field-count" id="post-comment-cta-count">${this.countMarkup(cta)}</span>
                    </div>
                    <textarea class="field-textarea user-content" id="post-comment-cta" name="comment_cta" dir="auto" lang="ar" rows="2"
                              placeholder="${ctaPlaceholder}" data-input="posts:commentCtaInput" data-guard-dirty data-orig="${cta}"
                              aria-describedby="post-comment-cta-hint" ${ctaLocked ? html.raw('disabled') : ''}>${cta}</textarea>
                    <label class="check-row" for="post-skip-cta">
                        <input type="checkbox" id="post-skip-cta" name="skip_cta" data-guard-dirty data-orig="${skip.includes('cta') ? '1' : '0'}"
                               ${skip.includes('cta') ? html.raw('checked') : ''} ${ctaLocked ? html.raw('disabled') : ''}>
                        <span>${t('posts.comments.cta.skip')}</span>
                    </label>
                    <p class="form-hint" id="post-comment-cta-hint">${ctaLocked ? t('posts.comments.locked') : t('posts.comments.cta.hint')}</p>
                </div>
                <div class="form-group">
                    <label class="check-row" for="post-links-on">
                        <input type="checkbox" id="post-links-on" name="links_on" data-guard-dirty data-orig="${skip.includes('links') ? '0' : '1'}"
                               ${skip.includes('links') ? '' : html.raw('checked')} ${linksLocked ? html.raw('disabled') : ''}>
                        <span>${t('posts.comments.links.label')}</span>
                    </label>
                    <p class="form-hint" id="post-links-hint" ${linksLocked ? html.raw('data-locked="1"') : ''}>${linksHint}</p>
                </div>
                <div class="form-group">
                    <div class="field-head">
                        <label class="form-label" for="post-first-comment">${t('posts.comments.sources.label')} <span class="label-optional">${t('common.optional')}</span></label>
                        <span class="field-count" id="post-first-comment-count">${this.countMarkup(sources)}</span>
                    </div>
                    <textarea class="field-textarea user-content" id="post-first-comment" name="first_comment" dir="auto" lang="ar" rows="3"
                              placeholder="${t('posts.comments.sources.placeholder')}" data-input="posts:firstCommentInput" data-guard-dirty
                              aria-describedby="post-first-comment-hint" ${sourcesLocked ? html.raw('disabled') : ''}>${sources}</textarea>
                    <p class="form-hint" id="post-first-comment-hint">${sourcesLocked ? t('posts.comments.locked') : t('posts.comments.sources.hint')}</p>
                </div>
            </div>
        `;
    },

    onCountInput(fieldId, countId) {
        const count = document.getElementById(countId);
        const field = document.getElementById(fieldId);
        if (!count || !field) return;
        const value = String(field.value || '');
        count.innerHTML = esc(this.countMarkup(value));
        count.classList.toggle('is-warning', value.length > this.FIRST_COMMENT_MAX);
    },
    onFirstCommentInput() { this.onCountInput('post-first-comment', 'post-first-comment-count'); },
    onCommentCtaInput() { this.onCountInput('post-comment-cta', 'post-comment-cta-count'); },

    /** Shown while Instagram or Facebook is a target. */
    applyFirstCommentVisibility(platform) {
        const group = document.getElementById('first-comment-group');
        if (group) group.classList.toggle('hidden', !this.isMetaTarget(platform));
    },

    /** The length check in the submit chain's shape, for the sources and the call to action. @returns {{ message: string, field: string }|null} */
    checkFirstComment(payload) {
        for (const [key, field] of [['first_comment', 'post-first-comment'], ['comment_cta', 'post-comment-cta']]) {
            if (typeof payload[key] !== 'string') continue;
            const n = payload[key].length;
            if (n > this.FIRST_COMMENT_MAX) return { message: t('posts.firstComment.tooLong', { max: UI.formatNumber(this.FIRST_COMMENT_MAX), n: UI.formatNumber(n) }), field };
        }
        return null;
    },

    /**
     * What the form adds to the request for the comments. Only what changed is sent besides the sources (which always went): the call to action when its text
     * differs from what the post had, the turned-off list when a box differs from what the post had. A form nobody touched sends neither. Pure on the form.
     */
    commentFields(form) {
        const out = {};
        const cta = form.elements ? form.elements['comment_cta'] : null;
        if (cta && !cta.disabled && String(cta.value || '').trim() !== String(cta.dataset.orig || '').trim()) out.comment_cta = String(cta.value).trim() || null;
        const skipCta = form.elements ? form.elements['skip_cta'] : null;
        const linksOn = form.elements ? form.elements['links_on'] : null;
        const changed = (box, orig) => box && !box.disabled && (box.checked ? '1' : '0') !== orig;
        if (changed(skipCta, skipCta && skipCta.dataset.orig) || changed(linksOn, linksOn && linksOn.dataset.orig)) {
            const skip = [];
            if (skipCta && skipCta.checked) skip.push('cta');
            if (linksOn && !linksOn.checked) skip.push('links');
            out.comment_skip = skip.length ? skip : null;
        }
        return out;
    },

    /** One line about one comment on one platform of a card: waiting, posted, or failed with the reason and its own Retry. */
    commentLine(post, kind, platformKey, entry) {
        const platform = t(`posts.firstComment.platform.${platformKey}`);
        const key = `${kind}:${platformKey}`;
        if (entry.status === 'failed') {
            return html`
                <p class="post-card-meta post-card-meta--note" data-first-comment="${key}">
                    <i data-lucide="alert-triangle" aria-hidden="true"></i>
                    <span class="text-warning" dir="auto">${t(`posts.comments.status.${kind}.failed`, { platform, reason: UI.failureLine(entry.error || '') })}</span>
                    ${UI.button({
                        variant: 'secondary', size: 'sm', icon: 'rotate-ccw', label: t('posts.firstComment.retry'),
                        action: 'posts:retryFirstComment', data: { id: post.id, platform: platformKey, kind },
                        focusKey: `post-first-comment-retry-${post.id}-${kind}-${platformKey}`,
                    })}
                </p>
                ${UI.failureDetails(entry.error || '')}`;
        }
        const state = ['posted', 'sending'].includes(entry.status) ? entry.status : 'pending';
        const icon = state === 'posted' ? 'check-circle' : 'message-circle';
        const cls = state === 'posted' ? 'text-success' : '';
        return html`
            <p class="post-card-meta post-card-meta--note" data-first-comment="${key}">
                <i data-lucide="${icon}" aria-hidden="true"></i>
                <span class="${cls ? html.raw(cls) : ''}">${t(`posts.comments.status.${kind}.${state}`, { platform })}</span>
            </p>`;
    },

    /** The card's lines about the comments: each one's state per platform, in the order they appear under the post. '' when there is none. */
    renderFirstCommentStatus(post) {
        const status = post && post.first_comment_status && typeof post.first_comment_status === 'object' ? post.first_comment_status : {};
        const lines = [];
        for (const kind of this.COMMENT_KINDS) {
            for (const platformKey of ['instagram', 'facebook']) {
                const entry = status[this.commentKey(kind, platformKey)];
                if (entry && typeof entry === 'object') lines.push(this.commentLine(post, kind, platformKey, entry));
            }
        }
        if (!lines.length) {
            const own = post && (post.first_comment || post.comment_cta);
            return own && post.status === 'PENDING'
                ? html`<p class="post-card-meta"><i data-lucide="message-circle" aria-hidden="true"></i><span>${t('posts.comments.willPost')}</span></p>`
                : '';
        }
        return html`${lines}`;
    },

    _retryingComment: new Set(),

    /** Retry one failed comment: the server re-queues it (202); the card says "waiting" until the next refresh shows the result. */
    async retryFirstComment(id, platform, kind = 'sources') {
        const key = `${id}:${kind}:${platform}`;
        const post = this.posts.find((p) => String(p.id) === String(id));
        if (!post || this._retryingComment.has(key)) return;
        this._retryingComment.add(key);
        try {
            await API.retryFirstComment(id, platform, kind);
        } catch (err) {
            const { sentence, next } = UI.errorText(err);
            UI.toast(t('posts.firstComment.retryFailed', { reason: next ? `${sentence} ${next}` : sentence }), 'error');
            return;
        } finally {
            this._retryingComment.delete(key);
        }
        const current = post.first_comment_status || {};
        const stateKey = this.commentKey(kind, platform);
        const previous = current[stateKey] || {};
        post.first_comment_status = { ...current, [stateKey]: { status: 'pending', at: new Date().toISOString(), attempt: (previous.attempt || 0) + 1 } };
        if (this.activeTab === 'scheduled') this.repaintQueue('posts-new');
        UI.toast(t('posts.firstComment.retryQueued'));
    },

    /**
     * Why the submit button is held, said next to it rather than in a `title`
     * nobody can reach on a phone. Hidden until an upload is in flight.
     */
    uploadWaitNote() {
        return html`
            <span class="modal-actions-note hidden" id="post-upload-wait" role="status" aria-live="polite">
                <span class="spinner spinner-sm" aria-hidden="true"></span>
                <span>${t('posts.uploadWaitHint')}</span>
            </span>
        `;
    },

    /**
     * Where Direct Post's consent box and "By posting, you agree to …" go:
     * immediately above the submit button, which is where TikTok wants the
     * declaration read. Empty (and hidden) unless the Direct Post form is up.
     */
    tiktokConsentHost() {
        return html`<div class="tiktok-consent hidden" id="tiktok-consent"></div>`;
    },

    showEditModal(id) {
        const post = this.posts.find((p) => p.id === id);
        if (!post) return;
        // A next-free-time answer still on its way belongs to a composer that is no longer open.
        this.composer = null;
        this._composerSlotSeq = (this._composerSlotSeq || 0) + 1;

        const defaultTime = UI.zoneInputValue(post.scheduled_time, UI.zone());
        // 'reel' is no longer offered; map legacy rows onto 'video', which
        // publishes identically to both platforms.
        const postType = post.post_type === 'reel' ? 'video' : post.post_type;
        const platform = post.platform;
        // A TikTok row starts from the options it was saved with; a carousel
        // from its saved slides, in order.
        this.resetTikTokComposer(post);
        this.resetSlides(post);

        UI.showModal(html`
            ${this.modalHeader(t('posts.editTitle'))}
            <div id="post-form-error"></div>
            <form id="post-schedule-form" class="post-composer" data-submit="posts:handleEdit" data-id="${post.id}">
                <div class="form-group">
                    <label class="form-label" for="post-platform-select">${t('posts.platform')}</label>
                    <select class="select" id="post-platform-select" name="platform" data-change="posts:handlePlatformChange" data-guard-dirty required>
                        ${this.platformOptions(platform)}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label" for="post-type-select">${t('posts.type')}</label>
                    <select class="select" name="post_type" id="post-type-select" data-change="posts:handleTypeChange" data-guard-dirty required>
                        ${this.typeOptions(platform, postType)}
                    </select>
                </div>
                ${this.tiktokFields(false)}
                ${this.captionField(post.caption || '')}
                ${this.firstCommentField(post)}
                ${this.tiktokTitleField()}
                ${this.mediaFields({ ...post, post_type: postType })}
                ${this.scheduleFields(defaultTime)}
                ${this.tiktokConsentHost()}
                <div class="modal-actions">
                    ${this.uploadWaitNote()}
                    ${UI.button({ variant: 'secondary', label: t('common.cancel'), action: 'ui:closeModal' })}
                    ${UI.button({
                        variant: 'primary', type: 'submit', icon: 'check', label: t('common.saveChanges'),
                    })}
                </div>
            </form>
        `);

        // A count left over from a modal closed mid-upload would hold this
        // form's submit button disabled with nothing on screen explaining it.
        this._uploadsInFlight = 0;
        this.watchPreviewDuration();
        this.applyPlatformMatrix();
        this.loadCommentSettings();
    },

    /**
     * Rebuild the type list for the selected platform, keeping the chosen type
     * whenever the platform still takes it — the Edit modal must not lose the
     * saved value on a platform change. Rebuilt rather than hidden, because iOS
     * shows a `hidden` <option> greyed in its picker.
     */
    applyPlatformMatrix() {
        const platformSelect = document.getElementById('post-platform-select');
        const typeSelect = document.getElementById('post-type-select');
        if (!platformSelect || !typeSelect) return;

        const platform = platformSelect.value;
        const next = this.typeFor(platform, typeSelect.value);
        typeSelect.innerHTML = esc(this.typeOptions(platform, next));
        typeSelect.value = next;

        this.applyTypeMatrix();
    },

    /** `wanted` when the platform takes it, else Single image, else the platform's first type. Pure. */
    typeFor(platform, wanted) {
        const allowed = this.POST_TYPES.filter((x) => x.platforms.includes(platform)).map((x) => x.value);
        if (allowed.includes(wanted)) return wanted;
        return allowed.includes('image') ? 'image' : (allowed[0] || 'image');
    },

    /**
     * The cover step only makes sense for video on Instagram/Facebook — TikTok
     * picks its own cover in its editor. The TikTok switch is offered for any
     * type TikTok takes (video, image, carousel) headed to Meta; the TikTok
     * panel shows whenever TikTok is a target. A carousel swaps the single
     * media field for the slide picker, and a TikTok photo post gets a title.
     */
    applyTypeMatrix() {
        const typeSelect = document.getElementById('post-type-select');
        const coverGroup = document.getElementById('cover-url-group');
        if (!typeSelect || !coverGroup) return;
        const platformSelect = document.getElementById('post-platform-select');
        const platform = platformSelect ? platformSelect.value : '';
        const type = typeSelect.value;
        const isVideo = type === 'video';
        const isCarousel = type === 'carousel';
        this.applyFirstCommentVisibility(platform);

        // One media field or the slide picker, never both. Facebook alone
        // supports text-only feed posts; a carousel's media is its slides.
        const mediaGroup = document.getElementById('media-url-group');
        const carouselGroup = document.getElementById('carousel-group');
        if (mediaGroup) mediaGroup.classList.toggle('hidden', isCarousel);
        if (carouselGroup) carouselGroup.classList.toggle('hidden', !isCarousel);
        const mediaInput = document.getElementById('post-media-url');
        if (mediaInput) mediaInput.required = !isCarousel && !(platform === 'facebook' && type === 'feed');
        // The picker offers what the type takes; `handleFileUpload` refuses the rest by MIME type.
        const mediaFile = document.getElementById('post-media-file');
        if (mediaFile && typeof mediaFile.setAttribute === 'function') mediaFile.setAttribute('accept', this.mediaAccept(type));
        this.refreshCaptionCount();

        const alsoGroup = document.getElementById('tiktok-also-group');
        const also = document.getElementById('post-also-tiktok');
        const offerAlso = platform !== 'tiktok' && this.typeAllowedOn(type, 'tiktok') && this.hasModule('tiktok');
        if (alsoGroup) alsoGroup.classList.toggle('hidden', !offerAlso);
        if (also && !offerAlso) also.checked = false;

        const info = document.getElementById('tiktok-info');
        const toTikTok = this.composerTargetsTikTok();
        if (info) info.classList.toggle('hidden', !toTikTok);

        // The sibling's own 9:16 set exists only for a carousel that also goes to TikTok.
        const alsoOn = !!(also && also.checked && !also.disabled);
        const ownSet = document.getElementById('tiktok-slides-group');
        if (ownSet) ownSet.classList.toggle('hidden', !(isCarousel && alsoOn));

        this._ttPhoto = this.isPhotoType(type);
        const titleGroup = document.getElementById('tiktok-title-group');
        if (titleGroup) titleGroup.classList.toggle('hidden', !(toTikTok && this._ttPhoto));
        this.refreshTitleCount();
        this.refreshTikTokInbox();

        // Direct Post: the creator info is fetched the moment TikTok becomes a
        // target (not at page load — it is live), and the panel follows the
        // target on and off.
        if (toTikTok && this.tiktokReady() && this.tiktokConnectionMode() === 'direct') {
            this.loadTikTokCreator();
        }
        this.refreshTikTokDirect();

        const showCover = isVideo && platform !== 'tiktok';
        coverGroup.classList.toggle('hidden', !showCover);
        if (showCover) this.refreshCoverPreview();

        this.applyReachMatrix(platform, type);

        // The limit follows the platform: 10 with Instagram or Facebook, 35 for TikTok alone.
        if (isCarousel) {
            this.refreshSlides('main');
            this.refreshSlides('tiktok');
        }
    },

    toggleScheduleTime(publishNow) {
        const timeGroup = document.getElementById('schedule-time-group');
        const timeInput = document.getElementById('post-scheduled-time');
        const submitBtn = document.getElementById('schedule-submit-btn');
        if (!timeGroup || !timeInput || !submitBtn) return;

        timeGroup.classList.toggle('hidden', publishNow);
        timeInput.required = !publishNow;
        timeInput.disabled = publishNow;
        const liveHint = document.getElementById('post-publish-now-hint');
        if (liveHint) liveHint.classList.toggle('hidden', !publishNow);
        submitBtn.innerHTML = esc(publishNow
            ? html`<i data-lucide="send" aria-hidden="true"></i> ${t('posts.publishNow')}`
            : this.composerSubmitHtml(document.getElementById('post-schedule-form')));
        UI.icons(submitBtn);
        // Back to Schedule: the button names the time again, and is held again if the slot is still being read.
        if (!publishNow) this.composerSync();
    },

    // ─── Submit handlers ─────────────────────────────────────────────────────
    formPayload(form) {
        const data = new FormData(form);
        const coverUrl = (data.get('cover_url') || '').toString().trim();
        const postType = data.get('post_type');
        const platform = data.get('platform');
        const payload = {
            platform,
            post_type: postType,
            caption: data.get('caption'),
            media_url: (data.get('media_url') || '').toString().trim() || null,
            cover_url: postType === 'video' && platform !== 'tiktok' && coverUrl ? coverUrl : null,
        };
        // The first comment goes with an Instagram or Facebook post only. A disabled field (its comment is already posted) is not in FormData (get gives null), so it is not sent.
        if (data.get('first_comment') != null && this.isMetaTarget(platform)) payload.first_comment = String(data.get('first_comment')).trim() || null;
        // The call to action and what the post turns off: only when they differ from what the form opened with (a form nobody touched sends neither).
        if (this.isMetaTarget(platform)) Object.assign(payload, this.commentFields(form));
        // Only the create form has the switch; FormData omits an unchecked box.
        if (data.get('also_tiktok') === 'on' && platform !== 'tiktok' && this.typeAllowedOn(postType, 'tiktok')) {
            payload.also_tiktok = true;
        }
        return payload;
    },

    /** The TikTok row of a create response: the row itself, or its sibling in `group`. */
    tiktokRowOf(result) {
        if (!result) return null;
        if (result.platform === 'tiktok') return result;
        const group = Array.isArray(result.group) ? result.group : [];
        return group.find((row) => row && row.platform === 'tiktok') || null;
    },

    /**
     * What "published" means for TikTok, which answers asynchronously. A direct
     * post has no inbox step, and TikTok's guidelines require saying that the
     * video can take a few minutes to process before it shows on the profile.
     */
    tiktokOutcomeText(status, mode, photo) {
        if (mode === 'direct') {
            if (status === 'PUBLISHED') return t('posts.tiktok.postedNoId');
            return photo ? t('posts.tiktok.direct.processingToastPhoto') : t('posts.tiktok.direct.processingToast');
        }
        if (status === 'IN_INBOX') return photo ? t('posts.tiktok.sentToInboxPhoto') : t('posts.tiktok.sentToInbox');
        if (status === 'PUBLISHED') return t('posts.publishedOk');
        return photo ? t('posts.tiktok.processingToastPhoto') : t('posts.tiktok.processingToast');
    },

    /**
     * The publish endpoint answers 201 on success and 502 with
     * `{ status: 'FAILED', error }` when Meta rejected the post. Older
     * deployments answered 201 with `status: 'FAILED'` in the body, so both
     * shapes are treated as a failure here.
     */
    publishFailure(result, err) {
        if (err) return this.errorLine(err);
        if (result && result.status === 'FAILED') {
            const raw = result.error || result.error_log || '';
            return raw ? UI.failureLine(raw) : t('error.unexpected');
        }
        return null;
    },

    /**
     * What the server said was wrong, untranslated: the text `publishFailure` keeps behind Details. '' when the failure was this page's own
     * (a network drop, an expired session) or said nothing.
     */
    publishFailureRaw(result, err) {
        if (err) return (err.body && (err.body.error || err.body.error_log)) || (err.code ? err.message || '' : '');
        return (result && result.status === 'FAILED' && (result.error || result.error_log)) || '';
    },

    /**
     * An API error as ONE line in the interface language (U3 follows #332: the server's English is never the sentence). A coded error or one
     * whose body names a problem goes through the failure translator; a message this dashboard wrote itself (no network, signed out) stays as it
     * is. `hover` is for a tooltip, which has no Details to open: an untranslated failure then keeps the server's words after the generic sentence.
     */
    errorLine(err, hover) {
        const fromBody = err && err.body && (err.body.error || err.body.error_log);
        if (!err || !(fromBody || err.code)) return UI.errorText(err || new Error(t('error.unexpected'))).sentence;
        const parts = UI.failureParts({ code: err.code, params: err.params, status: err.status, message: fromBody || err.message || '' });
        if (hover && !parts.translated && parts.details) return `${parts.sentence} ${parts.details}`;
        return parts.next ? `${parts.sentence} ${parts.next}` : parts.sentence;
    },

    /**
     * A `role="alert"` strip at the top of the modal, and — when the failure
     * belongs to a specific field — that field marked invalid, described by
     * the strip, and focused.
     *
     * Before this, the strip was dropped in and focus stayed on the submit
     * button with no field marked: a screen-reader user heard the message once
     * and then had to hunt for which of six fields it was about, and a sighted
     * keyboard user had to scroll up to find out.
     */
    showFormError(message, fieldId, hint, raw) {
        const host = document.getElementById('post-form-error');
        if (!host) return;
        const stripId = 'post-form-error-strip';
        const form = document.getElementById('post-schedule-form');
        UI.clearInvalid(form);
        // `hint` overrides the default, which describes a failed publish — not
        // true of a check that stopped the post before anything was sent.
        const note = hint === undefined ? t('posts.publishFailedHint') : hint;
        // `raw`: what the server said, behind Details under the strip (the strip itself is the translated sentence).
        host.innerHTML = esc(UI.errorStrip(message, note, stripId)) + (raw ? esc(UI.failureDetails(raw)) : '');
        UI.icons(host);

        const field = fieldId ? document.getElementById(fieldId) : null;
        if (field) {
            // A field inside a closed <details> (TikTok's own images) cannot take focus.
            const details = typeof field.closest === 'function' ? field.closest('details') : null;
            if (details && !details.open) details.open = true;
            UI.markInvalid(field, stripId);
            return; // focusing the field already scrolls it into view
        }
        if (typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
    },

    async handleCreate(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const publishNow = data.get('publish_now') === 'on';
        const scheduledRaw = data.get('scheduled_time');

        const payload = {
            ...this.formPayload(form),
            scheduled_time: publishNow
                ? new Date().toISOString()
                : this.readScheduleInput(scheduledRaw),
            publish_now: publishNow,
        };

        if (!payload.scheduled_time) {
            this.showFormError(t('posts.schedule.unreadable'), 'post-scheduled-time', '');
            return;
        }

        // The caption against Instagram's limit; then a carousel: the right number of
        // slides, every one of them uploaded; then Direct Post: nothing leaves until
        // TikTok's rules are met.
        const blocked = this.checkCaption(payload) || this.checkFirstComment(payload) || this.attachSlides(payload)
            || this.attachTikTokOptions(payload) || this.attachReach(payload, form);
        if (blocked) {
            this.showFormError(blocked.message, blocked.field, '');
            return;
        }
        const photo = this.isPhotoType(payload.post_type);

        // Was the one hand-rolled busy state left on this screen: no `aria-busy`,
        // and `buttonSpinner()` with no argument relabels the button "Loading",
        // so "Schedule" and "Publish now" — which `toggleScheduleTime` has just
        // been keeping accurate — both became the same meaningless word at the
        // moment the operator most needs to know which of the two they pressed.
        // `formBusy` keeps whichever label is on it and restores it exactly.
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return; // already in flight

        try {
            const result = await API.createScheduledPost(payload);
            const failure = publishNow ? this.publishFailure(result, null) : null;

            if (failure) {
                // "Published successfully!" on a failed publish was the single most
                // misleading message in this UI. Keep the modal open, show the real error.
                this.publishError = { message: failure, raw: this.publishFailureRaw(result, null) };
                this.showFormError(failure, null, undefined, this.publishFailureRaw(result, null));
                restore();
                await this.render();
                return;
            }

            const tiktokRow = this.tiktokRowOf(result);
            // `mode` is what the options say, not merely whether any were sent: a photo
            // post's inbox options carry its title too.
            const sentMode = payload.tiktok_options && payload.tiktok_options.mode;
            const tiktokMode = sentMode === 'direct' || (!sentMode && this.tiktokRowMode(tiktokRow) === 'direct') ? 'direct' : 'inbox';
            if (publishNow && tiktokRow && tiktokRow.status === 'FAILED') {
                // The Instagram/Facebook half went out; say plainly that TikTok did not.
                UI.toast(t('posts.tiktok.failedToast', { message: UI.failureLine(tiktokRow.error_log || '') }), 'error');
            } else if (publishNow && tiktokRow) {
                UI.toast(this.tiktokOutcomeText(tiktokRow.status, tiktokMode, photo));
            } else if (!publishNow && sentMode === 'direct') {
                UI.toast(photo ? t('posts.tiktok.direct.scheduledToastPhoto') : t('posts.tiktok.direct.scheduledToast'));
            } else {
                UI.toast(publishNow ? t('posts.publishedOk') : t('posts.scheduledOk'));
            }
            // What went out is what the next composer opens on.
            this.savePrefs({ platform: payload.platform, type: payload.post_type });
            // render() first, close after: closing first restored focus to the
            // "New post" button and the re-render then destroyed it, leaving
            // focus on a control inside the hidden overlay.
            await this.render();
            UI.closeModal();
        } catch (err) {
            const failure = this.publishFailure(null, err);
            if (publishNow) this.publishError = { message: failure, raw: this.publishFailureRaw(null, err) };
            // A failed *schedule* created nothing, so the "still queued as failed"
            // hint is only true on the publish-now path.
            this.showFormError(failure, null, publishNow ? undefined : t('posts.saveFailedHint'), this.publishFailureRaw(null, err));
            restore();
            if (publishNow) await this.render();
        }
    },

    async handleEdit(form, event) {
        event.preventDefault();
        const id = form.dataset.id;
        const data = new FormData(form);
        const scheduledTime = this.readScheduleInput(data.get('scheduled_time'));

        if (!scheduledTime) {
            this.showFormError(t('posts.schedule.unreadable'), 'post-scheduled-time', '');
            return;
        }

        const payload = { ...this.formPayload(form), scheduled_time: scheduledTime };
        const blocked = this.checkCaption(payload) || this.checkFirstComment(payload) || this.attachSlides(payload)
            || this.attachTikTokOptions(payload) || this.attachReach(payload, form);
        if (blocked) {
            this.showFormError(blocked.message, blocked.field, '');
            return;
        }

        // This was the one submit handler on the page with no guard at all:
        // two Enters on a cold start sent two PUTs for the same row.
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;

        try {
            await API.updateScheduledPost(id, payload);
            UI.toast(t('posts.updatedOk'));
            await this.render();
            UI.closeModal();
        } catch (err) {
            restore();
            this.showFormError(UI.errorText(err).sentence, null, t('posts.saveFailedHint'));
        }
    },

    /**
     * Ask first. Until now this was the one truly irreversible, customer-facing action on
     * this screen with zero confirmation — it posts to a live account — while deleting a
     * queue row, strictly less consequential, already confirmed below. Same `Admin.confirm`
     * pattern as `deletePost`, two functions down.
     */
    publishNow(id) {
        Admin.confirm({
            title: t('posts.publishNow'),
            body: t('posts.publishNowConfirm'),
            hint: t('posts.publishNowConfirmHint'),
            confirmLabel: t('posts.publishNow'),
            confirmIcon: 'send',
            tone: 'primary',
            onConfirm: () => PostsPage.publishNowConfirmed(id),
        });
    },

    /**
     * The confirmation has already been given. `POST /posts/scheduled/:id/publish-now` claims
     * the row, runs it through the same `attemptPublish()` the cron sweep uses, and updates it
     * in place — so unlike the old create-a-new-row-then-delete-the-old-one dance, a platform
     * already recorded in `published_post_id` (e.g. Facebook, if Instagram was the one that
     * timed out last time) is skipped server-side. A second click cannot duplicate a post that
     * already went live.
     */
    async publishNowConfirmed(id) {
        const post = this.posts.find((p) => p.id === id);
        if (!post) return;

        const card = document.querySelector(`.post-card[data-id="${CSS.escape(id)}"]`);
        if (card) {
            const statusPill = card.querySelector('.status-pill');
            const actions = card.querySelector('.card-actions');
            if (statusPill) {
                statusPill.className = 'status-pill publishing';
                statusPill.textContent = t('posts.statusPublishing');
            }
            if (actions) {
                actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
            }
        }

        this.publishError = null;

        try {
            const result = await API.publishExistingNow(id);

            const failure = this.publishFailure(result, null);
            if (failure) {
                this.publishError = { message: failure, raw: this.publishFailureRaw(result, null) };
                UI.toast(t('posts.publishFailedToast'), 'error');
                await this.render();
                return;
            }

            const direct = this.tiktokRowMode(result) === 'direct' || this.tiktokRowMode(post) === 'direct';
            UI.toast(result && result.platform === 'tiktok'
                ? this.tiktokOutcomeText(result.status, direct ? 'direct' : 'inbox', this.isPhotoType(post.post_type))
                : t('posts.publishedOk'));
            await this.render();
        } catch (err) {
            this.publishError = { message: this.publishFailure(null, err), raw: this.publishFailureRaw(null, err) };
            UI.toast(t('posts.publishFailedToast'), 'error');
            await this.render();
        }
    },

    /**
     * Ask first, in the product's own dialog.
     *
     * This used `window.confirm()`, which is browser chrome: it cannot be styled
     * as dangerous, cannot be translated, and drops the product's visual identity
     * at exactly the moment the operator is deciding whether to destroy something.
     * `Admin.confirm` is loaded eagerly for this reason.
     */
    deletePost(id) {
        // A published row is a log entry: removing it does nothing to the live
        // post, and "cannot be undone" would read as though it did.
        const post = this.posts.find((p) => p.id === id);
        const isLog = !!post && post.status === 'PUBLISHED';
        Admin.confirm({
            title: isLog ? t('posts.deleteLogTitle') : t('posts.deleteTitle'),
            body: isLog ? t('posts.deleteLogConfirm') : t('posts.deleteConfirm'),
            hint: isLog ? t('posts.deleteLogHint') : t('posts.deleteHint'),
            confirmLabel: t('common.delete'),
            confirmIcon: 'trash-2',
            onConfirm: () => PostsPage.deletePostConfirmed(id),
        });
    },

    /**
     * The confirmation has already been given, so the card goes now and the
     * DELETE follows it. A failure puts the card back at its old index and says
     * why — it used to re-fetch the whole queue and both feeds to show a row it
     * had never actually removed.
     */
    deletePostConfirmed(id) {
        const index = this.posts.findIndex((p) => String(p.id) === String(id));
        if (index === -1) return Promise.resolve();
        const removed = this.posts[index];
        const card = document.querySelector(`.post-card[data-id="${CSS.escape(String(id))}"]`);

        // Removing the card removes the button that is holding focus, so focus
        // would fall to <body>. There is nothing to return to on a delete, so
        // it goes to the page region.
        const focus = UI.captureFocus(document.getElementById('page-container'));

        this.posts.splice(index, 1);
        if (card) card.remove();
        UI.restoreFocus(focus);

        return Motion.optimistic({
            send: () => API.deleteScheduledPost(id),
            revert: () => {
                this.posts.splice(index, 0, removed);
                this.renderLayout();
            },
            onError: (err) => UI.toast(UI.errorText(err, 'posts.deleteFailed').sentence, 'error'),
        });
    },

    // ─── Archive: the way out of "Needs attention" for a post parked on purpose ──
    /** Ids whose archive or restore request is out, so a double click is one request. */
    _archiving: new Set(),

    /**
     * Archive or restore one post on the server, and put the server's answer in the list. Returns the row; throws what the request threw
     * (callers say it in their own words). The answer carries `archived_at`; a row without it is read as what was asked for.
     */
    async setArchived(id, archived) {
        const row = await (archived ? API.archiveScheduledPost(id) : API.unarchiveScheduledPost(id));
        const index = this.posts.findIndex((p) => String(p.id) === String(id));
        if (index !== -1) {
            const answer = row && typeof row === 'object' ? row : {};
            const stamp = answer.archived_at !== undefined ? answer.archived_at : (archived ? new Date().toISOString() : null);
            this.posts[index] = { ...this.posts[index], ...answer, archived_at: stamp };
        }
        return row;
    },

    /** An archive or restore failure, in a sentence and what to do about it. */
    archiveFailure(err, key) {
        const { sentence, next } = UI.errorText(err);
        return t(key, { reason: next ? `${sentence} ${next}` : sentence });
    },

    /**
     * Put a post away. Not a question first: it can be taken back, so it is done and an Undo is offered for at least six seconds
     * (constitution III, FR-094). The request goes FIRST and the Undo reverses it, rather than waiting out the toast and sending it
     * after: a PENDING post that is still unarchived while the toast is up could be published by a sweep in the meantime. The toast
     * names what archiving means: not published, and no longer counted as needing attention.
     */
    async archivePost(id) {
        const key = String(id);
        const post = this.posts.find((p) => String(p.id) === key);
        if (!post || this.isArchived(post) || this._archiving.has(key)) return;
        this._archiving.add(key);
        try {
            await this.setArchived(key, true);
        } catch (err) {
            UI.toast(this.archiveFailure(err, 'posts.archiveFailed'), 'error');
            return;
        } finally {
            this._archiving.delete(key);
        }
        if (this.activeTab === 'scheduled') this.repaintQueue('posts-new');
        UI.undoToast(t('posts.archived.done'), { onUndo: () => this.undoArchive(key) });
    },

    /** The Undo of the toast above: restore the post, and repaint if the queue is showing. A failure is said, and the post stays archived. */
    async undoArchive(id) {
        try {
            await this.setArchived(id, false);
        } catch (err) {
            UI.toast(this.archiveFailure(err, 'posts.unarchiveFailed'), 'error');
            return;
        }
        if (this.activeTab === 'scheduled') this.repaintQueue('posts-new');
        Motion.announce(t('posts.unarchived.done'));
    },

    /**
     * Take a post out of the archive. For a PENDING post whose time has passed this is also "publish it": the sweep takes it again at
     * the next check, to the live account. So that one is asked about first, naming that; anything else is restored with no question.
     */
    unarchivePost(id) {
        const key = String(id);
        const post = this.posts.find((p) => String(p.id) === key);
        if (!post || !this.isArchived(post)) return undefined;
        const at = new Date(post.scheduled_time).getTime();
        if (post.status === 'PENDING' && !Number.isNaN(at) && at <= Date.now()) {
            UI.confirm({
                title: t('posts.unarchive.confirmTitle'),
                body: t('posts.unarchive.confirmBody'),
                confirmLabel: t('posts.unarchive'),
                confirmIcon: 'rotate-ccw',
                tone: 'primary',
                onConfirm: () => this.unarchiveConfirmed(key, true),
            });
            return undefined;
        }
        return this.unarchiveConfirmed(key, false);
    },

    /**
     * Restore it. From the question, a failure is thrown so the dialog shows it and stays; with no question it is a toast.
     * Focus goes to the control that is still there when the card has left the list.
     */
    async unarchiveConfirmed(id, fromConfirm) {
        if (this._archiving.has(id)) return;
        this._archiving.add(id);
        try {
            await this.setArchived(id, false);
        } catch (err) {
            if (fromConfirm) throw err;
            UI.toast(this.archiveFailure(err, 'posts.unarchiveFailed'), 'error');
            return;
        } finally {
            this._archiving.delete(id);
        }
        if (this.activeTab === 'scheduled') this.repaintQueue('posts-new');
        UI.toast(t('posts.unarchived.done'));
    },

    /** The Active / Archived switch. Repaints the queue and puts focus on the tab that is now pressed (its buttons are rebuilt with it). */
    setQueueView(view) {
        this.queueView = view === 'archived' ? 'archived' : 'active';
        if (this.activeTab !== 'scheduled') return;
        this.repaintQueue();
        const host = document.getElementById('posts-queue');
        const pressed = host && host.querySelector ? host.querySelector('[data-ui-tab][aria-pressed="true"]') : null;
        if (pressed && typeof pressed.focus === 'function') pressed.focus({ preventScroll: true });
    },

    // ─── Uploads ─────────────────────────────────────────────────────────────
    /**
     * How many uploads are in flight for the open modal.
     *
     * An upload is a `FileReader` pass plus a base64 POST of up to 3.2MB, which
     * on a phone connection is not instant — and nothing stopped the operator
     * submitting the form in the middle of it. The best case was the browser's
     * own "please fill out this field" bubble on a media URL that was seconds
     * from arriving; the worse case, on a Facebook text post where media is not
     * required, was a post scheduled with no media at all while the progress
     * spinner was still turning.
     *
     * A count rather than a flag because the media file, the cover file and
     * every carousel slide are independent uploads that can all be in flight at
     * once, and the first to finish must not unlock the form while another is
     * still going. A queued slide counts from the moment it is queued.
     */
    _uploadsInFlight: 0,

    /**
     * Hold the submit button while media is uploading, and say why.
     *
     * Not `UI.formBusy`: this is not a submission in flight, the button must
     * come back to its own label rather than a spinner, and `formBusy`'s
     * already-in-flight contract would fight the counter.
     */
    setUploadBusy(delta) {
        this._uploadsInFlight = Math.max(0, this._uploadsInFlight + delta);
        const form = document.getElementById('post-schedule-form');
        const btn = form && form.querySelector('button[type="submit"]');
        if (!btn) return;
        const busy = this._uploadsInFlight > 0;
        // A hold the scheduling block placed while it reads the next free time stays until that read lands.
        btn.disabled = busy || !!(btn.dataset && btn.dataset.slotHold);
        // Said beside the button, in the bar, where a phone can read it.
        const note = document.getElementById('post-upload-wait');
        if (note) note.classList.toggle('hidden', !busy);
    },

    async handleFileUpload(input) {
        const target = input.dataset.target === 'cover' ? 'cover' : 'media';
        const file = input.files && input.files[0];
        if (!file) return;

        const progress = document.getElementById(target === 'cover' ? 'cover-upload-progress' : 'media-upload-progress');
        const preview = document.getElementById('media-preview-container');
        const urlInput = document.getElementById(target === 'cover' ? 'post-cover-url' : 'post-media-url');

        // The wrong kind of file for this post is refused before it is read: a
        // video on an image post used to surface hours later, at publish time.
        const typeSelect = document.getElementById('post-type-select');
        const mismatch = this.mediaTypeProblem(file.type, typeSelect ? typeSelect.value : '', target);
        if (mismatch) {
            this.showFormError(mismatch, input.id, '');
            input.value = '';
            return;
        }

        // Vercel caps the request body at 4.5MB and /api/upload takes base64 JSON,
        // so the real ceiling is ~3.2MB of file — not the 10MB this used to claim.
        if (file.size > API.MAX_UPLOAD_BYTES) {
            UI.toast(t('posts.uploadTooBig', { size: (file.size / (1024 * 1024)).toFixed(1) }), 'error');
            input.value = '';
            return;
        }

        if (progress) progress.classList.add('is-active');
        if (target === 'media' && preview) preview.classList.remove('is-visible');
        this.setUploadBusy(1);

        const done = () => {
            if (progress) progress.classList.remove('is-active');
            this.setUploadBusy(-1);
        };

        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const res = await API.uploadMedia({
                    filename: file.name,
                    mime_type: file.type,
                    base64_data: e.target.result,
                });

                // The modal can be closed mid-upload, which detaches this input
                // — writing the URL into it then loses the upload silently and
                // the toast claims success for a field nobody will ever see.
                if (!urlInput || !urlInput.isConnected) {
                    done();
                    return;
                }
                urlInput.value = res.url;
                done();

                if (target === 'media') this.showMediaPreview(res.url, file.type.startsWith('video/'));
                this.refreshCoverPreview();
                UI.toast(t('posts.uploadDone'));
            } catch (err) {
                UI.toast(t('posts.uploadFailed', { message: UI.errorText(err).sentence }), 'error');
                done();
                input.value = '';
            }
        };
        reader.onerror = () => {
            UI.toast(t('posts.readFailed'), 'error');
            done();
            input.value = '';
        };
        reader.readAsDataURL(file);
    },

    showMediaPreview(url, isVideo) {
        const preview = document.getElementById('media-preview-container');
        if (!preview) return;
        // A different file: the old length no longer applies. The new
        // <video>'s `loadedmetadata` (see watchPreviewDuration) sets it again.
        this.setPreviewDuration(null);
        const clean = safeUrl(url);
        if (!clean) {
            preview.classList.remove('is-visible');
            preview.innerHTML = '';
            return;
        }
        preview.classList.add('is-visible');
        preview.innerHTML = esc(isVideo
            ? html`<video src="${clean}" muted controls preload="metadata" aria-label="${t('posts.mediaPreview')}"></video>`
            : html`<img src="${clean}" alt="${t('posts.mediaPreview')}">`);
    },

    handleUrlInput(input) {
        const value = input.value;
        if (!value) {
            const preview = document.getElementById('media-preview-container');
            if (preview) { preview.classList.remove('is-visible'); preview.innerHTML = ''; }
            this.setPreviewDuration(null);
            this.refreshCoverPreview();
            return;
        }
        // A typed URL with no extension (our own /api/uploads/<id>) used to
        // preview as an <img>. When the post IS a video, preview it as one, so
        // its length can be read for TikTok's duration limit.
        const typeSelect = document.getElementById('post-type-select');
        const asVideo = (typeSelect && typeSelect.value === 'video')
            || /\.(mp4|mov|avi|wmv|m4v|webm)(\?|$)/i.test(value);
        this.showMediaPreview(value, asVideo);
        this.refreshCoverPreview();
    },
};

/**
 * Three of the `data-input` handlers on this screen do work that must not sit
 * on the typing path, so they are debounced here rather than inside the
 * methods — the methods stay directly callable from the code that needs them
 * to run at once (form open, upload complete).
 *
 *   - refreshScheduleNote  formats a timestamp through Intl on every keystroke
 *     in the datetime field. 120ms, so the "actually publishes" line still
 *     updates while the operator is nudging the minutes.
 *   - handleUrlInput / refreshCoverPreview  rebuild an <img>/<video> from the
 *     field's current value, which STARTS A NETWORK REQUEST per keystroke: a
 *     40-character URL fired up to 40 image loads, 39 of them for prefixes
 *     that were never a real URL. 280ms, comfortably past a typing pause.
 *
 * The other two — captionInput and tiktokTitle — are NOT debounced on purpose:
 * each is a string slice and a one-line counter, and a title that lagged
 * behind the caption it is copied from would read as not following it at all.
 */
const debouncedScheduleNote = Motion.debounce(() => PostsPage.refreshScheduleNote(), 120);
const debouncedUrlInput = Motion.debounce((el) => PostsPage.handleUrlInput(el), 280);
const debouncedCoverPreview = Motion.debounce(() => PostsPage.refreshCoverPreview(), 280);

UI.registerActions('posts', {
    switchTab: (el) => PostsPage.switchTab(el.dataset.tab),
    refresh: (el) => PostsPage.refresh(el),
    showCreateModal: () => PostsPage.showCreateModal(),
    showEditModal: (el) => PostsPage.showEditModal(el.dataset.id),
    publishNow: (el) => PostsPage.publishNow(el.dataset.id),
    deletePost: (el) => PostsPage.deletePost(el.dataset.id),
    archivePost: (el) => PostsPage.archivePost(el.dataset.id),
    unarchivePost: (el) => PostsPage.unarchivePost(el.dataset.id),
    boostOpen: (el) => PostsPage.boostOpen(el.dataset.id),
    adsSuggest: (el) => PostsPage.adsSuggest(el.dataset.id),
    boostActivate: (el) => PostsPage.boostActivate(el.dataset.boost),
    boostPause: (el) => PostsPage.boostPause(el),
    boostRefresh: (el) => PostsPage.boostRefresh(el),
    boostDelete: (el) => PostsPage.boostDelete(el.dataset.boost),
    setQueueView: (el) => PostsPage.setQueueView(el.dataset.key),
    showMore: (el) => PostsPage.showMore(el.dataset.key),
    dismissPublishError: () => { PostsPage.publishError = null; PostsPage.renderLayout(); },
    handlePlatformChange: () => PostsPage.applyPlatformMatrix(),
    handleTypeChange: () => PostsPage.applyTypeMatrix(),
    toggleScheduleTime: (el) => PostsPage.toggleScheduleTime(el.checked),
    composerWhen: () => PostsPage.composerSync(),
    composerAtInput: (el) => PostsPage.composerAtInput(el),
    refreshScheduleNote: () => debouncedScheduleNote(),
    refreshCoverPreview: () => debouncedCoverPreview(),
    handleCreate: (el, e) => PostsPage.handleCreate(el, e),
    handleEdit: (el, e) => PostsPage.handleEdit(el, e),
    handleFileUpload: (el) => PostsPage.handleFileUpload(el),
    handleUrlInput: (el) => debouncedUrlInput(el),
    tiktokChange: () => PostsPage.onTikTokChange(),
    tiktokDelivery: (el) => PostsPage.onTikTokDelivery(el),
    retryTikTokCreator: () => PostsPage.loadTikTokCreator(true),
    tiktokTitle: (el) => PostsPage.onTikTokTitle(el),
    captionInput: (el) => PostsPage.onCaptionInput(el),
    firstCommentInput: () => PostsPage.onFirstCommentInput(),
    commentCtaInput: () => PostsPage.onCommentCtaInput(),
    retryFirstComment: (el) => PostsPage.retryFirstComment(el.dataset.id, el.dataset.platform, el.dataset.kind),
    pickSlides: (el) => PostsPage.pickSlides(el),
    moveSlide: (el) => PostsPage.moveSlide(el.dataset.picker, el.dataset.slide, Number(el.dataset.dir)),
    removeSlide: (el) => PostsPage.removeSlide(el.dataset.picker, el.dataset.slide),
    retrySlide: (el) => PostsPage.retrySlide(el.dataset.picker, el.dataset.slide),
    downloadAll: (el) => PostsPage.downloadAll(el),
    altInput: (el) => PostsPage.onAltInput(el),
    slideAltInput: (el) => PostsPage.onSlideAlt(el),
    collabInput: (el) => PostsPage.onCollabInput(el),
    trialToggle: (el) => PostsPage.onTrialToggle(el),
});
