/**
 * Help Center: five statements that did not match the product, pinned to what the product says and does.
 *
 * `help-labels.test.ts` checks that the NAMES in the Help Center are the interface's names. It cannot check a SENTENCE, and five sentences were wrong
 * (2026-10-25): what Disconnect TikTok does to a scheduled post, what "public automatically" covers after TikTok's audit, the city radius, the alerts
 * the Settings card lists and the button that tests them, and "Lead ads come later". Each was true once, or true of one screen, and nothing tied it to
 * the code afterwards. This does, the same way for each: the number, the list or the rule is read from the code (or the dictionary) the sentence is about,
 * and the article has to say it. When a test here fails, the code changed under a sentence: read the sentence again before changing the test.
 *
 * Read from the code, never retyped: the alert kinds from `settings.ts`, the radius from `spec.ts` and `ads_create.js`, the labels from the dictionaries.
 *
 * Two more (2026-10-26): what a rate-limited YouTube upload tells the owner to do, and the alerts for a rejected ad and an ad with issues, which the
 * Help said were "not sent yet" until the hourly update was made to raise them.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { decideAgent, HISTORY_WINDOW } from '../services/ai.js';
import { adStatusAlertFor } from '../services/ads/adStatusAlerts.js';
import type { AdSighting } from '../services/ads/mirror.js';
import { buildAdsAlertText } from '../services/ads/notify.js';
import { REQUIRED_ALERT_KINDS, SHOWN_ALERT_KINDS } from '../services/ads/settings.js';
import { MIN_VARIANT_SAMPLE } from '../services/dmVariantFunnel.js';
import { FOLLOWUP_MINUTES_DEFAULT, FOLLOWUP_MINUTES_MAX, FOLLOWUP_MINUTES_MIN, FOLLOWUP_WINDOW_MS, MAX_FOLLOWUPS_PER_CONVERSATION } from '../services/dmSales/followup.js';
import { MAX_ABUSE_STRIKES, MAX_AI_REPLIES_PER_HOUR } from '../services/dmSales/flow.js';
import { ICE_BREAKER_MAX, ICE_BREAKER_QUESTION_MAX, MENU_ITEMS_MAX, MENU_TITLE_MAX, TAP_CODES } from '../services/dmSales/iceBreakers.js';
import { DEFAULT_SALES_MODE, MAX_TEST_SENDERS, SALES_MODES, SENDER_ID } from '../services/dmSales/mode.js';
import { MAX_QUALIFIER_TURNS } from '../services/dmSales/types.js';
import { MAX_VARIANTS, MIN_VARIANTS, VARIANT_LABEL_MAX, VARIANT_TEXT_MAX, VARIANT_WEIGHT_MAX } from '../services/dmSales/variants.js';
import { MINUTES_PER_REEL, reelsForLength } from '../services/monteur/pick.js';
import { DRAFTS_PER_DAY } from '../services/onboarding/draftStep.js';
import { PROOFS_PER_DAY, REGENERATIONS_PER_CARD } from '../services/onboarding/proofRules.js';
import { stepsFor, NO_FLAGS, WIZARD_STEPS } from '../services/onboardingWizard.js';
import { captionProblems } from '../services/studio/infographicSpec.js';
import { PICK_FOLDER_TTL_MINUTES } from '../services/studio/jobs.js';
import { SCAN_EXTENSIONS, SCAN_MIN_AGE_S } from '../services/monteur/daily.js';
import { toYouTubeError, YouTubeApiError } from '../services/youtube.js';
import { uploadPrivacy } from '../services/youtubePublish.js';

type Json = Record<string, any>;
type Lang = 'ar' | 'en';

const ctx: Json = {};
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const file of ['dashboard/js/i18n.js', 'dashboard/js/i18n.ar.js', 'dashboard/js/i18n.en.js']) {
    vm.runInContext(readFileSync(file, 'utf8'), ctx, { filename: file });
}
const STRINGS = vm.runInContext('I18N.strings', ctx) as Record<Lang, Record<string, string>>;
const CONTENT = vm.runInContext(`${readFileSync('dashboard/js/help-content.js', 'utf8')}\n;HelpContent`, ctx, { filename: 'help-content.js' }) as Json;
const LANGS = ['ar', 'en'] as const;

const label = (lang: Lang, key: string): string => {
    const value = STRINGS[lang][key];
    assert.ok(typeof value === 'string', `${lang} has ${key}`);
    return value!;
};

function sectionBody(slug: string, id: string, lang: Lang): unknown[] {
    const article = (CONTENT.articles as Json[]).find((a) => a.slug === slug);
    assert.ok(article, `the article ${slug}`);
    const section = (article!.sections as Json[]).find((s) => s.id === id);
    assert.ok(section, `${slug}#${id}`);
    return section!.body[lang] as unknown[];
}

/** The items of the n-th list block (`ul`, `ol`, `dl` or `qa`) of a section. */
function listOf(slug: string, id: string, lang: Lang, kind: 'ul' | 'ol' | 'dl' | 'qa', n = 0): any[] {
    const lists = sectionBody(slug, id, lang).filter((b): b is Json => !!b && typeof b === 'object' && Array.isArray((b as Json)[kind]));
    assert.ok(lists[n], `${slug}#${id} (${lang}) has a ${kind} list number ${n}`);
    return lists[n]![kind] as any[];
}

/** Every string of a section, in order. */
function textOf(slug: string, id: string, lang: Lang): string {
    const out: string[] = [];
    const walk = (value: unknown): void => {
        if (typeof value === 'string') out.push(value);
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(sectionBody(slug, id, lang));
    return out.join('\n');
}

const bold = (text: string) => `**${text}**`;

// ─── 1. Disconnect TikTok ────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — what Disconnect TikTok does to a scheduled post', () => {
    for (const lang of LANGS) {
        it(`says a post that comes due while TikTok is disconnected fails, and that Publish now retries it (${lang})`, () => {
            const publishNow = bold(label(lang, 'posts.publishNow'));
            const failed = bold(label(lang, 'state.failed'));
            const items = listOf('tiktok', 'connect', lang, 'ul') as string[];

            const disconnect = items.find((i) => i.startsWith(bold(lang === 'en' ? label(lang, 'settings.tiktok.disconnect') : 'فصل تيك توك')));
            assert.ok(disconnect, 'the Disconnect bullet');
            assert.ok(disconnect!.includes(failed), `it says the post shows ${failed}`);
            assert.ok(disconnect!.includes(publishNow), `and that ${publishNow} retries it`);

            // The same publish path runs for a connection that needs reconnecting, so its bullet may not promise more.
            const invalid = items.find((i) => i.includes(bold(label(lang, 'settings.tiktok.statusInvalid'))));
            assert.ok(invalid, 'the Needs reconnecting bullet');
            assert.ok(invalid!.includes(failed) && invalid!.includes(publishNow), 'says the same of a post that comes due before the reconnect');

            const old = lang === 'en' ? /nothing is sent until|won.t be sent until/i : /ما تنرسل لين|لن تُرسَل حتى/;
            assert.equal(old.test(disconnect!), false, 'and no longer says nothing is sent');
        });

        it(`says the same in the Disconnect dialog, which is where the owner decides (${lang})`, () => {
            const hint = label(lang, 'settings.tiktok.disconnectHint');
            assert.ok(hint.includes(label(lang, 'posts.publishNow')), `the dialog names ${label(lang, 'posts.publishNow')}: ${hint}`);
            const old = lang === 'en' ? /won.t be sent until/i : /لن تُرسَل حتى/;
            assert.equal(old.test(hint), false);
        });
    }

    it('is what the code does: a due post with no stored connection, or one that needs reconnecting, is FAILED, never held', () => {
        // Behaviour is proved against the stubbed pool in tiktokPublish.test.ts; this pins the three facts the sentence stands on.
        const sweep = readFileSync('src/routes/api.ts', 'utf8');
        assert.match(sweep, /WHERE s\.status = 'PENDING' AND s\.scheduled_time <= NOW\(\) AND s\.archived_at IS NULL/, 'the sweep takes every due PENDING row, whatever its connection');
        assert.ok(!/platform_connections/.test(sweep.slice(sweep.indexOf('export async function publishDuePosts'), sweep.indexOf('export async function publishDuePosts') + 1500)), 'and looks at no connection to decide');
        const publish = readFileSync('src/services/tiktokPublish.ts', 'utf8');
        assert.match(publish, /const \{ accessToken, connection \} = await getAccessToken\(post\.creator_id\);/, 'the token is fetched inside publishTikTokPost\'s try');
        assert.match(publish, /SET status = 'FAILED', error_log = \$2\s+WHERE id = \$1 AND status IN \('PUBLISHING', 'PROCESSING', 'PENDING'\)/, 'and any error but a full inbox ends in FAILED');
    });
});

// ─── 2. TikTok after the audit ───────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — what "public automatically" covers once TikTok has approved the app', () => {
    it('is what the code does: the Studio and the Monteur set Everyone once audited, and the composer starts with no privacy chosen', () => {
        assert.match(readFileSync('src/services/studio/schedule.ts', 'utf8'), /privacy_level: audited \? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY'/, 'the Studio\'s options');
        assert.match(readFileSync('src/services/studio/schedule.ts', 'utf8'), /studioTikTokOptions\(carousel, flags\.audited\)/, 'used for a carousel');
        assert.match(readFileSync('src/services/monteur/clips.ts', 'utf8'), /studioTikTokOptions\(null, flags\.audited, 'video'\)/, 'and for a Monteur reel');
        assert.match(readFileSync('dashboard/js/pages/posts.js', 'utf8'), /TIKTOK_DEFAULT_CHOICES: Object\.freeze\(\{\s*privacy_level: '',/, 'while the composer\'s choice starts empty');
    });

    for (const lang of LANGS) {
        it(`says so: public by itself for what the Studio makes, a choice for what you make in the composer (${lang})`, () => {
            const items = listOf('tiktok', 'after-approval', lang, 'ul') as string[];
            const everyone = bold(label(lang, 'posts.tiktok.privacy.public'));
            const automatic = items[0]!;
            assert.ok(automatic.includes(bold(lang === 'en' ? 'public automatically' : 'عامة تلقائياً')), 'the first bullet keeps its emphasis');
            assert.ok(automatic.includes(bold(label(lang, 'nav.monteur'))), 'and names where the reels come from');
            assert.ok(automatic.includes(everyone), `and says the app chooses ${everyone}`);

            const composer = items[1]!;
            for (const key of ['nav.posts', 'posts.tiktok.direct.title', 'posts.tiktok.direct.privacy', 'posts.tiktok.direct.privacyPhoto', 'posts.tiktok.privacy.public']) {
                assert.ok(composer.includes(bold(label(lang, key))), `the composer bullet names ${bold(label(lang, key))}`);
            }
            const claim = lang === 'en' ? /with the privacy you choose/ : /بالخصوصية اللي تختارها/;
            assert.equal(items.some((i) => claim.test(i)), false, 'and no bullet says every post goes up with the privacy you choose');
        });
    }
});

// ─── 3. The city radius ──────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — the city radius of an ad', () => {
    const spec = readFileSync('src/services/ads/spec.ts', 'utf8');
    const builder = readFileSync('dashboard/js/pages/ads_create.js', 'utf8');
    const server = /cityRadiusMin: (\d+), cityRadiusMax: (\d+)/.exec(spec);
    const screen = /RADIUS_MIN: (\d+),\s*RADIUS_MAX: (\d+)/.exec(builder);

    it('is one range in the server and in the builder', () => {
        assert.ok(server && screen, 'both constants found');
        assert.deepEqual([server![1], server![2]], [screen![1], screen![2]]);
    });

    for (const lang of LANGS) {
        it(`names that range in Audience, and the special category's own minimum (${lang})`, () => {
            const [min, max] = [server![1]!, server![2]!];
            const row = (listOf('ads', 'targeting', lang, 'dl') as string[][]).find((r) => r[0] === (lang === 'en' ? 'Cities' : 'المدن'));
            assert.ok(row, 'the Cities row');
            assert.ok(lang === 'en' ? row![1]!.includes(`radius of ${min} to ${max} km`) : row![1]!.includes(`بين ${min} و${max} كيلومترًا`), row![1]);
            const special = /specialCityRadiusMin: (\d+)/.exec(spec)![1]!;
            assert.ok(textOf('ads', 'targeting', lang).includes(special), `the special category's ${special} km is still said`);
        });
    }
});

// ─── 4. The alerts ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Source files the alert kinds could be raised from: everything under src that is not a test. */
function sources(dir = 'src'): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) return sources(path);
        return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [path] : [];
    });
}

describe('Help Center — the alerts the Settings card lists', () => {
    for (const lang of LANGS) {
        it(`lists every kind the card shows, in its order, under the card's own name, and marks the three that cannot be switched off (${lang})`, () => {
            const items = listOf('ads', 'alerts', lang, 'ul') as string[];
            assert.equal(items.length, SHOWN_ALERT_KINDS.length, 'one item per kind the card shows');
            const required = lang === 'en' ? 'Required:' : 'مطلوب:';
            SHOWN_ALERT_KINDS.forEach((kind, i) => {
                const name = label(lang, `settings.ads.alert.kind.${kind}`);
                assert.ok(items[i]!.startsWith(`**${name}:**`), `item ${i + 1} is «${name}», the card's name for ${kind}: ${items[i]!.slice(0, 80)}`);
                assert.equal(items[i]!.includes(required), (REQUIRED_ALERT_KINDS as readonly string[]).includes(kind), `${kind}: ${(REQUIRED_ALERT_KINDS as readonly string[]).includes(kind) ? 'says' : 'does not say'} it cannot be switched off`);
            });
        });

        it(`names the card's own button and field, and none of the names it used to give them (${lang})`, () => {
            const text = textOf('ads', 'alerts', lang);
            for (const key of ['settings.ads.alerts.test', 'settings.ads.alerts.chat', 'settings.ads.alerts.kinds', 'settings.ads.alerts.required', 'settings.ads.alerts.title', 'boost.settings.title']) {
                assert.ok(text.includes(bold(label(lang, key))), `${bold(label(lang, key))} (${key})`);
            }
            const stale = lang === 'en' ? ['Send test message', 'Your chat id', 'after saving'] : ['أرسل رسالة تجريبية', 'رقم محادثتك', 'بعد الحفظ'];
            for (const old of stale) assert.equal(text.includes(old), false, `no «${old}»`);
        });
    }

    /** The source files that raise a kind: everything under src that is not a test, bar the two files that DEFINE the kinds and render them. */
    const raisedBy = (kind: string): string[] => {
        const defined = new Set(['src/services/ads/settings.ts', 'src/services/ads/notify.ts']);
        return sources().filter((f) => !defined.has(f.replace(/\\/g, '/'))).filter((f) => new RegExp(`['"]${kind}['"]`).test(readFileSync(f, 'utf8')));
    };

    it('says "not sent yet" for a kind exactly while nothing raises it: every kind the card lists is raised now, so none says it, and the day one is not the row says it again', () => {
        const notRaised = SHOWN_ALERT_KINDS.filter((kind) => raisedBy(kind).length === 0);
        assert.deepEqual([...notRaised], [], 'the kinds no source file raises (a kind raised now is one more row to re-read, and one less "not sent yet")');

        for (const lang of LANGS) {
            const items = listOf('ads', 'alerts', lang, 'ul') as string[];
            const unsent = lang === 'en' ? /not sent yet/ : /لا يُرسَل حالياً/;
            SHOWN_ALERT_KINDS.forEach((kind, i) => assert.equal(unsent.test(items[i]!), (notRaised as readonly string[]).includes(kind), `${lang} ${kind}`));
        }
    });

    const AD_KINDS = ['ad_rejected', 'ad_issues'] as const;
    const adTarget = { creatorId: 'c1', adAccountId: 'act_1', accountName: 'The account', offsetHours: 3 };

    for (const lang of LANGS) {
        it(`describes the alert for a rejected ad and the one for an ad with issues as the rule that raises them: the hourly update sees a change, once per ad per day, Meta's reason, never an ad first seen in that state (${lang})`, () => {
            const items = listOf('ads', 'alerts', lang, 'ul') as string[];
            const en = lang === 'en';
            const item = (kind: (typeof AD_KINDS)[number]): string => items[SHOWN_ALERT_KINDS.indexOf(kind)]!;
            const has = (kind: (typeof AD_KINDS)[number], ...parts: string[]): void => {
                for (const part of parts) assert.ok(item(kind).includes(part), `${lang} ${kind} says «${part}»: ${item(kind)}`);
            };
            for (const kind of AD_KINDS) {
                assert.ok(item(kind).startsWith(`**${label(lang, `settings.ads.alert.kind.${kind}`)}:**`), `${kind} still leads with the card's own name for it`);
                assert.equal((en ? /not sent yet|nothing in the app raises|never arrive/ : /لا يُرسَل حالياً|لا شيء في التطبيق يطلق/).test(item(kind)), false, `${lang} ${kind}: no longer says it is not sent`);
                // What the two share: when it is sent, how often, with what, and what it is not sent for.
                has(kind, ...(en
                    ? ['the hourly update', 'once per ad per day', 'Meta’s reason when Meta gives one', 'first saw it']
                    : ['كل ساعة', 'مرة واحدة لكل إعلان في اليوم', 'سبب ميتا إن ذكرت سبباً', 'أول مرة']));
                assert.ok(en ? /[Oo]nly (that change|for that change)/.test(item(kind)) : item(kind).includes('ولا يُعلَن إلا هذا التغيّر'), `${lang} ${kind}: says only the change to that status is announced`);
                assert.ok(item(kind).includes('[[ads#rule-templates]]'), `${lang} ${kind}: keeps the rule template as the other way`);
            }
            // The status each one is raised for, in the Ads screen's own word for it.
            has('ad_rejected', bold(label(lang, 'ads.status.disapproved')));
            has('ad_issues', bold(label(lang, 'ads.status.with_issues')));
            // The channels, the two cases it is not sent for, and where those are shown, by the names the screens use.
            has('ad_rejected', ...(en
                ? ['Telegram chat and/or email', 'an ad change to', 'stays rejected or is approved again', 'the first time AutoReply read the account', 'made in Meta Ads Manager']
                : ['محادثة تيليجرام و/أو بريدك الإلكتروني', 'تغيّرت عند ميتا إلى', 'يبقى مرفوضاً أو يُقبل من جديد', 'حين قرأ التطبيق الحساب أول مرة', 'مدير إعلانات ميتا (Ads Manager)']));
            has('ad_rejected', bold(label(lang, 'ads.attn.title')), bold(label(lang, 'ads.rules.tpl.rejected_notify')));
            // The template it names is the one the rule templates section lists, under the same name.
            const templates = listOf('ads', 'rule-templates', lang, 'dl') as string[][];
            assert.ok(templates.some((row) => row[0] === bold(label(lang, 'ads.rules.tpl.rejected_notify'))), `${lang}: the rule templates section has that template`);
        });
    }

    it('is what the code does behind those sentences: Meta\'s reason is in the message only when Meta gave one, one alert per kind, ad and day, and the Ads screen lists both statuses', () => {
        for (const lang of LANGS) {
            for (const kind of AD_KINDS) {
                const reason = lang === 'en' ? 'Reason: Disapproved for a policy' : 'السبب: Disapproved for a policy';
                const said = buildAdsAlertText({ kind, adId: '120001', adName: 'An ad', reason: 'Disapproved for a policy' }, adTarget, lang);
                const silent = buildAdsAlertText({ kind, adId: '120001', adName: 'An ad', reason: null }, adTarget, lang);
                assert.ok(said.includes(reason), `${lang} ${kind}: Meta's reason is in the message: ${said}`);
                assert.equal(silent.includes(lang === 'en' ? 'Reason:' : 'السبب:'), false, `${lang} ${kind}: and there is no empty reason line when it gave none: ${silent}`);
            }
        }
        const notify = readFileSync('src/services/ads/notify.ts', 'utf8');
        assert.match(notify, /ON CONFLICT \(creator_id, kind, object_key, day\) DO NOTHING RETURNING id/, 'a second alert of one kind about one object the same day is dropped: with the ad as the object, once per ad per day');
        assert.match(readFileSync('src/services/ads/overview.ts', 'utf8'), /\{ DISAPPROVED: 'rejected', WITH_ISSUES: 'issues', PENDING_BILLING_INFO: 'billing' \}/, 'the Needs attention list shows a rejected ad and one with issues, which is where the ones already rejected are');
        assert.match(readFileSync('src/services/ads/rulesEval.ts', 'utf8'), /id: 'rejected_notify',/, 'and the rule template the Help keeps as the other way exists');
    });

    it('is what the sync decides behind those sentences: an alert for a change into Rejected or With issues on an ad the stored copy already had, with Meta\'s reason, and for nothing else', () => {
        const seen = (over: Partial<AdSighting>): AdSighting => ({
            metaId: '120001', name: 'An ad', existed: true, previousStatus: 'ACTIVE', effectiveStatus: 'DISAPPROVED',
            review: { issues_info: [{ error_summary: 'The ad breaks a policy' }], ad_review_feedback: null, learning_stage_info: null }, ...over,
        });
        // The two changes the Help names, under the two kinds the card lists them as, with Meta's reason when it gave one.
        assert.deepEqual(adStatusAlertFor(seen({})), { kind: 'ad_rejected', adId: '120001', adName: 'An ad', reason: 'The ad breaks a policy' });
        assert.equal(adStatusAlertFor(seen({ effectiveStatus: 'WITH_ISSUES' }))?.kind, 'ad_issues');
        assert.equal(adStatusAlertFor(seen({ previousStatus: 'DISAPPROVED', effectiveStatus: 'WITH_ISSUES' }))?.kind, 'ad_issues', 'a move from one to the other is a change into the second');
        assert.equal(adStatusAlertFor(seen({ previousStatus: null }))?.kind, 'ad_rejected', 'an ad the app made has no state before its first sync, and that is a change too');
        assert.equal(adStatusAlertFor(seen({ review: null }))!.reason, null, 'no reason when Meta gave none');
        // Nothing else: not an ad first met (the first read of an account, or one made in Ads Manager and rejected before the sync saw it), not one that stays or is approved again.
        assert.equal(adStatusAlertFor(seen({ existed: false, previousStatus: null })), null, 'an ad the sync meets for the first time');
        assert.equal(adStatusAlertFor(seen({ previousStatus: 'DISAPPROVED' })), null, 'an ad that stays rejected');
        assert.equal(adStatusAlertFor(seen({ previousStatus: 'WITH_ISSUES', effectiveStatus: 'WITH_ISSUES' })), null, 'an ad that keeps its issues');
        assert.equal(adStatusAlertFor(seen({ previousStatus: 'DISAPPROVED', effectiveStatus: 'ACTIVE' })), null, 'an ad approved again');
        assert.equal(adStatusAlertFor(seen({ previousStatus: 'ACTIVE', effectiveStatus: 'PAUSED' })), null, 'any other state');
        // It is the hourly structure sync that asks, after the ads are stored.
        const sync = readFileSync('src/services/ads/sync.ts', 'utf8');
        assert.match(sync, /const HOUR_MS = 3_600_000;\s*export const STRUCTURE_EVERY_MS = HOUR_MS;/, 'the structure sync is hourly');
        assert.match(sync, /statusAlerts = await raiseAdStatusAlerts\(creatorId, sightings, ctx\.deps\.now\(\)\);/, 'and it raises the alerts');
    });

    it('is what the code does for the three that cannot be switched off', () => {
        assert.deepEqual([...REQUIRED_ALERT_KINDS], ['cap_paused', 'guard_blind', 'token_dead']);
    });

    it('names every kind the card shows in both dictionaries, so none reaches the screen as its raw id', () => {
        for (const lang of LANGS) {
            for (const kind of SHOWN_ALERT_KINDS) assert.ok(label(lang, `settings.ads.alert.kind.${kind}`).length > 0, `${lang} ${kind}`);
        }
    });
});

// ─── 5. The Leads goal ───────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — the Leads goal in the builder', () => {
    it('is what the code does: offered in the list, and locked per workspace until a legal sign-off', () => {
        const builder = readFileSync('dashboard/js/pages/ads_create.js', 'utf8');
        assert.match(builder, /GOALS: Object\.freeze\(\['messages', 'traffic', 'engagement', 'reach', 'leads'\]\)/);
        assert.match(builder, /LOCKED_GOALS: Object\.freeze\(\['leads'\]\)/);
        assert.match(builder, /this\.leadForms && this\.leadForms\.locked === false/, 'unlocked only when the server says a sign-off is recorded');
    });

    for (const lang of LANGS) {
        it(`says the goal is on the list and shows Locked, and links to the section about it (${lang})`, () => {
            const goal = (listOf('ads', 'builder', lang, 'ol') as string[])[0]!;
            assert.ok(goal.startsWith(bold(`${label(lang, 'adsCreate.step.goal')}:`)), goal);
            assert.ok(goal.includes(bold(label(lang, 'adsCreate.goal.leads'))), 'names the goal as the screen does');
            assert.ok(goal.includes(bold(label(lang, 'adsCreate.goal.locked'))), 'and the badge it carries');
            assert.ok(goal.includes('[[ads#lead-ads]]'), 'and where the sign-off is explained');
            assert.equal(lang === 'en' ? /come later/.test(goal) : /تأتي لاحقًا/.test(goal), false, 'and no longer says they come later');
        });
    }
});

// ─── 6. The Monteur ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One number a source file declares as `export const NAME = <number>`: read, never retyped. */
function declared(file: string, name: string): number {
    const m = new RegExp(`export const ${name}\\s*(?::[^=]+)?=\\s*(\\d+)`).exec(readFileSync(file, 'utf8'));
    assert.ok(m, `${file} declares ${name}`);
    return Number(m![1]);
}

describe('Help Center — the Monteur', () => {
    it('is what the code does: one reel for each started 10 minutes, up to the setting', () => {
        assert.equal(MINUTES_PER_REEL, 10);
        assert.deepEqual([5, 11, 33].map((minutes) => reelsForLength(minutes * 60, 3)), [1, 2, 3], 'the three videos the article works out, with the setting at 3');
        assert.equal(reelsForLength(33 * 60, 2), 2, 'and never more than the setting');
        const settings = readFileSync('src/services/studio/settings.ts', 'utf8');
        assert.match(settings, /between\(monteur\.reels_per_video, 'monteur\.reels_per_video', 1, 5, true\)/, 'Most reels per video: 1 to 5');
        assert.match(settings, /between\(monteur\.videos_per_run, 'monteur\.videos_per_run', 1, 10, true\)/, 'Videos per run: 1 to 10');
        assert.match(settings, /times\(monteur\.post_at, 'monteur\.post_at', 1, 4\)/, 'Post at: 1 to 4 times');
    });

    it('says so, with the same numbers, in both languages', () => {
        const en = textOf('monteur', 'count', 'en');
        for (const part of ['each started 10 minutes', '(1 to 5)', 'a 5-minute video gives one reel at most', 'an 11-minute one gives two', 'a 33-minute one gives three']) {
            assert.ok(en.includes(part), `en: «${part}»`);
        }
        const ar = textOf('monteur', 'count', 'ar');
        for (const part of ['لكل 10 دقائق', '(من 1 إلى 5)', 'فيديو من 5 دقائق', 'فيديو من 11 دقيقة', 'فيديو من 33 دقيقة']) {
            assert.ok(ar.includes(part), `ar: «${part}»`);
        }
        assert.ok(textOf('monteur', 'folder', 'en').includes('(1 to 10)') && textOf('monteur', 'folder', 'ar').includes('(من 1 إلى 10)'), 'Videos per run');
        assert.ok(textOf('monteur', 'start', 'en').includes('up to 4 posting times a day') && textOf('monteur', 'start', 'ar').includes('أربعة أوقات'), 'Post at');
    });

    it('names the limits of a reel as the code holds them: the title, the captions, the keyword', () => {
        const title = declared('src/services/monteur/transcript.ts', 'MAX_TITLE');
        const caption = declared('src/services/monteur/clips.ts', 'MAX_CAPTION').toLocaleString('en-US');
        const letters = declared('src/services/monteur/copy.ts', 'MIN_KEYWORD_LETTERS');
        const row = (lang: Lang, lead: string): string => (listOf('monteur', 'review', lang, 'dl') as string[][]).find((r) => r[0]!.includes(lead))![1]!;
        assert.ok(row('en', 'Title on the video').includes(`Up to ${title} characters`), `en title: ${title}`);
        assert.ok(row('ar', 'العنوان على الفيديو').includes(`حتى ${title} حرفاً`), `ar title: ${title}`);
        assert.ok(row('en', 'TikTok caption').includes(`Each up to ${caption} characters`), `en captions: ${caption}`);
        assert.ok(row('ar', 'نص تيك توك').includes(`حتى ${caption} حرف`), `ar captions: ${caption}`);
        assert.ok(row('en', 'Comment keyword').includes(`at least ${letters} letters`), `en keyword: ${letters}`);
        assert.ok(row('ar', 'الكلمة المفتاحية للتعليقات').includes(`${letters} أحرف على الأقل`), `ar keyword: ${letters}`);
    });

    it('names the folder as the code holds it: five kinds of file, a minute old, a folder window that expires after 10 minutes', () => {
        assert.deepEqual([...SCAN_EXTENSIONS], ['.mp4', '.mov', '.m4v', '.mkv', '.webm']);
        assert.equal(SCAN_MIN_AGE_S, 60);
        assert.equal(PICK_FOLDER_TTL_MINUTES, 10);
        for (const lang of LANGS) {
            const text = textOf('monteur', 'folder', lang);
            for (const ext of SCAN_EXTENSIONS) assert.ok(text.includes(`\`${ext}\``), `${lang}: ${ext}`);
            assert.ok(lang === 'en' ? text.includes('in the folder for a minute') : text.includes('تمر عليه دقيقة'), `${lang}: a file is taken once it is a minute old`);
            assert.ok(lang === 'en' ? text.includes(`If ${PICK_FOLDER_TTL_MINUTES} minutes pass`) : text.includes(`مرّت ${PICK_FOLDER_TTL_MINUTES} دقائق`), `${lang}: the window expires`);
        }
        // The 5 minutes the dialog waits are the worker's (MONTEUR.md §3), and the page says them in its own words.
        assert.match(readFileSync('MONTEUR.md', 'utf8'), /After 5 minutes it gives up and reports `cancelled`\./);
        assert.match(label('en', 'monteur.folder.timeout'), /within 5 minutes/);
    });

    it('is what Approve does: TikTok has to be ready, YouTube is not looked at, and the comment campaign is switched on in whole-word mode with no public reply', () => {
        const clips = readFileSync('src/services/monteur/clips.ts', 'utf8');
        const approve = clips.slice(clips.indexOf('export async function approveClip'), clips.indexOf('// ─── Reject'));
        assert.ok(approve.length > 1000, 'the function was found');
        assert.match(approve, /if \(platforms\.includes\('tiktok'\)\) \{[\s\S]*?await assertDirectPostReady\(creatorId, flags\)/, 'TikTok is checked at the click');
        assert.doesNotMatch(approve, /getAccessToken|YouTubeNotConnected|getYouTubeConnection|assertYouTube|youtubeConnection/i, 'and YouTube\'s connection is not');
        assert.match(approve, /\[creatorId, campaignPlan\.triggers, campaignPlan\.dm, null, null, true, 'word'\]/, 'the campaign: no public reply, every post, switched on, a whole word');
        assert.match(approve, /'REEL_DAY_TAKEN'/, 'two reels of one video never share a day');
        for (const lang of LANGS) {
            const text = textOf('monteur', 'approve', lang);
            assert.ok(text.includes(lang === 'en' ? 'matches the keyword as a whole word' : 'ويطابق الكلمة كاملة'), `${lang}: whole word`);
            assert.ok(text.includes(lang === 'en' ? 'with no public reply' : 'بدون رد علني'), `${lang}: no public reply`);
            assert.ok(text.includes('[[youtube#disconnected]]'), `${lang}: YouTube failing later, not at the click`);
        }
    });
});

// ─── 7. Infographics ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — infographics', () => {
    const spec = { columns: [{ name: 'RAG' }, { name: 'CAG' }, { name: 'الوكيل' }] };
    const arabicSpec = { columns: [{ name: 'RAG' }, { name: 'CAG' }, { name: 'الأمر' }] };

    it('is what the code does: the caption names every column, case and Arabic letter variants aside, and is neither empty nor over 2,200', () => {
        assert.deepEqual(captionProblems('RAG, CAG and الوكيل compared', spec), []);
        assert.deepEqual(captionProblems('rag cag الوكيل', spec), [], 'Latin case does not matter');
        assert.equal(captionProblems('RAG CAG الوكيل', arabicSpec).length, 1, 'a missing column is named');
        assert.deepEqual(captionProblems('RAG CAG الامر', arabicSpec), [], 'and أ, إ and ا are one letter');
        assert.equal(captionProblems('', spec).length, 1, 'empty');
        assert.equal(captionProblems(`RAG CAG الوكيل ${'x'.repeat(2200)}`, spec).length, 1, 'over 2,200');
    });

    it('says so in both languages, and says the GIF is never scheduled', () => {
        for (const lang of LANGS) {
            const text = textOf('infographics', 'caption', lang);
            assert.ok(text.includes('2,200'), `${lang}: the limit`);
            assert.ok(lang === 'en' ? text.includes('every column') && text.includes('أ, إ and ا') : text.includes('كل عمود') && text.includes('أ وإ وا'), `${lang}: the rule and its two exceptions`);
        }
        const source = readFileSync('src/services/studio/infographics.ts', 'utf8');
        const start = source.indexOf('export async function scheduleInfographic');
        const schedule = source.slice(start, source.indexOf('DELETE /infographics/:id. Its scheduled', start));
        assert.ok(schedule.length > 1000, 'the function was found');
        assert.match(schedule, /const issues = captionIssues\(row\.caption, row\.spec\);\s*const primary = primaryCaptionIssue\(issues\);\s*if \(primary\) throw/, 'Schedule is refused until the caption is right');
        assert.equal((schedule.match(/mediaUrl: row\.render\.mp4_url/g) || []).length, 2, 'Instagram and Facebook, and YouTube, post the MP4');
        assert.doesNotMatch(schedule, /\bgif\b|\bgif_|_gif\b|\.gif\b/i, 'and the GIF is nowhere in it');
        for (const lang of LANGS) {
            const gif = (listOf('infographics', 'what', lang, 'dl') as string[][]).find((r) => r[0] === 'GIF')![1]!;
            assert.ok(lang === 'en' ? gif.includes('never posted for you') : gif.includes('لا يُنشر عنك أبداً'), `${lang}: the GIF is yours to download`);
        }
    });

    it('posts where the code does: Instagram and Facebook as one post, YouTube as its sibling', () => {
        const source = readFileSync('src/services/studio/infographics.ts', 'utf8');
        assert.match(source, /const platforms = settings\.infographic\.platforms;\s*const meta = metaPlatformFor\(platforms\);\s*const youtube = platforms\.includes\('youtube'\);/);
        assert.match(source, /platform: 'youtube', caption, mediaUrl: row\.render\.mp4_url, coverUrl: row\.render\.cover_url/);
    });

    it('is what the code does about who writes it: a workspace with no provider is refused, and the Mac is never tried for it', () => {
        const tenant = readFileSync('src/services/studio/tenantAi.ts', 'utf8');
        assert.match(tenant, /Nothing was sent to the Mac\./, 'the refusal says the Mac was not tried');
        assert.match(tenant, /\*\*Nothing falls back\.\*\*/, 'and the file says it never falls back');
        for (const lang of LANGS) {
            const text = textOf('infographics', 'who', lang);
            assert.ok(lang === 'en' ? text.includes('It never falls back to a Mac.') : text.includes('ولا يعود إلى الماك بدلاً منه أبداً'), `${lang}: never the Mac instead`);
        }
    });
});

// ─── 8. YouTube ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — YouTube', () => {
    it('is what the code does: every upload is private unless the platform switch is on, and then it asks for public', () => {
        assert.equal(uploadPrivacy({}, false), 'private');
        assert.equal(uploadPrivacy({ privacy: 'public' }, false), 'private', 'a post cannot ask for more than the switch allows');
        assert.equal(uploadPrivacy({}, true), 'public');
        assert.equal(uploadPrivacy({ privacy: 'unlisted' }, true), 'unlisted');
        assert.match(readFileSync('src/services/appSettings.ts', 'utf8'), /\(await getSetting\(APP_SETTING_KEYS\.youtubePublicUploads\)\) === 'true'/, 'and the switch is off until it is set to true');
        for (const lang of LANGS) {
            const text = textOf('youtube', 'public', lang);
            assert.ok(text.includes(label(lang, 'settings.youtube.privacyPrivate')), `${lang}: the card's own words for private`);
            assert.ok(text.includes(label(lang, 'settings.youtube.privacyPublic')), `${lang}: and for public`);
        }
    });

    it('says the daily limit as the code does, and that nothing retries a post that hit it: the message and the article both say to press Publish now', () => {
        const youtube = readFileSync('src/services/youtube.ts', 'utf8');
        // The reason as a failed upload writes it on the post, built by the function that builds it and never retyped here.
        const refused = toYouTubeError('YouTube upload start', { response: { status: 403, data: { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } } } });
        assert.ok(refused instanceof YouTubeApiError && refused.reason === 'quotaExceeded');
        const message = refused.message.replace(/^YouTube upload start: /, '');
        assert.match(message, /^The YouTube API’s daily quota is used up \(about six uploads a day\)/);
        assert.match(youtube, /10,000 quota units a day, and a thumbnail 50/, '1,600 for the upload, 50 for the thumbnail, 10,000 a day');
        assert.equal((youtube.match(/RETRYABLE_REASONS/g) || []).length, 1, 'RETRYABLE_REASONS is declared and consulted nowhere in this file');
        const consumers = sources().filter((f) => f.replace(/\\/g, '/') !== 'src/services/youtube.ts').filter((f) => /RETRYABLE_REASONS/.test(readFileSync(f, 'utf8')));
        assert.deepEqual(consumers, [], 'nor in any other, so no sweep retries a failed Short: the message may not promise one');
        // So the message tells the owner to do it, with the button's own name, and after the day the quota counts in.
        assert.ok(message.includes(label('en', 'posts.publishNow')) && message.includes('after midnight Pacific time'), message);
        assert.doesNotMatch(message, /retried|retry|retrying/i, 'and promises no retry');
        // …which Publish now can do: it takes a FAILED row (pinned for the whole YouTube card in the test below).
        assert.match(readFileSync('src/routes/api.ts', 'utf8'), /WHERE id = \$1 AND creator_id = \$2 AND status IN \('PENDING', 'FAILED'\)/);
        for (const lang of LANGS) {
            const text = textOf('youtube', 'quota', lang);
            for (const part of ['10,000', '1,600', '50', 'about six uploads a day']) assert.ok(text.includes(part), `${lang}: ${part}`);
            assert.ok(text.includes(bold(label(lang, 'posts.publishNow'))), `${lang}: Publish now is the way to retry`);
            assert.ok(text.includes(message), `${lang}: the article quotes the reason as the code words it`);
            assert.equal((lang === 'en' ? /whatever the message may suggest/i : /حتى لو قالت الرسالة/).test(text), false, `${lang}: and no longer argues with it`);
        }
    });

    it('says the rate limit as the code does, and that nothing retries it either: the message and the article both say wait a minute, then press Publish now', () => {
        // The reason as a failed upload writes it on the post, built by the function that builds it and never retyped here. Google sends it as a 403 or a 429.
        for (const status of [403, 429]) {
            const refused = toYouTubeError('YouTube upload start', { response: { status, data: { error: { code: status, message: 'rate', errors: [{ reason: 'rateLimitExceeded' }] } } } });
            assert.ok(refused instanceof YouTubeApiError && refused.reason === 'rateLimitExceeded', `a ${status} with that reason`);
            assert.equal(refused.message, 'YouTube upload start: YouTube is rate-limiting this app — wait a minute, then press Publish now and the upload goes ahead.', `${status}`);
        }
        const message = toYouTubeError('YouTube upload start', { response: { status: 403, data: { error: { errors: [{ reason: 'rateLimitExceeded' }] } } } }).message.replace(/^YouTube upload start: /, '');
        // It tells the owner to do the retrying, with the button's own name, so nothing else may: the set that names the reason is read by no one…
        assert.ok(message.includes(label('en', 'posts.publishNow')) && message.includes('wait a minute'), message);
        assert.doesNotMatch(message, /retried|retry|retrying|will be/i, 'it promises no retry');
        const youtube = readFileSync('src/services/youtube.ts', 'utf8');
        assert.equal((youtube.match(/RETRYABLE_REASONS/g) || []).length, 1, 'RETRYABLE_REASONS is declared and consulted nowhere in this file');
        // …no YouTube module wraps a call in a retry, and the client is a bare axios instance…
        for (const file of ['src/services/youtube.ts', 'src/services/youtubePublish.ts', 'src/services/youtubeConnections.ts', 'src/routes/youtube.ts']) {
            assert.doesNotMatch(readFileSync(file, 'utf8'), /withRetry|axios-retry|interceptors/, `${file} has no retry wrapper`);
        }
        assert.match(youtube, /export const youtubeHttp = axios\.create\(\{ timeout: 30_000 \}\);/, 'the client is a bare axios instance');
        // …and nothing puts a FAILED row back to PENDING for the sweep: the three statements that set PENDING are the stale-claim reaper (PUBLISHING rows only),
        // the Instagram hold inside attemptPublish, and TikTok's inbox hold. A YouTube row is handed to publishYouTubePost before attemptPublish is reached.
        // The one other way back is the owner's own edit of the post (the RUNBOOK's "edit and save"), which is a person doing it, not a sweep.
        const putBack = sources().filter((f) => /SET status = 'PENDING'/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/\\/g, '/')).sort();
        assert.deepEqual(putBack, ['src/routes/api.ts', 'src/services/tiktokPublish.ts']);
        const api = readFileSync('src/routes/api.ts', 'utf8');
        assert.match(api, /SET status = 'PENDING'\s+WHERE status = 'PUBLISHING'\s+AND claimed_at < NOW\(\) - INTERVAL '15 minutes'\s+AND attempts < 5/, 'the reaper takes a row that was claimed and went stale, never a FAILED one');
        assert.match(api, /if \(post\.platform === 'youtube'\) \{\s*return publishYouTubePost\(/, 'a YouTube row goes to publishYouTubePost');
        const edit = api.slice(api.indexOf("router.put('/posts/scheduled/:id'"));
        assert.equal((api.match(/THEN 'PENDING'/g) || []).length, 1, 'one place turns a FAILED row PENDING by a CASE…');
        assert.match(edit.slice(0, edit.indexOf('\nrouter.', 10)), /status = CASE WHEN status = 'FAILED' THEN 'PENDING' ELSE status END/, '…and it is the owner saving an edit of the post');
        // Publish now takes a FAILED row (pinned for the whole YouTube card in the test below), and the sweep only a PENDING one.
        assert.match(api, /WHERE id = \$1 AND creator_id = \$2 AND status IN \('PENDING', 'FAILED'\)/);
        assert.match(api, /WHERE s\.status = 'PENDING' AND s\.scheduled_time <= NOW\(\) AND s\.archived_at IS NULL/);
        for (const lang of LANGS) {
            const text = textOf('youtube', 'quota', lang);
            assert.ok(text.includes(message), `${lang}: the article quotes the reason as the code words it`);
            assert.ok(text.includes(bold(label(lang, 'posts.publishNow'))), `${lang}: Publish now is the way to retry`);
            assert.ok(text.includes(bold(label(lang, 'state.failed'))), `${lang}: the post shows ${label(lang, 'state.failed')}`);
            assert.ok(lang === 'en' ? text.includes('Nothing retries it by itself here either') : text.includes('ولا شيء يعيد المحاولة من تلقاء نفسه هنا كذلك'), `${lang}: and says nothing retries it`);
            const stale = lang === 'en' ? /it will be retried/ : /سيُعاد المحاولة|ستُعاد/;
            assert.equal(stale.test(text), false, `${lang}: and no longer promises it`);
            // The troubleshooting row that points at the section names it too.
            const rows = listOf('youtube', 'troubleshooting', lang, 'qa') as string[][];
            const row = rows.find((r) => r[1]!.includes('[[youtube#quota]]'));
            assert.ok(row && (lang === 'en' ? row[0]!.includes('rate limit') : row[0]!.includes('تقييد الطلبات')), `${lang}: the troubleshooting row for the quota covers a rate limit too`);
        }
    });

    for (const lang of LANGS) {
        it(`says what Disconnect YouTube does to a scheduled post, in the dialog and in the article: it fails when it comes due, and Publish now retries it (${lang})`, () => {
            const hint = label(lang, 'settings.youtube.disconnectHint');
            assert.ok(hint.includes(label(lang, 'posts.publishNow')), `the dialog names ${label(lang, 'posts.publishNow')}: ${hint}`);
            assert.equal((lang === 'en' ? /won.t upload until/i : /ما ترفع لين/).test(hint), false, 'and no longer promises the post waits');
            const text = textOf('youtube', 'disconnected', lang);
            assert.ok(text.includes(bold(label(lang, 'posts.publishNow'))), 'the article names it too');
            assert.ok(text.includes(bold(label(lang, 'settings.youtube.disconnect'))) && text.includes(bold(label(lang, 'settings.youtube.statusInvalid'))), 'for both ways the connection goes');
        });
    }

    it('is what the code does: a due post with no usable connection is claimed, fails with the reason written on it, and Publish now takes it again', () => {
        const api = readFileSync('src/routes/api.ts', 'utf8');
        assert.match(api, /WHERE s\.status = 'PENDING' AND s\.scheduled_time <= NOW\(\) AND s\.archived_at IS NULL/, 'the sweep takes every due PENDING row, whatever its connection');
        assert.match(api, /if \(post\.platform === 'youtube'\) \{\s*return publishYouTubePost\(/, 'a YouTube row goes to publishYouTubePost');
        assert.match(api, /WHERE id = \$1 AND creator_id = \$2 AND status IN \('PENDING', 'FAILED'\)/, 'and Publish now takes a PENDING or a FAILED one');
        const publish = readFileSync('src/services/youtubePublish.ts', 'utf8');
        assert.match(publish, /const \{ accessToken, connection \} = await getAccessToken\(post\.creator_id\);/, 'the token is fetched inside the try');
        assert.match(publish, /SET status = 'FAILED', error_log = \$2\s+WHERE id = \$1 AND status IN \('PUBLISHING', 'PENDING'\)/, 'and any error ends in FAILED');
        assert.match(readFileSync('src/services/youtubeConnections.ts', 'utf8'), /constructor\(message = 'YouTube is not connected for this account — connect it in Settings\.'\)/, 'with the sentence the article quotes');
    });

    it('is what the code does when Google refuses the login: the tokens, the channel name and its picture are deleted at once, the channel id stays', () => {
        const connections = readFileSync('src/services/youtubeConnections.ts', 'utf8');
        const start = connections.indexOf('export async function markConnectionInvalid');
        const invalid = connections.slice(start, connections.indexOf('async function writeRefreshed', start));
        assert.match(invalid, /SET status = 'invalid', last_error = \$2, access_token = NULL, access_expires_at = NULL,\s*refresh_token = NULL, refresh_expires_at = NULL, display_name = NULL, avatar_url = NULL,/);
        assert.doesNotMatch(invalid, /external_account_id/, 'and the channel id is not among them');
    });
});

// ─── 9. Joining a workspace ──────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — the setup a new workspace goes through', () => {
    it('is the order and the rules the code holds: About you and Your voice are required, Accounts is there only when the operator switched it on', () => {
        assert.deepEqual(WIZARD_STEPS.map((s) => s.id), ['about', 'voice', 'brand', 'connect', 'proof', 'done']);
        assert.deepEqual(WIZARD_STEPS.filter((s) => s.required).map((s) => s.id), ['about', 'voice']);
        assert.equal(stepsFor(NO_FLAGS).find((s) => s.id === 'connect')!.enabled, false, 'Accounts is off until the platform administrator switches it on');
        assert.equal(stepsFor({ connect: true }).find((s) => s.id === 'connect')!.enabled, true);
        for (const lang of LANGS) {
            const rows = listOf('onboarding', 'steps', lang, 'dl') as string[][];
            assert.equal(rows.length, WIZARD_STEPS.length, `${lang}: one row per step`);
            const required = lang === 'en' ? /^Required\./ : /^إلزامية\./;
            const optional = lang === 'en' ? /^Optional/ : /^اختيارية/;
            rows.forEach((row, i) => {
                const step = WIZARD_STEPS[i]!;
                if (step.id === 'done') return;
                assert.equal(required.test(row[1]!), step.required, `${lang}: ${step.id} ${step.required ? 'is' : 'is not'} required`);
                if (!step.required) assert.ok(optional.test(row[1]!), `${lang}: ${step.id} is optional`);
            });
        }
    });
});

describe('Help Center — the limits of the setup', () => {
    it('are the ones the code holds: 5 rounds of suggestions a day, 3 rounds of samples a day, 3 rewrites of a sample, 10 minutes for the test comment', () => {
        assert.equal(DRAFTS_PER_DAY, 5);
        assert.equal(PROOFS_PER_DAY, 3);
        assert.equal(REGENERATIONS_PER_CARD, 3);
        assert.match(readFileSync('dashboard/js/pages/welcome.js', 'utf8'), /CHECK_GIVE_UP_MS: 10 \* 60 \* 1000,/, 'the page waits 10 minutes for the comment');
        assert.ok(textOf('onboarding', 'draft', 'en').includes(`ask for suggestions ${DRAFTS_PER_DAY} times a day`));
        assert.ok(textOf('onboarding', 'draft', 'ar').includes(`يمكنك طلب الاقتراحات ${DRAFTS_PER_DAY} مرات في اليوم`));
        assert.ok(textOf('onboarding', 'samples', 'en').includes(`up to ${REGENERATIONS_PER_CARD} times, and samples can be written ${PROOFS_PER_DAY} times a day`));
        assert.ok(textOf('onboarding', 'samples', 'ar').includes(`حتى ${REGENERATIONS_PER_CARD} مرات، والعيّنات تُكتب ${PROOFS_PER_DAY} مرات في اليوم`));
        assert.ok(textOf('onboarding', 'accounts', 'en').includes('It waits for 10 minutes'));
        assert.ok(textOf('onboarding', 'accounts', 'ar').includes('وتنتظره 10 دقائق'));
    });
});

// ─── 10. The DM assistant ────────────────────────────────────────────────────────────────────────────────────────────

describe('Help Center — the DM assistant', () => {
    const has = (slug: string, id: string, lang: Lang, ...parts: string[]): void => {
        const text = textOf(slug, id, lang);
        for (const part of parts) assert.ok(text.includes(part), `${slug}#${id} (${lang}) says «${part}»`);
    };

    it('is what the code does about who it answers: nothing before a first save, and nothing while it is off, but the test box answers either way', () => {
        assert.deepEqual(decideAgent(null, false), { speak: false, reason: 'unconfigured' });
        assert.deepEqual(decideAgent({ is_active: false } as never, false), { speak: false, reason: 'disabled' });
        assert.equal(decideAgent({ is_active: false } as never, true).speak, true, 'the sandbox speaks while the switch is off');
        assert.equal(decideAgent(null, true).speak, true, 'and before anything was saved');
        const admin = readFileSync('src/routes/admin.ts', 'utf8');
        assert.match(admin, /VALUES \(\$1, false, \$2, ''\)\s*ON CONFLICT \(creator_id\) DO NOTHING/, 'a workspace the platform administrator creates starts with the assistant off');
        assert.equal(HISTORY_WINDOW, 8);
        assert.match(readFileSync('src/services/dmSales/turn.ts', 'utf8'), /export const SALES_HISTORY_WINDOW = 12;/);
        assert.match(readFileSync('src/webhook/messaging.ts', 'utf8'), /const DISCLOSURE_MAX_AGE_MS = 7 \* 24 \* 60 \* 60 \* 1000;/, 'the automated-reply line returns after 7 days');
        for (const lang of LANGS) has('dm-assistant', 'what', lang, lang === 'en' ? 'last 8 messages' : 'آخر 8 رسائل', lang === 'en' ? '12 for sales replies' : 'و12 في ردود المبيعات', lang === 'en' ? 'more than 7 days old' : 'أكثر من 7 أيام');
    });

    it('is what the code does about Sales replies: off for everybody to start, a test list of at most 20 ids of 5 to 32 digits', () => {
        assert.equal(DEFAULT_SALES_MODE, 'off');
        assert.deepEqual([...SALES_MODES], ['off', 'test', 'on']);
        assert.equal(MAX_TEST_SENDERS, 20);
        assert.ok(SENDER_ID.test('1'.repeat(5)) && SENDER_ID.test('1'.repeat(32)) && !SENDER_ID.test('1'.repeat(4)) && !SENDER_ID.test('1'.repeat(33)) && !SENDER_ID.test('12a45'));
        for (const lang of LANGS) {
            const labels = ['ai.salesOff', 'ai.salesTest', 'ai.salesOn'].map((key) => bold(label(lang, key)));
            // Spread into this realm's array: the article's own lists come from the page's `vm` context, and a deep equal compares prototypes.
            const rows = [...(listOf('dm-assistant', 'sales', lang, 'dl', 0) as string[][]).map((r) => r[0])];
            assert.deepEqual(rows, labels, `${lang}: the three states, in the screen's own words and order`);
            has('dm-assistant', 'sales', lang, lang === 'en' ? '(5 to 32 digits)' : '(من 5 إلى 32 رقماً)', lang === 'en' ? 'up to 20' : 'وحتى 20');
        }
    });

    it('is what the code does about the guard and the hand-over: two questions, 15 replies an hour, a second insult stops it', () => {
        assert.equal(MAX_QUALIFIER_TURNS, 2);
        assert.equal(MAX_AI_REPLIES_PER_HOUR, 15);
        assert.equal(MAX_ABUSE_STRIKES, 2);
        for (const lang of LANGS) {
            has('dm-assistant', 'sales', lang, lang === 'en' ? 'up to two questions' : 'حتى سؤالين', lang === 'en' ? '15 replies' : '15 رداً', lang === 'en' ? 'a second one stops the assistant' : 'والثانية توقف المساعد');
        }
        const price = readFileSync('src/services/dmSales/price.ts', 'utf8');
        assert.match(price, /if \(!isCalendarDate\(until\) \|\| todayIn\(now, timezone\) > until\) return null;/, 'a price is said only until its date has passed');
        assert.match(readFileSync('src/services/dmSales/link.ts', 'utf8'), /return `\$\{base\}\/r\/\$\{code\}`;/, 'the link is a tracked /r/ link');
        for (const lang of LANGS) assert.ok(textOf('dm-assistant', 'sales', lang).includes(bold(label(lang, 'tenantProfile.sales.f.price_valid_until'))), `${lang}: the price's date field, by its own name`);
    });

    it('is what the code does after a reply that could not be written: the customer gets one line, the conversation shows Needs you, and the assistant stays on', () => {
        const failure = readFileSync('src/services/dmSales/failureHandoff.ts', 'utf8');
        const start = failure.indexOf('async function stamp');
        const stamp = failure.slice(start, failure.indexOf('async function recordLine', start));
        assert.match(stamp, /SET stage = 'handoff', handoff_at = NOW\(\), handoff_reason = \$3/);
        assert.doesNotMatch(stamp, /is_bot_active/, 'it never pauses the bot');
        assert.match(readFileSync('src/webhook/messaging.ts', 'utf8'), /if \(dmReply\.kind === 'handoff'\) \{\s*await handOver\(\);/, 'the engine failing, with the fallback off, ends the same way');
        for (const lang of LANGS) {
            const text = textOf('dm-assistant', 'engine', lang);
            assert.ok(text.includes(bold(label(lang, 'inbox.needsYou'))), `${lang}: the Inbox label`);
            assert.ok(text.includes(bold(label(lang, 'ai.fallbackTitle'))) && text.includes(bold(label(lang, 'ai.engineProviders'))), `${lang}: the two switches, as the page names them`);
        }
    });

    it('is what the code does about the follow-up: one, after 240 minutes unless set, from 0 to 1,320, inside 23 hours', () => {
        assert.equal(FOLLOWUP_MINUTES_DEFAULT, 240);
        assert.equal(FOLLOWUP_MINUTES_MIN, 0);
        assert.equal(FOLLOWUP_MINUTES_MAX, 1320);
        assert.equal(MAX_FOLLOWUPS_PER_CONVERSATION, 1);
        assert.equal(FOLLOWUP_WINDOW_MS, 23 * 60 * 60 * 1000);
        for (const lang of LANGS) {
            has('dm-assistant', 'followup', lang, lang === 'en' ? '4 hours later (the default)' : 'بعد 4 ساعات (الافتراضي)', lang === 'en' ? 'from 0 to 1,320 minutes' : 'من 0 إلى 1320 دقيقة', lang === 'en' ? '240 by default' : 'والافتراضي 240', lang === 'en' ? 'after 23 hours' : 'بعد مرور 23 ساعة', lang === 'en' ? 'only one is ever sent per conversation' : 'ولا تُرسل إلا واحدة لكل محادثة');
            assert.ok(textOf('dm-assistant', 'followup', lang).includes(bold(label(lang, 'ai.salesFollowup'))), `${lang}: the field's own name`);
        }
    });

    it('is what the code does about the wording experiment: two or three variants, a name of 40, guidance of 300, a share of 0 to 100, percentages from 30 conversations', () => {
        assert.deepEqual([MIN_VARIANTS, MAX_VARIANTS, VARIANT_LABEL_MAX, VARIANT_TEXT_MAX, VARIANT_WEIGHT_MAX, MIN_VARIANT_SAMPLE], [2, 3, 40, 300, 100, 30]);
        for (const lang of LANGS) {
            const rows = listOf('dm-assistant', 'variants', lang, 'dl') as string[][];
            const desc = (key: string): string => rows.find((r) => r[0] === bold(label(lang, key)))![1]!;
            assert.ok(desc('ai.variantName').includes(lang === 'en' ? '40 characters' : '40 حرفاً'), `${lang}: name`);
            assert.ok(desc('ai.variantShare').includes(lang === 'en' ? 'from 0 to 100' : 'من 0 إلى 100'), `${lang}: share`);
            assert.ok(desc('ai.variantOpening').includes(lang === 'en' ? '300 characters' : '300 حرف'), `${lang}: opening`);
            assert.ok(desc('ai.variantCta').includes(lang === 'en' ? '300 characters' : '300 حرف'), `${lang}: offer`);
            has('dm-assistant', 'variants', lang, lang === 'en' ? 'until a variant has 30 conversations' : 'قبل أن تصل الصيغة إلى 30 محادثة', lang === 'en' ? 'at least two variants' : 'صيغتان على الأقل');
        }
    });

    it('is what the code does about ice breakers: 4 questions of 80 characters, a menu of 5 items of 30, seven answers to "what it asks", the owner only', () => {
        assert.deepEqual([ICE_BREAKER_MAX, ICE_BREAKER_QUESTION_MAX, MENU_ITEMS_MAX, MENU_TITLE_MAX], [4, 80, 5, 30]);
        const route = readFileSync('src/routes/iceBreakers.ts', 'utf8');
        assert.match(route, /const canAdminister = requireTenantRole\('owner'\);/, 'every route is the owner\'s');
        const ai = readFileSync('dashboard/js/pages/ai_settings.js', 'utf8');
        assert.match(ai, /canEditIceBreakers\(\) \{\s*const owner = [^;]*App\.canAdminister\(\);\s*return owner && this\.moduleOn\('dm_assistant'\);/, 'and the card is the owner\'s, on the DM assistant page');
        assert.doesNotMatch(readFileSync('dashboard/js/pages/settings.js', 'utf8'), /id: 'iceb', group:/, 'no longer a Settings card (U3)');
        for (const lang of LANGS) {
            const steps = listOf('dm-assistant', 'ice-breakers', lang, 'ol') as string[];
            const asks = TAP_CODES.map((code) => bold(label(lang, `iceb.tap.${code}`)));
            const at = (s: string): number => steps[1]!.indexOf(s);
            assert.ok(asks.every((s) => at(s) > -1), `${lang}: every answer, by the screen's name`);
            assert.deepEqual([...asks].sort((a, b) => at(a) - at(b)), asks, `${lang}: in the screen's order`);
            assert.ok(steps[0]!.includes(lang === 'en' ? `up to ${ICE_BREAKER_MAX} questions, each at most ${ICE_BREAKER_QUESTION_MAX} characters` : `حتى ${ICE_BREAKER_MAX} أسئلة، وطول كل سؤال ${ICE_BREAKER_QUESTION_MAX} حرفاً`), `${lang}: questions`);
            assert.ok(steps[2]!.includes(lang === 'en' ? `up to ${MENU_ITEMS_MAX} items, each title at most ${MENU_TITLE_MAX} characters` : `حتى ${MENU_ITEMS_MAX} عناصر، وعنوان كل عنصر ${MENU_TITLE_MAX} حرفاً`), `${lang}: menu`);
            assert.ok(textOf('dm-assistant', 'ice-breakers', lang).includes(bold(label(lang, 'nav.ai_settings'))), `${lang}: where to find it: the DM assistant page`);
        }
    });
});

// ─── 11. Which AI the product uses ───────────────────────────────────────────────────────────────────────────────────

describe('Help Center — which AI the product uses', () => {
    for (const lang of LANGS) {
        it(`no longer says all of it is Gemini, and points at where the other choices are (${lang})`, () => {
            const text = textOf('ai-usage', 'where', lang);
            assert.equal((lang === 'en' ? /All the AI in the product is/ : /كل الذكاء الاصطناعي في المنتج من/).test(text), false);
            for (const link of ['[[dm-assistant#engine]]', '[[monteur#settings]]', '[[infographics#who]]']) assert.ok(text.includes(link), `${lang}: ${link}`);
        });
    }
});

describe('Help Center — the Inbox badge is always on, and says how often it refreshes (R4-F1, HELP-L4)', () => {
    const app = readFileSync(join(process.cwd(), 'dashboard/js/app.js'), 'utf8');
    const ms = (name: string): number => Number(new RegExp(`${name}: (\\d+)`).exec(app)![1]);
    const minutes = (name: string): number => ms(name) / 60000;

    it('the poll the sentences describe: every 5 minutes (2 for a platform admin), only while the tab is visible, feeding the badge and the title', () => {
        assert.equal(minutes('ATTENTION_MS'), 5);
        assert.equal(minutes('ADMIN_STATUS_MS'), 2);
        assert.match(app, /attentionIntervalMs\(\) \{\s*return this\.isAdmin\(\) \? this\.ADMIN_STATUS_MS : this\.ATTENTION_MS;/);
        assert.match(app, /setInterval\(\(\) => \{\s*if \(document\.visibilityState === 'visible'\) this\.refreshAttention\(\);/);
        // The chrome starts the one poll for every session, and each answer sets the badge from the server's count; the badge moves the title.
        assert.match(app, /this\.renderIdentity\(\);[\s\S]{0,900}this\.startAttentionPoll\(\);/);
        assert.match(app, /applyAttention\(summary\) \{[\s\S]{0,300}this\.setInboxWaiting\(inbox\)/);
        assert.match(app, /setInboxWaiting\(count\) \{[\s\S]{0,1400}this\.applyDocumentTitle\(\);/);
    });

    it('notifications#in-app says the badge always works and when it refreshes, with the numbers the code has', () => {
        const en = textOf('notifications', 'in-app', 'en');
        const ar = textOf('notifications', 'in-app', 'ar');
        assert.match(en, /Inbox menu and Today always work/);
        assert.match(en, /browser tab’s title are set when any page opens, then again every 5 minutes \(every 2 minutes for a platform admin\) while the tab is open and visible/);
        assert.match(ar, /تعملان دائمًا/);
        assert.match(ar, /كل 5 دقائق \(وكل دقيقتين لمسؤول المنصة\) ما دام التبويب مفتوحًا ومرئيًا/);
    });

    it('getting-started#today names the Inbox badge only (the Scheduler has no badge), and says when the badge refreshes', () => {
        // There is no Scheduler badge: the one `.nav-count` that setInboxWaiting writes is on the Inbox item.
        assert.match(app, /setInboxWaiting\(count\) \{[\s\S]{0,300}\.nav-item\[data-page="inbox"\]/);
        for (const lang of ['en', 'ar'] as const) {
            const text = textOf('getting-started', 'today', lang);
            assert.equal(/Scheduler/.test(text) && /badge/.test(text.slice(text.indexOf('Scheduler') - 40, text.indexOf('Scheduler') + 20)), false);
            assert.equal(/شارة «الرسائل» وعلى «الجدولة»/.test(text), false);
        }
        const en = textOf('getting-started', 'today', 'en');
        assert.match(en, /from the same answer that sets the \*\*Inbox\*\* badge/);
        assert.match(en, /every 5 minutes \(every 2 minutes for a platform admin\) while the tab is open and visible/);
        assert.equal(/same number the \*\*Inbox\*\* badge shows/.test(en), false);
        assert.match(textOf('getting-started', 'today', 'ar'), /كل 5 دقائق \(وكل دقيقتين لمسؤول المنصة\) ما دام التبويب مفتوحًا ومرئيًا/);
    });

    it('no Help sentence promises a Scheduler badge', () => {
        for (const lang of LANGS) {
            const all = JSON.stringify(CONTENT.articles.map((a: Json) => a.sections.map((x: Json) => x.body[lang])));
            assert.equal(/Scheduler badge|badge on the Scheduler|شارة «الجدولة»|شارة الجدولة/i.test(all), false, lang);
        }
    });
});
