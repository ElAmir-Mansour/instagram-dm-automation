/**
 * Write failures in plain words (R1-X3, R4-F4): what the server and Meta answer to a SAVE, said in the interface language.
 *
 * The REAL components.js, motion.js and page files with both catalogues in a `node:vm` context. Pinned:
 *
 *   - each sentence a write route can answer (api.ts, whatsapp.ts, invites.ts) has a pattern in `FAILURE_PATTERNS`, and `UI.errorText` says
 *     it as `failure.<CODE>` with its next step, in both languages, the server's English only behind Details and never as the sentence;
 *   - an uncoded, unknown text is still the sentence (the contract before this change), and a page's own fallback key is used for an error
 *     with no words at all;
 *   - `http.403` and `http.404` are the plain copy of R4-F4, with the status behind Details;
 *   - the toasts, strips and panels of the pages that were converted say the sentence in Arabic on the Arabic screen.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const ARABIC = /[؀-ۿ]/;

/** [the text the route sends, the code it is]. */
const WRITES: Array<[string, string]> = [
    ['trigger_keyword and dm_template are required.', 'CAMPAIGN_FIELDS_REQUIRED'],
    ['Campaign not found.', 'ITEM_NOT_FOUND'],
    ['Scheduled post not found.', 'ITEM_NOT_FOUND'],
    ['Conversation not found.', 'ITEM_NOT_FOUND'],
    ['Not found.', 'ITEM_NOT_FOUND'],
    ['Message text is required.', 'MESSAGE_REQUIRED'],
    ['System prompt is required.', 'AI_PROMPT_REQUIRED'],
    ['Unknown model — pick one from the list.', 'AI_MODEL_UNKNOWN'],
    ['Temperature must be a number between 0 and 1.', 'AI_TEMPERATURE_RANGE'],
    ['The AI agent is turned off — enable it to run a test.', 'AI_AGENT_OFF'],
    ['The AI providers engine failed (no_key): no key.', 'AI_ENGINE_FAILED'],
    ['Too many login attempts. Try again in 42s.', 'TOO_MANY_ATTEMPTS'],
    ['Too many attempts. Try again in 9s.', 'TOO_MANY_ATTEMPTS'],
    ['Invalid email or password.', 'LOGIN_INVALID'],
    ['Invalid password.', 'LOGIN_INVALID'],
    ['The new password is the same as the current one.', 'PASSWORD_SAME'],
    ['Could not open this link. Try again.', 'INVITE_LINK_FAILED'],
    ['Could not use this link. Try again.', 'INVITE_LINK_FAILED'],
    ['A WhatsApp message is at most 4096 characters.', 'WHATSAPP_TEXT_TOO_LONG'],
    ['WhatsApp did not accept the message.', 'WHATSAPP_NOT_ACCEPTED'],
    ['WhatsApp is not connected.', 'WHATSAPP_NOT_CONNECTED'],
    ['Meta could not be reached — nothing was saved. Try again in a moment.', 'META_UNREACHABLE'],
    ['Meta did not confirm the change. Read the ice breakers again to see what is set.', 'META_UNREACHABLE'],
    ['Download link expired or already used — start the export again.', 'EXPORT_LINK_EXPIRED'],
    ['Failed to create campaign.', 'SERVER_ACTION_FAILED'],
    ['Failed to update scheduled post.', 'SERVER_ACTION_FAILED'],
    ['Failed to delete campaign.', 'SERVER_ACTION_FAILED'],
    ['Failed to toggle bot.', 'SERVER_ACTION_FAILED'],
    ['Failed to save the follow-up delay.', 'SERVER_ACTION_FAILED'],
    ['Failed to change the password.', 'SERVER_ACTION_FAILED'],
];

/** Sentences that are not a write failure of ours: they stay as the server wrote them (the sentence, as before). */
const LEFT_ALONE = [
    'No creator account is configured yet. Add one before using the dashboard.',
    'Gemini timed out',
    'Authentication error (code 10000)',
    'Campaign name is too long.',
];

describe('every sentence a write route can answer is said in the interface language', () => {
    for (const lang of ['en', 'ar'] as const) {
        for (const [raw, code] of WRITES) {
            it(`${lang}: ${code}: ${raw.slice(0, 44)}`, () => {
                const { UI, t } = loadDashboard({ lang });
                assert.equal(UI.failureCode(raw), code);
                const said = UI.errorText({ message: raw });
                if (code === 'SERVER_ACTION_FAILED' && lang === 'en') {
                    // "Failed to save the follow-up delay." says what failed, in the reader's language: English keeps it.
                    assert.equal(said.sentence, raw);
                    return;
                }
                assert.equal(said.sentence, t(`failure.${code}`));
                assert.equal(said.next, t(`failure.${code}.next`));
                assert.ok(said.next.length > 0, 'a next step');
                // (Where our English is the server's own words, as with "WhatsApp is not connected.", there is nothing to move behind Details.)
                if (lang === 'ar' || said.sentence !== raw) {
                    assert.notEqual(said.sentence, raw, 'the server\'s English is not the sentence');
                    assert.ok(said.details.includes(raw), 'it is behind Details');
                }
                if (lang === 'ar') {
                    assert.match(said.sentence, ARABIC);
                    assert.match(said.next, ARABIC);
                } else {
                    assert.doesNotMatch(said.sentence, ARABIC);
                }
                // The panel form says the same, with the raw text behind Details.
                const panel = String(UI.failure({ message: raw }));
                assert.match(panel, new RegExp(`data-failure="${code}"`));
            });
        }
    }

    it('a coded error still says its own code first', () => {
        const { UI, t } = loadDashboard({ lang: 'ar' });
        assert.equal(UI.errorText({ code: 'WINDOW_CLOSED', message: 'Campaign not found.' }).sentence, t('errors.WINDOW_CLOSED'));
    });

    it('a text of the server\'s that nothing names is still the sentence, and an error with no words uses the page\'s own line', () => {
        const { UI, t } = loadDashboard();
        for (const raw of LEFT_ALONE) assert.equal(UI.errorText({ message: raw }).sentence, raw);
        assert.equal(UI.errorText({}, 'campaigns.deleteFailed').sentence, t('campaigns.deleteFailed'));
        assert.equal(UI.errorText(null, 'posts.deleteFailed').sentence, t('posts.deleteFailed'));
        assert.equal(UI.errorText({}, 'no.such.key').sentence, t('common.error'));
        assert.equal(UI.errorText({}).sentence, t('common.error'));
    });

    it('a Meta error with a (#100) number is Meta\'s sentence of ours, not its English; a bare "code 10000" is left alone', () => {
        const { UI, t } = loadDashboard({ lang: 'ar' });
        const said = UI.errorText({ message: '(#100) Invalid parameter <b>x</b>' });
        assert.equal(said.sentence, t('failure.META_GENERIC'));
        assert.match(said.details, /Invalid parameter/);
        assert.equal(UI.errorText({ message: 'Authentication error (code 10000)' }).sentence, 'Authentication error (code 10000)');
    });
});

describe('R4-F4: 403 and 404 in plain words, the status behind Details', () => {
    it('the copy, in both languages', () => {
        const en = loadDashboard({ lang: 'en' });
        assert.equal(en.t('http.404'), 'This part of the app isn’t available right now. Refresh the page; if it keeps happening, tell your platform admin.');
        assert.equal(en.t('http.403'), 'Your role can’t do this. Ask the workspace owner.');
        const ar = loadDashboard({ lang: 'ar' });
        assert.equal(ar.t('http.404'), 'هذا الجزء من التطبيق غير متاح الآن. حدّث الصفحة، وإن تكرّر ذلك فأبلغ مشرف المنصة.');
        assert.equal(ar.t('http.403'), 'دورك لا يسمح بهذا الإجراء، فاطلبه من مالك مساحة العمل.');
        for (const copy of [en.t('http.404'), en.t('http.403'), ar.t('http.404'), ar.t('http.403')]) assert.doesNotMatch(copy, /\(40[34]\)|endpoint/i);
    });

    for (const status of [403, 404] as const) {
        for (const lang of ['en', 'ar'] as const) {
            it(`${lang}: a ${status} with no sentence of the server's is the copy, with HTTP ${status} behind Details (toast and panel)`, () => {
                const { UI, t } = loadDashboard({ lang });
                const err = Object.assign(new Error(t(`http.${status}`)), { status });
                const said = UI.errorText(err);
                assert.equal(said.sentence, t(`http.${status}`));
                assert.equal(said.details, `HTTP ${status}`);
                const panel = String(UI.failure(err));
                assert.ok(panel.includes(t(`http.${status}`).replace(/’/g, '&#39;') ) || panel.includes(t(`http.${status}`)), 'the copy is the sentence');
                assert.doesNotMatch(panel, /Something went wrong/);
                assert.match(panel, new RegExp(`<p class="error-details-text"[^>]*>HTTP ${status}</p>`));
            });
        }
    }

    it('a 404 the server worded itself is named by its sentence, not the copy', () => {
        const { UI, t } = loadDashboard();
        const err = Object.assign(new Error('Campaign not found.'), { status: 404 });
        assert.equal(UI.errorText(err).sentence, t('failure.ITEM_NOT_FOUND'));
    });
});

describe('UI.renderError draws a failure with UI.failure when it is given the error', () => {
    it('the sentence and next step on top, the server\'s English behind Details; `message` still works for a panel that words its own', () => {
        const { UI, t, el } = loadDashboard({ lang: 'ar' });
        const host = el('panel');
        UI.renderError(host, { title: 'T', error: new Error('Failed to fetch campaigns.') });
        assert.ok(host.innerHTML.includes(t('failure.SERVER_ACTION_FAILED')));
        assert.ok(host.innerHTML.includes('<details class="error-details">'));
        const visible = host.innerHTML.replace(/<details[\s\S]*?<\/details>/, '');
        assert.ok(!visible.includes('Failed to fetch campaigns.'), 'the English is only behind Details');
        UI.renderError(host, { title: 'T', message: 'Our own sentence' });
        assert.ok(host.innerHTML.includes('Our own sentence'));
        assert.ok(!host.innerHTML.includes('<details'));
    });

    it('a page that threw while drawing is "Something went wrong", with the TypeError behind Details', () => {
        const { UI, t, el } = loadDashboard({ lang: 'ar' });
        const host = el('panel2');
        UI.renderError(host, { title: 'T', error: new TypeError('Cannot read properties of undefined (reading \'x\')') });
        const visible = host.innerHTML.replace(/<details[\s\S]*?<\/details>/, '');
        assert.ok(visible.includes(t('failure.generic')));
        assert.ok(!visible.includes('Cannot read properties'));
    });
});

describe('the pages that were converted say it in Arabic on the Arabic screen', () => {
    const NOT_FOUND = Object.assign(new Error('Campaign not found.'), { status: 404 });

    it('Motion.optimistic, the default error toast of every act-at-once control', async () => {
        const h = loadDashboard({ lang: 'ar' });
        const toasts: string[] = [];
        h.UI.toast = (message: string) => { toasts.push(message); };
        await h.Motion.optimistic({ send: () => Promise.reject(NOT_FOUND), apply: () => {}, revert: () => {} });
        assert.deepEqual(toasts, [h.t('failure.ITEM_NOT_FOUND')]);
        assert.match(toasts[0]!, ARABIC);
    });

    it('Admin.report, the toast for a rejected admin action', async () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/admin_common.js'], globals: { App: {} } });
        const toasts: string[] = [];
        h.UI.toast = (message: string) => { toasts.push(message); };
        await h.run('Admin').report(Promise.reject(new Error('Failed to switch tenant.'))).catch(() => {});
        await settle();
        assert.deepEqual(toasts, [h.t('failure.SERVER_ACTION_FAILED')]);
    });

    it('Admin.renderLoadFailure draws the failure with Details', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/admin_common.js'], globals: { App: {} } });
        const host = h.el('lf');
        h.run('Admin').renderLoadFailure(host, Object.assign(new Error('Failed to fetch creators.'), { status: 500 }), { failedTitle: 'T' });
        assert.ok(host.innerHTML.includes(h.t('failure.SERVER_ACTION_FAILED')));
        assert.ok(host.innerHTML.includes('<details class="error-details">'));
        assert.ok(!host.innerHTML.replace(/<details[\s\S]*?<\/details>/, '').includes('Failed to fetch creators.'));
    });

    it('Campaigns: a refused save is a strip with the sentence and the next step, never the server\'s English', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/campaigns.js'] });
        const host = h.el('campaign-form-error');
        h.el('campaign-form');
        h.run('CampaignsPage').showFormError(Object.assign(new Error('trigger_keyword and dm_template are required.'), { status: 400 }));
        assert.ok(host.innerHTML.includes(h.t('failure.CAMPAIGN_FIELDS_REQUIRED')));
        assert.ok(host.innerHTML.includes(h.t('failure.CAMPAIGN_FIELDS_REQUIRED.next')));
        assert.ok(!host.innerHTML.includes('trigger_keyword'));
    });

    it('The DM assistant test box, and Muse and variants saves, use errorText', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/ai_settings.js'] });
        const AI = h.run('AiSettingsPage');
        assert.equal(AI.sandboxErrorText({ status: 500, message: 'Unknown model — pick one from the list.' }), h.t('failure.AI_MODEL_UNKNOWN'));
        assert.equal(AI.sandboxErrorText(null), h.t('ai.errorReply'));
        assert.equal(AI.museLibError({ message: 'Failed to fetch campaigns.' }), h.t('failure.SERVER_ACTION_FAILED'));
        assert.equal(AI.museLibError({}), h.t('muse.lib.indexFailed'));
    });

    it('Ice breakers: a refusal from Meta is our sentence, and an unknown refusal goes through the table', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/ice_breakers.js'] });
        const Card = h.run('IceBreakersCard');
        const meta = Card.describe(Object.assign(new Error('(#100) English from Meta'), { body: { code: 'META_ERROR' } }), null);
        assert.equal(meta.message, h.t('failure.META_GENERIC'));
        const plain = Card.describe(Object.assign(new Error('Meta could not be reached. Try again in a moment.'), { status: 502 }), null);
        assert.equal(plain.message, h.t('failure.META_UNREACHABLE'));
        assert.equal(plain.hint, h.t('failure.META_UNREACHABLE.next'));
    });

    it('WhatsApp: a refusal the table does not know goes through the table', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/whatsapp_card.js'] });
        const Card: Json = h.run('WhatsAppCard');
        const said = Card.describe(Object.assign(new Error('WhatsApp did not accept the message.'), { status: 502 }));
        assert.equal(said.message, h.t('failure.WHATSAPP_NOT_ACCEPTED'));
        assert.equal(said.hint, h.t('failure.WHATSAPP_NOT_ACCEPTED.next'));
    });
});
