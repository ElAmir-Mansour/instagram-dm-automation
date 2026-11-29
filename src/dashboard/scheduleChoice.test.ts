/**
 * One scheduling block that names the time (R2-X-1, R2-SC-7, R2-EX-2).
 *
 * The REAL shipped files in a `node:vm` context. The process runs in Dubai (`TZ`) and the workspace is in Kuwait, so a time read in
 * the device's zone is a different instant from the one the workspace means. Every test that spells out an instant pins the clock.
 */
process.env.TZ = 'Asia/Dubai';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const KUWAIT = 'Asia/Kuwait';
/** Wed 2 Dec 2026, 10:00 in Kuwait (UTC+3). */
const NOW = Date.parse('2026-12-02T07:00:00.000Z');
/** The next free time: Thu 4 Dec 2026, 19:00 in Kuwait. */
const SLOT = '2026-12-04T16:00:00.000Z';

class FakeFormData {
    private readonly fields: Record<string, unknown>;
    constructor(form: { fields: Record<string, unknown> }) { this.fields = form.fields; }
    get(name: string): unknown { return name in this.fields ? this.fields[name] : null; }
    getAll(name: string): unknown[] { return name in this.fields ? [this.fields[name]] : []; }
    has(name: string): boolean { return name in this.fields; }
}

/** The page runs in a `vm` with its own `Date`, which `mock.timers` cannot reach: it is given one whose "now" is pinned. */
class PinnedDate extends Date {
    constructor(...args: unknown[]) {
        if (args.length === 0) super(NOW);
        else super(...(args as [number]));
    }
    static now(): number { return NOW; }
}
const clock = (): void => {};

const submitEvent = { preventDefault: (): void => {} };
const fakeForm = (fields: Record<string, unknown>): Json => ({ fields, dataset: {}, querySelector: () => ({ disabled: false, innerHTML: '' }) });

// ─── What the Scheduler composer sends (pinned on the code before the change) ──────────────────────────────────────────────────────

describe('the Scheduler composer: what it sends stays the same', () => {
    function composer(): { h: Json; P: Json; sent: Json[] } {
        const Admin = { emptyState: () => '', confirm: () => {} };
        const sent: Json[] = [];
        const API: Json = {
            token: 't',
            createScheduledPost: (body: Json) => { sent.push(JSON.parse(JSON.stringify(body))); return Promise.resolve({ id: 'n', platform: body.platform, status: 'PENDING' }); },
        };
        const h = loadDashboard({ files: ['dashboard/js/pages/posts.js'], globals: { API, Date: PinnedDate, FormData: FakeFormData, Admin, App: { canOperate: () => true, session: { workspace: { timezone: KUWAIT } } } } });
        h.UI.showModal = () => {};
        h.UI.closeModal = () => {};
        h.UI.toast = () => {};
        const P = h.run<Json>('PostsPage');
        P.render = async () => {};
        return { h, P, sent };
    }
    const base = { platform: 'instagram', post_type: 'image', caption: 'c', media_url: 'https://cdn.test/a.jpg' };

    it('a typed time is read as Kuwait wall time and sent with publish_now false', async () => {
        clock();
        const r = composer();
        await r.P.handleCreate(fakeForm({ ...base, scheduled_time: '2026-12-04T19:00' }), submitEvent);
        assert.equal(r.sent.length, 1);
        assert.equal(r.sent[0]!.scheduled_time, SLOT);
        assert.equal(r.sent[0]!.publish_now, false);
        assert.deepEqual(Object.keys(r.sent[0]!).sort(), ['caption', 'cover_url', 'media_url', 'platform', 'post_type', 'publish_now', 'scheduled_time']);
    });

    it('Publish now sends the current instant and publish_now true, whatever the time field holds', async () => {
        clock();
        const r = composer();
        await r.P.handleCreate(fakeForm({ ...base, publish_now: 'on', scheduled_time: '2026-12-04T19:00' }), submitEvent);
        assert.equal(r.sent[0]!.scheduled_time, new Date(NOW).toISOString());
        assert.equal(r.sent[0]!.publish_now, true);
    });
});

// ─── The component ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Block {
    h: Json;
    form: Json;
    radios: Record<string, Json>;
    at: Json;
    text: { slot: Json; hint: Json; label: Json; summary: Json; claim: Json; button: Json };
    opts(over?: Json): Json;
}

/** The component on a fake form: a radio group (checking one unchecks the others), the field, and the nodes the block writes into. */
function block(lang: 'en' | 'ar' = 'en', over: Json = {}): Block {
    const h = loadDashboard({ lang, globals: { Date: PinnedDate, App: { session: { workspace: { timezone: KUWAIT } } } } });
    const values: string[] = over.choices?.now === false ? ['slot', 'at'] : ['slot', 'now', 'at'];
    const wire = (v: string): string => (v === 'slot' ? (over.slotValue ?? 'slot') : v);
    let checked = over.start ?? 'slot';
    const radios: Record<string, Json> = {};
    for (const v of values) {
        radios[wire(v)] = {
            value: wire(v), disabled: false,
            get checked() { return checked === wire(v); },
            set checked(on: boolean) { if (on) checked = wire(v); },
        };
    }
    const at: Json = { value: over.atValue ?? '', disabled: over.mirror ? false : true };
    const text = { slot: { textContent: '' }, hint: { textContent: '' }, label: { textContent: '' }, summary: { innerHTML: '' }, claim: { hidden: false }, button: { disabled: false, dataset: {} as Record<string, string> } };
    const form: Json = {
        elements: { [over.atName ?? 'at']: at },
        querySelector(sel: string) {
            if (sel === 'input[name="when"]:checked') return radios[checked] ?? null;
            const m = /^input\[name="when"\]\[value="(\w+)"\]$/.exec(sel);
            if (m) return radios[m[1]!] ?? null;
            if (sel === '#t-when-slot') return text.slot;
            if (sel === '#t-when-at-hint') return text.hint;
            if (sel === '#t-schedule-submit-label') return text.label;
            if (sel === '#t-schedule-summary') return text.summary;
            if (sel === '#t-when-at-claim') return text.claim;
            if (sel === '#go') return text.button;
            return null;
        },
    };
    const world: Block = {
        h, form, radios, at, text,
        opts: (extra: Json = {}) => ({
            prefix: 't', zone: KUWAIT, slot: { status: 'ready', next: SLOT }, choices: { slot: true, now: true, at: true },
            ...(over.slotValue ? { slotValue: over.slotValue } : {}), ...(over.mirror ? { mirror: true, atName: over.atName } : {}), ...extra,
        }),
    };
    return world;
}
const WHEN_EN = /19:00 \(Kuwait\)/;

describe('UI.scheduleChoice: the three choices, in the workspace zone', () => {
    it('offers next free time, now and a time, and only the choices the page asks for', () => {
        const b = block();
        const all = String(b.h.UI.scheduleChoice.markup(b.opts()));
        assert.match(all, /name="when" value="slot"/);
        assert.match(all, /name="when" value="now"/);
        assert.match(all, /name="when" value="at"/);
        assert.ok(all.includes('Next free time:'));
        const noNow = String(b.h.UI.scheduleChoice.markup(b.opts({ choices: { slot: true, now: false, at: true } })));
        assert.doesNotMatch(noNow, /value="now"/, '"Now" only where the page already allows it');
        const onlyAt = String(b.h.UI.scheduleChoice.markup(b.opts({ choices: { slot: false, now: false, at: true } })));
        assert.doesNotMatch(onlyAt, /value="slot"/);
        assert.match(onlyAt, /value="at"[^>]*checked/, 'with no slot choice, the time is the choice');
    });

    it('says the slot as day, date, time and city in the workspace zone, not the device’s', () => {
        const b = block();
        const when = b.h.UI.scheduleChoice.when(SLOT, KUWAIT);
        assert.match(when, WHEN_EN);
        assert.notEqual(when, b.h.UI.scheduleChoice.when(SLOT, 'Asia/Dubai'));
        assert.equal(b.h.UI.scheduleChoice.when('garbage', KUWAIT), '');
        assert.ok(String(b.h.UI.scheduleChoice.markup(b.opts())).includes(`Next free time: ${when}`));
    });

    it('the button names the chosen time, for the slot, a typed time and now, and the summary follows', () => {
        const b = block();
        const o = b.opts();
        b.h.UI.scheduleChoice.sync(b.form, o);
        assert.match(b.text.label.textContent, /^Schedule for .*19:00 \(Kuwait\)$/);
        assert.ok(b.text.summary.innerHTML.includes('What will happen'));
        assert.match(b.text.summary.innerHTML, /It goes out .*19:00 \(Kuwait\)\./);
        // A time typed in: read as Kuwait wall time (the device is in Dubai), and the button follows.
        b.radios.slot.checked = false;
        b.radios.at.checked = true;
        b.at.value = '2026-12-05T21:30';
        b.h.UI.scheduleChoice.sync(b.form, o);
        assert.match(b.text.label.textContent, /^Schedule for .*21:30 \(Kuwait\)$/);
        assert.equal(b.h.UI.scheduleChoice.instant(b.form, o), '2026-12-05T18:30:00.000Z', '21:30 in Kuwait, not in Dubai');
        assert.equal(b.at.disabled, false, 'the field is live for "at"');
        assert.equal(b.text.claim.hidden, true);
        b.radios.at.checked = false;
        b.radios.now.checked = true;
        b.h.UI.scheduleChoice.sync(b.form, o);
        assert.equal(b.text.label.textContent, 'Schedule now');
        assert.equal(b.at.disabled, true);
        assert.equal(b.text.claim.hidden, false);
        assert.equal(b.h.UI.scheduleChoice.instant(b.form, o), null);
    });

    it('says it in Arabic', () => {
        const b = block('ar');
        b.h.UI.scheduleChoice.sync(b.form, b.opts());
        assert.match(b.text.label.textContent, /^جدولة لموعد .*19:00 \(الكويت\)$/);
        assert.match(String(b.h.UI.scheduleChoice.markup(b.opts())), /أقرب موعد متاح: .*19:00 \(الكويت\)/);
    });

    it('a slot that is still being read, or could not be, is said as what it is, never as a missing time', () => {
        const b = block();
        const loading = b.opts({ slot: { status: 'loading', next: null } });
        b.h.UI.scheduleChoice.sync(b.form, loading);
        assert.equal(b.text.label.textContent, 'Schedule', 'no time to name yet');
        assert.ok(b.text.summary.innerHTML.includes('It goes out at the next free time.'));
        const none = b.opts({ slot: { status: 'none', next: null } });
        b.h.UI.scheduleChoice.applySlot(b.form, none);
        assert.equal(b.text.slot.textContent, 'No free time in the coming weeks: choose a time.');
        assert.equal(b.radios.slot.disabled, true);
        assert.equal(b.radios.at.checked, true, 'the time field becomes the choice');
    });

    it('opening "at" fills the field with the slot’s wall time in the workspace zone, and a typed time is not overwritten', () => {
        const b = block();
        b.h.UI.scheduleChoice.chooseAt(b.form, b.opts());
        assert.equal(b.at.value, '2026-12-04T19:00', 'Kuwait wall time, not Dubai’s 20:00');
        b.at.value = '2026-12-06T08:15';
        b.h.UI.scheduleChoice.chooseAt(b.form, b.opts());
        assert.equal(b.at.value, '2026-12-06T08:15');
    });

    it('mirror mode keeps the field enabled and carrying the slot’s time, so a page can read it from FormData', () => {
        const b = block('en', { mirror: true, atName: 'scheduled_time', choices: { now: false } });
        const o = b.opts({ choices: { slot: true, now: false, at: true }, submitId: 'go', holdWhileLoading: true });
        assert.equal(String(b.h.UI.scheduleChoice.markup({ ...o, atValue: '2026-12-02T11:00' })).includes('disabled'), false);
        b.h.UI.scheduleChoice.sync(b.form, o);
        assert.equal(b.at.value, '2026-12-04T19:00');
        assert.equal(b.at.disabled, false);
        // While the slot is being read and is the choice, the page's submit is held.
        b.h.UI.scheduleChoice.sync(b.form, { ...o, slot: { status: 'loading', next: null } });
        assert.equal(b.text.button.disabled, true);
        b.h.UI.scheduleChoice.sync(b.form, o);
        assert.equal(b.text.button.disabled, false);
        // A slot that cannot be read cannot be chosen where the page must send a time.
        b.h.UI.scheduleChoice.applySlot(b.form, { ...o, slot: { status: 'error', next: null } });
        assert.equal(b.radios.slot.disabled, true);
        assert.equal(b.radios.at.checked, true);
    });
});

// ─── The Scheduler composer's default time (R2-SC-7) ─────────────────────────────────────────────────────────────────────────────────

describe('the Scheduler composer opens on the next free time, and names it (R2-SC-7)', () => {
    function composer(studio: boolean, lang: 'en' | 'ar' = 'en', slot: unknown = { next_slot: SLOT, timezone: KUWAIT }): { h: Json; P: Json; modal(): string; asked: number; API: Json; form: Json; label: Json; at: Json; radios: Record<string, Json>; button: Json } {
        const Admin = { emptyState: () => '', confirm: () => {} };
        const state = { asked: 0 };
        const API: Json = {
            token: 't',
            getInfographicNextSlot: () => { state.asked += 1; return slot instanceof Error ? Promise.reject(slot) : Promise.resolve(slot); },
        };
        const h = loadDashboard({ lang, files: ['dashboard/js/pages/posts.js'], globals: { API, Date: PinnedDate, FormData: FakeFormData, Admin, App: { canOperate: () => true, hasModule: (id: string) => (id === 'studio' ? studio : true), session: { workspace: { timezone: KUWAIT } } } } });
        let shown = '';
        h.UI.showModal = (markup: unknown) => { shown = String(markup); };
        const P = h.run<Json>('PostsPage');
        let checked = 'slot';
        const radio = (value: string): Json => ({ value, disabled: false, get checked() { return checked === value; }, set checked(on: boolean) { if (on) checked = value; } });
        const radios: Record<string, Json> = { slot: radio('slot'), at: radio('at') };
        const at: Json = { value: '', disabled: false, closest: () => form };
        const label: Json = { textContent: '' };
        const button: Json = { disabled: true, dataset: { slotHold: '1' } };
        const form: Json = {
            elements: { scheduled_time: at },
            querySelector(sel: string) {
                if (sel === 'input[name="when"]:checked') return radios[checked] ?? null;
                const m = /^input\[name="when"\]\[value="(\w+)"\]$/.exec(sel);
                if (m) return radios[m[1]!] ?? null;
                if (sel === '#post-schedule-submit-label') return label;
                if (sel === '#schedule-submit-btn') return button;
                return null;
            },
        };
        h.dom.set('post-schedule-form', form);
        return { h, P, API, modal: () => shown, get asked() { return state.asked; }, form, label, at, radios, button };
    }

    it('with the Studio module: the next free time is chosen, named in the radio, the field carries it, and the button says it', async () => {
        const c = composer(true);
        c.P.showCreateModal();
        const m = c.modal();
        assert.match(m, /name="when" value="slot"[^>]*checked/);
        assert.ok(m.includes('Next free time'), 'plain while it is being read');
        assert.match(m, /id="schedule-submit-btn" disabled/, 'held until the read lands');
        c.at.value = '2026-12-02T11:00'; // what the markup put there: now + 1 h in Kuwait
        await settle();
        assert.equal(c.asked, 1);
        assert.equal(c.at.value, '2026-12-04T19:00', 'the field now holds the slot, in the workspace zone');
        assert.match(c.label.textContent, /^Schedule for .*19:00 \(Kuwait\)$/);
        assert.equal(c.button.disabled, false);
    });

    it('a time typed while the read was on its way is not overwritten by its answer', async () => {
        const c = composer(true);
        c.P.showCreateModal();
        c.radios.slot.checked = false;
        c.radios.at.checked = true;
        c.at.value = '2026-12-09T08:00';
        await settle();
        assert.equal(c.at.value, '2026-12-09T08:00');
        assert.equal(c.radios.at.checked, true);
    });

    it('a read that fails or finds nothing leaves the time field as the choice, and Schedule enabled', async () => {
        for (const slot of [new Error('down'), { next_slot: null, timezone: KUWAIT }]) {
            const c = composer(true, 'en', slot);
            c.P.showCreateModal();
            await settle();
            assert.equal(c.radios.at.checked, true);
            assert.equal(c.radios.slot.disabled, true);
            assert.equal(c.button.disabled, false);
        }
    });

    it('what is sent after the slot was chosen is the slot, as the same fields `handleCreate` always read', async () => {
        const c = composer(true);
        const sent: Json[] = [];
        c.API.createScheduledPost = (body: Json) => { sent.push(JSON.parse(JSON.stringify(body))); return Promise.resolve({ id: 'n', platform: body.platform, status: 'PENDING' }); };
        c.h.UI.closeModal = () => {};
        c.h.UI.toast = () => {};
        c.P.render = async () => {};
        c.P.showCreateModal();
        await settle();
        await c.P.handleCreate(fakeForm({ platform: 'instagram', post_type: 'image', caption: 'c', media_url: 'https://cdn.test/a.jpg', scheduled_time: c.at.value }), submitEvent);
        assert.equal(sent[0]!.scheduled_time, SLOT);
        assert.equal(sent[0]!.publish_now, false);
    });

    it('releases only the hold it placed: a file still uploading keeps the button disabled', async () => {
        const c = composer(true);
        c.P.showCreateModal();
        c.P._uploadsInFlight = 1;
        await settle();
        assert.equal(c.button.disabled, true, 'the upload still holds it');
        assert.equal(c.button.dataset.slotHold, undefined, 'the block let go of its own hold');
        c.at.value = '2026-12-09T08:00';
        c.h.UI._actions.posts.composerAtInput({ closest: () => c.form, value: c.at.value });
        assert.equal(c.button.disabled, true, 'typing a time never re-enables a button something else holds');
        const quick = composer(true);
        quick.P.showCreateModal();
        await settle();
        assert.equal(quick.button.disabled, false);
    });

    it('an answer that lands after the composer was closed and Edit opened never touches Edit’s time', async () => {
        const c = composer(true);
        c.P.posts = [{ id: 'p1', platform: 'instagram', post_type: 'image', status: 'PENDING', caption: 'c', media_url: 'https://cdn.test/a.jpg', scheduled_time: '2026-12-10T09:00:00.000Z' }];
        c.P.showCreateModal();
        c.P.showEditModal('p1');
        c.form.dataset = { id: 'p1' };
        c.at.value = '2026-12-10T12:00';
        await settle();
        assert.equal(c.at.value, '2026-12-10T12:00', 'the edited post keeps its time');
        assert.equal(c.label.textContent, '', 'and nothing of the composer is written into it');
    });

    it('the slot answer rewrites the field without making the composer look edited (Cancel asks nothing)', async () => {
        const c = composer(true);
        const snapshots: unknown[] = [];
        let dirty = false;
        c.h.UI.isModalDirty = () => dirty;
        c.h.UI._snapshotGuard = (content: unknown) => { snapshots.push(content); };
        c.P.showCreateModal();
        await settle();
        assert.equal(snapshots.length, 1, 'the baseline is taken again after the answer');
        const typed = composer(true);
        typed.h.UI.isModalDirty = () => true;
        const again: unknown[] = [];
        typed.h.UI._snapshotGuard = (content: unknown) => { again.push(content); };
        typed.P.showCreateModal();
        await settle();
        assert.equal(again.length, 0, 'never when the person has already edited something');
        void dirty;
    });

    it('without the Studio module: no read, now + 1 h in the workspace zone, and the button still names the time', async () => {
        const c = composer(false);
        c.P.showCreateModal();
        const m = c.modal();
        assert.equal(c.asked, 0, 'a route the workspace does not have is not called');
        assert.doesNotMatch(m, /name="when"/, 'one field, as before');
        const value = /name="scheduled_time"\s+value="([^"]+)"/.exec(m)![1]!;
        assert.equal(value, '2026-12-02T11:00', 'now (10:00 in Kuwait) + 1 h');
        assert.match(m, /id="post-schedule-submit-label">Schedule for .*11:00 \(Kuwait\)</, 'the time the field holds');
        assert.match(m, /data-input="posts:composerAtInput"/, 'typing moves the button');
        assert.doesNotMatch(m, /id="schedule-submit-btn" disabled/);
    });

    it('Edit keeps the plain field and its handler', () => {
        const c = composer(true);
        c.P.posts = [{ id: 'p1', platform: 'instagram', post_type: 'image', status: 'PENDING', caption: 'c', media_url: 'https://cdn.test/a.jpg', scheduled_time: SLOT }];
        c.P.showEditModal('p1');
        const m = c.modal();
        assert.doesNotMatch(m, /name="when"/);
        assert.match(m, /name="scheduled_time"\s+value="2026-12-04T19:00"/);
        assert.match(m, /data-input="posts:refreshScheduleNote"/);
    });

    it('says the next free time in Arabic', async () => {
        const c = composer(true, 'ar');
        c.P.showCreateModal();
        await settle();
        assert.match(c.label.textContent, /^جدولة لموعد .*19:00 \(الكويت\)$/);
    });
});

// ─── The carousel editor and Reels approve: the words they share with the block ─────────────────────────────────────────────

describe('the carousel editor and Reels approve speak the block’s words', () => {
    it('the carousel button names the time and the city, and its summary has the shared title', () => {
        const h = loadDashboard({ files: ['dashboard/js/pages/studio.js'], globals: { API: { token: 't' }, Date: PinnedDate, FormData: FakeFormData, App: { canOperate: () => true, session: { workspace: { timezone: KUWAIT } } } } });
        const S = h.run<Json>('StudioPage');
        assert.match(S.scheduleSubmitText(SLOT), /^Schedule for .*7:00 PM \(Kuwait\)$/);
        assert.equal(S.scheduleSubmitText(null), 'Schedule');
        assert.ok(String(S.scheduleSummaryMarkup({ when: SLOT, tiktok: 'none', campaign: false })).includes('What will happen'));
    });
});
