/**
 * Activity Log — paginated interaction history with search and filters.
 *
 * The six-column table is the right shape on a desktop and the wrong one on a
 * phone: at 375px it was a horizontally scrolling strip where the status —
 * the only column anyone scans for — sat off-screen. Below 768px the same
 * rows render as cards instead (CSS decides which of the two is displayed, so
 * there is one data path and no resize listener).
 */
const ActivityPage = {
    currentPage: 1,
    currentOutcome: '',
    currentSearch: '',
    currentPlatform: '',
    currentCampaignId: '',
    /** The date chip: '' (All), 'today', '7', '28' or '90': the Numbers page's ranges, so a link from there lands on a chip (LOG-1). */
    currentRange: '',

    /**
     * Guards a write against landing after the operator has navigated away, or
     * after a later filter change has superseded this one.
     *
     * `App.navigate` guards its own steps with `_navSeq`, but it calls
     * `render()` fire-and-forget and `#page-container` is only ever refilled,
     * never replaced — so a request that was in flight when the operator left
     * writes this page's markup into whatever page now owns the container.
     * Same shape as OverviewPage.
     */
    _seq: 0,

    destroy() {
        this._seq++;
    },

    /**
     * Is anything narrowing the log right now?
     *
     * Four filters sit above this table and all four persist across a page
     * step, a navigation away and back, and a browser refresh of the same hash.
     * When they combined to zero rows the table said "No interactions found." —
     * the same sentence a genuinely quiet account gets — so the operator's own
     * campaign filter from ten minutes ago read as "the automation has stopped
     * working". The inbox already tells its two empties apart (`noMatch` vs
     * `noThreads`); this is the same distinction, plus the way out.
     *
     * Kept as a predicate rather than inlined four times because the empty
     * message, the Clear button and the test all have to agree on what
     * "filtered" means.
     */
    hasFilters() {
        return !!(this.currentOutcome || this.currentSearch || this.currentPlatform || this.currentCampaignId || this.currentRange);
    },

    /** Drop every filter and go back to page one. */
    clearFilters() {
        if (!this.hasFilters()) return;
        this.currentOutcome = '';
        this.currentSearch = '';
        this.currentPlatform = '';
        this.currentCampaignId = '';
        this.currentRange = '';
        this.currentPage = 1;
        this.loadData();
    },

    /**
     * Tenant switch: page number and search are stale, and currentCampaignId is
     * a row id that does not exist in the new tenant — leaving it filters the
     * log down to nothing with no visible reason.
     */
    resetTenantState() {
        this.currentPage = 1;
        this.currentOutcome = '';
        this.currentSearch = '';
        this.currentPlatform = '';
        this.currentCampaignId = '';
        this.currentRange = '';
    },

    /**
     * What became of the DM (src/services/outcomes.ts), in the order the filter lists them: the five words the pill on every row, Today and
     * Results use, so this screen never says "Failed" for a row the others call "By design" (UX U1, DW-R1).
     */
    OUTCOMES: ['delivered', 'actionable', 'by_design', 'pending', 'blocked'],
    /** An old link's `status=` read as the outcome that means the same: a failed row is only a problem when it needs the owner. */
    LEGACY_STATUS_OUTCOME: { SENT: 'delivered', FAILED: 'actionable', PENDING: 'pending' },

    /** The platforms a deep link may ask for — anything else is ignored. */
    LINK_PLATFORMS: ['instagram', 'facebook'],

    /** The date chips, in order, and the days each reaches back (`today` starts at the workspace's midnight). */
    RANGES: ['today', '7', '28', '90'],

    /**
     * The `since` a chip sends: an ISO instant, or '' for All. Today is midnight in the WORKSPACE's zone (`UI.zone()`), not the device's;
     * the others are now minus N days. Worked out at each request so a long visit does not drift the window's start.
     */
    sinceFor(range, now = Date.now()) {
        if (range === 'today') {
            const wall = UI.zoneInputValue(new Date(now).toISOString());
            return wall ? (UI.zoneInput(`${wall.slice(0, 10)}T00:00`) || '') : '';
        }
        const days = Number(range);
        return this.RANGES.includes(range) && days > 0 ? new Date(now - days * 24 * 60 * 60 * 1000).toISOString() : '';
    },

    /** The hash that says what is on screen: every filter the log has, the chip and the page. Nothing narrowing it is a bare `#/activity`. */
    addressOf() {
        const q = new URLSearchParams();
        if (this.currentOutcome) q.set('outcome', this.currentOutcome);
        if (this.currentCampaignId) q.set('campaign', this.currentCampaignId);
        if (this.currentPlatform) q.set('platform', this.currentPlatform);
        if (this.currentSearch) q.set('search', this.currentSearch);
        if (this.currentRange) q.set('range', this.currentRange);
        if (this.currentPage > 1) q.set('page', String(this.currentPage));
        const text = q.toString();
        return text ? `#/activity?${text}` : '#/activity';
    },

    /**
     * LOG-L1: write the view into the address after each change, so a reload or a copied link shows what is on screen. `replaceState`
     * fires no `hashchange`, so the router is not asked to render what is already rendering (the Inbox writes its address the same way).
     */
    writeAddress() {
        try {
            history.replaceState(null, '', `${location.pathname}${this.addressOf()}`);
        } catch {
            // Only the address is lost: the filters still apply.
        }
    },

    /**
     * V3: a deep link into the log. Analytics links `#/activity?campaign=<id>`, a campaign card's failed count links
     * `?campaign=<id>&outcome=actionable`, Numbers adds `range`. The link describes a whole view, so the filters it does not name are
     * cleared rather than inherited from ten minutes ago. The address is NOT stripped (LOG-L1): `writeAddress` rewrites it on every
     * change, so a later choice always replaces the link's, and a reload or a copy of the address shows the same view.
     *
     * Returns true when the link changed the filters.
     */
    seedFromHash() {
        const campaign = App.hashParam('campaign') || App.hashParam('campaign_id');
        const status = String(App.hashParam('status') || '').toUpperCase();
        const outcome = String(App.hashParam('outcome') || '').toLowerCase();
        const platform = String(App.hashParam('platform') || '').toLowerCase();
        const search = App.hashParam('search');
        const range = String(App.hashParam('range') || '').toLowerCase();
        const page = parseInt(App.hashParam('page'), 10);
        if (!campaign && !status && !outcome && !platform && !search && !range && !(page > 1)) return false;
        this.currentCampaignId = campaign || '';
        this.currentOutcome = this.OUTCOMES.includes(outcome) ? outcome : (this.LEGACY_STATUS_OUTCOME[status] || '');
        this.currentPlatform = this.LINK_PLATFORMS.includes(platform) ? platform : '';
        this.currentSearch = search || '';
        // An unknown value is All.
        this.currentRange = this.RANGES.includes(range) ? range : '';
        this.currentPage = page > 1 ? page : 1;
        return true;
    },

    /**
     * V2: a campaign in the filter was named by its FIRST keyword only, so two
     * campaigns that both start with the same word were indistinguishable. The first
     * two, and «…» when there are more.
     */
    campaignOptionLabel(c) {
        const keywords = String((c && c.trigger_keyword) || '').split(/[,،]/).map((k) => k.trim()).filter(Boolean);
        if (keywords.length <= 1) return t('activity.campaignOption', { keyword: keywords[0] || '—' });
        const sep = I18N.lang === 'ar' ? '، ' : ', ';
        const shown = keywords.slice(0, 2).join(sep) + (keywords.length > 2 ? '…' : '');
        return t('activity.campaignOptionMany', { keywords: shown });
    },

    /**
     * V5: the error column was Meta's raw English, clipped. The common codes
     * get a one-line explanation in the interface's language; the raw text stays
     * in the tooltip, where the detail is still one hover away. The code map is
     * `UI.META_ERROR_KEYS` (components.js), shared with Analytics' "Why DMs
     * fail" panel so the two screens cannot explain one code two ways.
     */
    explainError(raw) {
        return UI.explainMetaError(raw);
    },

    /** "23 results in the last 7 days", or the older wording when no chip is on. */
    countText(total, filtered) {
        const n = UI.formatNumber(total);
        if (this.currentRange) return t('activity.resultsIn', { count: total, n, window: t(`activity.window.${this.currentRange}`) });
        return filtered ? t('activity.resultsFiltered', { count: total, n }) : t('activity.results', { count: total, n });
    },

    /** The date chips: Today · 7 days · 28 days · 90 days · All, the same `aria-pressed` pattern as Numbers' range (LOG-1). */
    rangeMarkup() {
        const chips = [...this.RANGES, ''];
        return html`
            <div class="segmented studio-seg activity-range" role="group" aria-label="${t('activity.range.label')}">
                ${chips.map((r) => html`
                    <button type="button" class="btn btn-sm btn-ghost" id="activity-range-${r || 'all'}"
                            data-action="activity:setRange" data-range="${r}"
                            aria-pressed="${r === this.currentRange ? 'true' : 'false'}">${t(`activity.range.${r || 'all'}`)}</button>
                `)}
            </div>
        `;
    },

    setRange(range) {
        const next = this.RANGES.includes(range) ? range : '';
        if (next === this.currentRange) return;
        this.currentRange = next;
        this.currentPage = 1;
        this.loadData();
    },

    /** 15 rows, which is exactly this page's limit, so the table's height is
     *  final before a single row of data has arrived. */
    skeleton() {
        return html`
            ${UI.resultsTabs('log')}
            ${Motion.tableCard(15, [
                t('table.user'), t('table.keyword'), t('table.postId'),
                t('table.status'), t('table.error'), t('table.time'),
            ])}
            ${Motion.busy()}
        `;
    },

    async render() {
        this.seedFromHash();
        await this.loadData(document.getElementById('page-container'));
    },

    async loadData(container) {
        if (!container) container = document.getElementById('page-container');

        // Every filter change, every Enter in the search box and every page
        // step re-enters here and rebuilds the card — which is why the focus
        // token is taken BEFORE the request and spent after the write. Without
        // it the control the operator just used ceases to exist and they
        // restart from the skip link; two filters in a row was ~15 tabs.
        const focus = UI.captureFocus(container);
        const seq = ++this._seq;
        const live = () => seq === this._seq && !!document.getElementById('page-container');

        // A filter change or a page step re-enters here. The skeleton is only
        // painted if the request outlasts a blink, so paging through a warm
        // endpoint does not strobe.
        const gate = Motion.beginLoad(container, () => this.skeleton());

        this.writeAddress();

        const params = { page: this.currentPage, limit: 15 };
        if (this.currentOutcome) params.outcome = this.currentOutcome;
        if (this.currentSearch) params.search = this.currentSearch;
        if (this.currentPlatform) params.platform = this.currentPlatform;
        if (this.currentCampaignId) params.campaign_id = this.currentCampaignId;
        const since = this.sinceFor(this.currentRange);
        if (since) params.since = since;

        let result;
        let campaigns;
        try {
            [result, campaigns] = await Promise.all([
                API.getInteractions(params),
                // Without Keyword replies there are no campaigns to name: asking would be refused, and one refusal would fail the whole Log.
                typeof App === 'undefined' || typeof App.hasModule !== 'function' || App.hasModule('keyword_replies') ? API.getCampaigns() : Promise.resolve([]),
            ]);
        } catch (err) {
            if (!live()) return;
            gate.done();
            UI.renderError(container, { title: t('activity.errorTitle'), message: err.message, before: UI.resultsTabs('log') }, () => this.loadData());
            return;
        }
        if (!live()) return;
        gate.done();

        const rows = Array.isArray(result && result.data) ? result.data : [];

        // `result.pagination.total` was read straight into the template, so a
        // response without a pagination object threw INSIDE the template
        // literal — past the try/catch, so the operator got a blank page
        // instead of the error panel that exists for exactly this.
        const pagination = result && typeof result.pagination === 'object' && result.pagination
            ? result.pagination
            : null;
        if (!pagination) {
            UI.renderError(container, {
                title: t('activity.errorTitle'),
                message: t('error.unexpected'),
                before: UI.resultsTabs('log'),
            }, () => this.loadData());
            return;
        }
        const total = Number(pagination.total) || 0;
        const page = Number(pagination.page) || this.currentPage;
        const totalPages = Number(pagination.totalPages) || 0;
        const filtered = this.hasFilters();
        // Zero rows because of the filter bar is a different fact from zero rows
        // because nothing has happened, and only one of them is the operator's
        // to fix. See hasFilters().
        const emptyMessage = filtered ? t('activity.noneFiltered') : t('activity.none');

        container.innerHTML = esc(html`
            ${UI.resultsTabs('log')}
            <div class="table-card surface">
                <!-- This screen had no heading at all below the page <h1>, so
                     there was nothing to navigate it by. The filter bar is not
                     a title, so the heading is a real one and hidden. -->
                <h2 class="sr-only">${t('nav.activity')}</h2>
                <div class="table-header">
                    <div class="filter-bar grow">
                        <!-- V1: a real form, so Enter and the button are the same
                             submit, and the on-screen keyboard shows «بحث». Search
                             used to be Enter-only, with nothing on screen saying so. -->
                        ${this.rangeMarkup()}

                        <form class="activity-search" role="search" data-submit="activity:submitSearch">
                            <label class="sr-only" for="activity-search">${t('activity.searchLabel')}</label>
                            <input class="field" id="activity-search" name="search" type="search" enterkeyhint="search"
                                   placeholder="${t('activity.searchPlaceholder')}" value="${this.currentSearch}" dir="auto">
                            ${UI.button({
                                variant: 'secondary', size: 'sm', type: 'submit', icon: 'search',
                                label: t('activity.search'), id: 'activity-search-submit',
                            })}
                        </form>

                        <label class="sr-only" for="activity-platform-filter">${t('activity.platformFilter')}</label>
                        <select class="select" id="activity-platform-filter" data-change="activity:handlePlatformFilter">
                            <option value="" ${!this.currentPlatform ? html.raw('selected') : ''}>${t('activity.allPlatforms')}</option>
                            <option value="instagram" ${this.currentPlatform === 'instagram' ? html.raw('selected') : ''}>${t('common.instagram')}</option>
                            <option value="facebook" ${this.currentPlatform === 'facebook' ? html.raw('selected') : ''}>${t('common.facebook')}</option>
                        </select>

                        <label class="sr-only" for="activity-campaign-filter">${t('activity.campaignFilter')}</label>
                        <select class="select" id="activity-campaign-filter" data-change="activity:handleCampaignFilter">
                            <option value="" ${!this.currentCampaignId ? html.raw('selected') : ''}>${t('activity.allCampaigns')}</option>
                            ${(campaigns || []).map((c) => html`
                                <option value="${c.id}" dir="auto" ${String(this.currentCampaignId) === String(c.id) ? html.raw('selected') : ''}>${
                                    this.campaignOptionLabel(c)
                                }</option>
                            `)}
                        </select>

                        <label class="sr-only" for="activity-filter">${t('activity.statusFilter')}</label>
                        <select class="select" id="activity-filter" data-change="activity:handleFilter">
                            <option value="" ${!this.currentOutcome ? html.raw('selected') : ''}>${t('activity.allStatuses')}</option>
                            ${this.OUTCOMES.map((o) => html`<option value="${o}" ${this.currentOutcome === o ? html.raw('selected') : ''}>${t(`status.outcome.${o}`)}</option>`)}
                        </select>
                        ${UI.helpLink('troubleshooting#dms', t('help.link.troubleshootDms'), { newTab: true })}
                    </div>

                    <!-- Two children, not three. Below 768px the stylesheet gives
                         a direct .row child of .table-header space-between, so a
                         bare count + Clear + Export wraps with the count pinned
                         left, Export pinned right and Clear dropped onto a line of
                         its own between them. Grouping the buttons makes the row
                         [count][actions], which wraps as a unit at 375px. -->
                    <div class="row gap-3 row--wrap">
                        <span class="text-meta">${this.countText(total, filtered)}</span>
                        <span class="row gap-2 row--wrap">
                            <!-- Only rendered while something is actually narrowing
                                 the log. A permanently-present "Clear filters" on an
                                 unfiltered table is a control that does nothing, and
                                 its absence is itself the signal that the list in
                                 front of you is complete. -->
                            ${filtered ? UI.button({
                                variant: 'ghost', size: 'sm', icon: 'filter-x',
                                label: t('activity.clearFilters'),
                                action: 'activity:clearFilters', id: 'activity-clear-filters',
                            }) : ''}
                            <!-- V6: filtered, the button says how much it exports —
                                 "Export CSV" on a filtered table read as the whole log. -->
                            ${UI.button({
                                variant: 'secondary', size: 'sm', icon: 'download',
                                label: filtered
                                    ? t('activity.exportCount', { count: total, n: UI.formatNumber(total) })
                                    : t('activity.export'),
                                action: 'activity:handleExport', id: 'activity-export',
                            })}
                        </span>
                    </div>
                </div>

                <div class="table-wrapper log-table">
                    <table class="data-table">
                        <thead><tr>
                            <th scope="col">${t('table.user')}</th>
                            <th scope="col">${t('table.keyword')}</th>
                            <th scope="col">${t('table.postId')}</th>
                            <th scope="col">${t('table.status')}</th>
                            <th scope="col">${t('table.error')}</th>
                            <th scope="col">${t('table.time')}</th>
                        </tr></thead>
                        <tbody>
                            ${rows.map((i) => html`
                                <tr>
                                    <td>${UI.userCell(i)}</td>
                                    <td dir="auto">${i.trigger_keyword || '—'}</td>
                                    <td class="cell-id truncate">${i.post_id ? UI.ltr(i.post_id) : '—'}</td>
                                    <td>${UI.outcomePill(i)}</td>
                                    <!-- The error is the translator's sentence (UI.failure: the common
                                         Meta codes and the pipeline's own refusals), WRAPPED, not cut: it
                                         used to be clipped at 220 px and the reason went with the clip
                                         (QA-17). Meta's own English is behind "Details". -->
                                    <td class="cell-error cell-error--wrap">${i.error_log ? UI.failure(i.error_log, { next: false }) : '—'}</td>
                                    <td class="nowrap">${UI.formatDate(i.timestamp)}</td>
                                </tr>
                            `)}
                            ${rows.length === 0
                                ? html`<tr><td colspan="6" class="table-empty-cell">${emptyMessage}</td></tr>`
                                : ''}
                        </tbody>
                    </table>
                </div>

                <!-- Same rows, phone shape. CSS shows exactly one of the two. -->
                <div class="log-cards">
                    ${rows.map((i, idx) => html`
                        <!-- An <article> with no accessible name is announced as
                             "article" and nothing else. Named by its own head
                             line, so the name carries the handle's isolation
                             and needs no duplicated copy. -->
                        <article class="log-card" aria-labelledby="log-card-head-${idx}">
                            <div class="log-card-head" id="log-card-head-${idx}">
                                <span>${UI.userCell(i)}</span>
                                ${UI.outcomePill(i)}
                            </div>
                            <p class="text-meta" dir="auto">${t('table.keyword')}: ${i.trigger_keyword || '—'}</p>
                            ${i.error_log ? html`<div class="text-meta${UI.outcomeOf(i) === 'actionable' ? html.raw(' text-danger') : ''}">${UI.failure(i.error_log, { next: false })}</div>` : ''}
                            <p class="text-meta">${UI.formatDate(i.timestamp)}</p>
                        </article>
                    `)}
                    ${rows.length === 0 ? html`<p class="table-empty-cell">${emptyMessage}</p>` : ''}
                </div>

                ${totalPages > 1 ? html`
                    <nav class="pagination" aria-label="${t('activity.pagesLabel')}">
                        <!-- Stable ids: these two buttons are the ones a keyboard
                             user is holding when the page is rebuilt underneath
                             them, so they are what captureFocus/restoreFocus
                             re-find. -->
                        <button type="button" class="page-btn" id="activity-prev" ${this.currentPage <= 1 ? html.raw('disabled') : ''}
                                data-action="activity:goToPage" data-page="${this.currentPage - 1}">
                            <i data-lucide="chevron-left" aria-hidden="true"></i> ${t('activity.prev')}
                        </button>
                        <span class="page-position">${t('activity.pages', {
                            page: UI.formatNumber(page),
                            total: UI.formatNumber(totalPages),
                        })}</span>
                        <button type="button" class="page-btn" id="activity-next" ${this.currentPage >= totalPages ? html.raw('disabled') : ''}
                                data-action="activity:goToPage" data-page="${this.currentPage + 1}">
                            ${t('activity.next')} <i data-lucide="chevron-right" aria-hidden="true"></i>
                        </button>
                    </nav>
                ` : ''}
            </div>
        `);

        UI.icons(container);
        UI.revealClipped(container);

        // Enter and the Search button submit the form (activity:submitSearch).
        const search = document.getElementById('activity-search');
        if (search) {
            // `type="search"` draws a native clear (×) in every engine that
            // supports it, and pressing it fires `search`, not Enter — so the
            // control that looks exactly like "cancel this filter" silently
            // did nothing and the operator was left with a box that had
            // visibly been emptied and a table that was still filtered.
            search.addEventListener('search', (e) => {
                if (e.target.value === this.currentSearch) return;
                this.currentSearch = e.target.value;
                this.currentPage = 1;
                this.loadData();
            });
        }

        // Back onto whatever was in use before the rebuild. Stepping to the
        // last page disables Next, so the fallback is the other page button
        // rather than <body> — and clearing the filters removes the Clear
        // button itself, so that one falls back to the search box, which is
        // both always present and where the operator is going next anyway.
        const key = focus && focus.key;
        const fallback = key === 'activity-next' ? 'activity-prev'
            : key === 'activity-prev' ? 'activity-next'
            : key === 'activity-clear-filters' ? 'activity-search' : null;
        UI.restoreFocus(focus, fallback);

        // Motion.busy() said "loading"; nothing said the rows had landed.
        Motion.announce(this.countText(total, false));
    },

    submitSearch(form, event) {
        if (event) event.preventDefault();
        const input = form && form.querySelector ? form.querySelector('#activity-search') : null;
        // The same term again is a refresh, as Enter always was.
        this.currentSearch = input ? input.value : '';
        this.currentPage = 1;
        this.loadData();
    },

    handleFilter(value) {
        this.currentOutcome = this.OUTCOMES.includes(value) ? value : '';
        this.currentPage = 1;
        this.loadData();
    },

    handlePlatformFilter(value) {
        this.currentPlatform = value;
        this.currentPage = 1;
        this.loadData();
    },

    handleCampaignFilter(value) {
        this.currentCampaignId = value;
        this.currentPage = 1;
        this.loadData();
    },

    async handleExport(btn) {
        // Was hand-rolled, and the hand-rolled version set no `aria-busy`, so
        // the spinner was visible and nothing else. `UI.actionBusy` returns null
        // on a second click, which is the double-export guard: this endpoint
        // streams the whole filtered log and a cold start makes the button look
        // completely idle for seconds.
        const restore = UI.actionBusy(btn, t('activity.exporting'));
        if (!restore) return;
        try {
            const params = {};
            if (this.currentOutcome) params.outcome = this.currentOutcome;
            if (this.currentSearch) params.search = this.currentSearch;
            if (this.currentPlatform) params.platform = this.currentPlatform;
            if (this.currentCampaignId) params.campaign_id = this.currentCampaignId;
            const since = this.sinceFor(this.currentRange);
            if (since) params.since = since;
            await API.exportInteractions(params);
        } catch (err) {
            UI.toast(err.message || t('activity.exportFailed'), 'error');
        } finally {
            restore();
        }
    },

    goToPage(page) {
        this.currentPage = page;
        this.loadData();
    },
};

UI.registerActions('activity', {
    handleFilter: (el) => ActivityPage.handleFilter(el.value),
    handlePlatformFilter: (el) => ActivityPage.handlePlatformFilter(el.value),
    handleCampaignFilter: (el) => ActivityPage.handleCampaignFilter(el.value),
    clearFilters: () => ActivityPage.clearFilters(),
    setRange: (el) => ActivityPage.setRange(el.dataset.range),
    submitSearch: (el, e) => ActivityPage.submitSearch(el, e),
    handleExport: (el) => ActivityPage.handleExport(el),
    goToPage: (el) => ActivityPage.goToPage(parseInt(el.dataset.page, 10)),
});
