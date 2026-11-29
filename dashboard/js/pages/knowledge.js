/**
 * Knowledge base (#/knowledge), K1: a company's documents, uploaded straight to private storage, read and scanned on the server, searched by words.
 * (docs/specs/008-knowledge-base; FLOWS.md §18.1; Help → Knowledge base.)
 *
 *   GET    /api/knowledge/documents                  { documents, totals, limits: { upload_cap_mb } }
 *   POST   /api/knowledge/uploads/sign               { filename, mime, size } → { document, upload: { url, method, headers } }   (operator)
 *   PUT    <upload.url>                              the file, from the browser to private storage: it never passes through this app (Vercel takes 4.5 MB)
 *   POST   /api/knowledge/documents/:id/uploaded     the file arrived: queue it                                                     (operator)
 *   POST   /api/knowledge/documents/text             { title, text }                                                                (operator)
 *   DELETE /api/knowledge/documents/:id              the passages leave search at once; the file goes within a day                  (operator)
 *   PATCH  /api/knowledge/documents/:id              { visibility: 'staff' | 'public' }                                             (owner)
 *   POST   /api/knowledge/documents/:id/review       { pii: 'confirm', chunks: ids | 'all' }                                        (owner)
 *   GET    /api/knowledge/documents/:id/passages     the flagged passages, for the owner's review
 *   POST   /api/knowledge/documents/:id/link         a link to the original that works 5 minutes
 *   POST   /api/knowledge/search { q }               { hits, words }: words only, no answer is written (POST: the question is never in a URL)
 *   GET    /api/knowledge/passages/:id               one passage, whole
 *
 * WHO. A viewer reads the list and searches; an operator adds and deletes; the owner decides who sees a document (staff only, or public) and reviews what the scans
 * found. The server enforces it (403); this page shows each person only the buttons that will work for them, and says so in one line when there are none.
 *
 * WHAT IS NEVER SHOWN. A personal value (an email, a number): the page gets COUNTS by kind and says "counted and never shown". A storage key, a file name, a keyed hash. Text
 * from a document is data: it goes through `html` (escaped) with `dir="auto"` and is never an instruction to anything.
 *
 * LIVE. A document that is uploading, queued, reading or indexing makes the list re-read every 5 seconds, but only while this tab is visible and this page is open, and
 * never for an `uploading` one older than 20 minutes (its signed PUT lives 15: an abandoned upload must not keep a tab polling), nor a waiting one older than two days.
 */
const KnowledgePage = {
    docs: [],
    totals: null,
    limits: { upload_cap_mb: 25 },
    query: '',
    /** null: nothing searched yet. Otherwise `{ hits, words, query }`. */
    results: null,
    /** Files being sent from this browser: `{ id, name, pct, state: 'uploading' | 'failed', error, docId }`. */
    uploads: [],
    _uploadSeq: 0,
    _seq: 0,
    _destroyed: false,
    _timer: null,
    _visibilityBound: false,

    EXTENSIONS: ['txt', 'md', 'markdown'],
    IN_FLIGHT: ['uploading', 'queued', 'reading', 'indexing'],
    POLL_MS: 5000,
    STALE_MS: 2 * 24 * 60 * 60 * 1000,
    /** The signed PUT lives 15 minutes: an `uploading` row older than this will never be filled, so it is not waited for. */
    UPLOAD_WAIT_MS: 20 * 60 * 1000,
    /** Glyph and tone of each status, as `UI.statusPill` draws them (never colour alone). */
    STATUS: {
        uploading: ['info', '●', true], queued: ['info', '◔', false], reading: ['info', '●', true], indexing: ['info', '●', true],
        ready: ['success', '●', false], needs_review: ['accent', '◆', false], needs_text: ['warning', '▲', false], failed: ['danger', '✕', false],
    },
    PII_ORDER: ['email', 'phone', 'national_id_eg', 'national_id_sa', 'card', 'iban'],

    resetTenantState() {
        this.docs = [];
        this.totals = null;
        this.query = '';
        this.results = null;
        this.uploads = [];
        this.stopPoll();
    },

    destroy() {
        this._destroyed = true;
        this.stopPoll();
    },

    alive(seq) {
        if (seq !== undefined && seq !== this._seq) return false;
        if (this._destroyed || !document.getElementById('page-container')) return false;
        return typeof App === 'undefined' || !App.currentPage || App.currentPage === 'knowledge';
    },

    canOperate() { return typeof App === 'undefined' || typeof App.canOperate !== 'function' || App.canOperate(); },
    canAdminister() { return typeof App === 'undefined' || typeof App.canAdminister !== 'function' || App.canAdminister(); },

    skeleton() {
        return html`${Motion.toolbar()}${Motion.cardGrid(3, 3)}${Motion.busy()}`;
    },

    // ─── Loading ─────────────────────────────────────────────────────────────
    async render() {
        const container = document.getElementById('page-container');
        if (!container) return;
        this._destroyed = false;
        const seq = ++this._seq;
        const focus = UI.captureFocus(container);
        const gate = Motion.beginLoad(container, () => this.skeleton());
        let answer;
        try {
            answer = await API.getKbDocuments();
        } catch (err) {
            if (!this.alive(seq)) return;
            gate.done();
            UI.renderError(container, { title: t('knowledge.loadFailed'), error: err }, () => this.render());
            return;
        }
        if (!this.alive(seq)) return;
        gate.done();
        this.take(answer);
        this.paint(container);
        UI.restoreFocus(focus);
        this.schedulePoll();
        Motion.announce(t('knowledge.count', { count: this.docs.length }));
    },

    take(answer) {
        const a = answer || {};
        this.docs = Array.isArray(a.documents) ? a.documents : [];
        this.totals = a.totals || { documents: this.docs.length, ready: 0, passages: 0, bytes: 0 };
        if (a.limits && Number(a.limits.upload_cap_mb) > 0) this.limits = { upload_cap_mb: Number(a.limits.upload_cap_mb) };
    },

    // ─── Polling: only while there is something to wait for, the tab is visible and the page is open ───
    needsPoll() {
        const now = Date.now();
        return this.docs.some((d) => this.IN_FLIGHT.includes(d.status) && now - new Date(d.status_at).getTime() < (d.status === 'uploading' ? this.UPLOAD_WAIT_MS : this.STALE_MS));
    },

    stopPoll() {
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    },

    schedulePoll() {
        this.stopPoll();
        if (!this.alive() || document.hidden || !this.needsPoll()) return;
        if (!this._visibilityBound) {
            this._visibilityBound = true;
            document.addEventListener('visibilitychange', () => { if (!document.hidden && this.alive()) { this.refresh(); } else this.stopPoll(); });
        }
        this._timer = setTimeout(() => this.refresh(), this.POLL_MS);
    },

    /** Re-read the list and repaint only it (the search box and a dialog keep what they hold). */
    async refresh() {
        const seq = this._seq;
        if (!this.alive(seq) || document.hidden) return;
        try {
            this.take(await API.getKbDocuments());
        } catch {
            this.schedulePoll();
            return;
        }
        if (!this.alive(seq)) return;
        this.paintList();
        this.schedulePoll();
    },

    // ─── Painting ────────────────────────────────────────────────────────────
    paint(container) {
        const operate = this.canOperate();
        container.innerHTML = esc(html`
            <div class="page-toolbar">
                <h2 class="page-toolbar-count" id="kb-count">${this.countLine()}</h2>
                <div class="toolbar-actions">
                    ${operate ? html`
                        <!-- The input comes right BEFORE its label: the focus ring of a hidden file input is drawn on the label (.file-input:focus-visible + .btn). -->
                        <input type="file" class="sr-only file-input" id="kb-file" accept=".txt,.md,.markdown,text/plain,text/markdown" multiple
                               aria-label="${t('knowledge.uploadLabel')}" data-change="knowledge:pickFiles">
                        <label class="btn btn-secondary btn-sm kb-file" for="kb-file">
                            <i data-lucide="upload" aria-hidden="true"></i> ${t('knowledge.upload')}
                        </label>
                        ${UI.button({ variant: 'primary', size: 'sm', icon: 'clipboard-list', label: t('knowledge.paste'), action: 'knowledge:showPaste', id: 'kb-paste' })}
                    ` : html`<span class="text-meta">${t('knowledge.readOnly')}</span>`}
                </div>
            </div>
            <p class="form-hint" id="kb-limits">${t('knowledge.limits', { mb: UI.formatNumber(this.limits.upload_cap_mb) })}</p>
            <div id="kb-uploads" aria-live="polite">${this.uploadsMarkup()}</div>

            <section class="section" aria-labelledby="kb-search-title">
                <h2 class="section-title" id="kb-search-title">${t('knowledge.search.title')}</h2>
                <div class="surface pad-5 kb-search">
                    <form data-submit="knowledge:search" id="kb-search-form" role="search">
                        <label class="form-label" for="kb-search-input">${t('knowledge.search.label')}</label>
                        <div class="row gap-3 row--wrap">
                            <input class="field grow" id="kb-search-input" name="q" type="search" dir="auto" autocomplete="off" maxlength="1000"
                                   placeholder="${t('knowledge.search.placeholder')}" aria-describedby="kb-search-hint" value="${this.query}">
                            ${UI.button({ variant: 'primary', type: 'submit', icon: 'search', label: t('knowledge.search.go'), id: 'kb-search-go' })}
                        </div>
                        <p class="form-hint" id="kb-search-hint">${t('knowledge.search.hint')}</p>
                    </form>
                    <div id="kb-results" aria-live="polite">${this.resultsMarkup()}</div>
                </div>
            </section>

            <section class="section" aria-labelledby="kb-list-title">
                <h2 class="section-title" id="kb-list-title">${t('knowledge.listTitle')}</h2>
                <div id="kb-docs">${this.listMarkup()}</div>
            </section>
        `);
        UI.icons(container);
    },

    countLine() {
        const totals = this.totals || { documents: this.docs.length, ready: 0, passages: 0 };
        return html`${t('knowledge.count', { count: this.docs.length })}${this.docs.length > 0 ? html` <span class="text-meta">${t('knowledge.summary', {
            ready: UI.formatNumber(totals.ready || 0), total: UI.formatNumber(totals.documents || 0), passages: UI.formatNumber(totals.passages || 0),
        })}</span>` : ''}`;
    },

    paintList() {
        const host = document.getElementById('kb-docs');
        if (!host) return;
        const focus = UI.captureFocus(host);
        host.innerHTML = esc(this.listMarkup());
        UI.icons(host);
        UI.restoreFocus(focus);
        const count = document.getElementById('kb-count');
        if (count) count.innerHTML = esc(this.countLine());
    },

    listMarkup() {
        if (this.docs.length === 0) {
            return html`<div class="surface pad-5">${UI.emptyState({ icon: 'book-open', title: t('knowledge.emptyTitle'), body: t('knowledge.emptyBody') })}</div>`;
        }
        return html`<div class="kb-docs">${this.docs.map((d) => this.docMarkup(d))}</div>`;
    },

    // ─── One document ────────────────────────────────────────────────────────
    sizeText(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024) return t('knowledge.size.b', { value: UI.formatNumber(n) });
        if (n < 1024 * 1024) return t('knowledge.size.kb', { value: UI.formatNumber(Math.round(n / 102.4) / 10) });
        return t('knowledge.size.mb', { value: UI.formatNumber(Math.round(n / 104857.6) / 10) });
    },

    statusPill(d) {
        const [tone, glyph, busy] = this.STATUS[d.status] || ['neutral', '○', false];
        const key = `knowledge.status.${d.status}`;
        const said = t(key);
        return html`<span class="status-pill ${html.raw(UI.STATUS_TONE_CLASS[tone])}" data-tone="${tone}" data-status="kb.${d.status}"><span class="status-pill-glyph${busy ? html.raw(' is-busy') : ''}" aria-hidden="true">${glyph}</span>${said === key ? d.status : said}</span>`;
    },

    visibilityPill(d) {
        const pub = d.visibility === 'public';
        return html`<span class="status-pill ${html.raw(pub ? 'badge-info' : 'badge-neutral')}" data-visibility="${d.visibility}"><span class="status-pill-glyph" aria-hidden="true">${pub ? '◍' : '○'}</span>${t(`knowledge.visibility.${pub ? 'public' : 'staff'}`)}</span>`;
    },

    reasonText(d) {
        if (!d.status_reason) return '';
        const key = `knowledge.reason.${d.status_reason}`;
        const said = t(key);
        return said === key ? t('knowledge.reason.other') : said;
    },

    /** "2 email addresses, 1 phone number": counts by kind, never a value. */
    piiKinds(pii) {
        const parts = this.PII_ORDER.filter((k) => Number(pii && pii[k]) > 0).map((k) => `${t(`knowledge.pii.kind.${k}`)}: ${UI.formatNumber(pii[k])}`);
        return parts.join(typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? '، ' : ', ');
    },

    hasPii(d) { return !!d.pii && Object.keys(d.pii).length > 0; },
    needsReview(d) { return d.status === 'ready' && ((this.hasPii(d) && !d.pii_confirmed) || Number(d.flagged_passages) > 0); },

    docMarkup(d) {
        const operate = this.canOperate();
        const owner = this.canAdminister();
        const ready = d.status === 'ready';
        const aria = (action) => t('knowledge.action.aria', { action, title: d.title });
        const when = UI.relativeAge(d.created_at);
        const reason = this.reasonText(d);
        return html`
            <article class="surface pad-5 kb-doc" data-doc-id="${d.id}" data-status="${d.status}">
                <div class="kb-doc-head">
                    <h3 class="kb-doc-title" dir="auto">${d.title}</h3>
                    <div class="kb-doc-pills">${this.statusPill(d)}${this.visibilityPill(d)}</div>
                </div>
                <p class="text-meta kb-doc-meta">
                    ${t(`knowledge.kind.${d.source_kind === 'text' ? 'text' : 'file'}`)} · ${this.sizeText(d.bytes)}${ready ? html` · ${t('knowledge.passages', { count: d.chunk_count })}` : ''}
                    · <span title="${when.title}">${t('knowledge.doc.added', { when: when.text })}</span>
                </p>
                ${reason ? html`<p class="kb-doc-reason" dir="auto">${reason}</p>` : ''}
                ${!reason && d.status !== 'ready' && d.status !== 'failed' && d.status !== 'uploading' ? html`<p class="text-meta">${t('knowledge.doc.reading')}</p>` : ''}
                ${this.hasPii(d) ? html`
                    <p class="kb-doc-pii" dir="auto"><i data-lucide="shield-alert" aria-hidden="true"></i>
                        ${t('knowledge.pii.line', { kinds: this.piiKinds(d.pii) })}
                        ${d.pii_confirmed ? html`<span class="text-meta">${t('knowledge.pii.confirmed')}</span>` : html`<span class="text-meta">${t('knowledge.pii.needsOwner')}</span>`}
                    </p>` : ''}
                ${Number(d.flagged_passages) > 0 ? html`<p class="kb-doc-flagged" dir="auto"><i data-lucide="flag" aria-hidden="true"></i> ${t('knowledge.flagged.line', { count: UI.formatNumber(d.flagged_passages) })}</p>` : ''}
                <div class="kb-doc-actions row gap-3 row--wrap">
                    ${ready || d.status === 'needs_review' ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'file-text', label: t('knowledge.action.original'), ariaLabel: aria(t('knowledge.action.original')),
                        action: 'knowledge:openOriginal', data: { id: d.id },
                    }) : ''}
                    ${owner && this.needsReview(d) ? UI.button({
                        variant: 'secondary', size: 'sm', icon: 'shield-check', label: t('knowledge.action.review'), ariaLabel: aria(t('knowledge.action.review')),
                        action: 'knowledge:showReview', data: { id: d.id },
                    }) : ''}
                    ${owner && ready ? UI.button({
                        variant: 'secondary', size: 'sm', icon: d.visibility === 'public' ? 'lock' : 'eye',
                        label: t(d.visibility === 'public' ? 'knowledge.action.makeStaff' : 'knowledge.action.makePublic'),
                        ariaLabel: aria(t(d.visibility === 'public' ? 'knowledge.action.makeStaff' : 'knowledge.action.makePublic')),
                        action: 'knowledge:toggleVisibility', data: { id: d.id },
                    }) : ''}
                    ${operate ? UI.button({
                        variant: 'ghost', size: 'sm', icon: 'trash-2', label: t('knowledge.action.delete'), ariaLabel: aria(t('knowledge.action.delete')),
                        action: 'knowledge:confirmDelete', data: { id: d.id },
                    }) : ''}
                </div>
            </article>
        `;
    },

    byId(id) { return this.docs.find((d) => d.id === id) || null; },

    // ─── Adding: files and pasted text ───────────────────────────────────────
    uploadsMarkup() {
        if (this.uploads.length === 0) return '';
        return html`<ul class="kb-uploads" role="list">${this.uploads.map((u) => html`
            <li class="kb-upload" data-upload-id="${u.id}">
                ${u.state === 'failed'
                    ? html`<span class="kb-upload-error" dir="auto"><i data-lucide="alert-triangle" aria-hidden="true"></i> ${u.error}</span>
                           ${UI.button({ variant: 'ghost', size: 'sm', label: t('knowledge.upload.dismiss'), action: 'knowledge:dismissUpload', data: { id: u.id } })}`
                    : html`<span dir="auto">${t('knowledge.upload.progress', { name: u.name })}</span><progress max="100" value="${u.pct}" aria-label="${t('knowledge.upload.progress', { name: u.name })}"></progress>`}
            </li>`)}</ul>`;
    },

    paintUploads() {
        const host = document.getElementById('kb-uploads');
        if (!host) return;
        host.innerHTML = esc(this.uploadsMarkup());
        UI.icons(host);
    },

    fileProblem(file) {
        const ext = (/\.([A-Za-z0-9]{1,10})$/.exec(file.name) || [])[1];
        if (!ext || !this.EXTENSIONS.includes(ext.toLowerCase())) return t('knowledge.upload.type');
        if (file.size > this.limits.upload_cap_mb * 1024 * 1024) return t('knowledge.upload.size', { mb: UI.formatNumber(this.limits.upload_cap_mb) });
        return '';
    },

    pickFiles(input) {
        const files = [...(input.files || [])];
        input.value = '';
        return Promise.all(files.map((file) => this.uploadOne(file)));
    },

    /** The PUT, with progress. XHR, because fetch has no upload progress. */
    put(upload, file, onProgress) {
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open(upload.method || 'PUT', upload.url);
            const headers = upload.headers || {};
            Object.keys(headers).forEach((k) => xhr.setRequestHeader(k, headers[k]));
            if (xhr.upload) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
            xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(t('knowledge.upload.putFailed'))));
            xhr.onerror = () => reject(new Error(t('knowledge.upload.putFailed')));
            xhr.send(file);
        });
    },

    async uploadOne(file) {
        const entry = { id: ++this._uploadSeq, name: file.name, pct: 0, state: 'uploading', error: '', docId: null };
        const problem = this.fileProblem(file);
        this.uploads.push(entry);
        if (problem) {
            entry.state = 'failed';
            entry.error = t('knowledge.upload.failed', { name: file.name, reason: problem });
            this.paintUploads();
            return;
        }
        this.paintUploads();
        try {
            const signed = await API.signKbUpload({ filename: file.name, mime: file.type || '', size: file.size });
            entry.docId = signed.document.id;
            await this.put(signed.upload, file, (pct) => {
                entry.pct = pct;
                const bar = document.querySelector(`[data-upload-id="${entry.id}"] progress`);
                if (bar) bar.value = pct;
            });
            await API.confirmKbUpload(signed.document.id);
            this.uploads = this.uploads.filter((u) => u !== entry);
            this.paintUploads();
            UI.toast(t('knowledge.upload.done', { name: file.name }));
            await this.refresh();
        } catch (err) {
            entry.state = 'failed';
            entry.error = t('knowledge.upload.failed', { name: file.name, reason: UI.errorText(err).sentence });
            this.paintUploads();
            // A row the server wrote and the file never filled stays `uploading`; the list shows the truth either way.
            if (this.alive()) await this.refresh();
        }
    },

    dismissUpload(btn) {
        this.uploads = this.uploads.filter((u) => String(u.id) !== String(btn.dataset.id));
        this.paintUploads();
    },

    modalHeader(title) {
        return html`<div class="modal-header">
            <h2 class="modal-title">${title}</h2>
            <button type="button" class="modal-close" data-action="ui:closeModal" aria-label="${t('common.closeDialog')}"><i data-lucide="x" aria-hidden="true"></i></button>
        </div>`;
    },

    showPaste() {
        UI.showModal(html`
            ${this.modalHeader(t('knowledge.paste.title'))}
            <form id="kb-paste-form" data-submit="knowledge:submitPaste">
                <div id="kb-paste-error"></div>
                <div class="form-group">
                    <label class="form-label" for="kb-paste-title">${t('knowledge.paste.titleLabel')}</label>
                    <input class="field" id="kb-paste-title" name="title" dir="auto" maxlength="300" required data-guard-dirty
                           placeholder="${t('knowledge.paste.titlePlaceholder')}">
                </div>
                <div class="form-group">
                    <label class="form-label" for="kb-paste-text">${t('knowledge.paste.textLabel')}</label>
                    <textarea class="field-textarea user-content" id="kb-paste-text" name="text" dir="auto" rows="10" required data-guard-dirty
                              placeholder="${t('knowledge.paste.textPlaceholder')}"></textarea>
                </div>
                <div class="modal-actions">
                    ${UI.button({ variant: 'secondary', label: t('common.cancel'), action: 'ui:closeModal' })}
                    ${UI.button({ variant: 'primary', type: 'submit', icon: 'plus', label: t('knowledge.paste.submit') })}
                </div>
            </form>
        `);
    },

    formFailure(hostId, err) {
        const { sentence, next } = UI.errorText(err);
        const host = document.getElementById(hostId);
        if (!host) { UI.toast(sentence, 'error'); return; }
        host.innerHTML = esc(UI.errorStrip(sentence, next, `${hostId}-strip`));
        UI.icons(host);
    },

    async submitPaste(form, event) {
        event.preventDefault();
        const data = new FormData(form);
        const restore = UI.formBusy(form, t('common.saving'));
        if (!restore) return;
        try {
            await API.pasteKbText({ title: data.get('title'), text: data.get('text') });
            UI.toast(t('knowledge.paste.added'));
            await this.refresh();
            UI.closeModal();
        } catch (err) {
            restore();
            this.formFailure('kb-paste-error', err);
        }
    },

    // ─── Search ──────────────────────────────────────────────────────────────
    resultsMarkup() {
        const r = this.results;
        if (!r) return '';
        if (r.failed) return html`<p class="kb-search-note" role="alert">${r.failed}</p>`;
        if (r.words === 0) return html`<p class="kb-search-note">${t('knowledge.search.noWords')}</p>`;
        if (r.hits.length === 0) {
            return html`<div class="kb-search-none"><p class="kb-search-note"><strong>${t('knowledge.search.none')}</strong></p><p class="form-hint">${t('knowledge.search.noneHint')}</p></div>`;
        }
        return html`
            <p class="text-meta kb-search-count">${t('knowledge.search.found', { count: r.hits.length })}</p>
            <ol class="kb-hits" role="list">${r.hits.map((h) => this.hitMarkup(h))}</ol>
            ${r.hits.length >= 10 ? html`<p class="form-hint">${t('knowledge.search.more')}</p>` : ''}
        `;
    },

    hitMarkup(h) {
        return html`
            <li class="kb-hit" data-passage-id="${h.id}">
                <div class="kb-hit-head">
                    <strong class="kb-hit-title" dir="auto">${h.title}</strong>
                    ${this.visibilityPill({ visibility: h.visibility })}
                </div>
                ${h.heading_path ? html`<p class="text-meta" dir="auto">${t('knowledge.passage.section', { path: h.heading_path })}</p>` : ''}
                <p class="kb-hit-text user-content" dir="auto">${h.snippet}${h.truncated ? '…' : ''}</p>
                ${UI.button({ variant: 'ghost', size: 'sm', icon: 'file-text', label: t('knowledge.passage.open'), action: 'knowledge:openPassage', data: { id: h.id } })}
            </li>`;
    },

    paintResults() {
        const host = document.getElementById('kb-results');
        if (!host) return;
        host.innerHTML = esc(this.resultsMarkup());
        UI.icons(host);
    },

    async search(form, event) {
        event.preventDefault();
        const q = String(new FormData(form).get('q') || '').trim();
        this.query = q;
        const seq = this._seq;
        if (q === '') { this.results = { hits: [], words: 0, query: q }; this.paintResults(); return; }
        const go = document.getElementById('kb-search-go');
        if (go) go.disabled = true;
        try {
            const answer = await API.searchKb(q);
            if (!this.alive(seq)) return;
            this.results = { hits: Array.isArray(answer.hits) ? answer.hits : [], words: Number(answer.words) || 0, query: q };
        } catch (err) {
            if (!this.alive(seq)) return;
            this.results = { hits: [], words: 1, query: q, failed: `${t('knowledge.search.failed')} ${UI.errorText(err).sentence}` };
        } finally {
            const again = document.getElementById('kb-search-go');
            if (again) again.disabled = false;
        }
        this.paintResults();
        Motion.announce(this.results.failed || (this.results.hits.length ? t('knowledge.search.found', { count: this.results.hits.length }) : t('knowledge.search.none')));
    },

    async openPassage(btn) {
        try {
            const { passage } = await API.getKbPassage(btn.dataset.id);
            UI.showModal(html`
                ${this.modalHeader(t('knowledge.passage.title', { title: passage.title }))}
                ${passage.heading_path ? html`<p class="text-meta" dir="auto">${t('knowledge.passage.section', { path: passage.heading_path })}</p>` : ''}
                ${passage.page_from ? html`<p class="text-meta">${t('knowledge.passage.page', { page: UI.formatNumber(passage.page_from) })}</p>` : ''}
                <div class="kb-passage-text user-content" dir="auto" tabindex="0">${passage.text}</div>
                <div class="modal-actions">${UI.button({ variant: 'secondary', label: t('knowledge.close'), action: 'ui:closeModal' })}</div>
            `);
        } catch (err) {
            UI.toast(`${t('knowledge.passage.failed')} ${UI.errorText(err).sentence}`, 'error');
        }
    },

    // ─── What the owner decides: who sees it, and the review ─────────────────
    async toggleVisibility(btn) {
        const d = this.byId(btn.dataset.id);
        if (!d) return;
        const to = d.visibility === 'public' ? 'staff' : 'public';
        // Public needs the personal data confirmed first: say so with the review, not with a refusal.
        if (to === 'public' && this.hasPii(d) && !d.pii_confirmed) { await this.showReview(btn); return; }
        btn.disabled = true;
        try {
            await API.setKbVisibility(d.id, to);
            UI.toast(t(to === 'public' ? 'knowledge.visibility.nowPublic' : 'knowledge.visibility.nowStaff', { title: d.title }));
        } catch (err) {
            btn.disabled = false;
            UI.toast(`${UI.errorText(err).sentence} ${UI.errorText(err).next || ''}`.trim(), 'error');
            return;
        }
        await this.refresh();
    },

    async showReview(btn) {
        const d = this.byId(btn.dataset.id);
        if (!d) return;
        let passages = [];
        try {
            passages = (await API.getKbPassages(d.id)).passages || [];
        } catch (err) {
            UI.toast(`${t('knowledge.review.loadFailed')} ${UI.errorText(err).sentence}`, 'error');
            return;
        }
        this.paintReview(d, passages);
    },

    paintReview(d, passages) {
        const needsPii = this.hasPii(d) && !d.pii_confirmed;
        UI.showModal(html`
            ${this.modalHeader(t('knowledge.review.title', { title: d.title }))}
            <div id="kb-review-error"></div>
            ${this.hasPii(d) ? html`
                <section class="kb-review-section">
                    <h3 class="section-title">${t('knowledge.review.piiTitle')}</h3>
                    <p dir="auto">${t('knowledge.review.piiBody', { kinds: this.piiKinds(d.pii) })}</p>
                    ${needsPii
                        ? UI.button({ variant: 'primary', size: 'sm', icon: 'shield-check', label: t('knowledge.review.piiConfirm'), action: 'knowledge:confirmPii', data: { id: d.id } })
                        : html`<p class="text-meta">${t('knowledge.review.piiDone')}</p>`}
                </section>` : ''}
            ${passages.length > 0 ? html`
                <section class="kb-review-section">
                    <h3 class="section-title">${t('knowledge.review.flaggedTitle')}</h3>
                    <p class="form-hint">${t('knowledge.review.flaggedBody')}</p>
                    <ul class="kb-flagged" role="list">${passages.map((p) => html`
                        <li class="kb-flagged-item">
                            ${p.heading_path ? html`<p class="text-meta" dir="auto">${t('knowledge.passage.section', { path: p.heading_path })}</p>` : ''}
                            <p class="kb-flagged-text user-content" dir="auto">${[...p.text].slice(0, 500).join('')}${[...p.text].length > 500 ? '…' : ''}</p>
                            ${UI.button({ variant: 'secondary', size: 'sm', icon: 'check', label: t('knowledge.review.checked'), action: 'knowledge:clearPassage', data: { id: d.id, passage: p.id } })}
                        </li>`)}</ul>
                    ${passages.length > 1 ? UI.button({ variant: 'secondary', size: 'sm', icon: 'check', label: t('knowledge.review.checkedAll'), action: 'knowledge:clearAll', data: { id: d.id } }) : ''}
                </section>` : ''}
            ${!this.hasPii(d) && passages.length === 0 ? html`<p>${t('knowledge.review.nothing')}</p>` : ''}
            <div class="modal-actions">${UI.button({ variant: 'secondary', label: t('knowledge.close'), action: 'ui:closeModal' })}</div>
        `);
    },

    async saveReview(id, body) {
        try {
            await API.reviewKbDocument(id, body);
        } catch (err) {
            this.formFailure('kb-review-error', err);
            return;
        }
        UI.toast(t('knowledge.review.saved'));
        await this.refresh();
        const d = this.byId(id);
        if (!d) { UI.closeModal(); return; }
        let passages = [];
        try { passages = (await API.getKbPassages(id)).passages || []; } catch { /* the list below shows what it can */ }
        this.paintReview(d, passages);
    },

    confirmPii(btn) { return this.saveReview(btn.dataset.id, { pii: 'confirm' }); },
    clearPassage(btn) { return this.saveReview(btn.dataset.id, { chunks: [btn.dataset.passage] }); },
    clearAll(btn) { return this.saveReview(btn.dataset.id, { chunks: 'all' }); },

    // ─── The original, and deleting ──────────────────────────────────────────
    async openOriginal(btn) {
        btn.disabled = true;
        try {
            const link = await API.getKbLink(btn.dataset.id);
            const a = document.createElement('a');
            a.href = link.url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            a.remove();
            UI.toast(t('knowledge.link.opened'));
        } catch (err) {
            UI.toast(`${UI.errorText(err).sentence} ${UI.errorText(err).next || ''}`.trim(), 'error');
        }
        btn.disabled = false;
    },

    confirmDelete(btn) {
        const d = this.byId(btn.dataset.id);
        if (!d) return;
        UI.confirm({
            title: t('knowledge.delete.title'),
            body: t('knowledge.delete.body', { title: d.title }),
            confirmLabel: t('knowledge.delete.cta'),
            confirmIcon: 'trash-2',
            onConfirm: () => this.remove(d.id),
        });
    },

    async remove(id) {
        try {
            await API.deleteKbDocument(id);
            UI.toast(t('knowledge.delete.done'));
        } catch (err) {
            UI.toast(`${UI.errorText(err).sentence} ${UI.errorText(err).next || ''}`.trim(), 'error');
        }
        await this.refresh();
    },
};

UI.registerActions('knowledge', {
    showPaste: () => KnowledgePage.showPaste(),
    submitPaste: (form, event) => KnowledgePage.submitPaste(form, event),
    pickFiles: (input) => KnowledgePage.pickFiles(input),
    dismissUpload: (btn) => KnowledgePage.dismissUpload(btn),
    search: (form, event) => KnowledgePage.search(form, event),
    openPassage: (btn) => KnowledgePage.openPassage(btn),
    toggleVisibility: (btn) => KnowledgePage.toggleVisibility(btn),
    showReview: (btn) => KnowledgePage.showReview(btn),
    confirmPii: (btn) => KnowledgePage.confirmPii(btn),
    clearPassage: (btn) => KnowledgePage.clearPassage(btn),
    clearAll: (btn) => KnowledgePage.clearAll(btn),
    openOriginal: (btn) => KnowledgePage.openOriginal(btn),
    confirmDelete: (btn) => KnowledgePage.confirmDelete(btn),
});
