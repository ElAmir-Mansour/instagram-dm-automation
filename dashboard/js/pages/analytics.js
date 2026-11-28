/**
 * Analytics — the "how is this performing over time" screen.
 *
 * Overview answers "what happened today and what do I do about it"; this page
 * is the one the operator opens on purpose, so it keeps the all-time totals,
 * the long series and the per-campaign table. The chart configuration comes
 * from `Charts` (one definition, theme-aware, direction-aware), and the
 * platform split reads from brand tokens rather than `#1877f2` in the markup.
 *
 * Each panel answers for itself: the stats call is fatal (every tile reads
 * it), the 30-day series, the campaign table and the failure reasons each have
 * their own error panel whose Retry re-asks for that panel alone.
 *
 * One success definition, everywhere on this page (audit OV-20): delivered ÷ (delivered + needs you). The server classifies every DM
 * (src/services/outcomes.ts): delivered, handled by design, needs the owner, waiting, blocked. A DM skipped on purpose (the one-per-day
 * cap, a person who already had their reply, a public reply sent instead) is neutral and is left out of the rate; red is only for the
 * ones that need the owner.
 *
 * A1: the tiles, the platform split and the campaign table
 * answer for one window — 7 / 28 / 90 days or all time — picked in a
 * segmented control and remembered per browser (`analytics:range`). Each of
 * them names its window. The 30-day strip is the one fixed window and says so in its title; the failure reasons (A5) follow the
 * range too (NUM-9), and "Needs you" (NUM-1) is the window's own actionable count.
 *
 * Honest numbers (RESULTS-L1): a rate shows the counts it rests on and holds back below `RATE_MIN_ATTEMPTS`; "People who got the DM" counts
 * the people the DM reached, not everyone who commented (NUM-2b).
 */
const AnalyticsPage = {

    /**
     * Guards the write against landing after the operator has navigated away.
     *
     * This page fires three requests and `App.navigate` calls `render()`
     * fire-and-forget; `#page-container` is refilled, never replaced. Leave
     * Analytics while those three are outstanding and the resolved handler
     * wrote this page's stats grid into the container the NEXT page already
     * owned — charts and all. Same `_seq`/`live()` shape as OverviewPage.
     */
    _seq: 0,

    /**
     * Success-rate thresholds — named so they are not a magic number buried
     * in a conditional. Kept as a separate copy, not a shared import: this
     * dashboard has no bundler, and page modules are plain globals injected
     * as independent <script> tags, so a top-level const here would collide
     * with one of the same name loaded from another page module.
     */
    SUCCESS_RATE_DANGER_MAX: 70,
    SUCCESS_RATE_WARNING_MAX: 90,
    /** NUM-6: under this many attempted DMs a rate is not reliable: it gets no colour band and says so (a decision for the owner to confirm). */
    RATE_MIN_ATTEMPTS: 20,

    // ─── A1: the window ──────────────────────────────────────────────────────
    /** The windows on offer, as stored and as sent; 'all' sends no `days`. */
    RANGES: Object.freeze(['7', '28', '90', 'all']),
    /** 28 days, as Growth opens (UX U1, DW-R2): all time was pulled down for good by one old paused test campaign (74% against 100% for the month). */
    DEFAULT_RANGE: '28',
    /** The day strip's length when the window is "All": the strip is a recent shape, so it says "last 30 days" itself rather than borrowing a window it does not draw. */
    STRIP_ALL_DAYS: 30,
    RANGE_KEY: 'analytics:range',
    /** null until the first render reads the remembered one. */
    range: null,

    /** The remembered window, re-checked so a hand-edited entry cannot send junk. */
    loadRange() {
        let stored = null;
        try { stored = localStorage.getItem(this.RANGE_KEY); } catch { /* private mode */ }
        return this.RANGES.includes(stored) ? stored : this.DEFAULT_RANGE;
    },

    saveRange(value) {
        try { localStorage.setItem(this.RANGE_KEY, value); } catch { /* optional */ }
    },

    /** The `days` to ask for: a number, or undefined for all time. */
    rangeDays(range) {
        return range === 'all' || !this.RANGES.includes(range) ? undefined : Number(range);
    },

    /** "7 أيام" / "28 يوماً" / "28 days". */
    daysText(n) {
        const count = Number(n) || 0;
        return t('analytics.days', { count, n: UI.formatNumber(count) });
    },

    /** The days the strip draws: the chosen window, or the last 30 when the window is all time. */
    stripDays(range) {
        return this.rangeDays(range) || this.STRIP_ALL_DAYS;
    },

    /** The window a tile or panel names: "آخر 28 يوماً" / "Last 28 days", or "All time". */
    windowText(range) {
        return range === 'all' || !this.RANGES.includes(range)
            ? t('analytics.window.all')
            : t('analytics.window.last', { days: this.daysText(range) });
    },

    /** The segmented control, the same `aria-pressed` pattern as Growth's range. */
    rangeMarkup() {
        const current = this.range || this.DEFAULT_RANGE;
        return html`
            <div class="segmented studio-seg analytics-range" role="group" aria-label="${t('analytics.range.label')}">
                ${this.RANGES.map((r) => html`
                    <button type="button" class="btn btn-sm btn-ghost" id="analytics-range-${r}"
                            data-action="analytics:setRange" data-range="${r}"
                            aria-pressed="${r === current ? 'true' : 'false'}">${r === 'all' ? t('analytics.range.all') : this.daysText(r)}</button>
                `)}
            </div>
        `;
    },

    /** A panel title's second half: which window the numbers under it cover. */
    windowMeta() {
        return html`<span class="text-meta analytics-window">${this.windowText(this.range)}</span>`;
    },

    async setRange(el) {
        const value = el && el.dataset ? String(el.dataset.range || '') : '';
        if (!this.RANGES.includes(value) || value === this.range) return;
        this.range = value;
        this.saveRange(value);
        const container = document.getElementById('page-container');
        // The pressed segment is rebuilt with the page; focus goes back onto it.
        const focus = container ? UI.captureFocus(container) : null;
        await this.render();
        UI.restoreFocus(focus);
        Motion.announce(t('analytics.range.loaded', { window: this.windowText(this.range) }));
    },

    /**
     * The success rate the server computed (delivered ÷ (delivered + actionable), a whole percent), or null: nothing has been attempted
     * yet, or the answer predates the split. null is "no rate", never 0%: `Number(null)` is 0, which is why it is checked first.
     */
    successRateOf(stats) {
        const raw = stats && stats.successRate;
        if (raw === null || raw === undefined || raw === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    },

    /** How many DMs of the window were skipped on purpose, from `/stats`' `outcomes`, or 0 when the answer carries no split. */
    byDesignOf(stats) {
        const outcomes = stats && stats.outcomes;
        return outcomes && typeof outcomes === 'object' ? Number(outcomes.by_design) || 0 : 0;
    },

    /** What `/stats` says of the window's DMs: `{ delivered, actionable, attempted }`, or null when the answer carries no split. */
    attemptsOf(stats) {
        const o = stats && stats.outcomes;
        if (!o || typeof o !== 'object' || !('delivered' in o || 'actionable' in o)) return null;
        const delivered = Number(o.delivered) || 0;
        const actionable = Number(o.actionable) || 0;
        return { delivered, actionable, attempted: delivered + actionable };
    },

    /**
     * The Log's address for this window (the Log builder's contract): `range` is this page's own value ('7', '28', '90'), left out for
     * All. Before the Log reads it, it is ignored, which is harmless.
     */
    logQuery(range, base) {
        const r = this.RANGES.includes(range) && range !== 'all' ? range : '';
        return r ? `${base}&range=${encodeURIComponent(r)}` : base;
    },

    /** NUM-9: the failure panel's title, naming the window it covers ("Why DMs fail — last 90 days", or "all time"). */
    failuresTitle(range) {
        return range === 'all' || !this.RANGES.includes(range)
            ? t('analytics.failures.titleAll')
            : t('analytics.failures.title', { days: this.daysText(range) });
    },

    /**
     * What one row (a day, a campaign) says about its DMs, as `{ delivered, byDesign, actionable, split }`. A row without the outcome
     * split is read as it always was (sent, failed), and says so in `split`: the old numbers, not a split made up from them.
     */
    outcomesOf(row, legacy) {
        const r = row || {};
        const n = (v) => Number(v) || 0;
        if ('delivered' in r || 'actionable' in r) {
            return { delivered: n(r.delivered), byDesign: n(r.by_design), actionable: n(r.actionable), split: true };
        }
        return { delivered: n(r[legacy.sent]), byDesign: 0, actionable: n(r[legacy.failed]), split: false };
    },

    /** text-success / text-warning / text-danger for a 0–100 rate, or '' if unknown. */
    successRateClass(rate, attempted) {
        const n = Number(rate);
        if (rate === null || rate === undefined || !Number.isFinite(n)) return '';
        // NUM-6: a rate from too few attempts is shown plainly. `attempted` left out is the table's per-campaign rate, as it was.
        if (attempted !== undefined && attempted < this.RATE_MIN_ATTEMPTS) return '';
        if (n <= this.SUCCESS_RATE_DANGER_MAX) return 'text-danger';
        if (n <= this.SUCCESS_RATE_WARNING_MAX) return 'text-warning';
        return 'text-success';
    },

    destroy() {
        this._seq++;
        // No chart instances to destroy any more: the charts are SVG strings written
        // into the page, so navigating away removes them with the markup. This loop
        // existed only because Chart.js held canvases and event listeners alive.
    },

    skeleton() {
        return html`
            ${UI.resultsTabs('numbers')}
            ${Motion.statsGrid(4)}
            ${Motion.chartGrid(2)}
            ${Motion.tableCard(6, [
                t('table.keyword'), t('analytics.matches'), t('status.outcome.delivered'), t('status.outcome.by_design'),
                t('status.outcome.actionable'), t('analytics.successRate'),
            ])}
            ${Motion.busy()}
        `;
    },

    /** A panel's liveness check, bound to the render that asked. */
    liveness() {
        const seq = this._seq;
        return () => seq === this._seq && !!document.getElementById('page-container');
    },

    _settle(promise) {
        return promise.then(
            (value) => ({ status: 'fulfilled', value }),
            (reason) => ({ status: 'rejected', reason })
        );
    },

    async render() {
        const container = document.getElementById('page-container');
        if (!container) return;
        if (this.range === null) this.range = this.loadRange();
        const days = this.rangeDays(this.range);
        const gate = Motion.beginLoad(container, () => this.skeleton());
        this.destroy();
        // A new window is a new table: every row closed again and no filter, the sort the reader chose kept.
        this.campaignView = { ...this.campaignView, all: false, idle: false };
        const live = this.liveness();

        /**
         * `Promise.all` used to gate the whole screen on all three requests, so
         * a 500 from `/campaign-stats` — the narrowest panel on the page, one
         * table in the bottom-left — took the four stat tiles, the 30-day strip,
         * the status split and the platform breakdown down with it and replaced
         * the lot with a single error panel. Three of those four had already
         * arrived.
         *
         * `allSettled` lets each panel answer for itself. The stats call is
         * still fatal, because every tile and both charts read from it and
         * there is genuinely no page without it; the other three degrade to their
         * own panel and leave the rest of the screen standing.
         */
        const [statsRes, dailyRes, campaignRes, failuresRes] = await Promise.all([
            this._settle(API.getStats(days)),
            this._settle(API.getDailyStats(this.stripDays(this.range))),
            this._settle(API.getCampaignStats(days)),
            this._settle(API.getFailureReasons(days)),
        ]);
        if (!live()) return;
        gate.done();

        if (statsRes.status === 'rejected') {
            const err = statsRes.reason || new Error(t('error.unexpected'));
            UI.renderError(container, {
                title: t('analytics.errorTitle'),
                message: err.message,
                hint: err.isNetworkError ? t('error.network') : '',
                // The log is one click away even when the numbers failed to load.
                before: UI.resultsTabs('numbers'),
            }, () => this.render());
            return;
        }

        const stats = statsRes.value || {};
        const rate = this.successRateOf(stats);
        const byDesign = this.byDesignOf(stats);
        const attempts = this.attemptsOf(stats);
        const attempted = attempts ? attempts.attempted : 0;
        const enough = attempted >= this.RATE_MIN_ATTEMPTS;
        const total = stats.totalInteractions || 0;
        const delivered = Number(stats.uniqueUsersDelivered);
        const peopleKnown = stats.uniqueUsersDelivered !== undefined && stats.uniqueUsersDelivered !== null && Number.isFinite(delivered);
        const needsYou = attempts ? attempts.actionable : null;
        const split = this.platformSplit(stats.instagramCount, stats.facebookCount);

        const windowLabel = this.windowText(this.range);

        container.innerHTML = esc(html`
            ${UI.resultsTabs('numbers')}
            <div class="analytics-toolbar">${this.rangeMarkup()}</div>

            <div class="stats-grid">
                <div class="stat-card surface">
                    <div class="stat-header">
                        <span class="stat-label">${t('analytics.total')}</span>
                        <span class="stat-icon"><i data-lucide="activity" aria-hidden="true"></i></span>
                    </div>
                    <p class="stat-value">${UI.formatNumber(total)}</p>
                    <p class="stat-sub" data-window>${windowLabel}</p>
                </div>
                <div class="stat-card surface">
                    <div class="stat-header">
                        <span class="stat-label">${t('analytics.successRate')}</span>
                        <span class="stat-icon"><i data-lucide="trending-up" aria-hidden="true"></i></span>
                    </div>
                    <p class="stat-value ${html.raw(this.successRateClass(rate, attempted))}" id="analytics-success-rate">${rate === null ? '—' : UI.formatPercent(rate)}</p>
                    <p class="stat-sub" data-window>${windowLabel}</p>
                    <p class="stat-sub" id="analytics-rate-basis">${enough
                        ? t('analytics.successRate.counts', { delivered: UI.formatNumber(attempts.delivered), attempted: UI.formatNumber(attempted) })
                        : UI.rateText(attempts ? attempts.delivered : 0, attempted, { min: this.RATE_MIN_ATTEMPTS })}</p>
                    ${byDesign > 0 ? html`<p class="stat-sub" id="analytics-by-design">${t('analytics.successRate.byDesign', { n: UI.formatNumber(byDesign) })}</p>` : ''}
                    <details class="stat-how">
                        <summary>${t('analytics.successRate.how')}</summary>
                        <p class="stat-sub">${t('analytics.successRate.definition')}</p>
                    </details>
                </div>
                <div class="stat-card surface">
                    <div class="stat-header">
                        <span class="stat-label">${t('analytics.users')}</span>
                        <span class="stat-icon"><i data-lucide="users" aria-hidden="true"></i></span>
                    </div>
                    <p class="stat-value" id="analytics-people">${peopleKnown ? UI.formatNumber(delivered) : '—'}</p>
                    ${peopleKnown ? html`<p class="stat-sub" id="analytics-people-of">${t('analytics.users.of', { n: UI.formatNumber(stats.uniqueUsersReached) })}</p>` : ''}
                    <p class="stat-sub" data-window>${windowLabel}</p>
                </div>
                <div class="stat-card surface">
                    <div class="stat-header">
                        <span class="stat-label">${t('analytics.needsYou')}</span>
                        <span class="stat-icon"><i data-lucide="alert-circle" aria-hidden="true"></i></span>
                    </div>
                    <p class="stat-value${needsYou > 0 ? html.raw(' text-danger') : ''}" id="analytics-needs-you">${needsYou === null ? '—' : UI.formatNumber(needsYou)}</p>
                    <p class="stat-sub" data-window>${windowLabel}</p>
                    ${needsYou > 0 ? UI.button({
                        variant: 'secondary', size: 'sm', label: t('analytics.needsYou.open'),
                        action: 'app:navigate', data: { target: 'activity', query: this.logQuery(this.range, 'outcome=actionable') },
                        id: 'analytics-needs-you-open',
                    }) : ''}
                </div>
            </div>

            <div class="chart-grid chart-grid--one">
                <!-- Every panel title on this screen was a <span>, so the page
                     had ZERO headings below the page <h1> and a screen-reader
                     user had no way to move between the four panels. Real
                     headings, same classes. -->
                <div class="chart-card surface">
                    <div class="chart-card-header"><h2 class="chart-card-title">${t('analytics.chartDays', { days: this.daysText(this.stripDays(this.range)) })}</h2></div>
                    <!-- Filled below: the summary and the strip when the series
                         arrived, an error panel with its own Retry when it did
                         not. An empty strip and a failed fetch are not the same
                         claim about the last 30 days. -->
                    <div id="analytics-strip"></div>
                </div>
            </div>

            <div class="chart-grid chart-grid--even">
                <div class="chart-card surface">
                    <div class="chart-card-header">
                        <h2 class="chart-card-title">${t('analytics.topCampaigns')}</h2>
                        ${this.windowMeta()}
                    </div>
                    <div class="table-wrapper" id="analytics-campaigns"></div>
                    <div class="table-wrapper analytics-ad-rows" id="analytics-ad-rows" hidden></div>
                </div>

                <div class="chart-card surface">
                    <div class="chart-card-header">
                        <h2 class="chart-card-title">${t('analytics.platformSplit')}</h2>
                        ${this.windowMeta()}
                    </div>
                    <div class="platform-legend">
                        <div class="platform-legend-row">
                            <span>${t('common.instagram')}</span>
                            <strong class="text-strong">${t('analytics.share', {
                                count: UI.formatNumber(split.ig), percent: UI.formatNumber(split.igPct),
                            })}</strong>
                        </div>
                        <div class="platform-legend-row">
                            <span>${t('common.facebook')}</span>
                            <strong class="text-strong">${t('analytics.share', {
                                count: UI.formatNumber(split.fb), percent: UI.formatNumber(split.fbPct),
                            })}</strong>
                        </div>
                    </div>
                    <!-- The bar's aria-label described only Instagram's share
                         while the legend above it states both, so a screen
                         reader heard half the split twice. The legend carries
                         every number the bar encodes, so the bar itself is
                         decoration. -->
                    <div class="platform-bar" aria-hidden="true">
                        <span class="platform-bar-ig" data-share="${split.igPct}"></span>
                        <span class="platform-bar-fb" data-share="${split.fbPct}"></span>
                    </div>
                </div>
            </div>

            <!-- A5 / NUM-9: why DMs fail, for the range above, and the title says which. -->
            <div class="chart-card surface analytics-failures">
                <div class="chart-card-header">
                    <h2 class="chart-card-title" id="analytics-failures-title">${this.failuresTitle(this.range)}</h2>
                    ${UI.button({
                        variant: 'secondary', size: 'sm', label: t('analytics.failures.open'),
                        action: 'app:navigate', data: { target: 'activity', query: this.logQuery(this.range, 'outcome=actionable') },
                        id: 'analytics-failures-open',
                    })}
                </div>
                <div id="analytics-failures"></div>
            </div>
        `);

        UI.icons(container);

        // Motion.busy() announced "loading" and the swap to real content was
        // silent. This page has no row count, so it names its own arrival.
        Motion.announce(`${t('nav.analytics')} — ${t('common.loaded')}`);

        // The two bar widths are data, not style: set as inline flex-basis from
        // the data-share attribute rather than interpolated into the markup.
        container.querySelectorAll('.platform-bar > span[data-share]').forEach((el) => {
            el.style.flexBasis = `${Number(el.dataset.share) || 0}%`;
        });

        // SVG, synchronous, no library. Each panel is filled from its own
        // settled result, so one failure is one error panel rather than a
        // blank screen — and its Retry re-asks for that panel only.
        this.fillStrip(dailyRes);
        this.fillCampaigns(campaignRes);
        this.fillFailures(failuresRes);
        // The ads beside the DM campaigns (A6). Last, and on its own: it never holds up or takes down anything above.
        this.fillAdRows(days, live);
    },

    /**
     * The ads that ran in the window, under the DM campaigns, each labelled "Ad" (A6, research R20): what it spent, the conversations it
     * started, and the app's own figures for it (tracked-link clicks, hand-offs to a person). From the ads stored copy, never Meta. A
     * workspace without ads, a member Ads is hidden from, or any failure leaves the table hidden and says nothing: these rows are extra,
     * the DM campaigns above are the panel. Spend excludes tax; there is no sales-based figure (sales happen on another website, out of Meta's and our sight).
     */
    async fillAdRows(days, live) {
        const host = document.getElementById('analytics-ad-rows');
        if (!host || typeof API.getAdsResults !== 'function') return;
        // A workspace without Ads has no rows to show, and the server would only refuse (404 ADS_DISABLED, a console error).
        if (typeof App !== 'undefined' && typeof App.hasModule === 'function' && !App.hasModule('ads')) { host.hidden = true; return; }
        const to = new Date().toISOString().slice(0, 10);
        const from = new Date(Date.now() - (Math.max(1, Number(days) || 1) - 1) * 86400000).toISOString().slice(0, 10);
        let answer;
        try {
            answer = await API.getAdsResults({ level: 'ad', from, to });
        } catch {
            return;
        }
        if (typeof live === 'function' && !live()) return;
        const markup = this.adRowsMarkup(answer);
        if (!markup) {
            host.hidden = true;
            host.innerHTML = '';
            return;
        }
        host.innerHTML = esc(markup);
        host.hidden = false;
        UI.icons(host);
    },

    /** The rows: ads that are running or spent in the window, most spend first. Null when there are none. */
    adRowsMarkup(answer) {
        const objects = answer && Array.isArray(answer.objects) ? answer.objects : [];
        const byId = new Map(objects.map((o) => [o && o.id, o]));
        const rows = (answer && Array.isArray(answer.perObject) ? answer.perObject : [])
            .filter((p) => p && ((Number(p.spend) || 0) > 0 || (byId.get(p.id) && byId.get(p.id).effectiveStatus === 'ACTIVE')))
            .sort((a, b) => (Number(b.spend) || 0) - (Number(a.spend) || 0));
        if (!rows.length) return null;
        const money = (v, cur) => (v === null || v === undefined ? '—' : `⁦${UI.formatNumber(v)}${cur ? ` ${cur}` : ''}⁩`);
        const count = (v) => (v === null || v === undefined ? '—' : UI.formatNumber(v));
        return html`
            <table class="data-table analytics-ads-table" aria-label="${t('analytics.adRow.tableLabel')}">
                <thead>
                    <tr>
                        <th scope="col">${t('analytics.adRow.name')}</th>
                        <th scope="col" class="cell-num">${t('analytics.adRow.spend')}*</th>
                        <th scope="col" class="cell-num">${t('analytics.adRow.conversations')}</th>
                        <th scope="col" class="cell-num">${t('analytics.adRow.tracked')}</th>
                        <th scope="col" class="cell-num">${t('analytics.adRow.handoffs')}</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map((p) => {
                        const o = byId.get(p.id);
                        const tracked = (Number(p.trackedClicks && p.trackedClicks.direct) || 0) + (Number(p.trackedClicks && p.trackedClicks.viaChat) || 0);
                        return html`
                            <tr data-ad="${p.id}">
                                <td><span class="badge badge-info analytics-ad-badge">${t('analytics.adRow.badge')}</span> <span dir="auto">${(o && o.name) || p.id}</span></td>
                                <td class="cell-num text-strong">${money(p.spend, p.currency)}</td>
                                <td class="cell-num">${count(p.conversations)}</td>
                                <td class="cell-num">${count(tracked)}</td>
                                <td class="cell-num">${count(p.handoffs)}</td>
                            </tr>
                        `;
                    })}
                </tbody>
            </table>
            <p class="text-meta analytics-ads-note">* ${t('ads.tax.note')} <a href="#/ads_results">${t('analytics.adRow.open')}</a></p>
        `;
    },

    /**
     * A8: the platform split, over the platforms it is a split OF. It used to
     * divide each by `totalInteractions` and round both, so two shares could
     * sum to 99 or 101, and an interaction with no platform shrank both bars.
     * Now the base is Instagram + Facebook, and Facebook is the remainder of a
     * rounded Instagram share whenever both are non-zero: 100, always.
     */
    platformSplit(igRaw, fbRaw) {
        const ig = Math.max(0, Number(igRaw) || 0);
        const fb = Math.max(0, Number(fbRaw) || 0);
        const base = ig + fb;
        if (base === 0) return { ig, fb, igPct: 0, fbPct: 0 };
        const igPct = Math.round((ig / base) * 100);
        const fbPct = ig > 0 && fb > 0 ? 100 - igPct : Math.round((fb / base) * 100);
        return { ig, fb, igPct, fbPct };
    },

    /**
     * A7: one line above the strip — "30 days: 412 delivered · 9 need you · 31 by
     * design · success 98% · busiest day Friday". The strip showed shape and no
     * number; the busiest WEEKDAY (summed over the window) is the rhythm a posting
     * plan can use, where the single busiest date is usually one viral post.
     *
     * The success rate is the page's one definition (delivered ÷ (delivered +
     * needs you)), the same as the tile above, and "—" before anything was attempted.
     */
    summary30(daily, days = this.STRIP_ALL_DAYS) {
        const rows = Array.isArray(daily) ? daily : [];
        const legacy = { sent: 'sent', failed: 'failed' };
        let delivered = 0;
        let actionable = 0;
        let byDesign = 0;
        const byWeekday = [0, 0, 0, 0, 0, 0, 0];
        const sample = [];
        rows.forEach((d) => {
            const day = this.outcomesOf(d, legacy);
            delivered += day.delivered;
            actionable += day.actionable;
            byDesign += day.byDesign;
            const at = new Date(d.day);
            if (Number.isNaN(at.getTime())) return;
            const wd = at.getUTCDay();
            byWeekday[wd] += day.delivered + day.actionable + day.byDesign;
            if (!sample[wd]) sample[wd] = at;
        });
        if (delivered + actionable + byDesign === 0) return '';
        const best = byWeekday.indexOf(Math.max(...byWeekday));
        let day = '—';
        if (byWeekday[best] > 0 && sample[best]) {
            try {
                day = new Intl.DateTimeFormat(I18N.locale(), { weekday: 'long', timeZone: 'UTC' }).format(sample[best]);
            } catch {
                day = UI.formatDayShort(sample[best]);
            }
        }
        const attempted = delivered + actionable;
        return t('analytics.summaryDays', {
            days: this.daysText(days),
            sent: UI.formatNumber(delivered),
            failed: UI.formatNumber(actionable),
            byDesign: UI.formatNumber(byDesign),
            rate: attempted > 0 ? UI.formatPercent(Math.round((delivered / attempted) * 100)) : '—',
            day,
        });
    },

    fillStrip(dailyRes) {
        const host = document.getElementById('analytics-strip');
        if (!host) return;
        if (dailyRes.status === 'rejected') {
            const err = dailyRes.reason || new Error(t('error.unexpected'));
            UI.renderError(host, {
                title: t('analytics.trendErrorTitle', { days: this.daysText(this.stripDays(this.range)) }),
                message: err.message || t('error.unexpected'),
                hint: err.isNetworkError ? t('error.network') : '',
            }, () => this.retryPanel('strip'));
            return;
        }
        const daily = Array.isArray(dailyRes.value) ? dailyRes.value : [];
        const summary = this.summary30(daily, this.stripDays(this.range));
        host.innerHTML = esc(html`
            ${summary ? html`<p class="chart-summary" id="analytics-summary">${summary}</p>` : ''}
            ${Charts.dayStrip(daily, Object.assign({
                label: t('analytics.chartDays', { days: this.daysText(this.stripDays(this.range)) }),
                emptyMessage: t('analytics.noData'),
                dayHeader: t('common.day'),
            }, this.stripOptions(daily)))}
        `);
        UI.icons(host);
    },

    /**
     * What the 30-day strip draws: the day's delivered DMs, the red foot for what needs the owner, and the by-design count in the
     * tooltip and the table only (neutral, never red). A series without the split is drawn as it always was.
     */
    stripOptions(daily) {
        const split = (Array.isArray(daily) ? daily : []).some((d) => d && 'delivered' in d);
        return split
            ? {
                valueKey: 'delivered', badKey: 'actionable', noteKey: 'by_design',
                valueHeader: t('status.outcome.delivered'), badHeader: t('status.outcome.actionable'), noteHeader: t('status.outcome.by_design'),
            }
            : { sentHeader: t('common.sent'), failedHeader: t('common.failed') };
    },

    /**
     * A campaign's DMs by what became of them (`/stats/campaigns` rows carry the split; a row without it is read as sent / failed).
     * The rate is delivered ÷ (delivered + needs you): the page's one definition, null before anything was attempted.
     */
    campaignOutcomes(c) {
        return this.outcomesOf(c, { sent: 'sent_count', failed: 'failed_count' });
    },

    campaignRate(c) {
        const { delivered, actionable } = this.campaignOutcomes(c);
        return delivered + actionable > 0 ? Math.round((delivered / (delivered + actionable)) * 100) : null;
    },

    // ─── NUM-7: every keyword reply, sortable ────────────────────────────────
    /** Rows shown before "Show all N". */
    CAMPAIGN_ROWS: 10,
    /** The sortable columns, in the table's order. */
    CAMPAIGN_SORTS: Object.freeze(['triggers', 'delivered', 'actionable', 'success']),
    /** What the table shows now: the sort (delivered first, as it always was), whether every row is open, and whether only the replies that never fired are listed. */
    campaignView: { sort: 'delivered', dir: 'desc', all: false, idle: false },
    campaignRows: [],

    /** The two keywords the cell shows, how many more there are, and the full list for the tooltip and the screen reader. */
    keywordParts(c) {
        const all = String((c && c.trigger_keyword) || '').split(/[,،]/).map((k) => k.trim()).filter(Boolean);
        const sep = I18N.lang === 'ar' ? '، ' : ', ';
        return { shown: all.slice(0, 2).join(sep) || '—', more: Math.max(0, all.length - 2), full: all.join(sep) || '—' };
    },

    campaignSortValue(c, key) {
        const out = this.campaignOutcomes(c);
        if (key === 'triggers') return Number(c.total_triggers) || 0;
        if (key === 'actionable') return out.actionable;
        if (key === 'success') return this.campaignRate(c);
        return out.delivered;
    },

    /** The rows the view lists, in order: filtered to the ones that never fired when asked, then sorted. A reply with no rate sorts last either way. */
    campaignList(rows, view) {
        const v = view || this.campaignView;
        const key = this.CAMPAIGN_SORTS.includes(v.sort) ? v.sort : 'delivered';
        const sign = v.dir === 'asc' ? 1 : -1;
        const triggers = (c) => Number(c.total_triggers) || 0;
        return [...rows]
            .filter((c) => !v.idle || triggers(c) === 0)
            .sort((a, b) => {
                const x = this.campaignSortValue(a, key);
                const y = this.campaignSortValue(b, key);
                if (x === null || y === null) return x === y ? 0 : (x === null ? 1 : -1);
                return ((x - y) * sign) || (triggers(b) - triggers(a)) || this.campaignOutcomes(b).delivered - this.campaignOutcomes(a).delivered;
            });
    },

    /** One sortable header: a button with the direction's icon, and an accurate `aria-sort` on every sortable column ('none' where it is not the sort). */
    sortHeader(key, labelKey, view) {
        const active = view.sort === key;
        const ariaSort = !active ? 'none' : view.dir === 'asc' ? 'ascending' : 'descending';
        const icon = !active ? 'chevrons-up-down' : view.dir === 'asc' ? 'arrow-up' : 'arrow-down';
        const column = t(labelKey);
        return html`<th scope="col" class="cell-num" aria-sort="${ariaSort}">
            <button type="button" class="th-sort${active ? html.raw(' is-active') : ''}" id="analytics-sort-${key}"
                    data-action="analytics:sortCampaigns" data-sort="${key}">
                <span>${column}</span><i data-lucide="${icon}" aria-hidden="true"></i>
                <span class="sr-only">${t('analytics.campaigns.sortBy', { column })}</span>
            </button>
        </th>`;
    },

    /** The keyword as a link into the Log (or a plain chip for a row with no id), two keywords and "+N". */
    keywordCell(c) {
        const { shown, more, full } = this.keywordParts(c);
        const extra = more > 0 ? html`<span class="analytics-kw-more"> +${UI.formatNumber(more)}</span>` : '';
        const hasId = c.id !== null && c.id !== undefined && c.id !== '';
        const query = hasId ? new URLSearchParams({ campaign: String(c.id) }).toString() : '';
        return query ? html`
            <button type="button" class="chip chip-accent chip-link" dir="auto"
                    data-action="app:navigate" data-target="activity" data-query="${query}"
                    title="${t('analytics.openInActivity', { keyword: full })}"
                    aria-label="${t('analytics.openInActivity', { keyword: full })}">${shown}${extra}</button>
        ` : html`<span class="chip chip-accent" dir="auto" title="${full}">${shown}${extra}</span>`;
    },

    editLink(c) {
        const { full } = this.keywordParts(c);
        return html`<a class="btn btn-ghost btn-sm" href="#/campaigns" aria-label="${t('analytics.campaigns.editLabel', { keyword: full })}">${t('analytics.campaigns.edit')}</a>`;
    },

    visibleCampaigns(rows, view) {
        const v = view || this.campaignView;
        const list = this.campaignList(rows, v);
        return v.all ? list : list.slice(0, this.CAMPAIGN_ROWS);
    },

    /**
     * A3: the table says how well each reply did, sorted by what was delivered unless the reader sorts it (NUM-7).
     * A4: a keyword opens the activity log filtered to that campaign.
     *
     * Delivered is green, "by design" is neutral (the product skipped it on purpose: nothing to do), and "needs you" is red only when
     * it is more than 0: a column of red zeros says "failed" about campaigns that failed at nothing.
     */
    campaignsMarkup(rows, view) {
        const v = view || this.campaignView;
        const list = this.visibleCampaigns(rows, v);
        return html`
            <table class="data-table outcome-table" aria-label="${t('analytics.campaigns.tableLabel')}">
                <thead>
                    <tr>
                        <th scope="col">${t('table.keyword')}</th>
                        ${this.sortHeader('triggers', 'analytics.matches', v)}
                        ${this.sortHeader('delivered', 'status.outcome.delivered', v)}
                        <th scope="col" class="cell-num">${t('status.outcome.by_design')}</th>
                        ${this.sortHeader('actionable', 'status.outcome.actionable', v)}
                        ${this.sortHeader('success', 'analytics.successRate', v)}
                        <th scope="col"><span class="sr-only">${t('analytics.campaigns.actions')}</span></th>
                    </tr>
                </thead>
                <tbody>
                    ${list.map((c) => {
                        const rate = this.campaignRate(c);
                        const out = this.campaignOutcomes(c);
                        return html`
                            <tr>
                                <td>${this.keywordCell(c)}</td>
                                <td class="cell-num text-strong">${UI.formatNumber(c.total_triggers)}</td>
                                <td class="cell-num text-success">${UI.formatNumber(out.delivered)}</td>
                                <td class="cell-num text-muted">${UI.formatNumber(out.byDesign)}</td>
                                <td class="cell-num${out.actionable > 0 ? html.raw(' text-danger') : ''}">${UI.formatNumber(out.actionable)}</td>
                                <td class="cell-num ${html.raw(this.successRateClass(rate))}">${rate === null ? '—' : UI.formatPercent(rate)}</td>
                                <td class="cell-num">${this.editLink(c)}</td>
                            </tr>
                        `;
                    })}
                </tbody>
            </table>
        `;
    },

    /** Below 768 px the same rows are cards, as in the Log (the stylesheet decides which is shown). */
    campaignCardsMarkup(rows, view) {
        const list = this.visibleCampaigns(rows, view);
        const stat = (label, value, cls) => html`<div><dt class="text-meta">${label}</dt><dd class="${html.raw(cls || '')}">${value}</dd></div>`;
        return html`
            <ul class="log-cards campaign-cards" aria-label="${t('analytics.campaigns.tableLabel')}">
                ${list.map((c) => {
                    const rate = this.campaignRate(c);
                    const out = this.campaignOutcomes(c);
                    return html`
                        <li class="log-card">
                            <div class="log-card-head">
                                ${this.keywordCell(c)}
                                <strong class="${html.raw(this.successRateClass(rate))}">${rate === null ? '—' : UI.formatPercent(rate)}</strong>
                            </div>
                            <dl class="campaign-card-stats">
                                ${stat(t('analytics.matches'), UI.formatNumber(c.total_triggers))}
                                ${stat(t('status.outcome.delivered'), UI.formatNumber(out.delivered), 'text-success')}
                                ${stat(t('status.outcome.by_design'), UI.formatNumber(out.byDesign), 'text-muted')}
                                ${stat(t('status.outcome.actionable'), UI.formatNumber(out.actionable), out.actionable > 0 ? 'text-danger' : '')}
                            </dl>
                            <div>${this.editLink(c)}</div>
                        </li>
                    `;
                })}
            </ul>
        `;
    },

    /** The chip above the table ("Didn't fire in this period (42)"), and "Show all 66" under it. */
    campaignPanelMarkup(rows, view) {
        const v = view || this.campaignView;
        const idle = rows.filter((c) => !(Number(c.total_triggers) > 0)).length;
        const total = this.campaignList(rows, v).length;
        return html`
            ${idle > 0 ? html`
                <div class="analytics-campaign-filters">
                    <button type="button" class="chip chip-link" id="analytics-campaigns-idle" data-action="analytics:toggleIdleCampaigns"
                            aria-pressed="${v.idle ? 'true' : 'false'}">${t('analytics.campaigns.idle', { n: UI.formatNumber(idle) })}</button>
                </div>
            ` : ''}
            ${total === 0 ? html`<p class="text-meta" id="analytics-campaigns-empty">${t('analytics.campaigns.noneIdle')}</p>` : html`
                <div class="log-table">${this.campaignsMarkup(rows, v)}</div>
                ${this.campaignCardsMarkup(rows, v)}
            `}
            ${!v.all && total > this.CAMPAIGN_ROWS ? html`
                <p class="analytics-campaign-more">
                    <button type="button" class="btn btn-secondary btn-sm" id="analytics-campaigns-showall"
                            data-action="analytics:showAllCampaigns">${t('analytics.campaigns.showAll', { n: UI.formatNumber(total) })}</button>
                </p>
            ` : ''}
        `;
    },

    fillCampaigns(campaignRes) {
        const host = document.getElementById('analytics-campaigns');
        if (!host) return;
        if (campaignRes.status === 'rejected') {
            // A rejected /campaign-stats used to reach the template as undefined
            // and render the cheerful "no campaign data yet" state, which tells
            // an operator with eight live campaigns that they have none.
            const err = campaignRes.reason || new Error(t('error.unexpected'));
            UI.renderError(host, {
                title: t('analytics.campaignsErrorTitle'),
                message: err.message || t('error.unexpected'),
                hint: err.isNetworkError ? t('error.network') : '',
            }, () => this.retryPanel('campaigns'));
            return;
        }
        this.campaignRows = Array.isArray(campaignRes.value) ? campaignRes.value : [];
        this.drawCampaigns();
    },

    /** Paints the table from the rows already read: a sort, a filter or "Show all" never asks the server again. */
    drawCampaigns() {
        const host = document.getElementById('analytics-campaigns');
        if (!host) return;
        const rows = this.campaignRows;
        const focus = UI.captureFocus(host);
        host.innerHTML = esc(rows.length
            ? this.campaignPanelMarkup(rows)
            : Admin.emptyState('award', t('analytics.noCampaignDataTitle'), t('analytics.noCampaignData')));
        UI.icons(host);
        UI.restoreFocus(focus);
    },

    sortCampaigns(el) {
        const key = el && el.dataset ? String(el.dataset.sort || '') : '';
        if (!this.CAMPAIGN_SORTS.includes(key)) return;
        const v = this.campaignView;
        // The same column flips; a new one starts with the biggest first.
        this.campaignView = v.sort === key ? { ...v, dir: v.dir === 'desc' ? 'asc' : 'desc' } : { ...v, sort: key, dir: 'desc' };
        this.drawCampaigns();
    },

    showAllCampaigns() {
        this.campaignView = { ...this.campaignView, all: true };
        this.drawCampaigns();
    },

    toggleIdleCampaigns() {
        this.campaignView = { ...this.campaignView, idle: !this.campaignView.idle };
        this.drawCampaigns();
    },

    // ─── A5: why DMs fail ────────────────────────────────────────────────────
    /**
     * One reason as a sentence. A Meta code or one of the pipeline's own
     * refusals reads in the interface's language (`UI.failureReasonText`, the
     * same map Activity explains a row with); anything else is Meta's own text,
     * which is still better than a count with no reason.
     */
    failureSentence(reason) {
        const r = reason || {};
        const known = UI.failureReasonText(r.reason_code);
        if (known) return known;
        if (r.reason_code === 'unknown' || !r.sample) return t('analytics.failures.unknown');
        return r.sample;
    },

    /**
     * Folds the reasons into the two groups the owner reads them as. A reason the pipeline chose (`expected`) is by design; one it did
     * not is something to fix; a MIXED one (code 100 is by design when the public reply went out and a fault when it did not) is
     * listed under "needs you" with only the part that needs him, and says how many were answered publicly. An answer without
     * `expected` (an older server) puts everything under "needs you": "we cannot tell" is never quietly fine.
     */
    splitReasons(reasons) {
        const actionable = [];
        const byDesign = [];
        (Array.isArray(reasons) ? reasons : []).forEach((r) => {
            const count = Number(r && r.count) || 0;
            const expectedCount = r && r.expected === true
                ? count
                : Math.min(count, Math.max(0, Number(r && r.expected_count) || 0));
            if (expectedCount >= count && count > 0) byDesign.push({ reason: r, count, mixed: 0 });
            else actionable.push({ reason: r, count: count - expectedCount, mixed: expectedCount });
        });
        const byCount = (a, b) => b.count - a.count;
        return { actionable: actionable.sort(byCount), byDesign: byDesign.sort(byCount) };
    },

    /** One reason as a row: its sentence, its Meta code and last time, and its count. */
    failureItem(entry) {
        const r = entry.reason || {};
        const code = String(r.reason_code || '');
        const isMetaCode = /^-?\d+$/.test(code);
        return html`
            <li class="failure-reason">
                <div class="failure-reason-main">
                    <p class="failure-reason-text" dir="auto" title="${r.sample || ''}">${this.failureSentence(r)}</p>
                    <p class="text-meta">
                        ${isMetaCode ? html`<span class="chip failure-reason-code">${t('analytics.failures.code', { code: `\u2066${code}\u2069` })}</span>` : ''}
                        ${r.last_at ? html`<span>${t('analytics.failures.latest', { when: UI.formatDateTime(r.last_at) })}</span>` : ''}
                        ${entry.mixed > 0 ? html`<span>${t('analytics.failures.mixedNote', { n: UI.formatNumber(entry.mixed) })}</span>` : ''}
                    </p>
                </div>
                <strong class="failure-reason-count">${UI.formatNumber(entry.count)}</strong>
            </li>
        `;
    },

    failuresMarkup(summary) {
        const data = summary && typeof summary === 'object' ? summary : {};
        const reasons = Array.isArray(data.reasons) ? data.reasons : [];
        const windowDays = Number(data.days) || 0;
        const total = Number(data.total) || 0;
        if (total === 0 || reasons.length === 0) {
            return html`<p class="text-meta" id="analytics-failures-none">${windowDays
                ? t('analytics.failures.none', { days: this.daysText(windowDays) })
                : t('analytics.failures.noneAll')}</p>`;
        }
        const groups = this.splitReasons(reasons);
        // The totals are the server's, over every failed DM of the window; the lists are only its top reasons.
        const declaredExpected = Number(data.expected_total);
        const byDesignTotal = data.expected_total !== undefined && data.expected_total !== null && Number.isFinite(declaredExpected)
            ? declaredExpected
            : groups.byDesign.reduce((sum, e) => sum + e.count, 0) + groups.actionable.reduce((sum, e) => sum + e.mixed, 0);
        const declaredActionable = Number(data.actionable_total);
        const actionableTotal = data.actionable_total !== undefined && data.actionable_total !== null && Number.isFinite(declaredActionable)
            ? declaredActionable
            : Math.max(0, total - byDesignTotal);
        return html`
            <section class="failure-group" id="analytics-failures-actionable" aria-labelledby="analytics-failures-actionable-title">
                <h3 class="failure-group-title" id="analytics-failures-actionable-title">
                    ${UI.statusPill('outcome', 'actionable')}
                    <span class="failure-group-count">${UI.formatNumber(actionableTotal)}</span>
                </h3>
                ${groups.actionable.length
                    ? html`<ol class="failure-reasons">${groups.actionable.map((e) => this.failureItem(e))}</ol>`
                    : html`<p class="text-meta" id="analytics-failures-allclear">${t('analytics.failures.allClear')}</p>`}
            </section>
            ${groups.byDesign.length ? html`
                <section class="failure-group" id="analytics-failures-by-design" aria-labelledby="analytics-failures-by-design-title">
                    <h3 class="failure-group-title" id="analytics-failures-by-design-title">
                        ${UI.statusPill('outcome', 'by_design')}
                        <span class="failure-group-count">${UI.formatNumber(byDesignTotal)}</span>
                    </h3>
                    <p class="text-meta failure-group-note">${t('analytics.failures.byDesignNote')}</p>
                    <ol class="failure-reasons">${groups.byDesign.map((e) => this.failureItem(e))}</ol>
                </section>
            ` : ''}
        `;
    },

    fillFailures(failuresRes) {
        const host = document.getElementById('analytics-failures');
        if (!host) return;
        if (!failuresRes || failuresRes.status === 'rejected') {
            const err = (failuresRes && failuresRes.reason) || new Error(t('error.unexpected'));
            UI.renderError(host, {
                title: t('analytics.failures.errorTitle'),
                message: err.message || t('error.unexpected'),
                hint: err.isNetworkError ? t('error.network') : '',
            }, () => this.retryPanel('failures'));
            return;
        }
        host.innerHTML = esc(this.failuresMarkup(failuresRes.value));
        UI.icons(host);
    },

    PANEL_HOSTS: Object.freeze({ strip: 'analytics-strip', campaigns: 'analytics-campaigns', failures: 'analytics-failures' }),

    /** A6: one panel's Retry re-asks for that panel alone; the rest of the screen stays. */
    retryPanel(panel) {
        const live = this.liveness();
        const host = document.getElementById(this.PANEL_HOSTS[panel] || this.PANEL_HOSTS.campaigns);
        if (host) host.innerHTML = esc(html`<div class="chart-skel" aria-hidden="true"><span class="skel skel-block"></span></div>${Motion.busy()}`);
        let request;
        if (panel === 'strip') request = API.getDailyStats(this.stripDays(this.range));
        else if (panel === 'failures') request = API.getFailureReasons(this.rangeDays(this.range));
        else request = API.getCampaignStats(this.rangeDays(this.range));
        return this._settle(request).then((res) => {
            if (!live()) return;
            if (panel === 'strip') this.fillStrip(res);
            else if (panel === 'failures') this.fillFailures(res);
            else this.fillCampaigns(res);
        });
    },
};

UI.registerActions('analytics', {
    setRange: (el) => AnalyticsPage.setRange(el),
    sortCampaigns: (el) => AnalyticsPage.sortCampaigns(el),
    showAllCampaigns: () => AnalyticsPage.showAllCampaigns(),
    toggleIdleCampaigns: () => AnalyticsPage.toggleIdleCampaigns(),
});
