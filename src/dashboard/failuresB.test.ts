/**
 * Every failure in plain words, part B (R4-S7, ADS-6): the Settings cards, the admin pages and the Ads screens say what went wrong in the
 * reader's language, with one next step, and the server's or Meta's own text only behind Details (or nowhere in a toast).
 *
 * The real page files in the shared harness, in Arabic and English, with `API` stubbed. The raw texts below are English on purpose: a test
 * that finds one outside `<details>` has found the bug this change fixes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadDashboard, settle, type Json } from './_harness.js';

const RAW = 'Graph said (#190) RAW-ENGLISH-TEXT';
const plain = (markup: unknown): string => String(markup).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const outsideDetails = (markup: unknown): string => String(markup).replace(/<details[\s\S]*?<\/details>/g, '');
const behindDetails = (markup: unknown): string => (String(markup).match(/<details[\s\S]*?<\/details>/g) || []).join(' ');

function loadSettings(lang: 'ar' | 'en') {
    const h = loadDashboard({
        lang, app: true,
        files: ['dashboard/js/pages/admin_common.js', 'dashboard/js/pages/meta_connect.js', 'dashboard/js/pages/settings.js'],
        globals: { API: { token: 't' } },
    });
    const S = h.run<Json>('SettingsPage');
    const toasts: Array<{ message: string; type: string }> = [];
    h.UI.toast = (message: string, type: string) => { toasts.push({ message, type }); return null; };
    return { h, S, toasts, MC: h.run<Json>('MetaConnect') };
}

describe('Settings cards that could not load say so in plain words (R4-S7)', () => {
    const cards: Array<[string, (S: Json, MC: Json, e: Error) => unknown, string]> = [
        ['team', (S, _m, e) => S.teamSection(null, e), 'settings.team.loadFailed'],
        ['site', (S, _m, e) => S.siteSection(null, e), 'settings.site.loadFailed'],
        ['cleanup', (S, _m, e) => S.cleanupSection(null, e), 'settings.cleanup.loadFailed'],
        ['monitoring', (S, _m, e) => S.monitoringSection(null, e), 'settings.monitoring.loadFailed'],
        ['notify', (S, _m, e) => S.notifySection(null, e), 'settings.notify.loadFailed'],
        ['onboarding', (S, _m, e) => S.onboardingSection(null, e), 'settings.onboarding.loadFailed'],
        ['media', (S, _m, e) => S.mediaStorageSection(null, e, null), 'settings.media.loadFailed'],
        ['tiktok', (S, _m, e) => S.tiktokSection({ tiktok: null, tiktokError: e }), 'settings.tiktok.loadFailed'],
        ['youtube', (S, _m, e) => S.youtubeSection({ youtube: null, youtubeError: e }), 'settings.youtube.loadFailed'],
        ['token', (S, _m, e) => S.accessTokenSection({ tokenStatus: null, tokenError: e }), 'settings.token.loadFailed'],
        ['meta', (_s, MC, e) => MC.settingsSection({ meta: null, metaError: e }), 'meta.loadFailed'],
    ];
    for (const lang of ['ar', 'en'] as const) {
        for (const [name, draw, key] of cards) {
            it(`${name} (${lang}): its own sentence, Retry, and the raw text only behind Details`, () => {
                const { h, S, MC } = loadSettings(lang);
                const markup = String(draw(S, MC, new Error(RAW)));
                const sentence = h.t(key);
                assert.notEqual(sentence, key, 'the card has words');
                assert.equal(sentence.includes('{message}'), false, 'and takes no message');
                assert.ok(plain(markup).includes(sentence), 'the card names itself');
                assert.ok(plain(markup).includes(h.t('common.retry')), 'Retry is there');
                assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false, 'the raw text is not a line of the card');
                assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'), 'it is kept behind Details');
            });
        }
    }

    it('the Arabic card says the team could not be loaded and what to do (the research\'s sentence)', () => {
        const { h, S } = loadSettings('ar');
        assert.equal(h.t('settings.team.loadFailed'), 'تعذّر تحميل الفريق. أعد المحاولة، وإن تكرّر ذلك فافتح «التفاصيل».');
        assert.ok(plain(S.teamSection(null, new Error(RAW))).includes('تعذّر تحميل الفريق.'));
    });

    it('a failure this dashboard knows is said as its own reason under the card\'s sentence', () => {
        const { h, S } = loadSettings('en');
        const markup = String(S.cleanupSection(null, new Error('Error validating access token: Session has expired')));
        assert.ok(plain(markup).includes(h.t('failure.META_TOKEN_EXPIRED')));
    });

    it('the verify-token card stops printing the message', () => {
        const { h, S } = loadSettings('ar');
        const markup = String(S.webhookSection({ webhookError: new Error(RAW), webhookToken: null, tokenStatus: null }));
        assert.ok(plain(markup).includes(h.t('settings.webhookUnknown')));
        assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false);
    });
});

const stubbed = (api: Json): Json => new Proxy({ token: 't', ...api }, {
    get: (target, prop: string) => (prop in target ? target[prop] : () => Promise.reject(new Error(`API.${String(prop)} is not stubbed`))),
});
const META = Object.assign(new Error(`${RAW} (Meta refused)`), { status: 502, code: 'META_ERROR' });

describe('the five Ads places show Meta\'s text through UI.failure (ADS-6)', () => {
    for (const lang of ['ar', 'en'] as const) {
        it(`ads.js: the account that could not be read (${lang})`, () => {
            const h = loadDashboard({ lang, files: ['dashboard/js/pages/ads.js'], globals: { API: stubbed({}), App: { canAdminister: () => true } } });
            const page: Json = h.run('AdsPage');
            page.data = { accountError: RAW };
            const markup = String(page.accountProblem());
            assert.ok(plain(markup).includes(h.t('ads.account.error')));
            assert.ok(plain(outsideDetails(markup)).includes(h.t('failure.META_GENERIC')), 'a plain sentence');
            assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false);
            assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'));
        });

        it(`ads_create.js: a review that failed (${lang})`, () => {
            const h = loadDashboard({ lang, files: ['dashboard/js/pages/ads_campaigns.js', 'dashboard/js/pages/ads_builder.js', 'dashboard/js/pages/ads_create.js'], globals: { API: stubbed({}), App: { canAdminister: () => true } } });
            const P: Json = h.run('AdsCreatePage');
            P.previewsMarkup = () => '';
            const markup = String(P.reviewMarkup({ review: { spec: {}, failure: META } }));
            assert.ok(plain(markup).length > 0);
            assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false, 'Meta\'s text is not the sentence');
            assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'), 'it is behind Details');
            assert.ok(plain(outsideDetails(markup)).includes(h.t('failure.META_GENERIC')));
        });

        it(`ads_create.js: Meta's refusal of the setup is a sentence and Details (${lang})`, () => {
            const h = loadDashboard({ lang, files: ['dashboard/js/pages/ads_campaigns.js', 'dashboard/js/pages/ads_builder.js', 'dashboard/js/pages/ads_create.js'], globals: { API: stubbed({}), App: { canAdminister: () => true } } });
            const P: Json = h.run('AdsCreatePage');
            P.previewsMarkup = () => '';
            const review = { spec: {}, answer: { policy: { blocked: false, findings: [] }, money: null, meta: { ok: false, error: RAW }, problems: [], warnings: [], estimate: null, previews: [] } };
            const markup = String(P.reviewMarkup({ review }));
            assert.ok(plain(markup).includes(h.t('adsBuilder.review.metaError')));
            assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false);
            assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'));
        });

        it(`ads_leads.js: a form Meta refused (${lang})`, async () => {
            const h = loadDashboard({ lang, files: ['dashboard/js/pages/ads_campaigns.js', 'dashboard/js/pages/ads_leads.js'], globals: { API: stubbed({}), App: { canOperate: () => true, canAdminister: () => true } } });
            const page: Json = h.run('AdsLeadsPage');
            page.data = { locked: false, forms: [{ id: 'f1', name: 'Form', status: 'failed', origin: 'app', leadCount: 0, lastLeadAt: null, error: RAW }] };
            const markup = String(page.formsMarkup());
            assert.ok(markup.includes('id="adsleads-error-f1"'));
            assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false);
            assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'));
            // A refusal Meta sent on creating a form: the label's own sentence, never Meta's words.
            assert.equal(page.refusalText(META).includes('RAW-ENGLISH-TEXT'), false);
        });

        it(`ads_tests.js: a list that could not load (${lang})`, async () => {
            const h = loadDashboard({ lang, files: ['dashboard/js/pages/ads_campaigns.js', 'dashboard/js/pages/ads_tests.js'], globals: { API: stubbed({ getAdsStudies: async () => { throw META; } }), App: { canAdminister: () => true } } });
            const Tests: Json = h.run('AdsTests');
            const host = h.el('tests-host');
            Tests.mount(host);
            await settle();
            const markup = String(host.innerHTML);
            assert.ok(plain(markup).includes(h.t('ads.tests.loadFailed')));
            assert.equal(outsideDetails(markup).includes('RAW-ENGLISH-TEXT'), false);
            assert.ok(behindDetails(markup).includes('RAW-ENGLISH-TEXT'));
        });
    }
});

describe('a toast or strip without Details says a sentence that is true there (R4-S7, ADS-6)', () => {
    const UNNAMED = Object.assign(new Error('Provider refused this key: quota exhausted'), { status: 400 });

    it('Settings: a Meta error is said in the language, an unnamed reason is kept, and nothing says "details below"', () => {
        const ar = loadSettings('ar');
        assert.equal(ar.S.teamError(META), ar.h.t('failure.META_GENERIC'));
        const en = loadSettings('en');
        assert.equal(en.S.teamError(UNNAMED), 'Provider refused this key: quota exhausted', 'the reason nothing names is kept');
        for (const said of [ar.S.teamError(META), en.S.teamError(UNNAMED), ar.S.teamError(UNNAMED)]) {
            assert.doesNotMatch(said, /details below|تفاصيل.{0,3}في الأسفل|open Details|افتح «التفاصيل»/);
        }
    });

    it('Users: describeUserError keeps an unnamed reason and translates a named one', () => {
        const h = loadDashboard({ lang: 'ar', files: ['dashboard/js/pages/admin_common.js', 'dashboard/js/pages/users.js'], globals: { API: stubbed({}), App: { session: null } } });
        const U: Json = h.run('UsersPage');
        assert.equal(U.describeUserError(UNNAMED, 'users.createFailed'), 'Provider refused this key: quota exhausted');
        assert.equal(U.describeUserError(META, 'users.createFailed'), h.t('failure.META_GENERIC'));
    });

    it('a failed AI save says the page\'s own sentence when the error has no words, and keeps a reason otherwise', () => {
        const h = loadDashboard({ lang: 'en', files: ['dashboard/js/pages/ai_providers.js'], globals: { API: stubbed({}), App: { session: null } } });
        const V: Json = h.run('AiProvidersView');
        assert.equal(V.failedText(UNNAMED, 'ops.ai.saveFailed'), 'Provider refused this key: quota exhausted');
        assert.equal(V.failedText(new Error(''), 'ops.ai.saveFailed'), h.t('ops.ai.saveFailed'));
    });
});

describe('the new failure patterns (R4-S7, ADS-6)', () => {
    const cases: Array<[string, string]> = [
        ['Meta no longer accepts the ads token: generate a new one and paste it in Settings.', 'ADS_TOKEN_REFUSED'],
        ['Paste a system-user token first.', 'ADS_TOKEN_MISSING'],
        ['Set the ad account, the ads token, the max daily budget and the monthly cap in Settings first.', 'ADS_NOT_SET_UP'],
        ['Connect the ad account first.', 'ADS_NOT_SET_UP'],
        ['This could bring this month to 120, over your monthly cap of 100 (spent 90). Lower the budget.', 'ADS_OVER_MONTHLY_CAP'],
        ['The daily budget 80 is over your max daily budget of 50.', 'ADS_OVER_DAILY_MAX'],
        ['Meta\'s limit for this ad account is reached for now; try again at the time shown.', 'ADS_META_LIMIT'],
        ['Meta allows 4 budget changes an hour on an ad set; this one has used them.', 'ADS_META_LIMIT'],
        ['This ad account has no payment method, so nothing can run. Add one in Meta.', 'ADS_NO_PAYMENT'],
        ['Meta would reject this text. Change the highlighted words first.', 'ADS_POLICY_BLOCKED'],
        ['Read the warnings about the text, then confirm them.', 'ADS_POLICY_WARNINGS'],
        ['Meta is still processing this video. Try again in a minute.', 'ADS_VIDEO_PROCESSING'],
        ['Meta could not process this video: unknown error.', 'ADS_VIDEO_FAILED'],
        ['Lead ads are locked for this workspace until the platform admin records a legal sign-off.', 'ADS_LOCKED_LEGAL'],
        ['Accept Meta\'s Custom Audience Terms for this ad account first (in Meta: the API cannot).', 'ADS_AUDIENCE_TERMS'],
        ['That version is not in this ad account.', 'ADS_NOT_YOURS'],
        ['No such object in your ad account.', 'ADS_NOT_YOURS'],
        ['Activating spends money: confirm it.', 'ADS_NEEDS_CONFIRM'],
        ['Ads are not available for this account.', 'ADS_UNAVAILABLE'],
        ['Meta did not answer.', 'META_NO_ANSWER'],
        ['Failed to load the audiences.', 'SERVER_ACTION_FAILED'],
    ];
    for (const lang of ['ar', 'en'] as const) {
        it(`each is named, and has a sentence and a next step in ${lang}`, () => {
            const h = loadDashboard({ lang });
            for (const [raw, code] of cases) {
                assert.equal(h.UI.failureCode(raw), code, raw);
                const parts = h.UI.failureParts(raw);
                assert.equal(parts.translated, true, raw);
                assert.equal(parts.sentence, h.t(`failure.${code}`));
                assert.notEqual(parts.sentence, `failure.${code}`, `${code} has words in ${lang}`);
                assert.notEqual(parts.next, '', `${code} has a next step in ${lang}`);
                assert.notEqual(h.t(`failure.${code}.next`), `failure.${code}.next`);
                if (raw !== parts.sentence) assert.ok(parts.details.includes(raw.slice(0, 20)), 'the raw text is kept for Details');
            }
        });
    }

    it('the Arabic of each is not the English, and does not use «الوكيل» or «مربوط»', () => {
        const en = loadDashboard({ lang: 'en' });
        const ar = loadDashboard({ lang: 'ar' });
        for (const code of new Set(cases.map(([, c]) => c))) {
            for (const suffix of ['', '.next']) {
                const key = `failure.${code}${suffix}`;
                assert.notEqual(ar.t(key), en.t(key), key);
                assert.doesNotMatch(ar.t(key), /الوكيل|مربوط/);
            }
        }
    });
});
