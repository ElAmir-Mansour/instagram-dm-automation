import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { pipeline } from 'node:stream/promises';
import { pool } from '../config/db.js';
import { contentRange, parseByteRange } from '../utils/byteRange.js';
import { isDiagnosticProbe } from '../utils/probe.js';
import {
    createLegacySession, createSession, describeSessionLifetime, requireAuth, createDownloadToken, consumeDownloadToken
} from '../middleware/auth.js';
import { getSessionDays } from '../services/onboardingSettings.js';
import {
    describeTelegramSettings, mergeTelegram, parseTelegramInput, readTelegramSettings, saveTelegramInput, sendTestMessage,
} from '../services/notify.js';
import { describeEmailSettings, mergeEmail, parseEmailInput, readEmailSettings, saveEmailInput, sendTestEmail } from '../services/notifyEmail.js';
import { PAGE_INBOX_APP_IDS, parseOwnerAppIds, readEchoSettings, saveEchoInput } from '../webhook/echo.js';
import axios from 'axios';
import {
    sendDirectMessage, publishFacebookCarousel, publishFacebookPost, publishInstagramCarousel, publishInstagramPost,
    API_VERSION, MediaProcessingTimeoutError, resumeInstagramContainer,
} from '../services/instagram.js';
import { DEFAULT_MODEL, resolveModel, starterPersona, SUPPORTED_MODELS } from '../services/ai.js';
import { DEFAULT_DM_ENGINE, DEFAULT_GEMINI_FALLBACK, DM_ENGINES, generateDmReply, isDmEngine, type DmEngine } from '../services/dmEngine.js';
import { describeDmAnswering } from '../services/dmAnswering.js';
import { resolveRoute } from '../services/aiProviders/route.js';
import { DEFAULT_SALES_MODE, isSalesMode, parseTestSenders, SALES_MODES, type SalesMode } from '../services/dmSales/mode.js';
import { FOLLOWUP_MINUTES_DEFAULT, FOLLOWUP_MINUTES_MAX, FOLLOWUP_MINUTES_MIN, followupMinutesInput } from '../services/dmSales/followup.js';
import { getFollowupMinutes } from '../services/dmSales/followupJob.js';
import { readVariantState, saveVariantConfig } from '../services/dmSales/variantStore.js';
import { loadMuseView, buildMuseView, museAuditDetail, parseMuseInput, saveMuseSettings } from '../services/perception/museSettings.js';
import {
    activeVariants, MAX_VARIANTS, MIN_VARIANTS, parseVariantConfig, VARIANT_IDS, VARIANT_LABEL_MAX, VARIANT_TEXT_MAX, VARIANT_WEIGHT_MAX,
} from '../services/dmSales/variants.js';
import { MIN_VARIANT_SAMPLE } from '../services/dmVariantFunnel.js';
import { sendError } from '../services/errorCodes.js';
import { profileContextOrLegacy } from '../services/profile/context.js';
import { assertDmSwitchOn, ProfileIncomplete, profileIncompleteBody } from '../services/profile/agentGate.js';
import {
    getActiveCreatorId, getTenant, getTenantId, resolveTenant, requireLiveSession,
    assertTenantAccess, listTenantsForSession, interactionsOwnedBy, invalidateTenantCache,
    requireTenantRole, MetaNotConnectedError, NOT_CONNECTED_MESSAGE, getPlatformOwnerId
} from '../services/tenant.js';
import { encryptSecret, decryptSecret, hashPassword, verifyPassword } from '../config/crypto.js';
import { pruneRateLimitData } from '../utils/rateLimiter.js';
import { runRetentionSweep } from '../services/retention.js';
import {
    describeInspection, inspectionStatus, isDebugTokenAnswer, noteMetaFailure, recheckTenantToken, TOKEN_CHECK_UNANSWERED_MESSAGE,
} from '../services/tokenHealth.js';
import { getTenantHealth, isMissingSchema, isMissingTable, MIGRATION_HINT } from '../services/health.js';
import { ATTENTION_MIGRATION_HINT, getAttention, isWorkerOfflineWithWork } from '../services/attention.js';
import {
    AUTO_ARCHIVE_DEFAULT_DAYS, AUTO_ARCHIVE_MAX_DAYS, AUTO_ARCHIVE_MIN_DAYS, getAutoArchive, runAutoArchiveSweep, saveAutoArchive, validDays,
} from '../services/autoArchive.js';
import { checkMacAlarms } from '../services/studio/macHealth.js';
import { actorFromSession, AUDIT_ACTIONS, writeAudit } from '../services/audit.js';
import { getMonteurSettings } from '../services/studio/settings.js';
import { MODULE_API_PREFIXES, readModules, refuseOffPlatforms, requireModule, type ModulesView } from '../services/modules.js';
import { passwordProblem } from '../services/adminGuards.js';
import { clearLoginFailures, clientIp, loginRetryAfter, recordLoginFailure } from '../services/loginThrottle.js';
import { queryOne } from '../db/query.js';
import type { ConversationPlatform, MessageSender, UserRow, ScheduledPostRow } from '../db/rows.js';
import { isKeywordMatchMode, KEYWORD_MATCH_MODES } from '../utils/arabic.js';
import { parseTryRequest, tryComment } from '../services/campaignTry.js';
import { FAILURE_TEXT_GROUPS, summariseFailures } from '../services/failureReasons.js';
import {
    classifyOutcome, expectedFailureSql, isOutcome, outcomeCountsSql, outcomeLateral, outcomeSql, readOutcomeCounts, successPercent,
} from '../services/outcomes.js';
import { tenantTimezone } from '../services/profile/timezone.js';
import { adIdOf, annotateMessages, conversationView, loadLinkClicks, loadMessageExtras, profileView } from '../services/inboxDetail.js';
import { adNamesFor } from '../services/ads/attribution.js';
import { readExtendedWindow } from '../services/ads/switches.js';
import { lastInboundOf, replyWindowClosed } from '../services/replyWindow.js';
import { loadAssistantState } from '../services/inboxAssistant.js';
import { loadDmFunnel, parseDmFunnelWindow } from '../services/dmFunnel.js';
import { refreshSenderProfile } from '../services/senderProfile.js';
import { drainWorker } from '../jobs/drain.js';
import { describeMonitoringSettings, recordDrainHeartbeat, saveMonitoringPingUrl, startDeadManPing } from '../services/monitoring.js';
import { describeError, log } from '../utils/log.js';
import { getMediaStore, MediaStorageUnavailableError, uploadIdFromSegment } from '../services/storage.js';
import { mediaClient } from '../utils/mediaClient.js';
import { StorageApiError } from '../services/supabaseStorage.js';
import { R2CounterError, R2LimitError, readR2Banner } from '../services/r2Usage.js';
import { runCopyBatch } from '../services/r2Copy.js';
import { checkR2Warnings } from '../services/r2Usage.js';
import { annotateMissingMedia, isTikTokPhotoType, validatePostMedia } from '../services/postMedia.js';
import adminRouter from './admin.js';
import invitesRouter from './invites.js';
import { accountRouter } from './account.js';
import { teamRouter } from './team.js';
import { tiktokPublicRouter, tiktokRouter } from './tiktok.js';
import { youtubePublicRouter, youtubeRouter } from './youtube.js';
import { whatsappRouter } from './whatsapp.js';
import { sendWhatsAppReply } from '../services/channels/send.js';
import { TEXT_BODY_MAX } from '../webhook/whatsappPayload.js';
import { metaPublicRouter, metaRouter } from './meta.js';
import { purgeOAuthStates } from '../services/oauthState.js';
import { publishYouTubePost } from '../services/youtubePublish.js';
import { refreshAllYouTubeConnections } from '../services/youtubeConnections.js';
import { recheckAllMetaTokens } from '../services/metaTokenRecheck.js';
import { checkMetaWebhooks, readWebhookSummary } from '../services/metaWebhooks.js';
import { checkYouTubeVisibility } from '../services/youtubeVisibility.js';
import { refreshAllWhatsAppConnections } from '../services/whatsappHealth.js';
import { studioRouter, studioWorkerRouter } from './studio.js';
import {
    publishTikTokPost, reconcileTikTokPosts, TikTokInboxFullError, validateTikTokInboxOptions, validateTikTokOptions,
} from '../services/tiktokPublish.js';
import {
    APP_SETTING_KEYS, describeSiteSettings, getPublicBaseUrl, getTikTokPostingFlags, normaliseContactEmail,
    normaliseIsoDay, normaliseWhatsappNumber, setSetting,
} from '../services/appSettings.js';
import { whatsappUrl } from '../services/publicPages.js';
import { isMetaUnavailable, metaErrorCode, metaErrorSubcode, metaHttp } from '../services/http.js';
import { postModeFor } from './tiktok.js';
import { getConnection as getTikTokConnection, refreshAllConnections } from '../services/tiktokConnections.js';
import { formatPublishedIds, publishedPlatforms } from '../services/publishedIds.js';
import { queueFirstComments, retryFirstComment, validateFirstComment, COMMENT_PLATFORMS, COMMENT_KINDS, stateKeyOf, type CommentKind, type CommentPlatform } from '../services/firstComment.js';
import { getPostComments, savePostComments, validateCommentSkip, validatePostComments, COMMENT_TEXT_MAX, DEFAULT_CTA_KEYWORD, DEFAULT_CTA_PLAIN } from '../services/postComments.js';
import { droppedLeversNote, reachOptionsFor, sendsMetaOptions, validateMetaOptions } from '../services/metaOptions.js';
import type { DroppedReachOption } from '../services/instagram.js';
import { growthRouter } from './growth.js';
import { knowledgeRouter } from './knowledge.js';
import { profileRouter } from './profile.js';
import { iceBreakersRouter } from './iceBreakers.js';
import { notifyRouter } from './notify.js';
import { goLiveRouter } from './goLive.js';
import { activationTap } from '../services/activation.js';
import { museLibraryRouter } from './museLibrary.js';
import { queueNewReelsForMemoryTenants } from '../services/perception/reelLibrary.js';
import { adsRouter } from './ads.js';
import { syncAllBoosts } from '../services/adBoosts.js';
import { runGuard } from '../services/ads/guard.js';
import { sweepLeads } from '../services/ads/leads.js';
import { runAdsHealth } from '../services/ads/health.js';
import { sweepWriting } from '../services/explainers/writing.js';
import { expireProposals } from '../services/ads/proposals/store.js';
import { runDailyReview } from '../services/ads/proposals/service.js';
import { drainAdsOps } from '../services/ads/ops.js';
import { evaluateDueRules } from '../services/ads/rulesWiring.js';
import { pollStudies } from '../services/ads/studies.js';
import { studyPorts } from '../services/ads/studiesPorts.js';
import { syncAllAds, syncDailyAds } from '../services/ads/sync.js';
import { onboardingRouter } from './onboarding.js';
import { describeOnboardingBrief } from '../services/onboardingWizard.js';
import { onboardingDraftsRouter } from './onboardingDrafts.js';
import { sweepDrafts } from '../services/onboarding/drafts.js';
import { syncAllTenants } from '../services/growth/sync.js';
import { sweepDeadline, sweepMonteur, type MonteurSweepResult } from '../services/monteur/sweep.js';


const router = Router();

/**
 * Constant-time string comparison.
 *
 * Hashing both sides first means `timingSafeEqual` always gets two equal-length buffers —
 * it throws on a length mismatch, and the length of the thrown-vs-returned path is itself
 * an oracle for the secret's length.
 */
function secretEquals(a: string, b: string): boolean {
    return crypto.timingSafeEqual(
        crypto.createHash('sha256').update(a).digest(),
        crypto.createHash('sha256').update(b).digest()
    );
}

// ─── Security headers ───────────────────────────────────────────────────────
// Mounted in src/index.ts. They cannot live in vercel.json: that file is still on the legacy
// `builds` + `routes` schema, which rejects a `headers` key outright.

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
    // `'unsafe-inline'` is here only because the dashboard renders inline onclick handlers
    // (dashboard/js/pages/campaigns.js, activity.js). Drop it from script-src once those
    // become delegated listeners — the rest of the policy already holds without it.
    res.setHeader('Content-Security-Policy', [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
        // fonts.googleapis.com and fonts.gstatic.com were dropped here when the HIG pass
        // removed the webfont: typography is the -apple-system stack now, and the one font
        // that is downloaded, the display face, is a same-origin file under /brand that
        // font-src 'self' below already allows. A CSP allowance nothing needs is not harmless - it is a
        // hole left open for whatever is injected next, and it is exactly the kind of thing
        // that silently outlives the feature that justified it.
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
        "font-src 'self' data:",
        // Post previews are served straight off Meta's CDN, whose hostnames rotate.
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob: https:",
        // The ad builder (A5) uploads a video straight to Supabase Storage or Cloudflare R2 through a signed URL (Vercel's 4.5 MB body limit), and shows
        // Meta's own ad previews, which are iframes on www.facebook.com. Nothing else is framed or fetched cross-origin.
        "connect-src 'self' https://*.supabase.co https://*.r2.cloudflarestorage.com",
        "frame-src https://www.facebook.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join('; '));
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
}

// ─── Auth ───────────────────────────────────────────────────────────────────

/**
 * The tenant a freshly logged-in user starts in.
 *
 * Their first membership, ordered so it is the same one every time. A platform_admin may hold
 * no memberships at all — they can see every tenant — so they fall back to whichever creator
 * is active, and switch from there via /auth/switch-tenant.
 */
async function initialTenantFor(userId: string, role: string): Promise<string | null> {
    const res = await pool.query(
        `SELECT creator_id FROM memberships WHERE user_id = $1 ORDER BY created_at, creator_id LIMIT 1`,
        [userId]
    );
    if (res.rows[0]?.creator_id) return res.rows[0].creator_id;
    return role === 'platform_admin' ? getActiveCreatorId() : null;
}

router.post('/auth/login', async (req, res) => {
    const ip = clientIp(req);
    const retryAfter = loginRetryAfter(ip);
    if (retryAfter > 0) {
        res.setHeader('Retry-After', String(retryAfter));
        res.status(429).json({ error: `Too many login attempts. Try again in ${retryAfter}s.` });
        return;
    }

    const { email, password, keepSignedIn } = req.body;
    const dashboardPassword = process.env.DASHBOARD_PASSWORD;

    // ── User account login ──────────────────────────────────────────────────
    // Only when an email is actually supplied. Everything below this block is the original
    // shared-password path, untouched: it is the operator's only way in and predates user
    // accounts entirely, so it keeps working exactly as before.
    if (typeof email === 'string' && email.trim()) {
        try {
            const userRes = await pool.query(
                `SELECT id, password_hash, role, token_version, is_active
                   FROM users WHERE lower(email) = lower($1)`,
                [email.trim()]
            );
            const user = userRes.rows[0];

            // One message for "no such user", "wrong password" and "disabled account" — the
            // distinction is free account enumeration otherwise. The throttle counts all three.
            const ok = user && user.is_active
                && typeof password === 'string'
                && await verifyPassword(password, user.password_hash);

            if (!ok) {
                recordLoginFailure(ip);
                res.status(401).json({ error: 'Invalid email or password.' });
                return;
            }

            clearLoginFailures(ip);

            const tenantId = await initialTenantFor(user.id, user.role);
            // "Keep me signed in": the operator's setting (Settings → Onboarding, 30 days by default), for a user account only.
            // A platform admin's session stays at 24 hours whatever the form says: it reaches every tenant.
            const ttlMs = keepSignedIn === true && user.role !== 'platform_admin'
                ? (await getSessionDays()) * 24 * 60 * 60 * 1000
                : undefined;
            const token = createSession({
                userId: user.id,
                role: user.role === 'platform_admin' ? 'platform_admin' : 'user',
                tenantId,
                tokenVersion: user.token_version,
            }, { ttlMs });

            await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

            // `token` and `expiresIn` are what the dashboard reads; the rest is additive.
            res.json({ token, expiresIn: describeSessionLifetime(ttlMs), userId: user.id, role: user.role, tenantId });
        } catch (err) {
            log('error', 'api.login_failed', describeError(err));
            res.status(500).json({ error: 'Login failed.' });
        }
        return;
    }

    if (!dashboardPassword) {
        log('error', 'auth.dashboard_password_unset');
        res.status(500).json({ error: 'Dashboard authentication is not configured.' });
        return;
    }

    if (typeof password !== 'string' || !secretEquals(password, dashboardPassword)) {
        recordLoginFailure(ip);
        res.status(401).json({ error: 'Invalid password.' });
        return;
    }

    clearLoginFailures(ip);

    try {
        // createSession throws when a signing secret is missing rather than falling back to a
        // published default. Keep that a JSON 500 — the dashboard only parses JSON.
        //
        // This is the pre-tenancy shared-password login. It mints a platform_admin session
        // bound to whichever creator is active, which is exactly what every call site used to
        // assume implicitly. Once user accounts exist this becomes one of two login paths,
        // not the only one.
        const tenantId = await getActiveCreatorId();
        const token = createLegacySession(tenantId);
        res.json({ token, expiresIn: '24h' });
    } catch (err) {
        log('error', 'api.legacy_login_failed', describeError(err));
        res.status(500).json({ error: 'Dashboard authentication is not configured.' });
    }
});

// ─── Scheduled / machine-triggered endpoints ────────────────────────────────

/**
 * Shared bearer guard for the endpoints a scheduler calls.
 *
 * Returns false having already answered, so callers read as `if (!requireCronSecret(...))
 * return;`. Extracted when the drain endpoint arrived: two copies of a fail-closed auth check
 * is one copy too many, and this is the guard whose earlier `if (cronSecret && ...)` form
 * skipped itself entirely when the variable was unset.
 */
function requireCronSecret(req: Request, res: Response, route: string): boolean {
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret) {
        log('error', 'cron.secret_missing', { route });
        res.status(500).json({ error: 'CRON_SECRET not configured.' });
        return false;
    }

    // Header only: a ?token= variant ends up in Vercel's access logs for their whole retention.
    const authHeader = req.headers['authorization'];
    if (typeof authHeader !== 'string' || !secretEquals(authHeader, `Bearer ${cronSecret}`)) {
        // See src/utils/probe.ts: a label for diagnose.mjs's own guard probe, never an
        // authorisation input — this rejection has already happened.
        log('warn', 'cron.unauthorized', { route, probe: isDiagnosticProbe(req) });
        res.status(401).json({ error: 'Unauthorized cron request.' });
        return false;
    }

    return true;
}

/**
 * Shape the drain endpoint's response from two independent outcomes.
 *
 * Pure, and separate from the route, because the interesting behaviour is not the draining —
 * it is what happens when one half fails. Two rules, both of which matter to whatever is
 * calling this on a schedule:
 *
 *   1. **500 only when BOTH halves failed.** A partial success is a 200 with the failure
 *      named. The scheduler's alerting is an assertion on the HTTP status
 *      (.github/workflows/drain.yml), so returning 500 because the publish sweep broke would
 *      throw away the fact that the job queue drained fine — and vice versa.
 *   2. **A failure is always named in the body.** A 200 that silently omits the error would
 *      be exactly the invisible failure this project keeps being bitten by: the scheduler
 *      would go green forever while half the work never ran.
 *
 * The Monteur's pick sweep (MONTEUR.md §6) is a third outcome that never moves the status: it
 * runs last, spends Gemini, and must not turn a drain whose queue and publishes worked into a
 * red run, nor rescue one where both failed. It is reported in the body either way, and a
 * failure of it by name (`monteurError`).
 */
export function composeDrainResponse(
    jobs: Awaited<ReturnType<typeof drainWorker>> | null,
    jobsError: string | null,
    publish: PublishSweepResult | null,
    publishError: string | null,
    monteur: { result: MonteurSweepResult | null; error: string | null } | null = null
): { status: number; body: Record<string, unknown> } {
    const monteurPart = monteur
        ? { monteur: monteur.result, ...(monteur.error ? { monteurError: monteur.error } : {}) }
        : {};
    if (jobsError && publishError) {
        return { status: 500, body: { error: 'Drain failed.', jobsError, publishError, ...monteurPart } };
    }
    return {
        status: 200,
        body: {
            ...(jobs ?? {}),
            publish,
            ...(jobsError ? { jobsError } : {}),
            ...(publishError ? { publishError } : {}),
            ...monteurPart,
        },
    };
}

/**
 * Drain the job queue.
 *
 * This is the endpoint that makes the queue real. `vercel.json` can only schedule one cron a
 * day on the Hobby plan, which is why `scheduled_time` is effectively day-granular despite a
 * minute-precision UI — but nothing stops an *external* scheduler (QStash, GitHub Actions,
 * cron-job.org, an uptime pinger) calling this every minute with the same bearer token. Doing
 * so costs nothing here and is the single change that takes the architecture from
 * "opportunistic" to "durable": see ARCHITECTURE.md, stage 2.
 *
 * Idempotent and safe to call concurrently — the claim is atomic via the `status = 'pending'`
 * guard on the claiming UPDATE (not `FOR UPDATE SKIP LOCKED`, which Postgres rejects
 * alongside a window function — see src/jobs/queue.ts),
 * so two overlapping callers split the work rather than duplicating it.
 */
router.get('/jobs/drain', async (req, res) => {
    if (!requireCronSecret(req, res, '/api/jobs/drain')) return;
    const startedAt = Date.now();

    // The heartbeat an external monitor reads through /health (src/services/monitoring.ts): one cheap write at most a minute, never throws.
    await recordDrainHeartbeat();

    // The queue drain and the publish sweep are independent, and are kept independent
    // deliberately: they fail for unrelated reasons (Gemini vs Meta publishing), and one
    // throwing must not discard what the other already did. So each is caught on its own and
    // the response reports both outcomes rather than the first failure.
    let jobs: Awaited<ReturnType<typeof drainWorker>> | null = null;
    let jobsError: string | null = null;
    try {
        jobs = await drainWorker();
    } catch (err) {
        jobsError = err instanceof Error ? err.message : String(err);
        log('error', 'job.drain_endpoint_failed', describeError(err));
    }

    // Why the publish sweep runs here as well as on the daily cron: `vercel.json` allows one
    // cron a day on the Hobby plan, so a post scheduled for 15:15 waited for the next
    // midnight UTC. This endpoint runs about every 4 minutes (the Heroku worker), so calling the sweep from it is
    // what finally makes the dashboard's minute picker close to honest. Safe to run from two
    // schedules at once because the claim is atomic.
    let publish: PublishSweepResult | null = null;
    let publishError: string | null = null;
    try {
        publish = await publishDuePosts();
    } catch (err) {
        publishError = err instanceof Error ? err.message : String(err);
        log('error', 'cron.publish_error', describeError(err));
    }

    // TikTok answers asynchronously, so a drain also asks after uploads TikTok has not
    // finished with. Cannot throw, and bounded to a handful of status calls.
    const tiktok = await reconcileTikTokPosts();

    // The monthly ad spending cap, after switch-on (src/services/ads/guard.ts): at most once an hour per tenant (every 10 minutes while a
    // check is failing), every active campaign in the ad account is paused once the month reaches the owner's cap. It stops at the drain's
    // deadline, alerts when it pauses, and alerts when it has not managed a check for two hours. Fail-soft and silent with no ads tenant.
    try {
        const caps = await runGuard({ deadline: sweepDeadline(startedAt) });
        if (caps.paused > 0 || caps.failed > 0 || caps.blind > 0 || caps.stoppedAtDeadline) log('info', 'ads.cap_sweep', { ...caps });
    } catch (err) {
        log('error', 'ads.cap_sweep_failed', describeError(err));
    }

    // The ads write queue, then the stored copy (src/services/ads/ops.ts, sync.ts): queued changes are sent in order within Meta's limits
    // (a button press tries inline first; this is the backstop and what runs a change that had to wait), then each enabled tenant's
    // campaigns are read once an hour and today's results every 4 hours. After the guard, so the guard is never starved of points. Both
    // stop at the drain's deadline and never throw.
    // The owner's rules (src/services/ads/rules.ts), each about once an hour: pause / lower / notify are enqueued here and sent by the
    // queue just below; raises and resumes become proposals. After the guard (the hard cap comes first), before the queue (so a rule's
    // pause goes out in this same run). Never throws; stops at the deadline.
    try {
        const rules = await evaluateDueRules(sweepDeadline(startedAt));
        if (rules.rules > 0) log('info', 'ads.rules_sweep', { ...rules });
    } catch (err) {
        log('error', 'ads.rules_sweep_failed', describeError(err));
    }

    try {
        const ops = await drainAdsOps(sweepDeadline(startedAt));
        if (ops.ran > 0 || ops.reaped > 0) log('info', 'ads.ops_drain', { ...ops });
        const sync = await syncAllAds(sweepDeadline(startedAt));
        if (sync.structure > 0 || sync.today > 0 || sync.failed > 0) log('info', 'ads.sync_sweep', { ...sync });
        // Split tests (studies.ts): a finished create takes Meta's id; a running test's result is read every 6 h and once more half a day
        // after it ends, which opens the keep-the-winner proposal. Meta is only read for running tests.
        const studies = await pollStudies(studyPorts, sweepDeadline(startedAt), (row, err) => log('warn', 'ads.study_poll_failed', { creator_id: row.creatorId, study_id: row.id, ...describeError(err) }));
        if (studies.checked > 0 || studies.failed > 0) log('info', 'ads.study_sweep', { ...studies });
    } catch (err) {
        log('error', 'ads.ops_sync_sweep_failed', describeError(err));
    }

    // Lead ads (A10, src/services/ads/leads.ts): the retention sweep (answers past the tenant's period are deleted, a count stays), then the
    // 6-hourly catch-up of leads a missed notification would lose, for tenants with a lead_ads sign-off only. Never throws.
    const leads = await sweepLeads(new Date(), sweepDeadline(startedAt));
    if (leads.purged > 0 || (leads.catchUp && (leads.catchUp.stored > 0 || leads.catchUp.failed > 0))) log('info', 'ads.leads_sweep', { purged: leads.purged, ...leads.catchUp });

    // Where Meta sends each kind of event (src/services/metaWebhooks.ts): the Meta app's subscriptions are read at most once an hour (a held-back run is one settings
    // read), the answer is stored for the dashboard's banners, and the owner is told once a day per problem when events that matter go to another website. A Meta app
    // delivers each event type to ONE address, so another project that uses it can take Instagram away while every connection still reads "Connected". Never throws.
    try {
        await checkMetaWebhooks();
    } catch (err) {
        log('error', 'meta.webhooks_sweep_failed', describeError(err));
    }

    // The Monteur's sweep, LAST (MONTEUR.md §6): auto mode's approvals, at most one video's three
    // Gemini calls, and the Analyst when a tenant's lessons are due, within what is left of this invocation. Its
    // outcome is its own — composeDrainResponse never lets it move the status.
    let monteur: MonteurSweepResult | null = null;
    let monteurError: string | null = null;
    try {
        monteur = await sweepMonteur({ deadline: sweepDeadline(startedAt) });
    } catch (err) {
        monteurError = err instanceof Error ? err.message : String(err);
        log('error', 'monteur.sweep_failed', describeError(err));
    }

    // Claude on the Mac and its worker (src/services/studio/macHealth.ts): while Claude is signed out, one tiny probe every half hour finds out when it is
    // over; and the owner is emailed once a day per problem (signed out; the worker offline with work waiting). One settings read when all is well. Never throws.
    try {
        const mac = await checkMacAlarms({
            baseUrl: await getPublicBaseUrl(null),
            offline: async () => {
                const owner = await getPlatformOwnerId();
                return owner ? isWorkerOfflineWithWork(owner) : false;
            },
        });
        if (mac.probe === 'queued' || mac.alerted.length > 0) log('info', 'mac.alarm_sweep', { probe: mac.probe, alerted: mac.alerted.join(',') });
    } catch (err) {
        log('error', 'mac.alarm_sweep_failed', describeError(err));
    }

    // Cloudflare R2 (src/services/r2Copy.ts, r2Usage.ts), after everything else so it only ever uses what is left: a batch of "Copy existing files to R2"
    // (at most 25 s and 150 MB a call; a no-op unless the owner asked) and the once-a-day email when a free-tier limit is at 80%. Neither throws.
    try {
        const copied = await runCopyBatch({ deadline: Math.min(Date.now() + 25_000, startedAt + 240_000) });
        if (copied.copied > 0 || copied.stoppedBecause || copied.done) log('info', 'media.r2_copy_sweep', { copied: copied.copied, skipped: copied.skipped, done: copied.done });
    } catch (err) {
        log('error', 'media.r2_copy_sweep_failed', describeError(err));
    }
    await checkR2Warnings();

    const { status, body } = composeDrainResponse(jobs, jobsError, publish, publishError, { result: monteur, error: monteurError });
    // The dead-man ping, after a good run only: started under waitUntil, never awaited, never throws (at most once every 5 minutes, and only when
    // the platform admin saved a URL). A drain that failed outright sends none, so the check goes late and the owner is emailed.
    if (status === 200) startDeadManPing();
    res.status(status).json(status === 200 ? { ...body, tiktok } : body);
});

/**
 * The profile drafts' backstop (docs/onboarding/03 §4, P24): advance the drafts nobody is working on. A draft is moved on first by
 * whoever asks (the admin's create, the wizard's poll); this finds the ones whose invocation was lost, whose back-off is over or that
 * nobody opened. `heroku-worker/worker.mjs` calls it in its own loop, every 15 minutes.
 *
 * Guarded exactly like `/api/jobs/drain` (the same `requireCronSecret`: Bearer `CRON_SECRET`, fail closed), and NOT part of it: a
 * draft takes minutes, the drain's queue gets 45 s and its publishes and sweeps share the rest, so sharing the call would make the queue
 * wait on a model. POST, because it changes state; the spec's GET would let a link prefetcher start spending.
 */
router.post('/onboarding/drafts/sweep', async (req, res) => {
    if (!requireCronSecret(req, res, '/api/onboarding/drafts/sweep')) return;
    try {
        res.status(200).json(await sweepDrafts());
    } catch (err) {
        log('error', 'onboarding.sweep_endpoint_failed', describeError(err));
        res.status(500).json({ error: 'Draft sweep failed.' });
    }
});

// ─── Cron: Publish Scheduled Posts ──────────────────────────────────────────

// `publishedPlatforms` / `formatPublishedIds` — the `FB:… | IG:…` bookkeeping, and the incident
// it exists for — live in src/services/publishedIds.ts, so the Growth sync can read them too.
// Re-exported here, where every existing caller and test imports them from.
export { formatPublishedIds, publishedPlatforms };

/**
 * A scheduled post's target platforms, validated against what this service can actually do.
 *
 * `publishFacebookPost` throws on `post_type: 'story'` — Facebook Page stories need the
 * two-step /photo_stories + /video_stories upload, which is not implemented — and on
 * `platform: 'both'` Facebook runs first, so a story scheduled for both platforms fails at
 * Facebook and never reaches Instagram, where it would have worked. Rejecting the combination
 * at create time says so once, to the person who can fix it, instead of once a day in a cron
 * log nobody reads.
 */
export function unsupportedPlatformCombination(platform: unknown, postType: unknown): string | null {
    if (!isMetaPlatform(platform) && platform !== 'tiktok' && platform !== 'youtube') {
        // Before the dispatcher failed closed, an unknown platform was accepted here and then
        // marked PUBLISHED by the sweep without going anywhere.
        return `Unknown platform "${String(platform)}".`;
    }
    if (postType === 'story' && (platform === 'facebook' || platform === 'both')) {
        return 'Facebook Page stories are not supported — this service has no /photo_stories or /video_stories upload. Schedule a story for Instagram only.';
    }
    if (platform === 'tiktok' && postType !== 'video' && !isTikTokPhotoType(postType)) {
        return 'TikTok posts must be a video, a photo or a carousel of photos.';
    }
    if (platform === 'youtube' && postType !== 'video') {
        return 'YouTube posts must be a video (a Short).';
    }
    return null;
}

/**
 * The same check, for an edit rather than a create.
 *
 * `PUT /posts/scheduled/:id` had no equivalent of the create-time guard, so the exact
 * combination that guard exists to refuse could be assembled in two steps: create an
 * `instagram` + `story` post, then change it to `platform: 'both'`. The edit was accepted and
 * the failure arrived at the cron, in a log nobody reads, instead of in the form, in front of
 * the person who could fix it.
 *
 * The check has to run against the EFFECTIVE combination, which is why this exists as its own
 * function rather than as a second call to the one above: the UPDATE is a row of
 * `COALESCE($n, column)`, so a PUT that sends only `platform` still has a `post_type` — the
 * one already on the row. Checking the body alone would let exactly the two-step edit through
 * that the bug is made of.
 */
export function unsupportedAfterEdit(
    patch: { platform?: unknown; post_type?: unknown },
    current: { platform: unknown; post_type: unknown }
): string | null {
    // `??`, matching COALESCE: null and undefined both mean "leave it alone", and anything
    // else — including a value the create-time guard would also refuse — is the new value.
    return unsupportedPlatformCombination(
        patch.platform ?? current.platform,
        patch.post_type ?? current.post_type
    );
}

/**
 * Split the due-posts query into what may publish and what must be held.
 *
 * Extracted so the rule can be exercised without a database, because the rule is the entire
 * bug: the join that feeds it had no `is_active` filter, while the webhook path has always had
 * one (`getCreatorByPageId`). Switching a tenant off therefore stopped their auto-replies and
 * left their scheduler running — posts kept going out on live Instagram and Facebook accounts
 * belonging to a client the operator had deliberately disconnected.
 *
 * `is_active === true` rather than a truthiness test on purpose. The column is `NOT NULL`, but
 * this function is fed `pool.query` rows, which are `any`: a query that forgets to select the
 * column would hand every row `undefined`, and a truthy test would then hold EVERY tenant's
 * posts — failing in the safe direction, but silently and completely. An explicit comparison
 * makes that mistake visible the first time it happens instead of at the next publish.
 */
export function splitDueByTenantActivity<T extends { creator_id?: string | null; is_active?: boolean }>(
    rows: T[]
): { due: T[]; held: T[] } {
    const due: T[] = [];
    const held: T[] = [];
    for (const row of rows) (row.is_active === true ? due : held).push(row);
    return { due, held };
}

/** What one publish sweep did. */
export interface PublishSweepResult {
    due: number;
    claimed: number;
    published: string[];
    /**
     * Posts that came due for a tenant whose `is_active` is false. Held, not published and
     * not cancelled — the rows stay `PENDING`, so re-enabling the tenant resumes them.
     *
     * Reported rather than merely filtered, because a number that only ever appears as an
     * absence is a number nobody sees. This is the field the drain and cron responses carry,
     * and it is the reason `cron.publish_held_inactive` is a `warn` and not a `debug`.
     */
    heldForInactiveTenant: number;
}

/**
 * The `scheduled_posts` columns `attemptPublish` needs — a `Pick<>` of `ScheduledPostRow`, per
 * the convention in `src/db/rows.ts`: it says exactly what the function reads. Both real
 * callers select more than this and simply pass the wider row through, which is fine — a
 * wider object always satisfies a narrower parameter type.
 */
type PublishTarget = Pick<
    ScheduledPostRow,
    'id' | 'platform' | 'post_type' | 'caption' | 'media_url' | 'cover_url' | 'published_post_id'
> & {
    media_urls?: ScheduledPostRow['media_urls'];
    meta_options?: ScheduledPostRow['meta_options'];
    /** `IGC:<container id>` while Instagram is still processing an earlier attempt's video. */
    external_publish_id?: ScheduledPostRow['external_publish_id'];
    attempts?: ScheduledPostRow['attempts'];
    /** v61. Posted under the post once it is live (`queueFirstComments`); absent or empty means none. */
    first_comment?: ScheduledPostRow['first_comment'];
    /** v63. This post's own call to action, its DM keyword and the automatic comments it turns off; the workspace's settings fill the rest at publish time. */
    comment_cta?: ScheduledPostRow['comment_cta'];
    comment_keyword?: ScheduledPostRow['comment_keyword'];
    comment_skip?: ScheduledPostRow['comment_skip'];
    creator_id?: ScheduledPostRow['creator_id'];
};

/**
 * The creator fields `attemptPublish` needs to reach Meta. `id` is nullable here — unlike
 * `CreatorRow.id` — because `publishDuePosts()`'s join never selects `creators.id` on its own,
 * only `scheduled_posts.creator_id` (via `s.*`), and that FK is itself nullable in the schema.
 * `page_access_token` is still encrypted; `attemptPublish` is what decrypts it. Null (v34) is a tenant with no Meta
 * connection: a Meta row for it fails closed with `NOT_CONNECTED_MESSAGE` instead of reaching Meta with an empty token.
 */
type PublishCreator = {
    id: string | null;
    page_access_token: string | null;
    instagram_page_id: string | null;
    facebook_page_id: string | null;
};

/**
 * Thrown by `attemptPublish` when a platform publish fails, after it has already written the
 * partial-aware FAILED row. Carries `fbId`/`igId` — whatever DID go live before the failure —
 * so a caller does not have to re-derive them for its own logging or HTTP response, plus
 * `code`/`response` lifted off the original Graph/axios error so a caller's `describeError()`
 * still surfaces `meta_code`/`meta_message`/`http_status` exactly as it did when that error
 * reached the log line directly, before this wrapper existed.
 */
export class PublishAttemptError extends Error {
    fbId: string | null;
    igId: string | null;
    code?: unknown;
    response?: unknown;

    constructor(message: string, fbId: string | null, igId: string | null, original?: unknown) {
        super(message);
        this.name = 'PublishAttemptError';
        this.fbId = fbId;
        this.igId = igId;
        if (original instanceof Error) {
            const anyOriginal = original as unknown as Record<string, unknown>;
            if (anyOriginal['code'] !== undefined) this.code = anyOriginal['code'];
            if (anyOriginal['response'] !== undefined) this.response = anyOriginal['response'];
        }
    }
}

/**
 * Instagram was still processing the video when the poll budget ran out. Not a failure: the row
 * is PENDING again with the container saved as `IGC:<id>` (and whatever already went live kept in
 * `published_post_id`), and the next sweep publishes that same container, uploading nothing twice.
 * Measured 2026-09-26: 10 MB reels outlast the 25 s budget, then finish within a minute or two.
 */
export class InstagramProcessingHeldError extends PublishAttemptError {}

/** The `external_publish_id` prefix for a Meta row's Instagram container that is still processing. */
export const IG_CONTAINER_PREFIX = 'IGC:';
/** Sweeps a still-processing reel is given before it is failed: at the worker's minute, about 15 minutes. */
export const IG_PROCESSING_MAX_ATTEMPTS = 15;

/** The container id an earlier attempt left processing, or null. */
export function savedIgContainer(externalPublishId: unknown): string | null {
    return typeof externalPublishId === 'string' && externalPublishId.startsWith(IG_CONTAINER_PREFIX)
        ? externalPublishId.slice(IG_CONTAINER_PREFIX.length) || null
        : null;
}

/**
 * Publish whatever platforms a post is still missing, and record the outcome.
 *
 * Extracted from `publishDuePosts()`'s loop body so `POST /posts/scheduled/:id/publish-now`
 * can share it instead of re-implementing it — re-implementing it is exactly how the
 * create-with-`publish_now` branch went wrong: it started `fbId`/`igId` at `null`
 * unconditionally, with no knowledge of what the ORIGINAL row had already published, so a
 * second "Publish now" click on a `platform: 'both'` post where Facebook had already succeeded
 * republished Facebook too. Same pattern as `publishDuePosts` itself, which was "Extracted from
 * `/api/cron/publish` so that `/api/jobs/drain` can call it too" — one more caller.
 *
 * Callers must claim the row first (flip it to `PUBLISHING`, typically with an atomic
 * `UPDATE ... WHERE status IN (...)`) — this function has no way to know which claim query is
 * right, because the two current callers claim differently: a sweep of every due row vs. one
 * row scoped to a tenant. It DOES own the terminal write: `PUBLISHED` with both ids on full
 * success, or `FAILED` with whatever partial id already went live, so the next attempt — cron
 * or manual — skips that platform instead of republishing it.
 */
export async function attemptPublish(
    post: PublishTarget,
    creator: PublishCreator,
    /** How long to wait on Instagram's processing; the default suits a serverless invocation. */
    opts: { pollBudgetMs?: number } = {}
): Promise<{ fbId: string | null; igId: string | null }> {
    // Anything a previous attempt already got live. Re-publishing it would duplicate a real
    // post on a real account, which cannot be undone from here.
    const already = publishedPlatforms(post.published_post_id);
    let fbId: string | null = already.fb;
    let igId: string | null = already.ig;
    const postType = post.post_type as 'image' | 'video' | 'reel' | 'story' | 'feed';
    // Reach levers Instagram refused for this account. The post still goes out; the row says so.
    let dropped: DroppedReachOption[] = [];

    try {
        // Fail closed. A platform this function does not publish to used to match neither
        // branch below and fall straight through to the PUBLISHED write with an empty id — a
        // post reported live that went nowhere. `tiktok` and `youtube` rows are routed elsewhere by
        // `publishClaimedPost`; anything reaching here that is not a Meta platform is a bug.
        if (!isMetaPlatform(post.platform)) {
            throw new Error(`Unsupported platform "${String(post.platform)}" — nothing was published.`);
        }
        // A carousel without its list would otherwise go out as whatever `media_url` holds: one
        // slide of several, recorded as the whole post.
        const slides = post.post_type === 'carousel' ? (post.media_urls ?? []) : null;
        if (slides && slides.length === 0) {
            throw new Error('This carousel has no images — edit the post and add them again.');
        }
        // No connection, no call: a tenant created by name (v34) has no token, and `decryptSecret(null)` is '', which Meta
        // would answer with an opaque OAuth error. Said plainly instead, and BEFORE the catch below can read it as a dead token.
        if (!creator.page_access_token) throw new MetaNotConnectedError();
        const token = decryptSecret(creator.page_access_token);

        // 1. Publish to Facebook
        if ((post.platform === 'facebook' || post.platform === 'both') && !fbId) {
            if (!creator.facebook_page_id) {
                throw new Error('Facebook Page ID is missing for this creator.');
            }
            log('info', 'publish.facebook_start', { post_id: post.id });
            const fbRes = slides
                ? await publishFacebookCarousel(creator.facebook_page_id, post.caption || '', slides, token)
                : await publishFacebookPost(
                    creator.facebook_page_id,
                    postType,
                    post.caption || '',
                    post.media_url,
                    token
                );
            fbId = fbRes.id || fbRes.post_id;
            log('info', 'publish.facebook_done', { post_id: post.id, fb_post_id: fbId });
        } else if (fbId) {
            log('info', 'publish.facebook_skipped_already_live', {
                post_id: post.id, fb_post_id: fbId,
            });
        }

        // 2. Publish to Instagram
        if ((post.platform === 'instagram' || post.platform === 'both') && !igId) {
            if (!creator.instagram_page_id) {
                throw new Error('Instagram Account ID is missing for this creator.');
            }
            if (!slides && !post.media_url) {
                throw new Error('Instagram requires a media URL to publish.');
            }
            if (postType === 'feed') {
                throw new Error('Text posts are Facebook-only — Instagram needs an image or a video.');
            }
            log('info', 'publish.instagram_start', { post_id: post.id });
            // Alt text, collaborators, trial reel (GROWTH.md §4) — whichever fit this row now.
            const reach = reachOptionsFor(post.platform, post.post_type, post.meta_options);
            // A container an earlier sweep left processing is published as it is, not uploaded again.
            const saved = savedIgContainer(post.external_publish_id);
            let igRes: any = saved ? await resumeInstagramContainer(creator.instagram_page_id, saved, token, opts.pollBudgetMs) : null;
            if (saved) log('info', igRes ? 'publish.instagram_resumed' : 'publish.instagram_resume_restarted', { post_id: post.id, container_id: saved });
            igRes ??= slides
                ? await publishInstagramCarousel(creator.instagram_page_id, post.caption || '', slides, token, opts.pollBudgetMs, reach)
                : await publishInstagramPost(
                    creator.instagram_page_id,
                    postType,
                    post.caption || '',
                    post.media_url!,
                    token,
                    // `cover_url` is the reason a reel does not get a black tile in the
                    // profile grid. It survives create, edit and publish-now.
                    post.cover_url,
                    opts.pollBudgetMs,
                    reach
                );
            igId = igRes.id;
            dropped = Array.isArray(igRes.dropped) ? igRes.dropped : [];
            if (dropped.length) {
                log('warn', 'publish.reach_options_dropped', {
                    post_id: post.id, fields: dropped.map((d) => d.field), reason: dropped[0]!.reason,
                });
            }
            log('info', 'publish.instagram_done', { post_id: post.id, ig_media_id: igId });
        } else if (igId) {
            log('info', 'publish.instagram_skipped_already_live', {
                post_id: post.id, ig_media_id: igId,
            });
        }

        // `error_log` on a PUBLISHED row is a note, not a failure: a lever Instagram refused and
        // the post went out without. The Posts screen only shows `error_log` on FAILED and
        // PENDING rows, so the note never reads as an error there.
        await pool.query(
            `UPDATE scheduled_posts
             SET status = 'PUBLISHED', published_post_id = $1, error_log = $3,
                 external_publish_id = CASE WHEN external_publish_id LIKE 'IGC:%' THEN NULL ELSE external_publish_id END
             WHERE id = $2`,
            [formatPublishedIds(fbId, igId), post.id, droppedLeversNote(dropped)]
        );

        // The post is public now, and only now: a held reel and a failure threw before this line. The first comment is queued for each platform that has an
        // id, and it can never undo the PUBLISHED above (queueFirstComments does not throw; a comment that fails is a note on the card).
        await queueFirstComments({ id: post.id, creator_id: creator.id ?? post.creator_id ?? null, platform: post.platform, first_comment: post.first_comment, comment_cta: post.comment_cta, comment_keyword: post.comment_keyword, comment_skip: post.comment_skip }, { fbId, igId });

        return { fbId, igId };
    } catch (err: any) {
        // Still processing: hold the row, keep the container, and let the next sweep finish it.
        if (err instanceof MediaProcessingTimeoutError && (post.attempts ?? 0) < IG_PROCESSING_MAX_ATTEMPTS) {
            const live = formatPublishedIds(fbId, igId);
            const note = `Instagram is still processing the video; the next sweep publishes it${live ? ` (already live: ${live})` : ''}.`;
            await pool.query(
                `UPDATE scheduled_posts
                 SET status = 'PENDING', claimed_at = NULL, external_publish_id = $1, published_post_id = $2, error_log = $3
                 WHERE id = $4`,
                [IG_CONTAINER_PREFIX + err.containerId, live || null, note, post.id]
            );
            throw new InstagramProcessingHeldError(note, fbId, igId, err);
        }

        // A dead token stops every publish, not just this one.
        if (creator.id) await noteMetaFailure(creator.id, err);

        // The partial case, stated plainly. The status stays FAILED — the dashboard filters
        // on that vocabulary and this is genuinely not a finished post — but
        // `published_post_id` now keeps whatever did go live, so the next attempt skips it
        // instead of posting it twice, and the error names what is already public so the
        // operator is not hunting for a Facebook post they were told failed.
        const partial = formatPublishedIds(fbId, igId);
        const message = partial
            ? `Partially published (${partial}) — the rest failed: ${err.message}`
            : err.message;

        await pool.query(
            `UPDATE scheduled_posts
             SET status = 'FAILED', error_log = $1, published_post_id = $2
             WHERE id = $3`,
            [message, partial || null, post.id]
        );

        throw new PublishAttemptError(message, fbId, igId, err);
    }
}

/** The platforms `attemptPublish` owns. `both` means Instagram + Facebook, never TikTok or YouTube. */
export function isMetaPlatform(platform: unknown): platform is 'instagram' | 'facebook' | 'both' {
    return platform === 'instagram' || platform === 'facebook' || platform === 'both';
}

/** A claimed row, as every publishing caller selects it (`s.*` plus the creator's Meta fields). */
type ClaimedPost = PublishTarget & Pick<ScheduledPostRow, 'creator_id' | 'external_publish_id'>
    & { platform_options?: ScheduledPostRow['platform_options'] };

/**
 * Publish one row that the caller has already claimed (status PUBLISHING), whatever platform
 * it is for. The single dispatch point: the sweep, "Publish now" on a card, and publish-on-create
 * all come through here, so a platform cannot be supported by one path and silently skipped by
 * another — which is how the create path came to carry its own divergent copy of the Meta
 * publish before this existed.
 *
 * Returns the status the row ended in. Throws — having written FAILED — on failure, except
 * that a TikTok row held by TikTok's pending-draft limit is put back to PENDING and throws
 * `TikTokInboxFullError`, which callers report as "held", not "failed".
 */
export async function publishClaimedPost(post: ClaimedPost, creator: PublishCreator): Promise<string> {
    if (post.platform === 'youtube') {
        return publishYouTubePost({
            id: post.id,
            creator_id: post.creator_id,
            post_type: post.post_type,
            caption: post.caption,
            media_url: post.media_url,
            external_publish_id: post.external_publish_id ?? null,
            platform_options: post.platform_options ?? null,
            cover_url: post.cover_url ?? null,
        });
    }
    if (post.platform === 'tiktok') {
        return publishTikTokPost({
            id: post.id,
            creator_id: post.creator_id,
            post_type: post.post_type,
            caption: post.caption,
            media_url: post.media_url,
            media_urls: post.media_urls ?? null,
            external_publish_id: post.external_publish_id ?? null,
            platform_options: post.platform_options ?? null,
        });
    }
    await attemptPublish(post, creator);
    return 'PUBLISHED';
}

/**
 * Claim and publish every scheduled post that is due.
 *
 * Extracted from `/api/cron/publish` so that `/api/jobs/drain` can call it too. That is the
 * whole point: `vercel.json` can only register one cron a day on the Hobby plan, so a post
 * scheduled for 15:15 waited until the next midnight UTC — the dashboard has always offered a
 * minute picker for a promise the backend could not keep. The drain now runs about every 4 minutes
 * (the Heroku worker, `heroku-worker/`; FLOWS.md §3.2), so calling this from there closes that gap
 * without a paid plan.
 *
 * Nothing about the publishing itself changed. The atomic `status = 'PENDING'` claim is what
 * makes this safe to call from two schedules at once: the second caller's UPDATE matches no
 * rows and it moves on. That guard was written for exactly this situation — the real cron
 * overlapping a manual trigger — and it is now load-bearing rather than precautionary.
 *
 * It does NOT do the daily maintenance (stale-claim release, attempt-cap abandonment, rate
 * limit pruning, the retention sweep). Those stay on the daily cron: they are housekeeping
 * measured in days, and running the retention sweep every five minutes would be churn.
 *
 * ── Disabled tenants ──
 * This join had no `is_active` filter, while the webhook path has always had one
 * (`getCreatorByPageId`). So switching a tenant off — for non-payment, at their request, or
 * because their token is compromised — stopped their auto-replies and left their scheduler
 * running: posts kept going out on live Instagram and Facebook accounts under the name of a
 * client the operator had deliberately disconnected.
 *
 * Due posts for an inactive tenant are now **held**: skipped, left `PENDING`, counted and
 * logged. Held rather than cancelled because `is_active` is routinely temporary — the
 * dashboard's switch is a pause, not a delete — and a post that silently became FAILED while
 * an account was suspended would have to be rebuilt by hand afterwards. Re-enabling the
 * tenant simply lets the next sweep pick them up, which is what an operator flipping that
 * switch back on expects.
 *
 * ── Archived posts (migration v45, UX US1) ──
 * A row with `archived_at` set is one the owner put away on purpose: a post parked for next
 * year, or a held one he no longer wants. The sweep does not pick it up, and the claim below
 * repeats the test, so a row archived between the SELECT and the claim is not published
 * either. The skip is silent on purpose, unlike the held tenants above: the owner chose it,
 * and the dashboard lists every archived row under "Archived". It is the ONLY sweep that
 * stops: the TikTok and Instagram reconcilers still run on a row already in flight, because
 * archiving a post must not leave a half-published one unreconciled. Unarchiving a PENDING
 * row whose time has passed makes it due again, and the next sweep publishes it.
 */
export async function publishDuePosts(): Promise<PublishSweepResult> {
    // `c.is_active` is selected rather than filtered on, so the held rows can be counted and
    // reported. Filtering in SQL would make them invisible, which is the failure mode this
    // whole change is about: the old query's silence looked exactly like "nothing was due".
    const result = await pool.query(`
        SELECT s.*, c.page_access_token, c.instagram_page_id, c.facebook_page_id, c.is_active
        FROM scheduled_posts s
        JOIN creators c ON c.id = s.creator_id
        WHERE s.status = 'PENDING' AND s.scheduled_time <= NOW() AND s.archived_at IS NULL
        ORDER BY s.scheduled_time ASC
    `);

    const { due, held } = splitDueByTenantActivity(result.rows);
    if (held.length > 0) {
        log('warn', 'cron.publish_held_inactive', {
            count: held.length,
            creator_ids: [...new Set(held.map((row) => row.creator_id))],
        });
    }

    if (due.length === 0) {
        log('info', 'cron.publish_none_due');
        return { due: 0, claimed: 0, published: [], heldForInactiveTenant: held.length };
    }

    log('info', 'cron.publish_due', { count: due.length });
    const publishedIds: string[] = [];
    let claimed = 0;

    for (const post of due) {
        // Claim atomically. The old SELECT-then-UPDATE let two concurrent cron hits both
        // read the row as PENDING and both publish it — a duplicate reel on the live
        // account, which cannot be undone from here.
        const claim = await pool.query(
            `UPDATE scheduled_posts
                SET status = 'PUBLISHING', claimed_at = NOW(), attempts = attempts + 1
              WHERE id = $1 AND status = 'PENDING' AND archived_at IS NULL
          RETURNING id`,
            [post.id]
        );

        if ((claim.rowCount ?? 0) === 0) {
            log('info', 'cron.publish_already_claimed', { post_id: post.id });
            continue;
        }

        claimed++;
        log('info', 'cron.publish_claimed', {
            post_id: post.id, platform: post.platform, post_type: post.post_type,
        });

        try {
            await publishClaimedPost(post, {
                id: post.creator_id,
                page_access_token: post.page_access_token,
                instagram_page_id: post.instagram_page_id,
                facebook_page_id: post.facebook_page_id,
            });
            publishedIds.push(post.id);
        } catch (err: any) {
            if (err instanceof TikTokInboxFullError) {
                // Held, not failed — the row is PENDING again and goes out once a draft clears.
                log('warn', 'cron.publish_held_tiktok_inbox', { post_id: post.id });
                continue;
            }
            if (err instanceof InstagramProcessingHeldError) {
                // Held, not failed — the next sweep publishes the same container.
                log('info', 'cron.publish_held_ig_processing', { post_id: post.id, fb_post_id: err.fbId });
                continue;
            }
            // The publisher has already written the FAILED row — for Meta, with whatever
            // partial id already went live, so the next attempt skips it — and noted a dead
            // token. This is the cron-specific log line on top of that.
            log('error', 'cron.publish_failed', {
                post_id: post.id,
                fb_post_id: err instanceof PublishAttemptError ? err.fbId : null,
                ig_media_id: err instanceof PublishAttemptError ? err.igId : null,
                ...describeError(err),
            });
        }
    }

    return { due: due.length, claimed, published: publishedIds, heldForInactiveTenant: held.length };
}


router.get('/cron/publish', async (req, res) => {
    if (!requireCronSecret(req, res, '/api/cron/publish')) return;

    try {
        log('info', 'cron.publish_start');

        // Release claims from runs that died mid-publish. Without this a lambda that timed out
        // leaves the row in PUBLISHING forever and nothing ever picks it up again.
        const reaped = await pool.query(`
            UPDATE scheduled_posts
               SET status = 'PENDING'
             WHERE status = 'PUBLISHING'
               AND claimed_at < NOW() - INTERVAL '15 minutes'
               AND attempts < 5
         RETURNING id
        `);
        if (reaped.rows.length > 0) {
            log('warn', 'cron.publish_claims_released', { count: reaped.rows.length });
        }

        // Past five tries it is not a transient failure; stop retrying it every day forever.
        await pool.query(`
            UPDATE scheduled_posts
               SET status = 'FAILED',
                   error_log = 'Abandoned after 5 publish attempts — each claim went stale without completing. Check the access token and the media URL, then re-save the post to retry.'
             WHERE status = 'PUBLISHING'
               AND claimed_at < NOW() - INTERVAL '15 minutes'
               AND attempts >= 5
        `);

        await pruneRateLimitData();

        // The retention sweep, and the only thing that calls it. Two things matter here: it
        // clears `messages.raw_payload`, which is the mechanism by which the published
        // /data-deletion promise is otherwise untrue, and it deletes completed `jobs` rows,
        // which nothing did before. It converges rather than clearing one batch a day, and it
        // cannot throw — a retention failure must not stop the publishes below it.
        const sweep = await runRetentionSweep();
        if (sweep.rawPayloadsCleared > 0 || sweep.jobsDeleted > 0 || sweep.mediaDeleted > 0
            || sweep.mediaObjectsRemoved > 0 || sweep.moreRemaining
            || sweep.onboarding.eventsDeleted > 0 || sweep.onboarding.invitesDeleted > 0 || sweep.onboarding.draftSourcesCleared > 0
            || sweep.allowanceRowsDeleted > 0 || sweep.kbObjectsRemoved > 0) {
            log('info', 'cron.retention_sweep', { ...sweep });
        }

        // The daily cron is also the backstop drain. If no external scheduler is calling
        // /api/jobs/drain, this is what eventually picks up work that was enqueued while an
        // invocation was being frozen — once a day is poor, but it is bounded, where before
        // that work was simply gone.
        await drainWorker();

        const publishSweep = await publishDuePosts();

        // OAuth states: clear the payload of every one that is spent or expired (a Page pick nobody finished holds Page tokens),
        // and delete the ones that expired over a day ago. Cannot throw into the sweeps below.
        try {
            const oauth = await purgeOAuthStates();
            if (oauth.scrubbed > 0 || oauth.deleted > 0) log('info', 'cron.oauth_states_purged', { ...oauth });
        } catch (oauthErr) {
            log('warn', 'cron.oauth_states_purge_failed', describeError(oauthErr));
        }

        // TikTok housekeeping: refresh every connection (a daily health check — a revoked
        // account is found here instead of by the next post), then settle any uploads TikTok
        // has not reported on. Neither can throw.
        const tiktokRefresh = await refreshAllConnections();
        if (tiktokRefresh.refreshed > 0 || tiktokRefresh.failed > 0) {
            log('info', 'cron.tiktok_refresh', { ...tiktokRefresh });
        }
        await reconcileTikTokPosts(25);

        // YouTube: the same daily health check, which also re-reads each channel's name and picture.
        const youtubeRefresh = await refreshAllYouTubeConnections();
        if (youtubeRefresh.refreshed > 0 || youtubeRefresh.failed > 0) {
            log('info', 'cron.youtube_refresh', { ...youtubeRefresh });
        }
        // And whether every published Short is still public (youtubeVisibility.ts). Cannot throw.
        const youtubeVisibility = await checkYouTubeVisibility();
        if (youtubeVisibility.checked > 0) log('info', 'cron.youtube_visibility', { ...youtubeVisibility });

        // WhatsApp: the same daily health read for every connected number (whatsappHealth.ts): quality, limit, name, and a token or
        // permission Meta now refuses (marked invalid, the owner alerted once). Fail-soft, like the sweeps around it.
        try {
            const wa = await refreshAllWhatsAppConnections();
            if (wa.checked > 0 || wa.failed > 0) log('info', 'cron.whatsapp_health', { ...wa });
        } catch (waErr) {
            log('error', 'cron.whatsapp_health_failed', describeError(waErr));
        }

        // Meta: the same daily health check for every connected tenant's Page token (P29, metaTokenRecheck.ts). It writes only what
        // Meta definitively said (valid, expiring, invalid) and never a transient failure, so "reconnect due" cannot be raised by
        // a Meta outage. A tenant with no token is not in the sweep. Fail-soft, like the sweeps around it.
        try {
            const metaRecheck = await recheckAllMetaTokens();
            if (metaRecheck.checked > 0 || metaRecheck.skipped > 0 || metaRecheck.moreRemaining) log('info', 'cron.meta_token_recheck', { ...metaRecheck });
        } catch (recheckErr) {
            log('error', 'cron.meta_token_recheck_failed', describeError(recheckErr));
        }

        // Where Meta sends each event type (src/services/metaWebhooks.ts): the daily backstop of the drain's hourly check, for a day the drain never ran. Held back to one
        // read an hour like the drain's, and fail-soft, like the sweeps around it.
        try {
            await checkMetaWebhooks();
        } catch (hooksErr) {
            log('error', 'cron.meta_webhooks_failed', describeError(hooksErr));
        }

        // Boost spend and status (v52): one insights read per paused/active boost, once a day. Fail-soft, like the sweeps around it.
        try {
            const boosts = await syncAllBoosts();
            if (boosts.synced > 0 || boosts.failed > 0 || boosts.skipped > 0) log('info', 'cron.ads_sync', { ...boosts });
        } catch (adsErr) {
            log('error', 'cron.ads_sync_failed', describeError(adsErr));
        }

        // Ads health (src/services/ads/health.ts): every enabled tenant's token, ad account status and funding, and the version Meta
        // served; each problem is an alert, once a day. Then the ads retention sweep (alerts after a year, finished ops after 180 days, rule runs after 90 days).
        try {
            const health = await runAdsHealth();
            if (health.checked > 0 || health.failed > 0 || health.alerts > 0) log('info', 'cron.ads_health', { ...health });
        } catch (healthErr) {
            log('error', 'cron.ads_health_failed', describeError(healthErr));
        }

        // AI proposals (src/services/ads/proposals/): open ones past 7 days expire, drafts the Mac never answered (24 h) fail, then the
        // daily review drafts at most 3 changes per tenant with ads on and 3+ days of results. Nothing is applied without approval.
        try {
            const swept = await expireProposals();
            if (swept.expired > 0 || swept.staleDrafts > 0) log('info', 'cron.ads_proposals_expired', { ...swept });
            const review = await runDailyReview();
            if (review.queued > 0) log('info', 'cron.ads_daily_review', { ...review });
        } catch (proposalErr) {
            log('error', 'cron.ads_proposals_failed', describeError(proposalErr));
        }

        // The ads results of the trailing 28 days, with the country and placement breakdowns (src/services/ads/sync.ts): Meta revises
        // results for up to 28 days, so the window is rewritten daily. Large ranges run as Meta's async report and resume next time.
        try {
            const daily = await syncDailyAds(Date.now() + 60_000);
            if (daily.daily > 0 || daily.failed > 0) log('info', 'cron.ads_daily_sync', { ...daily });
        } catch (dailyErr) {
            log('error', 'cron.ads_daily_sync_failed', describeError(dailyErr));
        }

        // Illustrated explainers (src/services/explainers/writing.ts): the backstop for the lazy check on GET /explainers/:id. An explainer whose
        // script the Mac never claimed in 10 minutes, or whose write failed on a sign-in error, is handed to Gemini here when nobody opens its page.
        // The run itself is started under waitUntil and finishes after this response; a database behind v59 has nothing to look at. Fail-soft.
        try {
            const writing = await sweepWriting();
            if (writing.started > 0) log('info', 'cron.explainers_writing', { ...writing });
        } catch (writingErr) {
            if (!isMissingTable(writingErr, 'explainers')) log('error', 'cron.explainers_writing_failed', describeError(writingErr));
        }

        // The video memory (src/services/perception/reelLibrary.ts, docs/specs/005-muse-sees T054): for every tenant that switched `memory` on, queue the reels published
        // since the last run, and any that failed or were never reached: one `muse.reel_index` job each, which the drain runs (one reel a call). A tenant with the switch off
        // costs one settings read. Fail-soft, like the sweeps around it: this must never break the publish sweep above it.
        try {
            const reels = await queueNewReelsForMemoryTenants();
            if (reels.memoryOn > 0 || reels.failed > 0) log('info', 'cron.muse_reels', { ...reels });
        } catch (reelsErr) {
            log('error', 'cron.muse_reels_failed', describeError(reelsErr));
        }

        // The 30-day clean-up (src/services/autoArchive.ts, U2): failed posts and expired hand-offs older than each tenant's limit are archived / marked
        // handled, unless the tenant switched it off. Reversible (Archived view, a new message), audited per tenant. Fail-soft, like the sweeps around it.
        try {
            const cleanup = await runAutoArchiveSweep();
            if (cleanup.posts > 0 || cleanup.threads > 0 || cleanup.failed > 0) log('info', 'cron.auto_archive', { ...cleanup });
        } catch (cleanupErr) {
            log('error', 'cron.auto_archive_failed', describeError(cleanupErr));
        }

        // Growth insights (GROWTH.md §2): every active tenant's metrics, once a day. Fail-soft —
        // `syncAllTenants` catches per tenant, and this catch is for anything else. A Meta outage
        // or a missing permission must not turn a publish sweep that already ran into a 500.
        try {
            const growth = await syncAllTenants();
            if (growth.tenants > 0 || growth.skippedReason) log('info', 'cron.growth_sync', { ...growth });
        } catch (growthErr) {
            log('error', 'cron.growth_sync_failed', describeError(growthErr));
        }

        // `heldForInactiveTenant` rides on both branches: "nothing to publish" is exactly the
        // answer that would otherwise hide a disabled tenant's whole backlog.
        const held = publishSweep.heldForInactiveTenant > 0
            ? { heldForInactiveTenant: publishSweep.heldForInactiveTenant }
            : {};
        res.json(publishSweep.due === 0
            ? { message: 'No pending posts to publish.', ...held }
            : {
                message: 'Publishing sequence complete.',
                processed: publishSweep.claimed,
                published: publishSweep.published,
                ...held,
            });

    } catch (err: any) {
        log('error', 'cron.publish_error', describeError(err));
        res.status(500).json({ error: 'Cron publisher failed.' });
    }
});

/** What /upload will store, and therefore all this route will ever claim to be serving. */
const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/quicktime',
]);

/**
 * What /uploads/:id serves as itself: every type /upload stores, plus the infographic's GIF, which
 * only the Studio worker uploads (v31), and the sound of an illustrated explainer (v59): the voiced narration
 * (an m4a, `audio/mp4`) and the owner's music tracks (`audio/mpeg`, `audio/mp4`, `audio/wav`). /upload itself
 * still refuses all of them: no platform the scheduler posts to takes a GIF or a bare sound file. Served as
 * themselves, the dashboard's player can play the narration and a track's preview, and a player asks for pieces
 * (Range), which this route answers with 206 for every type alike. Audio is not a type a browser runs as script,
 * so naming it is no more dangerous than naming the images above.
 */
export const SERVED_MIME_TYPES: ReadonlySet<string> = new Set([...ALLOWED_MIME_TYPES, 'image/gif', 'audio/mp4', 'audio/mpeg', 'audio/wav']);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A `/:id` that is not a uuid cannot match any row, but Postgres raises 22P02 on the malformed
 * literal before it gets that far — which surfaced as a 500 for what is really a 404.
 */
function isUuid(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Decoded bytes, not base64 characters — see the note in POST /upload. */
const MAX_UPLOAD_BYTES = 3.2 * 1024 * 1024;

// Deliberately unauthenticated: Meta cURLs this URL itself when it ingests the media, so it
// has to be publicly fetchable. Everything below assumes the caller is hostile.
//
// The URL stays on this domain even for files in Supabase Storage: TikTok pulls only from the
// prefix verified in its portal, and Meta already holds these URLs. So a Storage object is
// proxied, and proxied as a stream — piped through with backpressure, never read into memory —
// because a reel is 15-30MB and a function holding it whole would also be holding it back from
// the client until the last byte arrived. Vercel streams Node responses by default, and a
// streamed response is not held to the 4.5MB body cap.
router.get('/uploads/:id', async (req, res) => {
    let id: string | null = null;
    // One line per file served, with who asked and how much went out: storage downloads cost money, and this is how a spike is traced to its
    // caller (src/utils/mediaClient.ts). Written when the answer is done, whatever it was.
    res.on?.('finish', () => {
        try {
            if (!id) return;
            const length = Number(res.getHeader?.('Content-Length'));
            log('info', 'media.served', {
                media_id: id, status: res.statusCode, client: mediaClient(req.headers, req.headers?.host), ranged: Boolean(req.headers?.range),
                sent_bytes: Number.isFinite(length) ? length : null, method: req.method, direct: res.statusCode === 302,
            });
        } catch {
            // a log line must never break an answer already sent
        }
    });
    try {
        // `<uuid>` or `<uuid>.jpg` — TikTok's photo fetcher is sent the second form. Postgres
        // raises 22P02 on a malformed uuid literal, which surfaced as a 500 for what is really
        // just a URL that cannot match anything, so anything else stops here.
        id = uploadIdFromSegment(req.params.id);
        if (!id) {
            res.status(404).send('Not Found');
            return;
        }

        const store = await getMediaStore();

        // An R2 file goes to the client straight from Cloudflare when the owner's `storage.r2_direct` allows this client: a 302 to a signed link, so the
        // bytes never pass through this function. Bytes streamed from here count toward Vercel's Fast Origin Transfer (10 GB a month on Hobby; 75% was
        // used by 2026-11-20); R2's downloads are free. Never for `<uuid>.jpg` (TikTok's photo fetcher must get our verified prefix) or a HEAD (answered
        // from the row, costing nothing). The link is not cached: it dies after a few hours.
        if (req.method === 'GET' && store.directUrl && !/\.[a-z0-9]+$/i.test(String(req.params.id))) {
            const direct = await store.directUrl(id, mediaClient(req.headers, req.headers?.host), (mime) => (SERVED_MIME_TYPES.has(mime) ? mime : 'application/octet-stream'));
            if (direct) {
                res.setHeader('Cache-Control', 'no-store');
                res.setHeader('Location', direct);
                res.status(302).end();
                return;
            }
        }

        const media = await store.open(id, { headOnly: req.method === 'HEAD', range: req.headers?.range });

        if (!media) {
            res.status(404).send('Not Found');
            return;
        }

        // Rows predating the upload allowlist can hold any string, and this origin also serves
        // the dashboard — an echoed text/html would be same-origin script. Serve anything
        // unrecognised as an opaque download instead.
        const contentType = SERVED_MIME_TYPES.has(media.mimeType) ? media.mimeType : 'application/octet-stream';

        res.setHeader('Content-Type', contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year
        // Pieces of a file are answered as pieces (src/utils/byteRange.ts): a player or Meta's fetcher asking for 1MB of a 30MB
        // reel used to get all 30MB, once per piece, and Vercel's CDN does not answer a ranged request from its cache.
        res.setHeader('Accept-Ranges', 'bytes');

        if (media.kind === 'unsatisfiable') {
            res.setHeader('Content-Range', `bytes */${media.total}`);
            res.status(416).end();
            return;
        }

        // A legacy BYTEA row: exactly what this route always did, unless a piece of it was asked for.
        if (media.kind === 'bytes') {
            const asked = req.method === 'HEAD' ? { kind: 'none' as const } : parseByteRange(req.headers?.range, media.data.length);
            if (asked.kind === 'unsatisfiable') {
                res.setHeader('Content-Range', `bytes */${asked.total}`);
                res.status(416).end();
                return;
            }
            if (asked.kind === 'range') {
                res.setHeader('Content-Range', contentRange(asked));
                res.status(206).send(media.data.subarray(asked.start, asked.end + 1));
                return;
            }
            res.send(media.data);
            return;
        }

        if (media.range) {
            res.status(206);
            res.setHeader('Content-Range', contentRange(media.range));
        }
        if (media.size !== null) res.setHeader('Content-Length', String(media.size));
        if (!media.body) {
            res.status(200).end();
            return;
        }
        await pipeline(media.body, res);
    } catch (err) {
        if (err instanceof MediaStorageUnavailableError) {
            log('error', 'media.storage_unconfigured', { media_id: err.mediaId });
            res.status(503).send('Service Unavailable');
            return;
        }
        if (err instanceof R2LimitError || err instanceof R2CounterError) {
            // Cloudflare R2's free tier is used up (or its counter cannot be read, which refuses just the same): nothing was sent to R2. It resets by itself
            // on the 1st (UTC). `media.r2_limit_reached` is logged where the limit was met (src/services/r2Usage.ts).
            if (err instanceof R2CounterError) log('error', 'media.r2_counter_refused', { media_id: id });
            else log('warn', 'media.r2_limit_reached', { media_id: id, class: err.kind });
            res.status(503).send('Service Unavailable');
            return;
        }
        if ((err as { code?: string })?.code === 'ERR_STREAM_PREMATURE_CLOSE' && res.destroyed) {
            // The client went away mid-file — a player seeking, a fetch cancelled. Not a fault.
            log('info', 'media.serve_aborted', { media_id: id });
            return;
        }
        log('error', 'media.serve_failed', { media_id: id, ...describeError(err) });
        if (res.headersSent) {
            // Part of the file is already out. Cut the connection so the client sees a broken
            // transfer, never a short file that looks complete.
            res.destroy();
            return;
        }
        res.status(err instanceof StorageApiError ? 502 : 500).send(err instanceof StorageApiError ? 'Bad Gateway' : 'Internal Server Error');
    }
});

// ─── Export Interactions (CSV download) ──────────────────────────────────────
//
// Sits above the blanket `requireAuth` because the dashboard reaches it with a plain browser
// navigation, which cannot set an Authorization header. Instead of putting the 24h session
// token in the query string — where Vercel's access logs, the browser history and any
// outbound Referer all keep a copy — the dashboard first POSTs to /interactions/export/token
// and spends the 60-second token it gets back.

const EXPORT_DOWNLOAD_SCOPE = 'interactions-export';

/**
 * The export runs above the auth boundary, so it has no session to read a tenant from — and
 * an unscoped export of every tenant's interactions is the largest single leak in this file.
 *
 * The tenant therefore travels inside the download token: `<tenantId>~<one-shot token>`, where
 * the token is minted over the path key `interactions-export:<tenantId>`. Editing the tenant
 * half invalidates the HMAC, so the value is self-authenticating. The dashboard treats the
 * whole string as opaque and passes it straight back, so nothing there changes.
 *
 * Exported only so the pairing with parseExportDownload can be tested directly.
 */
export function exportScopeFor(tenantId: string): string {
    return `${EXPORT_DOWNLOAD_SCOPE}:${tenantId}`;
}

/** Split `<tenantId>~<token>` back apart. Returns null for anything that is not that shape. */
export function parseExportDownload(raw: unknown): { tenantId: string; token: string } | null {
    if (typeof raw !== 'string') return null;
    const separator = raw.indexOf('~');
    if (separator <= 0) return null;

    const tenantId = raw.slice(0, separator);
    const token = raw.slice(separator + 1);
    if (!UUID_PATTERN.test(tenantId) || !token) return null;

    return { tenantId, token };
}

/**
 * Excel and Sheets evaluate any cell whose text begins with one of these. `sender_username`
 * is a Facebook display name, so the attacker picks it.
 */
function csvCell(value: unknown): string {
    const text = value === null || value === undefined ? '' : String(value);
    const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return guarded.replace(/"/g, '""');
}

/** `new Date(null).toISOString()` throws RangeError and took the whole export down with it. */
function csvTimestamp(value: unknown): string {
    if (!value) return '';
    const parsed = new Date(value as string);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

router.get('/interactions/export', async (req, res) => {
    const download = parseExportDownload(req.query.dl);
    if (!download || !consumeDownloadToken(download.token, exportScopeFor(download.tenantId))) {
        res.status(401).json({ error: 'Download link expired or already used — start the export again.' });
        return;
    }

    try {
        const platform = req.query.platform as string;
        const campaign_id = req.query.campaign_id as string;
        const status = req.query.status as string;
        const search = req.query.search as string;

        // The Log's date chips (`?since=`): "Export 23" holds the 23 rows on screen. A value that is not a date-time is a 400, never the whole log.
        const since = parseSinceParam(req.query.since);
        if (since === undefined) {
            res.status(400).json({ error: 'since must be an ISO 8601 date-time, e.g. 2026-09-27T00:00:00.000Z.' });
            return;
        }

        const params: any[] = [download.tenantId];
        const conditions: string[] = [interactionsOwnedBy(1)];

        if (since) {
            params.push(since);
            conditions.push(`i.timestamp >= $${params.length}::timestamptz`);
        }

        if (status && ['SENT', 'FAILED', 'PENDING'].includes(status)) {
            params.push(status);
            conditions.push(`i.status = $${params.length}`);
        }

        // The Log filters by what became of the DM (`?outcome=`), so its export must too: "Export 12" has to hold those 12.
        const outcome = req.query.outcome;
        if (isOutcome(outcome)) {
            params.push(outcome);
            conditions.push(`${outcomeSql()} = $${params.length}`);
        }

        if (search) {
            params.push(`%${search}%`);
            conditions.push(`i.sender_username ILIKE $${params.length}`);
        }

        if (platform && ['instagram', 'facebook'].includes(platform)) {
            params.push(platform);
            conditions.push(`i.platform = $${params.length}`);
        }

        if (campaign_id) {
            params.push(campaign_id);
            conditions.push(`i.campaign_id = $${params.length}`);
        }

        const whereClause = 'WHERE ' + conditions.join(' AND ');

        const dataQuery = `
            SELECT
                i.timestamp,
                i.sender_username,
                i.platform,
                c.trigger_keyword,
                i.post_id,
                i.status,
                i.error_log
            FROM interactions i
            LEFT JOIN campaigns c ON c.id = i.campaign_id
            ${whereClause}
            ORDER BY i.timestamp DESC
        `;

        const result = await pool.query(dataQuery, params);

        let csv = 'Timestamp,Username,Platform,Matched Keyword,Post ID,Status,Errors\n';
        for (const row of result.rows) {
            const time = csvTimestamp(row.timestamp);
            const username = csvCell(row.sender_username);
            const plat = csvCell(row.platform);
            const keyword = csvCell(row.trigger_keyword);
            const postId = csvCell(row.post_id);
            const stat = csvCell(row.status);
            const error = csvCell(row.error_log);

            csv += `"${time}","${username}","${plat}","${keyword}","${postId}","${stat}","${error}"\n`;
        }

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename=interactions_export.csv');
        res.status(200).send(csv);
    } catch (err) {
        log('error', 'api.export_failed', describeError(err));
        res.status(500).json({ error: 'Failed to export interactions.' });
    }
});

// ─── TikTok, unauthenticated half ───────────────────────────────────────────
// The OAuth callback and the webhook are called by TikTok, not by the dashboard, so they can
// carry no session. Each authenticates itself (single-use state; HMAC signature). Requests for
// any other /tiktok path fall through this router to the authenticated one below.
router.use('/tiktok', tiktokPublicRouter);
// Google's OAuth redirect, likewise reached without a session.
router.use('/youtube', youtubePublicRouter);
// Meta's Login redirect (src/routes/meta.ts), likewise: the single-use state and its cookie are the only credential.
router.use('/meta', metaPublicRouter);

// ─── Invite links ───────────────────────────────────────────────────────────
// `POST /invites/peek` and `/invites/accept` are opened by a person who has no session yet: the token in
// their link is the credential (src/routes/invites.ts). Above `requireAuth` on purpose, and nothing else is
// served under /invites, so any other path there falls through to the 401 below.
router.use('/invites', invitesRouter);

// ─── Carousel Studio worker ─────────────────────────────────────────────────
// Called by the Mac worker, which has no session: its bearer token resolves its tenant
// (src/services/studio/worker.ts). Only /studio/worker/* is handled here; every other /studio
// path falls through to the session-authenticated router below.
router.use('/studio', studioWorkerRouter);

// ─── All routes below require authentication ────────────────────────────────
router.use(requireAuth);

// ...and a session that has not been revoked. `users.token_version` is the only kill switch
// there is for a 24h stateless token, and checking it here means it covers the admin router
// below as well as every tenant-scoped route.
router.use(requireLiveSession);

// ─── Platform admin ─────────────────────────────────────────────────────────
//
// Mounted *above* resolveTenant on purpose. resolveTenant 409s when the deployment has no
// creator at all, which is precisely the state POST /api/admin/tenants exists to fix — behind
// it, the first-run endpoint would be unreachable on exactly the deployment that needs it.
// The sub-router carries its own platform_admin guard.
router.use('/admin', adminRouter);

// ─── Session identity ───────────────────────────────────────────────────────
//
// Also above resolveTenant: a user holding no membership, or an admin on a deployment with no
// creators yet, must still be able to ask who they are and what they can switch into. Behind
// resolveTenant both would get a 409 and the switcher would have nothing to render.

/** Who am I, and which tenants may I act as — the tenant switcher's data source. */
router.get('/auth/me', async (req, res) => {
    try {
        const session = req.session!;
        const tenants = await listTenantsForSession(session);

        // A legacy shared-password session carries no tenant — resolveTenant fills one in, and
        // this route runs before that. Resolve it the same way resolveTenant would, so what the
        // switcher shows is what the rest of the API will actually act as. Null here is the
        // honest first-run answer: no creator exists yet.
        const tenantId = session.tenantId
            ?? (session.role === 'platform_admin' ? await getActiveCreatorId() : tenants[0]?.id ?? null);

        // The in-tenant role, said once and plainly, so the dashboard does not have to
        // re-derive it from the list on every screen. Unknown (a tenant that is not in the
        // list, e.g. one that has been switched off) resolves the same way the server does:
        // owner for a platform_admin, and otherwise null, which the dashboard reads as "do
        // not hide anything" — the UI hides affordances, the API is what refuses.
        const tenantRole = tenants.find((t) => t.id === tenantId)?.role
            ?? (session.role === 'platform_admin' ? 'owner' : null);

        // Where this tenant is in the setup wizard, and whether this session is sent to it (`onboarding.gated`: an owner of a
        // tenant that has not finished; never a platform admin, and never a tenant with no row, the owner's included). Null
        // when it cannot be read, and the dashboard then gates nothing: failing open never locks anybody out.
        const onboarding = tenantId ? await describeOnboardingBrief(tenantId, { sessionRole: session.role, tenantRole }) : null;

        // Which modules this workspace has, for the shell (U3). Null when there is no workspace, and null when it cannot be read: a client that
        // finds no `modules` array treats the workspace as everything on, so a failed read never takes a screen away.
        let modules: ModulesView | null = null;
        if (tenantId) {
            try {
                modules = await readModules(tenantId);
            } catch (err) {
                log('warn', 'modules.read_failed', { ...describeError(err) });
            }
        }

        // The workspace's own clock (R2-SC-1): the zone the Scheduler's cards, the composer and the editors read times in. It is the same
        // value Studio settings call `schedule.timezone`, but `/studio/settings` is closed to viewers, and every role needs the zone.
        // '' when it cannot be read: the dashboard then keeps the zone it already had.
        let timezone = '';
        if (tenantId && modules) {
            try {
                timezone = (await getMonteurSettings(tenantId)).timezone || '';
            } catch (err) {
                log('warn', 'workspace.timezone_read_failed', { ...describeError(err) });
            }
        }

        res.json({
            userId: session.userId,
            role: session.role,
            tenantId,
            tenantRole,
            tenants,
            onboarding,
            modules: modules ? modules.on : null,
            workspace: modules ? { owner: modules.owner, metaConnect: modules.metaConnect, timezone } : null,
        });
    } catch (err) {
        log('error', 'api.session_identity_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read session identity.' });
    }
});

/**
 * Swap the acting tenant.
 *
 * Mints a new token rather than mutating anything server-side: the session is a stateless
 * HMAC, so the tenant it carries can only change by issuing a different one. The old token
 * stays valid for its remaining TTL against its own tenant, which is correct — it was already
 * authorised for that one.
 */
router.post('/auth/switch-tenant', async (req, res) => {
    try {
        const session = req.session!;
        const tenantId = req.body?.tenantId;

        if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) {
            res.status(400).json({ error: 'A tenantId is required.' });
            return;
        }

        const permitted = await assertTenantAccess({
            userId: session.userId, role: session.role, tenantId
        });
        if (!permitted) {
            // 404 rather than 403, matching resolveTenant: confirming a tenant exists is
            // itself a disclosure.
            res.status(404).json({ error: 'Not found.' });
            return;
        }

        // A "keep me signed in" session keeps its own expiry: the switch is not a new sign-in, so it never restarts the clock.
        const token = createSession({
            userId: session.userId,
            role: session.role,
            tenantId,
            tokenVersion: session.tokenVersion,
            ...(session.exp !== undefined ? { exp: session.exp } : {}),
        });
        res.json({ token, expiresIn: describeSessionLifetime(session.exp !== undefined ? session.exp - Date.now() : undefined), tenantId });
    } catch (err) {
        log('error', 'api.switch_tenant_failed', describeError(err));
        res.status(500).json({ error: 'Failed to switch tenant.' });
    }
});

/**
 * Change your own password.
 *
 * The dashboard has told operators they can do this for as long as `users.passwordHint` has
 * existed. There was no password route anywhere in the app, so the UI was simply lying.
 *
 * Above `resolveTenant` on purpose: a user holding no membership still needs to be able to
 * change their password, and behind it they would get a 409 instead.
 */
router.post('/auth/password', async (req, res) => {
    try {
        const session = req.session!;
        const { currentPassword, newPassword } = req.body ?? {};

        // A legacy shared-password session has no user row to change. Say so plainly rather
        // than 404ing: on this deployment it is the *only* kind of session that exists, so
        // "not found" would read as a bug in the endpoint.
        if (!session.userId) {
            sendError(res, 400, 'NO_USER_ACCOUNT', {}, 'This session was created with the shared dashboard password, which is not a user account '
                + 'and has no password to change here. Rotate DASHBOARD_PASSWORD in the environment, or create a user account and sign in with it.');
            return;
        }

        // Same rule as user creation and the admin reset, from one place: three endpoints
        // enforcing the same minimum with three copies of the check is how they drift.
        const issue = passwordProblem(newPassword);
        if (issue) {
            res.status(400).json({ error: issue });
            return;
        }

        const user = await queryOne<Pick<UserRow, 'id' | 'password_hash' | 'role' | 'token_version'>>(
            'SELECT id, password_hash, role, token_version FROM users WHERE id = $1',
            [session.userId]
        );
        if (!user) {
            // This one IS a 401, and it is the only one on this route: the session names a
            // user row that no longer exists, so the session genuinely is dead and the
            // client's "clear the token and go to login" reflex is the correct response.
            res.status(401).json({ error: 'Session expired or invalid — please login again.' });
            return;
        }

        if (typeof currentPassword !== 'string' || !(await verifyPassword(currentPassword, user.password_hash))) {
            // 400, deliberately NOT 401.
            //
            // The dashboard's shared client treats any 401 as "your session died": it clears
            // the stored token and bounces to the login screen before a page's own handler
            // runs. So answering 401 here would log an operator out for mistyping their
            // current password — losing the form they were filling in, and looking like the
            // product is broken rather than like a typo.
            //
            // 401 on an authenticated route has to mean exactly one thing, because the client
            // is entitled to act on it without asking why. This is a validation failure: the
            // caller is authenticated, and one of the values they sent is wrong.
            //
            // Not throttled: the caller already holds a valid session for this account, so
            // this is not an authentication oracle.
            res.status(400).json({ code: 'WRONG_CURRENT_PASSWORD', error: 'Current password is incorrect.' });
            return;
        }

        if (currentPassword === newPassword) {
            // Refused rather than accepted as a no-op: the write below invalidates every other
            // session this user holds, and doing that for a change that changes nothing is a
            // surprising way to be signed out on your phone.
            res.status(400).json({ error: 'The new password is the same as the current one.' });
            return;
        }

        const passwordHash = await hashPassword(newPassword);

        // `token_version` bumps, which kills every session including this request's own token.
        // A fresh one is minted below carrying the new version, so the caller stays signed in
        // and everybody else is signed out — which is the whole point of changing a password.
        const updated = await queryOne<Pick<UserRow, 'token_version'>>(
            `UPDATE users SET password_hash = $2, token_version = token_version + 1
              WHERE id = $1 RETURNING token_version`,
            [user.id, passwordHash]
        );

        const token = createSession({
            userId: user.id,
            role: session.role,
            tenantId: session.tenantId,
            tokenVersion: updated?.token_version ?? user.token_version + 1,
            ...(session.exp !== undefined ? { exp: session.exp } : {}),
        });

        const actor = await actorFromSession(session);
        await writeAudit(actor, {
            action: AUDIT_ACTIONS.userPasswordChange,
            targetType: 'user',
            targetId: user.id,
            detail: { self_service: true, sessions_invalidated: true },
        });

        res.json({
            message: 'Password updated. Every other session has been signed out.',
            token,
            expiresIn: describeSessionLifetime(session.exp !== undefined ? session.exp - Date.now() : undefined),
        });
    } catch (err) {
        log('error', 'api.password_change_failed', describeError(err));
        res.status(500).json({ error: 'Failed to change the password.' });
    }
});

// Your own account (U3): sign out everywhere. Above resolveTenant, like /auth/password: it is about the person, and carries no workspace.
router.use('/account', accountRouter);

// ─── Everything below acts as exactly one tenant ────────────────────────────
// resolveTenant pins it and enforces the membership check, so no route has to remember to.
// `getTenantId(req)` throws rather than falling back to "the first active creator" — that
// silent fallback is the bug this whole layer exists to remove — which is why it is safe to
// call inline inside a query.
router.use(resolveTenant);

// ─── Modules (U3, src/services/modules.ts) ──────────────────────────────────────────────────────────────
// What a workspace has decides which routes answer: one `router.use(prefix, guard)` per row of MODULE_API_PREFIXES, right below `resolveTenant` so the
// workspace is the session's own, and above every router and route a module owns. An off module answers 404 `MODULE_OFF { module }`. `/ads` and
// `/studio/explainers` keep their own gates (ADS_DISABLED, EXPLAINERS_DISABLED). Background work is not gated.
for (const row of MODULE_API_PREFIXES) {
    router.use(row.prefix, requireModule(row.module, { exceptGet: row.exceptGet, exceptPrefix: row.exceptPrefix }));
}
// A post for TikTok or YouTube names its platform in the body, which a path prefix cannot see.
router.use('/posts/scheduled', refuseOffPlatforms);

// TikTok connection management — tenant-scoped, so below resolveTenant.
router.use('/tiktok', tiktokRouter);
router.use('/youtube', youtubeRouter);
// WhatsApp (docs/specs/001-whatsapp-agent): the tenant's number, the agent's mode and the billing choice. Reads are any member's; every write is owner-only (the router carries the guards).
router.use('/whatsapp', whatsappRouter);
// Connecting a tenant's own Facebook Page and Instagram account: every mutating route is owner-only (it carries its own guards).
router.use('/meta', metaRouter);

// Carousel Studio (STUDIO.md) — tenant-scoped, operator role; carries its own guards.
router.use('/studio', studioRouter);

// Growth & SEO hub (GROWTH.md §3) — tenant-scoped, operator role, like the Studio.
router.use('/growth', growthRouter);

// The knowledge base (K1, docs/specs/008-knowledge-base): a company's documents, uploaded straight to private storage, read, scanned and searched by words. Behind
// `requireModule('knowledge')` (an opt-in module); each route names its own role (the router carries the guards).
router.use('/knowledge', knowledgeRouter);

// The Creator Profile (FLOWS.md §4.7) — tenant-scoped. Any member reads it; only an owner changes it (the router carries the guard).
router.use('/profile', profileRouter);

// Team (U3, CO-2): the workspace owner's people: invite, change a role, remove, reset link. The owner's on every route, reads included (the router carries the guard).
router.use('/team', teamRouter);

// The Instagram ice breakers and persistent menu (DM plan S13) — tenant-scoped, owner only on every route (the router carries the guard). Its only paths to Meta are
// POST/DELETE /publish and GET /live, each a button on the Settings card; saving a draft sends nothing.
router.use('/dm/ice-breakers', iceBreakersRouter);
// The video memory's library (docs/specs/005-muse-sees T054): the owner's own reels, watched once. Owner only on every route, reads included (the router carries the guard).
router.use('/settings/ai/muse/library', museLibraryRouter);
// Boost a published post with Meta ads (docs/META_ADS_RESEARCH.md option 2). Owner only, every route; activation is the one that spends.
router.use('/ads', adsRouter);

// The onboarding wizard (FLOWS.md §4.9) — tenant-scoped. An operator reads it; only an owner writes it (the router carries the guards).
router.use('/onboarding', onboardingRouter);

// The profile draft (docs/onboarding/03 §4) — tenant-scoped, owner of the tenant, and only while its onboarding is open (the router carries both).
// Its paths (`/draft`, `/draft/advance`) are not the wizard's (`/`, `/steps/:step`, `/complete`). The backstop sweep of the same name is above
// requireAuth, with the other routes a scheduler calls.
router.use('/onboarding', onboardingDraftsRouter);

// U3 (docs/specs/007-company-shell §6, §7). `activationTap` watches two successful requests below it (the first assistant test, a member's first reply) and writes
// an onboarding event AFTER the response; it never delays or fails them. `/notify` is how each person chooses to be told (their own routes need only a membership; the
// routing is the owner's). `/golive` is the owner's setup checklist, `{ show: false }` for everyone else.
router.use(activationTap);
router.use('/notify', notifyRouter);
router.use('/golive', goLiveRouter);

// ─── In-tenant role guards ──────────────────────────────────────────────────
//
// `resolveTenant` above has already decided that this session may act as this tenant, and has
// put the role it acts with on the request. These two say what each route needs.
//
//   canOperate  — spends the tenant's reach: campaigns, scheduled posts, uploads, outbound
//                 DMs, the bot switch, the AI persona. Refused for a `viewer`.
//   canAdminister — changes the Meta connection: the page access token and the webhook verify
//                 token. Refused for anything but an `owner`.
//
// Nothing here gates a GET. A membership is already a decision to let somebody see the
// account, and hiding rows by role would mean a second, parallel set of filters on every read
// query — more surface, and a viewer who cannot see what they are being asked about.
// `GET /settings/webhook-token` is the one read that touches a secret, and it has always
// returned a masked preview rather than the value.
//
// Read-only by design, so deliberately NOT gated: /interactions/export/token mints a
// short-lived token for an export of rows the caller can already read on screen. Likewise
// POST /campaigns/try, a dry run over campaigns the caller can already list; it writes nothing.
const canOperate = requireTenantRole('operator');
const canAdminister = requireTenantRole('owner');

// ─── Health ─────────────────────────────────────────────────────────────────
//
// The missing answer to "are webhooks still arriving?".
//
// Until now that question had no screen. `last_webhook_at` existed only on the platform-admin
// tenants endpoint, so an ordinary operator — the person who would notice first — could not
// see it at all; and this project's own notes call a webhook signature failure invisible,
// because the 403 happens before anything touches the database and "rejected" looks exactly
// like "nobody messaged us".
//
// Every field is read from columns, with no outbound Meta call, so the dashboard can poll it.
// `GET /settings/token/status` is the endpoint that asks Meta, and it stays a deliberate act.

router.get('/health/tenant', async (req, res) => {
    try {
        const [health, webhooks, r2] = await Promise.all([
            getTenantHealth(getTenantId(req)),
            // Where Meta sends each event type, as the last check stored it (app settings only: no call to Meta on a page load). The same for every tenant, because the
            // Meta app is. A setting that cannot be read leaves it null, which the dashboard reads as "not known": never as "all well", and never as "broken".
            readWebhookSummary().catch((err) => {
                log('warn', 'api.tenant_health_webhooks_unread', describeError(err));
                return null;
            }),
            // Cloudflare R2's free tier at 80% or more (src/services/r2Usage.ts): the platform admin's, so nobody else is asked. Null while it is under 80% or R2 is not set up.
            req.session?.role === 'platform_admin' ? readR2Banner() : Promise.resolve(null),
        ]);
        if (!health) {
            res.status(404).json({ error: 'Not found.' });
            return;
        }
        res.json({ ...health, webhooks, r2 });
    } catch (err) {
        log('error', 'api.tenant_health_failed', describeError(err));
        if (isMissingSchema(err)) {
            res.status(500).json({ error: MIGRATION_HINT, migrationPending: true });
            return;
        }
        res.status(500).json({ error: 'Failed to read tenant health.' });
    }
});

// ─── Attention ──────────────────────────────────────────────────────────────

/**
 * What needs the owner, for every page at once (UX overhaul, research R-02): the heartbeat, the items Today lists, and the count
 * beside each nav entry. Any role may read it, as every role may open the screens it counts. Tenant-scoped like every route here;
 * `counts.platform` is added for a platform_admin session and for no one else.
 *
 * Aggregate reads of columns only, no Graph call (`src/services/attention.ts`). A failed read is a 500, never a partial answer: a
 * summary that dropped the section it could not read would say "nothing needs you".
 */
router.get('/attention', async (req, res) => {
    try {
        res.json(await getAttention(getTenantId(req), { platformAdmin: req.session?.role === 'platform_admin' }));
    } catch (err) {
        log('error', 'api.attention_failed', describeError(err));
        if (isMissingSchema(err)) {
            res.status(500).json({ error: ATTENTION_MIGRATION_HINT, migrationPending: true });
            return;
        }
        res.status(500).json({ error: 'Failed to read what needs attention.' });
    }
});

// ─── Dashboard Stats ────────────────────────────────────────────────────────

/**
 * The window `/stats` and `/stats/campaigns` answer for (A1): a number of days, or null for all
 * time. Absent, `all`, or anything that is not a positive whole number is all time — the answer
 * both routes gave before they took a window, so Overview (which sends none) is unchanged. A
 * number is clamped exactly as the chart routes clamp theirs, then bound as a parameter.
 */
export function statsWindowDays(raw: unknown): number | null {
    const days = clampDays(raw, 0);
    return days > 0 ? days : null;
}

router.get('/stats', async (req, res) => {
    try {
        const tenantId = getTenantId(req);
        const owned = interactionsOwnedBy(1);
        // A1: the interaction counts, the reach and the platform split answer for one window.
        // The rolling 24h `todayActivity` and the campaign/creator counts are not about a
        // window, so they keep their own queries and parameters.
        const days = statsWindowDays(req.query.days);
        const inWindow = days === null ? '' : ' AND i.timestamp > NOW() - make_interval(days => $2::int)';
        const windowParams: unknown[] = days === null ? [tenantId] : [tenantId, days];

        // `activeCreators` is the one count here that is not about the tenant's own data. For a
        // platform_admin it stays what it always was — how many creators the deployment runs.
        // For a normal user that number is meaningless and mildly disclosive, so they get the
        // count of tenants they can actually see.
        //
        // Which means the number answers two different questions depending on who asks, and
        // nothing in the response said which. `activeCreatorsScope` below is the missing half:
        // a UI cannot label this honestly without it, and "Active creators: 1" meaning
        // "everyone on this deployment" and "the one account you belong to" are not the same
        // claim. Note that nothing in `dashboard/` reads either field today — the redesign
        // dropped the tile — so this is here for whoever puts it back.
        const isPlatformAdmin = req.session?.role === 'platform_admin';
        const creatorsQuery = isPlatformAdmin
            ? pool.query('SELECT COUNT(*)::int as count FROM creators WHERE is_active = true')
            : pool.query(
                `SELECT COUNT(*)::int as count
                   FROM memberships m JOIN creators c ON c.id = m.creator_id
                  WHERE m.user_id = $1 AND c.is_active = true`,
                [req.session?.userId]
            );

        const [total, sent, failed, campaigns, creators, today, uniqueUsers, instagram, facebook, outcomeRows] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned}${inWindow}`, windowParams),
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned}${inWindow} AND i.status = 'SENT'`, windowParams),
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned}${inWindow} AND i.status = 'FAILED'`, windowParams),
            // `AND is_active` is new and the field has been called `activeCampaigns` all
            // along: it counted every campaign including the paused ones, so the tile said
            // "12 active campaigns" while eleven of them were switched off.
            pool.query(
                'SELECT COUNT(*)::int as count FROM campaigns WHERE creator_id = $1 AND is_active = true',
                [tenantId]
            ),
            creatorsQuery,
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned} AND i.timestamp > NOW() - INTERVAL '24 hours'`, [tenantId]),
            pool.query(`SELECT COUNT(DISTINCT i.sender_username)::int as count FROM interactions i WHERE ${owned}${inWindow}`, windowParams),
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned}${inWindow} AND i.platform = 'instagram'`, windowParams),
            pool.query(`SELECT COUNT(*)::int as count FROM interactions i WHERE ${owned}${inWindow} AND i.platform = 'facebook'`, windowParams),
            // The same window, sorted into what became of each DM (src/services/outcomes.ts): delivered, handled by design, needs
            // the owner, in flight, blocked by the person. One pass, classified in SQL with the patterns `failureReasons.ts` reads.
            pool.query(
                `SELECT ${outcomeCountsSql()}, COUNT(DISTINCT i.sender_username) FILTER (WHERE o.outcome = 'delivered')::int AS people_delivered
                   FROM interactions i CROSS JOIN ${outcomeLateral()} WHERE ${owned}${inWindow}`,
                windowParams
            ),
        ]);

        const totalCount = total.rows[0].count;
        const sentCount = sent.rows[0].count;
        const outcomes = readOutcomeCounts(outcomeRows?.rows?.[0]);

        res.json({
            totalInteractions: totalCount,
            sent: sentCount,
            failed: failed.rows[0].count,
            /**
             * Delivered ÷ (delivered + actionable), a whole percent: the one definition (audit OV-20). It was sent ÷ every row, so a
             * person who already had their reply, or a send cap doing its job, counted against the account. `null` when nothing has
             * been attempted yet: no rate is not 0%.
             */
            successRate: successPercent(outcomes),
            /** What became of every row of the window. `sent` is `delivered`; `failed` still counts every FAILED row, expected or not. */
            outcomes,
            activeCampaigns: campaigns.rows[0].count,
            activeCreators: creators.rows[0].count,
            /** 'deployment' = every active creator here; 'memberships' = the ones you can see. */
            activeCreatorsScope: isPlatformAdmin ? 'deployment' : 'memberships',
            todayActivity: today.rows[0].count,
            /** Every distinct commenter of the window, whether or not their DM was delivered (the "of N who commented" half). */
            uniqueUsersReached: uniqueUsers.rows[0].count,
            /** The distinct senders whose DM was delivered (NUM-2b): what "people reached" claimed and did not count. */
            uniqueUsersDelivered: Number(outcomeRows?.rows?.[0]?.people_delivered) || 0,
            instagramCount: instagram.rows[0].count,
            facebookCount: facebook.rows[0].count,
            /** The window the counts above answer for, in days; null = all time. */
            days,
        });
    } catch (err) {
        log('error', 'api.stats_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch stats.' });
    }
});

// ─── Hourly Stats (for chart) ───────────────────────────────────────────────

/**
 * The window these charts look back over, in days.
 *
 * `parseInt(...) || 7` kept this out of injection range, but it let anything through that
 * parsed as a number — and `?days=99999999999` reached Postgres and failed the whole request
 * with "interval field value out of range". Clamped, then bound as a parameter.
 */
function clampDays(raw: unknown, fallback: number): number {
    const parsed = parseInt(raw as string, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return fallback;
    return Math.min(parsed, 365);
}

router.get('/stats/hourly', async (req, res) => {
    try {
        const days = clampDays(req.query.days, 7);
        const result = await pool.query(`
            SELECT
                DATE_TRUNC('hour', i.timestamp) as hour,
                COUNT(*) FILTER (WHERE i.status = 'SENT')::int as sent,
                COUNT(*) FILTER (WHERE i.status = 'FAILED')::int as failed
            FROM interactions i
            WHERE ${interactionsOwnedBy(1)}
              AND i.timestamp > NOW() - ($2::text || ' days')::interval
            GROUP BY hour
            ORDER BY hour ASC
        `, [getTenantId(req), String(days)]);
        res.json(result.rows);
    } catch (err) {
        log('error', 'api.stats_hourly_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch hourly stats.' });
    }
});

// ─── Daily Stats (for chart) ────────────────────────────────────────────────

/**
 * `GET /stats/daily?days=N`: one row per day for the last N days, the days of the TENANT'S zone (`tenantTimezone`), oldest first.
 *
 * Each row: `day` ('YYYY-MM-DD'), the legacy `sent` and `failed`, the outcome split of that day's comment DMs (`delivered`,
 * `by_design`, `actionable`, `pending`, `blocked`: src/services/outcomes.ts) and `assistant_replies`, the DMs the assistant sent
 * that day (outbound `messages` with `sender = 'ai'`). The two series are different things: a comment auto-reply is a DM sent in
 * answer to a comment; an assistant reply answers a DM someone started. Overview's strip used to draw only the first and was
 * all zeros on days the assistant had answered people (audit OV-18).
 *
 * Days are cut in the tenant's zone, so "today" is the owner's today: it used to be the database session's `CURRENT_DATE`, which
 * is UTC, and an evening at UTC+3 landed on tomorrow's bar. A tenant that never chose a zone is read in UTC, as before.
 */
router.get('/stats/daily', async (req, res) => {
    try {
        const days = clampDays(req.query.days, 30);
        const tenantId = getTenantId(req);

        let zone = 'UTC';
        try {
            zone = (await tenantTimezone(tenantId)).tz;
        } catch (err) {
            // The zone is a nicety for the chart, not a reason for it to fail: UTC is what it always was.
            log('warn', 'api.stats_daily_timezone_unreadable', describeError(err));
        }

        // `generate_series` first, interactions LEFT JOINed onto it — a day with nothing
        // still gets a row. The plain GROUP BY this replaced only emitted a row for a day
        // that had at least one interaction, so `dayStrip` (charts.js) never received the
        // empty days it exists to show as empty cells; it drew exactly as many cells as
        // there were rows, however few. Stretched to fill a wide chart card, two real days
        // out of a claimed seven rendered as two giant bars instead of seven modest ones.
        // The two series are aggregated per day FIRST (each over just the window) and joined onto the series after, so a day's
        // interactions and its assistant replies cannot multiply each other and neither scans the tenant's whole history.
        const run = (tz: string) => pool.query(`
            WITH span AS (
                SELECT ((NOW() AT TIME ZONE $3::text)::date - ($2::int - 1)) AS first_day,
                       (NOW() AT TIME ZONE $3::text)::date AS last_day
            ), series AS (
                SELECT d::date AS day
                  FROM span, generate_series(span.first_day::timestamp, span.last_day::timestamp, '1 day'::interval) AS d
            ), comment_dms AS (
                SELECT (i.timestamp AT TIME ZONE $3::text)::date AS day,
                       COUNT(*) FILTER (WHERE i.status = 'SENT')::int AS sent,
                       COUNT(*) FILTER (WHERE i.status = 'FAILED')::int AS failed,
                       ${outcomeCountsSql()}
                  FROM interactions i
                  CROSS JOIN ${outcomeLateral()}
                 WHERE ${interactionsOwnedBy(1)}
                   AND i.timestamp >= (SELECT first_day FROM span)::timestamp AT TIME ZONE $3::text
                 GROUP BY 1
            ), assistant AS (
                SELECT (m.created_at AT TIME ZONE $3::text)::date AS day,
                       COUNT(*)::int AS assistant_replies
                  FROM messages m
                  JOIN conversations cv ON cv.id = m.conversation_id
                 WHERE cv.creator_id = $1
                   AND m.direction = 'outbound' AND m.sender = 'ai'
                   AND m.created_at >= (SELECT first_day FROM span)::timestamp AT TIME ZONE $3::text
                 GROUP BY 1
            )
            SELECT to_char(series.day, 'YYYY-MM-DD') AS day,
                   COALESCE(c.sent, 0)::int AS sent,
                   COALESCE(c.failed, 0)::int AS failed,
                   COALESCE(c.delivered, 0)::int AS delivered,
                   COALESCE(c.by_design, 0)::int AS by_design,
                   COALESCE(c.actionable, 0)::int AS actionable,
                   COALESCE(c.pending, 0)::int AS pending,
                   COALESCE(c.blocked, 0)::int AS blocked,
                   COALESCE(a.assistant_replies, 0)::int AS assistant_replies
              FROM series
              LEFT JOIN comment_dms c ON c.day = series.day
              LEFT JOIN assistant a ON a.day = series.day
             ORDER BY series.day ASC
        `, [tenantId, days, tz]);

        let result;
        try {
            result = await run(zone);
        } catch (err) {
            // 22023 = invalid_parameter_value: this database does not know a zone name the JavaScript side accepted.
            if ((err as { code?: string }).code !== '22023' || zone === 'UTC') throw err;
            log('warn', 'api.stats_daily_timezone_unknown', { zone });
            result = await run('UTC');
        }
        res.json(result.rows);
    } catch (err) {
        log('error', 'api.stats_daily_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch daily stats.' });
    }
});

// ─── Campaigns CRUD ─────────────────────────────────────────────────────────

/**
 * A campaign row from `GET /campaigns` with its `outcome_*` columns folded into `counts.all`
 * (`{ delivered, by_design, actionable, pending, blocked }`), the shape specs/001-dashboard-ux/contracts/api.md gives it.
 */
function withOutcomeCounts(row: Record<string, unknown>): Record<string, unknown> {
    const rest: Record<string, unknown> = {};
    const picked: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
        if (key.startsWith('outcome_')) picked[key.slice('outcome_'.length)] = value;
        else rest[key] = value;
    }
    return { ...rest, counts: { all: readOutcomeCounts(picked) } };
}

router.get('/campaigns', async (req, res) => {
    try {
        // `sent_count`, `failed_count` and `total_interactions` are the legacy counts and stay as they were. `counts.all` is what
        // became of each of the campaign's DMs (src/services/outcomes.ts): a card can then say "delivered 12 · handled by design 4"
        // and keep red for the ones that need the owner (audit CA-03). The outcome columns are read into `counts` below, not sent flat.
        const result = await pool.query(`
            SELECT
                c.*,
                COUNT(i.id)::int as total_interactions,
                COUNT(i.id) FILTER (WHERE i.status = 'SENT')::int as sent_count,
                COUNT(i.id) FILTER (WHERE i.status = 'FAILED')::int as failed_count,
                ${outcomeCountsSql('i.id', 'o.outcome', 'outcome_')}
            FROM campaigns c
            LEFT JOIN interactions i ON i.campaign_id = c.id
            LEFT JOIN ${outcomeLateral()} ON TRUE
            WHERE c.creator_id = $1
            GROUP BY c.id
            ORDER BY c.created_at DESC
        `, [getTenantId(req)]);
        res.json(result.rows.map(withOutcomeCounts));
    } catch (err) {
        log('error', 'api.campaigns_list_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch campaigns.' });
    }
});

/**
 * Validate an incoming `match_mode`.
 *
 * Rejected rather than coerced, unlike the read path in `src/utils/arabic.ts`. The asymmetry
 * is the point: a campaign owner who types `match_mode: "exact"` and is silently given
 * substring matching has been told their keyword is safe when it is not. On the webhook path
 * the tradeoff runs the other way, where the alternative to a fallback is answering nobody.
 *
 * `undefined` means "not supplied" and leaves the column alone.
 */
function readMatchMode(body: any): { ok: true; value?: string } | { ok: false; error: string } {
    if (!('match_mode' in (body ?? {})) || body.match_mode === undefined || body.match_mode === null) {
        return { ok: true };
    }
    if (!isKeywordMatchMode(body.match_mode)) {
        return {
            ok: false,
            error: `match_mode must be one of: ${KEYWORD_MATCH_MODES.join(', ')}.`,
        };
    }
    return { ok: true, value: body.match_mode };
}

router.post('/campaigns', canOperate, async (req, res) => {
    try {
        const { trigger_keyword, dm_template, public_reply_template, post_id, is_active } = req.body;

        if (!trigger_keyword || !dm_template) {
            res.status(400).json({ error: 'trigger_keyword and dm_template are required.' });
            return;
        }

        const matchMode = readMatchMode(req.body);
        if (!matchMode.ok) {
            res.status(400).json({ error: matchMode.error });
            return;
        }

        // `creator_id` in the request body is deliberately ignored: honouring it would let any
        // session create a campaign inside another tenant. The session decides the owner, and
        // only the session. Use /auth/switch-tenant to write somewhere else.
        const creatorId = getTenantId(req);

        const result = await pool.query(
            // `COALESCE($7, 'substring')` rather than relying on the column default, because
            // binding NULL to a NOT NULL DEFAULT column is an error, not a default.
            `INSERT INTO campaigns (creator_id, trigger_keyword, dm_template, public_reply_template, post_id, is_active, match_mode)
             VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, 'substring')) RETURNING *`,
            [
                creatorId, trigger_keyword, dm_template, public_reply_template || null,
                post_id || null, is_active !== false, matchMode.value ?? null,
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        log('error', 'api.campaign_create_failed', describeError(err));
        res.status(500).json({ error: 'Failed to create campaign.' });
    }
});

/**
 * POST /campaigns/try — "what would my campaigns do with this comment?" A dry run: it writes nothing.
 *
 * The decision is `matchCampaign`'s own rule over the same live campaigns the webhook loads
 * (src/services/campaignTry.ts), plus the unsaved `draft` the editor is holding. Gated like
 * GET /campaigns, not like the writes: it only reads, so a viewer may try a comment.
 */
router.post('/campaigns/try', async (req, res) => {
    const parsed = parseTryRequest(req.body);
    if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
    }
    try {
        res.json(await tryComment(getTenantId(req), parsed.value));
    } catch (err) {
        // The comment is the follower's words; it stays out of the log.
        log('error', 'api.campaign_try_failed', describeError(err));
        res.status(500).json({ error: 'Failed to try the comment.' });
    }
});

router.put('/campaigns/:id', canOperate, async (req, res) => {
    try {
        const { id } = req.params;
        const { trigger_keyword, dm_template, public_reply_template, post_id, is_active } = req.body;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Campaign not found.' });
            return;
        }

        const matchMode = readMatchMode(req.body);
        if (!matchMode.ok) {
            res.status(400).json({ error: matchMode.error });
            return;
        }

        const result = await pool.query(
            // `public_reply_template` and `post_id` are assigned unconditionally on purpose:
            // both are clearable, and COALESCE would make "remove the post targeting" — the
            // difference between a campaign that fires on one post and one that fires on every
            // post — impossible to express. `match_mode` is COALESCEd instead, because it has
            // no "cleared" state and omitting it must not silently reset a campaign the owner
            // deliberately switched to word matching.
            `UPDATE campaigns
             SET trigger_keyword = COALESCE($1, trigger_keyword),
                 dm_template = COALESCE($2, dm_template),
                 public_reply_template = $3,
                 post_id = $4,
                 is_active = COALESCE($5, is_active),
                 match_mode = COALESCE($6, match_mode)
             WHERE id = $7 AND creator_id = $8 RETURNING *`,
            [
                trigger_keyword,
                dm_template,
                public_reply_template || null,
                post_id || null,
                typeof is_active === 'boolean' ? is_active : null,
                matchMode.value ?? null,
                id,
                getTenantId(req)
            ]
        );

        // No row means either no such campaign or one belonging to someone else. Both are 404:
        // the difference is exactly the information an attacker is probing for.
        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Campaign not found.' });
            return;
        }
        res.json(result.rows[0]);
    } catch (err) {
        log('error', 'api.campaign_update_failed', describeError(err));
        res.status(500).json({ error: 'Failed to update campaign.' });
    }
});

router.delete('/campaigns/:id', canOperate, async (req, res) => {
    try {
        const { id } = req.params;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Campaign not found.' });
            return;
        }

        // The `AND creator_id` here is the whole point: unscoped, this endpoint let any
        // authenticated session delete any tenant's campaign by id.
        const result = await pool.query(
            'DELETE FROM campaigns WHERE id = $1 AND creator_id = $2 RETURNING id',
            [id, getTenantId(req)]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Campaign not found.' });
            return;
        }
        res.json({ message: 'Campaign deleted.', id: result.rows[0].id });
    } catch (err) {
        log('error', 'api.campaign_delete_failed', describeError(err));
        res.status(500).json({ error: 'Failed to delete campaign.' });
    }
});

// ─── Campaigns Stats Leaderboard ─────────────────────────────────────────────

/** How many campaigns `/stats/campaigns` lists unless asked for more. */
export const CAMPAIGN_STATS_DEFAULT_LIMIT = 5;
/** The most it lists for a number; `limit=all` lifts the cap, because Analytics must be able to see every campaign (audit OV-20). */
export const CAMPAIGN_STATS_MAX_LIMIT = 500;

/**
 * `?limit=` on `/stats/campaigns`: 'all' for no cap (null), a whole number of 1 or more up to 500, else the default five.
 * The table it feeds is a leaderboard, so five stays the answer for a caller that does not ask.
 */
export function campaignStatsLimit(raw: unknown): number | null {
    if (raw === 'all') return null;
    const n = typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n >= 1 ? Math.min(n, CAMPAIGN_STATS_MAX_LIMIT) : CAMPAIGN_STATS_DEFAULT_LIMIT;
}

router.get('/stats/campaigns', async (req, res) => {
    try {
        // A1: the same window as /stats. It goes in the JOIN's ON clause, not a WHERE: a WHERE
        // runs after the LEFT JOIN and would drop every campaign with no interaction in the
        // window, which is exactly the campaign the operator needs to see at zero.
        const days = statsWindowDays(req.query.days);
        const inWindow = days === null ? '' : ' AND i.timestamp > NOW() - make_interval(days => $2::int)';
        const limit = campaignStatsLimit(req.query.limit);
        // `sent_count` and `failed_count` are the legacy counts. The outcome columns say what became of the rest: a DM that was
        // never sent because the person already had their reply is `by_design`, not a failure of the campaign.
        const result = await pool.query(`
            SELECT
                c.id,
                c.trigger_keyword,
                COUNT(i.id)::int as total_triggers,
                COUNT(i.id) FILTER (WHERE i.status = 'SENT')::int as sent_count,
                COUNT(i.id) FILTER (WHERE i.status = 'FAILED')::int as failed_count,
                ${outcomeCountsSql()}
            FROM campaigns c
            LEFT JOIN interactions i ON i.campaign_id = c.id${inWindow}
            LEFT JOIN ${outcomeLateral()} ON TRUE
            WHERE c.creator_id = $1
            GROUP BY c.id, c.trigger_keyword
            ORDER BY total_triggers DESC${limit === null ? '' : `
            LIMIT ${limit}`}
        `, days === null ? [getTenantId(req)] : [getTenantId(req), days]);
        res.json(result.rows);
    } catch (err) {
        log('error', 'api.campaign_stats_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch campaign stats.' });
    }
});

// ─── Why DMs fail (A5) ──────────────────────────────────────────────────────
//
// The FAILED interactions of the window, grouped by the exact `error_log` text in SQL and then
// folded into reasons by `summariseFailures` (src/services/failureReasons.ts): a Meta code, one
// of the pipeline's named reasons, or a normalised first line. `total` is every FAILED row in
// the window — a window SUM, computed before the LIMIT, so it is exact however many distinct
// texts there are.

router.get('/stats/failures', async (req, res) => {
    try {
        // NUM-9: the panel follows Numbers' range. No `days` (or `days=all`) is all time, like /stats; a number is clamped to 365.
        const days = statsWindowDays(req.query.days);
        const inWindow = days === null ? '' : '\n              AND i.timestamp > NOW() - make_interval(days => $2::int)';
        // `expected_total` is the part of `total` the pipeline chose (a send cap, a person who already had their reply, a public reply
        // sent instead): the same judgement `classifyOutcome` makes, in SQL, over every FAILED row and not only the texts returned.
        const result = await pool.query(`
            SELECT
                i.error_log,
                COUNT(*)::int AS count,
                MAX(i.timestamp) AS last_at,
                (SUM(COUNT(*)) OVER ())::int AS total,
                (SUM(CASE WHEN ${expectedFailureSql('i.error_log')} THEN COUNT(*) ELSE 0 END) OVER ())::int AS expected_total
            FROM interactions i
            WHERE ${interactionsOwnedBy(1)}
              AND i.status = 'FAILED'${inWindow}
            GROUP BY i.error_log
            ORDER BY count DESC, last_at DESC
            LIMIT ${FAILURE_TEXT_GROUPS}
        `, days === null ? [getTenantId(req)] : [getTenantId(req), days]);
        res.json({ days, ...summariseFailures(result.rows) });
    } catch (err) {
        log('error', 'api.failure_reasons_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch failure reasons.' });
    }
});

// ─── Export Interactions (CSV Exporter) ──────────────────────────────────────
// The download itself is registered above the auth boundary and carries its own one-shot
// token; this is the authenticated half that hands that token out.

router.post('/interactions/export/token', (req, res) => {
    // The tenant rides along in the token string (see parseExportDownload) because the
    // download itself runs above the auth boundary and has no session to read.
    const tenantId = getTenantId(req);
    res.json({ token: `${tenantId}~${createDownloadToken(exportScopeFor(tenantId))}` });
});

// ─── Interactions (Activity Log) ────────────────────────────────────────────

/**
 * `?since=` on GET /interactions (O9): an ISO 8601 date-time, as `Date.toISOString()` writes it
 * (a date alone, or an offset instead of `Z`, is accepted too). Returns the instant normalised to
 * UTC ISO, `null` when the parameter is absent or empty, and `undefined` when it is present but not
 * a date-time — the route answers that with a 400 rather than quietly returning the whole log,
 * which for "failed today" would be exactly the wrong count.
 */
export function parseSinceParam(raw: unknown): string | null | undefined {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 40) return undefined;
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
    const parts = iso.exec(raw);
    if (!parts) return undefined;
    // `new Date('2026-02-31')` is 3 March, not an error; the calendar date has to exist.
    const [y, m, d] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    const day = new Date(Date.UTC(y, m - 1, d));
    if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) return undefined;
    const at = new Date(raw);
    return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

router.get('/interactions', async (req, res) => {
    try {
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
        const status = req.query.status as string;
        const search = req.query.search as string;
        const platform = req.query.platform as string;
        const campaign_id = req.query.campaign_id as string;
        const offset = (page - 1) * limit;

        const since = parseSinceParam(req.query.since);
        if (since === undefined) {
            res.status(400).json({ error: 'since must be an ISO 8601 date-time, e.g. 2026-09-27T00:00:00.000Z.' });
            return;
        }

        const params: any[] = [getTenantId(req)];
        const conditions: string[] = [interactionsOwnedBy(1)];

        // Bound, never interpolated: the value is a normalised ISO string by now, but the
        // parameter is what makes that irrelevant.
        if (since) {
            params.push(since);
            conditions.push(`i.timestamp >= $${params.length}::timestamptz`);
        }

        if (status && ['SENT', 'FAILED', 'PENDING'].includes(status)) {
            params.push(status);
            conditions.push(`i.status = $${params.length}`);
        }

        // `?outcome=actionable` is what became of the DM, not the status it was written with (src/services/outcomes.ts): the
        // owner's "failed today" is the ones that need him, and a person who already had their reply is not one of those.
        const outcome = req.query.outcome;
        if (isOutcome(outcome)) {
            params.push(outcome);
            conditions.push(`${outcomeSql()} = $${params.length}`);
        }

        if (search) {
            params.push(`%${search}%`);
            conditions.push(`i.sender_username ILIKE $${params.length}`);
        }

        if (platform && ['instagram', 'facebook'].includes(platform)) {
            params.push(platform);
            conditions.push(`i.platform = $${params.length}`);
        }

        if (campaign_id) {
            params.push(campaign_id);
            conditions.push(`i.campaign_id = $${params.length}`);
        }

        const whereClause = 'WHERE ' + conditions.join(' AND ');

        const countQuery = `SELECT COUNT(*)::int as total FROM interactions i ${whereClause}`;
        const countResult = await pool.query(countQuery, params);

        const dataParams = [...params, limit, offset];
        const dataQuery = `
            SELECT 
                i.*,
                c.trigger_keyword
            FROM interactions i
            LEFT JOIN campaigns c ON c.id = i.campaign_id
            ${whereClause}
            ORDER BY i.timestamp DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `;

        const dataResult = await pool.query(dataQuery, dataParams);

        res.json({
            // `outcome` is new on every row and nothing else changed: the dashboard draws the pill from it, so it never has its
            // own copy of which failures were expected.
            data: dataResult.rows.map((row) => ({ ...row, outcome: classifyOutcome(row.status, row.error_log) })),
            pagination: {
                page,
                limit,
                total: countResult.rows[0].total,
                totalPages: Math.ceil(countResult.rows[0].total / limit),
            }
        });
    } catch (err) {
        log('error', 'api.interactions_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch interactions.' });
    }
});

// ─── Settings: Token Management ─────────────────────────────────────────────

/**
 * Record what Meta just said about a token, so the admin tenant list has something real to
 * show. Without this, `token_status` only ever changes when a token is saved, and a token
 * that expired last week still reads as the status it had the day it was pasted in.
 *
 * Best-effort: a failed write must not turn a successful status check into an error.
 */
async function recordTokenStatus(
    creatorId: string, status: 'valid' | 'invalid', error: string | null
): Promise<void> {
    try {
        await pool.query(
            `UPDATE creators
                SET token_status = $1, token_last_checked_at = NOW(), token_error = $2
              WHERE id = $3`,
            [status, error, creatorId]
        );
    } catch (err) {
        log('warn', 'token.status_record_failed', { message: (err as Error).message });
    }
}

router.get('/settings/token/status', async (req, res) => {
    try {
        const creatorId = getTenantId(req);
        const creator = await getTenant(creatorId, [
            'id', 'instagram_page_id', 'facebook_page_id', 'is_active', 'page_access_token'
        ]);

        if (!creator) {
            res.json({ status: 'no_creator', message: 'No creator account found.' });
            return;
        }

        // Already decrypted by getTenant — every creator read goes through one place.
        const token = creator.page_access_token;

        // A tenant created by name (v34) has no token yet: say so, and neither ask Meta about `null` nor record a
        // red "invalid" against a connection that was never made.
        if (!token) {
            res.json({
                status: 'not_connected',
                // The stable name of this state (src/services/errorCodes.ts), so the dashboard shows its own sentence and not `message`.
                code: 'NOT_CONNECTED',
                message: NOT_CONNECTED_MESSAGE,
                expiresAt: null,
                dataAccessExpiresAt: null,
                instagramPageId: creator.instagram_page_id,
                facebookPageId: creator.facebook_page_id,
                isActive: creator.is_active,
            });
            return;
        }

        // Meta did not answer about THIS token (a timeout, a network failure, a 5xx, a rate limit, a body that is not an
        // inspection). That says nothing about the token, so it is `unknown`, and NOTHING is written: a Meta hiccup used to be
        // stored as `invalid`, which turned a working connection red on the dashboard and in the admin tenant list until the
        // next check (OV-08).
        const unanswered = (why: Record<string, unknown>) => {
            log('warn', 'token.status_unanswered', { creator_id: creatorId, ...why });
            res.json({
                status: 'unknown',
                message: TOKEN_CHECK_UNANSWERED_MESSAGE,
                expiresAt: null,
                dataAccessExpiresAt: null,
                instagramPageId: creator.instagram_page_id,
                facebookPageId: creator.facebook_page_id,
                isActive: creator.is_active,
            });
        };

        // Validate token against Meta API. Through `metaHttp` like every other Graph call: it has a 10 s timeout, which the
        // bare `axios` it replaces did not, so a hung socket cost the whole function budget.
        try {
            const debugRes = await metaHttp.get('https://graph.facebook.com/debug_token', {
                params: { input_token: token, access_token: token }
            });

            const data = debugRes.data?.data;
            if (!isDebugTokenAnswer(data)) {
                unanswered({ reason: 'not_an_inspection' });
                return;
            }

            // `describeInspection` rather than reading `data` field by field, so this endpoint
            // and the re-check action cannot disagree about what a healthy token looks like —
            // and so `data_access_expires_at` is finally read at all.
            //
            // That omission was the whole bug here. A never-expiring PAGE token reports
            // `expires_at: 0`, so `expiresAt` was always null and the dashboard rendered
            // "never expires" — while data access, which lapses 90 days after the account last
            // re-authorised, ticked down unseen. `scripts/diagnose.mjs` has always reported it.
            // When it lapses every Meta call returns code 190 and the product stops, with the
            // dashboard still showing a valid token that never expires.
            const inspection = describeInspection(data);

            await recordTokenStatus(
                creatorId,
                inspectionStatus(inspection),
                inspection.error
            );
            res.json({
                status: inspectionStatus(inspection),
                type: inspection.type,
                expiresAt: inspection.expiresAt?.toISOString() ?? null,
                // Additive, and the field this endpoint was missing.
                dataAccessExpiresAt: inspection.dataAccessExpiresAt?.toISOString() ?? null,
                scopes: inspection.scopes,
                missingScopes: inspection.missingScopes,
                error: inspection.error,
                instagramPageId: creator.instagram_page_id,
                facebookPageId: creator.facebook_page_id,
                isActive: creator.is_active,
            });
        } catch (metaErr: any) {
            if (isMetaUnavailable(metaErr)) {
                unanswered(describeError(metaErr));
                return;
            }
            await recordTokenStatus(
                creatorId, 'invalid',
                metaErr?.response?.data?.error?.message || 'Token validation call to Meta failed.'
            );
            res.json({
                status: 'invalid',
                message: 'Token validation failed — token may be expired or revoked.',
                expiresAt: null,
                dataAccessExpiresAt: null,
                instagramPageId: creator.instagram_page_id,
                facebookPageId: creator.facebook_page_id,
                isActive: creator.is_active,
            });
        }
    } catch (err) {
        log('error', 'token.status_failed', describeError(err));
        res.status(500).json({ error: 'Failed to check token status.' });
    }
});

router.post('/settings/token', canAdminister, async (req, res) => {
    try {
        let { token } = req.body;

        if (!token) {
            res.status(400).json({ error: 'Token is required.' });
            return;
        }

        // Attempt to extend the token lifetime automatically
        const appId = process.env.META_APP_ID;
        const appSecret = process.env.META_APP_SECRET;
        if (appId && appSecret) {
            try {
                const extendRes = await axios.get(`https://graph.facebook.com/${API_VERSION}/oauth/access_token`, {
                    params: {
                        grant_type: 'fb_exchange_token',
                        client_id: appId,
                        client_secret: appSecret,
                        fb_exchange_token: token
                    }
                });
                if (extendRes.data && extendRes.data.access_token) {
                    token = extendRes.data.access_token;
                    log('info', 'token.extended');
                }
            } catch (extendErr: any) {
                log('warn', 'token.extend_skipped', describeError(extendErr));
                // Continue with the original token if extension fails
            }
        }

        // Validate the new token
        const debugRes = await axios.get('https://graph.facebook.com/debug_token', {
            params: { input_token: token, access_token: token }
        });

        const data = debugRes.data.data;

        if (!data.is_valid) {
            res.status(400).json({ error: 'Invalid token — Meta rejected it.' });
            return;
        }

        if (data.type !== 'PAGE') {
            res.status(400).json({ error: `Wrong token type: "${data.type}". You need a PAGE Access Token.` });
            return;
        }

        // Update the token in the database. Scoped to the session's tenant: the unscoped
        // `WHERE is_active = true` overwrote every active creator's token with this one.
        //
        // Encrypted on the way in. This is the write that migrates a legacy plaintext row —
        // there is no separate migration step, the row converts the next time it is saved.
        const creatorId = getTenantId(req);

        // encryptSecret throws when the key is unset. Say so plainly — the generic catch below
        // would render it as "Failed to update token", which points nowhere.
        let encryptedToken: string;
        try {
            encryptedToken = encryptSecret(token);
        } catch (keyErr) {
            log('error', 'token.encryption_failed', describeError(keyErr));
            res.status(500).json({
                error: 'TOKEN_ENCRYPTION_KEY is not configured. Generate one with `openssl rand -hex 32` and set it before saving a token.'
            });
            return;
        }

        const result = await pool.query(
            `UPDATE creators
                SET page_access_token = $1,
                    token_status = 'valid',
                    token_last_checked_at = NOW(),
                    token_error = NULL
              WHERE id = $2 RETURNING instagram_page_id`,
            [encryptedToken, creatorId]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'No active creator found to update.' });
            return;
        }

        invalidateTenantCache();

        // A token write is the highest-consequence settings change in the product — it decides
        // whether anything works at all — and nothing recorded that it happened.
        await writeAudit(await actorFromSession(req.session), {
            action: AUDIT_ACTIONS.settingsTokenWrite,
            targetType: 'creator',
            targetId: creatorId,
            // The *fact*, never the value. `credential_replaced` avoids the word "token" so
            // the audit redaction pattern does not blank a boolean.
            detail: {
                credential_replaced: true,
                credential_type: data.type,
                scopes: data.scopes ?? [],
            },
        });

        res.json({
            message: 'Token updated successfully!',
            pageId: result.rows[0].instagram_page_id,
            type: data.type,
            expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
            scopes: data.scopes || [],
        });
    } catch (err: any) {
        log('error', 'token.update_failed', describeError(err));
        res.status(500).json({ error: err.response?.data?.error?.message || 'Failed to update token.' });
    }
});

/**
 * Re-check the acting tenant's token against Meta and record the answer.
 *
 * The counterpart of `POST /api/admin/tenants/:id/recheck-token`, for an operator who is only
 * a member of their own tenant. It exists separately from `GET /settings/token/status` — which
 * also calls Meta — because that one is a page render: it reports and forgets, so the two
 * expiry dates never reached a column and `token_status` could only change as a side effect of
 * somebody happening to open a page. This one is the explicit action, and it persists.
 */
router.post('/settings/token/recheck', canOperate, async (req, res) => {
    try {
        const creatorId = getTenantId(req);
        const result = await recheckTenantToken(creatorId);
        if (!result) {
            res.status(404).json({ error: 'No creator account found.' });
            return;
        }

        const actor = await actorFromSession(req.session);
        await writeAudit(actor, {
            action: AUDIT_ACTIONS.settingsTokenRecheck,
            targetType: 'creator',
            targetId: creatorId,
            detail: {
                result_status: result.tokenStatus,
                credential_type: result.tokenType,
                missing_scopes: result.missingScopes,
            },
        });

        res.json(result);
    } catch (err) {
        log('error', 'token.recheck_failed', describeError(err));
        res.status(500).json({ error: 'Failed to re-check the token.' });
    }
});

router.post('/settings/token/extend', canAdminister, async (req, res) => {
    try {
        const appId = process.env.META_APP_ID;
        const appSecret = process.env.META_APP_SECRET;

        if (!appId || !appSecret) {
            res.status(400).json({ error: 'META_APP_ID or META_APP_SECRET not configured in backend.' });
            return;
        }

        const creatorId = getTenantId(req);
        const creator = await getTenant(creatorId, ['id', 'page_access_token']);
        if (!creator) {
            res.status(404).json({ error: 'No active creator found.' });
            return;
        }

        const currentToken = creator.page_access_token;
        // Nothing to extend: a tenant created by name has no token (v34).
        if (!currentToken) {
            sendError(res, 409, 'META_NOT_CONNECTED', NOT_CONNECTED_MESSAGE);
            return;
        }

        const extendRes = await axios.get(`https://graph.facebook.com/${API_VERSION}/oauth/access_token`, {
            params: {
                grant_type: 'fb_exchange_token',
                client_id: appId,
                client_secret: appSecret,
                fb_exchange_token: currentToken
            }
        });

        if (extendRes.data && extendRes.data.access_token) {
            const newToken = extendRes.data.access_token;

            // Same reason as in POST /settings/token: a missing encryption key must not be
            // reported as "failed to extend", which sends you looking at Meta instead.
            let encryptedToken: string;
            try {
                encryptedToken = encryptSecret(newToken);
            } catch (keyErr) {
                log('error', 'token.encryption_failed', describeError(keyErr));
                res.status(500).json({
                    error: 'TOKEN_ENCRYPTION_KEY is not configured. Generate one with `openssl rand -hex 32` and set it before saving a token.'
                });
                return;
            }

            await pool.query(
                `UPDATE creators
                    SET page_access_token = $1, token_status = 'valid',
                        token_last_checked_at = NOW(), token_error = NULL
                  WHERE id = $2`,
                [encryptedToken, creatorId]
            );
            invalidateTenantCache();

            await writeAudit(await actorFromSession(req.session), {
                action: AUDIT_ACTIONS.settingsTokenExtend,
                targetType: 'creator',
                targetId: creatorId,
                detail: { credential_replaced: true },
            });

            res.json({ message: 'Token successfully extended to a never-expiring token.' });
        } else {
            res.status(400).json({ error: 'Failed to obtain an extended token from Meta.' });
        }
    } catch (err: any) {
        log('error', 'token.extend_failed', describeError(err));
        res.status(500).json({ error: err.response?.data?.error?.message || 'Failed to extend token.' });
    }
});

// ─── Creators ───────────────────────────────────────────────────────────────

// Listed every creator in the deployment to every session. It is now the tenants this session
// may act as — the same rows the switcher shows, in the shape the dashboard already expects.
router.get('/creators', async (req, res) => {
    try {
        const tenants = await listTenantsForSession(req.session!);
        const ids = tenants.map(t => t.id);

        const result = await pool.query(
            `SELECT id, instagram_page_id, is_active, created_at
               FROM creators WHERE id = ANY($1::uuid[]) ORDER BY created_at DESC`,
            [ids]
        );
        res.json(result.rows);
    } catch (err) {
        log('error', 'api.creators_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch creators.' });
    }
});

// ─── Posts Scheduler CRUD ────────────────────────────────────────────────────

router.get('/posts/scheduled', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM scheduled_posts WHERE creator_id = $1 ORDER BY scheduled_time DESC',
            [getTenantId(req)]
        );
        // One more query for the whole list: which media the retention sweep has already deleted (QA-01).
        res.json(await annotateMissingMedia(result.rows, (sql, params) => pool.query(sql, params)));
    } catch (err) {
        log('error', 'api.scheduled_list_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch scheduled posts.' });
    }
});

router.post('/posts/scheduled', canOperate, async (req, res) => {
    try {
        const { platform, post_type, caption, media_url, scheduled_time, publish_now, cover_url } = req.body;
        // "Also send this to TikTok": creates a second row, `platform = 'tiktok'`, sharing the
        // caption, video and time. A separate row rather than a third branch inside `both`,
        // so the Meta publish path and its partial-success bookkeeping are untouched.
        const alsoTikTok = req.body?.also_tiktok === true && platform !== 'tiktok';

        if (!platform || !post_type || !scheduled_time) {
            sendError(res, 400, 'POST_FIELDS_REQUIRED', 'platform, post_type, and scheduled_time are required.');
            return;
        }

        const when = new Date(scheduled_time);
        if (Number.isNaN(when.getTime())) {
            sendError(res, 400, 'INVALID_SCHEDULE_TIME', 'scheduled_time is not a valid date.');
            return;
        }

        // Rejected here rather than discovered by the cron at 00:00 UTC. A story scheduled to
        // `both` cannot work: Facebook runs first and throws, so Instagram — where it would
        // have published fine — is never reached.
        const unsupported = unsupportedPlatformCombination(platform, post_type)
            ?? (alsoTikTok ? unsupportedPlatformCombination('tiktok', post_type) : null);
        if (unsupported) {
            sendError(res, 400, 'POST_UNSUPPORTED_COMBINATION', { platform: String(platform), postType: String(post_type) }, unsupported);
            return;
        }

        // A carousel's images, and a TikTok photo's, are checked now. Instagram refuses a PNG
        // slide and TikTok a PNG or an outside link too, but only at publish time, in a card
        // nobody is looking at.
        const media = await validatePostMedia({
            platform, postType: post_type, mediaUrl: media_url, mediaUrls: req.body?.media_urls,
        });
        if (!media.ok) {
            sendError(res, 400, 'POST_MEDIA_INVALID', media.error);
            return;
        }
        // Instagram's reach levers (GROWTH.md §4): alt text, collaborators, trial reel. Checked
        // now, like the media; a lever this post's type can't use is dropped, not refused.
        const metaOptions = validateMetaOptions(req.body, {
            platform, postType: post_type,
            slideCount: post_type === 'carousel' ? (media.mediaUrls?.length ?? null) : null,
        });
        if (!metaOptions.ok) {
            sendError(res, 400, 'POST_OPTIONS_INVALID', metaOptions.error);
            return;
        }
        // The TikTok sibling may bring its own images — 9:16 versions of the same slides — and
        // otherwise shares the Meta row's, checked against TikTok's rules rather than Meta's.
        const ownTikTokList = req.body?.tiktok_media_urls;
        const tiktokMedia = alsoTikTok
            ? await validatePostMedia({
                platform: 'tiktok', postType: post_type, mediaUrl: media.mediaUrl,
                mediaUrls: ownTikTokList != null && !(Array.isArray(ownTikTokList) && ownTikTokList.length === 0)
                    ? ownTikTokList
                    : media.mediaUrls,
            })
            : null;
        if (tiktokMedia && !tiktokMedia.ok) {
            sendError(res, 400, 'POST_MEDIA_INVALID', tiktokMedia.error);
            return;
        }

        // The first comment (v61): checked now, like the media, for the row's own platform. It goes on the Meta row only, never the TikTok sibling.
        const firstComment = validateFirstComment(req.body?.first_comment, platform);
        if (!firstComment.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', firstComment.error);
            return;
        }

        // v63: the post's own call to action, and the automatic comments it turns off ('cta', 'links'). Meta row only, like the sources.
        const commentCta = validateFirstComment(req.body?.comment_cta, platform, 'comment_cta');
        if (!commentCta.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', commentCta.error);
            return;
        }
        const commentSkip = validateCommentSkip(req.body?.comment_skip);
        if (!commentSkip.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', commentSkip.error);
            return;
        }

        const creatorId = getTenantId(req);
        const creator = await getTenant(creatorId, [
            'id', 'page_access_token', 'instagram_page_id', 'facebook_page_id'
        ]);
        if (!creator) {
            res.status(400).json({ error: 'No active creator account found.' });
            return;
        }
        // Said now, to the person scheduling, rather than at publish time in a card nobody is looking at: a tenant created
        // by name (v34) has no Meta token until it connects, and the sweep would only fail the row.
        if (isMetaPlatform(platform) && !creator.page_access_token) {
            sendError(res, 409, 'META_NOT_CONNECTED', NOT_CONNECTED_MESSAGE);
            return;
        }

        const wantsTikTok = platform === 'tiktok' || alsoTikTok;
        const tiktokKind = isTikTokPhotoType(post_type) ? 'photo' : 'video';
        let tiktokOptions: ScheduledPostRow['platform_options'] = null;
        if (wantsTikTok) {
            // A photo post's image was checked with the rest of the media above.
            if (tiktokKind === 'video' && !media_url) {
                sendError(res, 400, 'TIKTOK_NEEDS_VIDEO', 'TikTok needs a video — upload one first.');
                return;
            }
            // Said now, to the person scheduling, rather than at publish time in a card nobody
            // is looking at.
            const connection = await getTikTokConnection(creatorId);
            if (!connection || connection.status !== 'active') {
                sendError(res, 409, 'TIKTOK_NOT_CONNECTED', 'TikTok is not connected — connect it in Settings first.');
                return;
            }
            // Direct Post or inbox is decided now, not at publish time, because Direct Post
            // needs the creator's choices and consent up front — there is no TikTok editor step
            // in which to make them later.
            const flags = await getTikTokPostingFlags();
            const scopes = connection.scopes ?? [];
            let mode = postModeFor(scopes.includes('video.publish'), flags.directPostEnabled);
            // Until the app is audited a direct post is private, so the creator may ask for an
            // inbox draft instead — provided the connection can deliver one.
            if (mode === 'direct' && !flags.audited && req.body?.tiktok_options?.mode === 'inbox'
                && scopes.includes('video.upload')) {
                mode = 'inbox';
            }
            const checked = mode === 'direct'
                ? validateTikTokOptions(req.body?.tiktok_options, { audited: flags.audited, media: tiktokKind })
                : validateTikTokInboxOptions(req.body?.tiktok_options, tiktokKind);
            if (!checked.ok) {
                sendError(res, 400, 'TIKTOK_OPTIONS_INVALID', checked.error);
                return;
            }
            tiktokOptions = checked.options;
        }

        const targets: string[] = [platform];
        if (alsoTikTok) targets.push('tiktok');
        const groupId = targets.length > 1 ? crypto.randomUUID() : null;

        // One transaction: a Meta row whose TikTok sibling failed to insert would look to the
        // operator like a TikTok post that silently vanished.
        const client = await pool.connect();
        const rows: any[] = [];
        try {
            await client.query('BEGIN');
            for (const target of targets) {
                const rowMedia = target === 'tiktok' && tiktokMedia ? tiktokMedia : media;
                const inserted = await client.query(
                    `INSERT INTO scheduled_posts
                         (creator_id, platform, post_type, caption, media_url, media_urls, scheduled_time, status, cover_url, group_id, platform_options, meta_options, first_comment, comment_cta, comment_skip)
                     VALUES ($1, $2, $3, $4, $5, $6::text[], $7, 'PENDING', $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14::text[]) RETURNING *`,
                    [
                        creatorId, target, post_type, caption || null, rowMedia.mediaUrl, rowMedia.mediaUrls, when,
                        // A cover image is an Instagram/Facebook concept; TikTok picks its own.
                        target === 'tiktok' ? null : (cover_url || null),
                        groupId,
                        target === 'tiktok' && tiktokOptions ? JSON.stringify(tiktokOptions) : null,
                        // Instagram's levers belong to the Meta row only, never its TikTok sibling.
                        target !== 'tiktok' && metaOptions.options ? JSON.stringify(metaOptions.options) : null,
                        target !== 'tiktok' ? firstComment.value : null,
                        target !== 'tiktok' ? commentCta.value : null,
                        target !== 'tiktok' ? commentSkip.value : null,
                    ]
                );
                rows.push(inserted.rows[0]);
            }
            await client.query('COMMIT');
        } catch (insertErr) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw insertErr;
        } finally {
            client.release();
        }

        const newPost = rows[0];

        if (publish_now) {
            log('info', 'publish.immediate_requested', { post_id: newPost.id, group_id: groupId });

            // Each row goes through the same claim and the same dispatcher as the sweep. This
            // branch used to carry its own copy of the Meta publish — which set PUBLISHING
            // without `claimed_at`, so a row whose invocation died was never reaped.
            const outcomes: { id: string; ok: boolean; error?: string }[] = [];
            for (const row of rows) {
                const claim = await pool.query(
                    `UPDATE scheduled_posts
                        SET status = 'PUBLISHING', claimed_at = NOW(), attempts = attempts + 1
                      WHERE id = $1 AND status = 'PENDING'
                  RETURNING *`,
                    [row.id]
                );
                const claimed = claim.rows[0];
                if (!claimed) continue;
                try {
                    await publishClaimedPost(claimed, {
                        id: creatorId,
                        page_access_token: creator.page_access_token,
                        instagram_page_id: creator.instagram_page_id ?? null,
                        facebook_page_id: creator.facebook_page_id ?? null,
                    });
                    outcomes.push({ id: row.id, ok: true });
                } catch (publishErr: any) {
                    log('error', 'publish.immediate_failed', {
                        post_id: row.id,
                        fb_post_id: publishErr instanceof PublishAttemptError ? publishErr.fbId : null,
                        ig_media_id: publishErr instanceof PublishAttemptError ? publishErr.igId : null,
                        ...describeError(publishErr),
                    });
                    outcomes.push({ id: row.id, ok: false, error: publishErr?.message ?? String(publishErr) });
                }
            }

            // Re-read: the publishers wrote the real outcome (PUBLISHED, FAILED, or for TikTok
            // PROCESSING / IN_INBOX). Not `attemptPublish`'s return value, which knows nothing
            // of the sibling row.
            const finalRows = await pool.query(
                'SELECT * FROM scheduled_posts WHERE id = ANY($1::uuid[]) ORDER BY platform = $2 DESC',
                [rows.map((r) => r.id), platform]
            );
            const primary = finalRows.rows.find((r: any) => r.id === newPost.id) ?? newPost;
            const group = finalRows.rows;
            const primaryFailure = outcomes.find((o) => o.id === newPost.id && !o.ok);

            // 201 for a row we just marked FAILED read as success to every caller, so a
            // publish that Meta rejected looked identical to one that went live. The shape of
            // the 502 is what the dashboard's publishFailure() already parses.
            if (primaryFailure) {
                res.status(502).json({ ...primary, status: 'FAILED', error: primaryFailure.error, group });
                return;
            }
            res.status(201).json({ ...primary, group });
            return;
        }

        res.status(201).json(rows.length > 1 ? { ...newPost, group: rows } : newPost);
    } catch (err) {
        log('error', 'api.scheduled_create_failed', describeError(err));
        res.status(500).json({ error: 'Failed to create scheduled post.' });
    }
});

router.put('/posts/scheduled/:id', canOperate, async (req, res) => {
    try {
        const { id } = req.params;
        const { platform, post_type, caption, media_url, scheduled_time, cover_url } = req.body;
        const rawTikTokOptions = req.body?.tiktok_options;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }

        const tenantId = getTenantId(req);

        // The create-time guard exists so a story scheduled to `both` is refused by the form
        // rather than by the cron at 00:00 UTC. The edit path had no equivalent, so the exact
        // combination it refuses could be assembled in two steps: create an instagram+story
        // post, then change it to `both`. That edit was accepted, and the failure arrived a
        // day later in a log nobody reads.
        //
        // The guard has to run against the EFFECTIVE combination, not the body: every column
        // below is `COALESCE($n, column)`, so a PUT sending only `platform` still has a
        // post_type, and it is the one already on the row. Read it first.
        const current = await queryOne<Pick<ScheduledPostRow, 'platform' | 'post_type' | 'status' | 'media_url' | 'media_urls' | 'meta_options' | 'first_comment_status'>>(
            'SELECT platform, post_type, status, media_url, media_urls, meta_options, first_comment_status FROM scheduled_posts WHERE id = $1 AND creator_id = $2',
            [id, tenantId]
        );
        if (!current) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }
        // Once the video is with TikTok, the row describes something that already happened;
        // editing it would change the record without changing the post.
        if (current.status === 'PUBLISHING' || current.status === 'PROCESSING' || current.status === 'IN_INBOX') {
            sendError(res, 409, 'POST_LOCKED', { status: current.status },
                `This post is already ${current.status === 'IN_INBOX' ? 'in your TikTok inbox' : 'being published'} and can no longer be edited.`);
            return;
        }

        const unsupported = unsupportedAfterEdit({ platform, post_type }, current);
        if (unsupported) {
            sendError(res, 400, 'POST_UNSUPPORTED_COMBINATION', { platform: String(platform ?? current.platform), postType: String(post_type ?? current.post_type) }, unsupported);
            return;
        }

        // The media is checked against the effective row too. Moving a carousel from facebook
        // to both has to re-check slides the PUT did not send, because Instagram takes JPEG
        // only — the same two-step edit the platform guard above exists for.
        const effectivePlatform = platform ?? current.platform;
        const effectiveType = post_type ?? current.post_type;
        const rawMediaUrls = req.body?.media_urls;
        const mediaTouched = platform != null || post_type != null || media_url != null || rawMediaUrls != null;
        let mediaUrlParam = media_url;
        let mediaUrlsParam: string[] | null = null;
        if (mediaTouched && (effectiveType === 'carousel' || (effectivePlatform === 'tiktok' && isTikTokPhotoType(effectiveType)))) {
            const checked = await validatePostMedia({
                platform: effectivePlatform,
                postType: effectiveType,
                mediaUrl: media_url ?? current.media_url,
                mediaUrls: rawMediaUrls ?? current.media_urls,
            });
            if (!checked.ok) {
                sendError(res, 400, 'POST_MEDIA_INVALID', checked.error);
                return;
            }
            mediaUrlParam = checked.mediaUrl;
            mediaUrlsParam = checked.mediaUrls;
        }

        // New Direct Post choices for a TikTok row, validated exactly as at create time.
        const tiktokKind = isTikTokPhotoType(effectiveType) ? 'photo' : 'video';
        let tiktokOptionsJson: string | null = null;
        if (rawTikTokOptions !== undefined && (platform ?? current.platform) === 'tiktok') {
            const { audited } = await getTikTokPostingFlags();
            if (!audited && rawTikTokOptions?.mode === 'inbox') {
                const connection = await getTikTokConnection(tenantId);
                if (!(connection?.scopes ?? []).includes('video.upload')) {
                    sendError(res, 409, 'TIKTOK_UPLOAD_PERMISSION_MISSING', 'Sending to TikTok drafts needs the upload permission — reconnect TikTok in Settings.');
                    return;
                }
                const inbox = validateTikTokInboxOptions(rawTikTokOptions, tiktokKind);
                if (!inbox.ok) {
                    sendError(res, 400, 'TIKTOK_OPTIONS_INVALID', inbox.error);
                    return;
                }
                tiktokOptionsJson = JSON.stringify(inbox.options);
            }
        }
        if (tiktokOptionsJson === null && rawTikTokOptions !== undefined && (platform ?? current.platform) === 'tiktok') {
            const { audited } = await getTikTokPostingFlags();
            const checked = validateTikTokOptions(rawTikTokOptions, { audited, media: tiktokKind });
            if (!checked.ok) {
                sendError(res, 400, 'TIKTOK_OPTIONS_INVALID', checked.error);
                return;
            }
            tiktokOptionsJson = JSON.stringify(checked.options);
        }

        // Instagram's reach levers, merged over what the row already carries: a field the PUT
        // leaves out keeps its value, and null clears it. Checked against the EFFECTIVE row, for
        // the same two-step-edit reason as the media above.
        const metaTouched = sendsMetaOptions(req.body);
        let metaOptionsJson: string | null = null;
        if (metaTouched) {
            const slides = mediaUrlsParam ?? current.media_urls;
            const checked = validateMetaOptions(req.body, {
                platform: effectivePlatform, postType: effectiveType,
                slideCount: effectiveType === 'carousel' ? (slides?.length ?? null) : null,
                current: current.meta_options ?? null,
            });
            if (!checked.ok) {
                sendError(res, 400, 'POST_OPTIONS_INVALID', checked.error);
                return;
            }
            metaOptionsJson = checked.options ? JSON.stringify(checked.options) : null;
        }

        // The first comment (v61), against the EFFECTIVE platform. Once a platform's comment is posted or in flight, the text is a record of what is public and
        // is no longer editable; a failed one can be fixed here and retried. A row moved to TikTok or YouTube loses its comment: it has no such call.
        const firstComment = validateFirstComment(req.body?.first_comment, effectivePlatform);
        if (!firstComment.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', firstComment.error);
            return;
        }
        // v63: the call to action and the automatic comments this post turns off. Each part locks on its own: the links by their own entries, the call to action
        // by its, the sources by theirs.
        const commentCta = validateFirstComment(req.body?.comment_cta, effectivePlatform, 'comment_cta');
        if (!commentCta.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', commentCta.error);
            return;
        }
        const commentSkip = validateCommentSkip(req.body?.comment_skip);
        if (!commentSkip.ok) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', commentSkip.error);
            return;
        }
        const commentStarted = (kind: CommentKind): boolean => COMMENT_PLATFORMS.some((p) => ['posted', 'sending'].includes(current.first_comment_status?.[stateKeyOf(kind, p)]?.status ?? ''));
        if ((firstComment.provided && commentStarted('sources')) || (commentCta.provided && commentStarted('cta'))
            || (commentSkip.provided && (commentStarted('cta') || commentStarted('links')))) {
            sendError(res, 409, 'FIRST_COMMENT_LOCKED', 'A comment under this post is already posted (or being posted), so it can no longer be edited.');
            return;
        }
        const commentTouched = firstComment.provided || !isMetaPlatform(effectivePlatform);
        const commentValue = isMetaPlatform(effectivePlatform) ? firstComment.value : null;
        const ctaTouched = commentCta.provided || !isMetaPlatform(effectivePlatform);
        const ctaValue = isMetaPlatform(effectivePlatform) ? commentCta.value : null;
        const skipTouched = commentSkip.provided || !isMetaPlatform(effectivePlatform);
        const skipValue = isMetaPlatform(effectivePlatform) ? commentSkip.value : null;

        // cover_url was destructured and then dropped, so editing a reel silently kept its old
        // cover — which for a video fading up from black is the black frame 0.
        const result = await pool.query(
            `UPDATE scheduled_posts
             SET platform = COALESCE($1, platform),
                 post_type = COALESCE($2, post_type),
                 caption = COALESCE($3, caption),
                 media_url = COALESCE($4, media_url),
                 scheduled_time = COALESCE($5, scheduled_time)::timestamp with time zone,
                 cover_url = COALESCE($6, cover_url),
                 platform_options = COALESCE($9::jsonb, platform_options),
                 media_urls = CASE WHEN $10::boolean THEN $11::text[] ELSE media_urls END,
                 meta_options = CASE WHEN $12::boolean THEN $13::jsonb ELSE meta_options END,
                 first_comment = CASE WHEN $14::boolean THEN $15::text ELSE first_comment END,
                 comment_cta = CASE WHEN $16::boolean THEN $17::text ELSE comment_cta END,
                 comment_skip = CASE WHEN $18::boolean THEN $19::text[] ELSE comment_skip END,
                 status = CASE WHEN status = 'FAILED' THEN 'PENDING' ELSE status END
             WHERE id = $7 AND creator_id = $8 RETURNING *`,
            [
                platform, post_type, caption, mediaUrlParam, scheduled_time, cover_url, id, tenantId, tiktokOptionsJson,
                // Rewritten whenever the media could have changed: a row that is no longer a
                // carousel must not keep a list that would be read as slides if it became one again.
                mediaTouched, mediaUrlsParam,
                metaTouched, metaOptionsJson,
                commentTouched, commentValue,
                ctaTouched, ctaValue,
                skipTouched, skipValue,
            ]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }
        res.json(result.rows[0]);
    } catch (err) {
        log('error', 'api.scheduled_update_failed', describeError(err));
        res.status(500).json({ error: 'Failed to update scheduled post.' });
    }
});

router.delete('/posts/scheduled/:id', canOperate, async (req, res) => {
    try {
        const { id } = req.params;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }

        // Unscoped, this deleted any tenant's scheduled post by id.
        const result = await pool.query(
            'DELETE FROM scheduled_posts WHERE id = $1 AND creator_id = $2 RETURNING *',
            [id, getTenantId(req)]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }
        res.json({ message: 'Scheduled post deleted.', id });
    } catch (err) {
        log('error', 'api.scheduled_delete_failed', describeError(err));
        res.status(500).json({ error: 'Failed to delete scheduled post.' });
    }
});

/**
 * Archive and Unarchive one scheduled post (migration v45, UX US1, audit PO-14, FR-003): the owner's way to put away a post that
 * is not a problem and not an upcoming post either — a failed one parked for next year, a held TikTok draft he has stopped
 * wanting. Without it such a row sat in "Needs attention" on Posts and on Today for good, and a red badge nobody can clear teaches
 * him to ignore every red badge.
 *
 *   POST    sets `scheduled_posts.archived_at`. The row leaves "Needs attention" and the attention counts, the publish sweep skips it
 *           (`publishDuePosts`), and the dashboard lists it under "Archived". Nothing is deleted: the row and its media are kept.
 *   DELETE  clears it. A PENDING row whose time has passed is due again and the next sweep publishes it.
 *
 * Any status can be archived, and both calls are idempotent: archiving an archived row keeps its original stamp, unarchiving a row
 * that is not archived changes nothing. The dashboard offers the button on PENDING, FAILED and held rows only, but the server does
 * not second-guess it, because the stamp changes what the OWNER sees and what the sweep picks up, never what a platform already has.
 * It does not touch `status`, `error_log` or the publish ids, so Unarchive puts the row back exactly as it was.
 *
 * Operators and owners, as for edit and delete, and scoped to the session's tenant: an id from another tenant is a 404, not a hint
 * that it exists. Answers the row as the list does (with `archived_at`), so the page can replace its copy. Not written to the audit
 * ledger: no other post action is (create, edit, delete and publish-now are logged only), and a reversible filing action would only
 * bury the entries that matter. A database without v45 cannot say, and answers 503 with the migration hint.
 */
async function setPostArchived(req: Request, res: Response, archived: boolean): Promise<void> {
    try {
        const id = req.params.id;
        if (!isUuid(id)) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }
        const tenantId = getTenantId(req);

        const updated = await pool.query(
            archived
                ? 'UPDATE scheduled_posts SET archived_at = COALESCE(archived_at, NOW()) WHERE id = $1 AND creator_id = $2 RETURNING *'
                : 'UPDATE scheduled_posts SET archived_at = NULL WHERE id = $1 AND creator_id = $2 RETURNING *',
            [id, tenantId]
        );
        if (updated.rows.length === 0) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }

        log('info', archived ? 'posts.archived' : 'posts.unarchived', {
            post_id: id, creator_id: tenantId, status: updated.rows[0].status,
        });
        res.json(updated.rows[0]);
    } catch (err) {
        log('error', 'api.scheduled_archive_failed', describeError(err));
        if (isMissingSchema(err)) {
            res.status(503).json({ error: ATTENTION_MIGRATION_HINT, migrationPending: true });
            return;
        }
        res.status(500).json({ error: archived ? 'Failed to archive this post.' : 'Failed to unarchive this post.' });
    }
}

/**
 * Retry a failed first comment (v61). Only a platform whose comment is `failed` is queued again (with `platform`, just that one); a comment that is posted, waiting
 * or in flight is never queued twice. The post must be PUBLISHED. Operators and owners, scoped to the session's tenant. Answers 202 with the platforms queued.
 */
router.post('/posts/scheduled/:id/first-comment/retry', canOperate, async (req, res) => {
    try {
        const id = req.params.id;
        if (!isUuid(id)) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }
        const raw = req.body?.platform;
        if (raw !== undefined && !(COMMENT_PLATFORMS as readonly unknown[]).includes(raw)) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', 'platform must be instagram or facebook.');
            return;
        }
        const rawKind = req.body?.kind;
        if (rawKind !== undefined && !(COMMENT_KINDS as readonly unknown[]).includes(rawKind)) {
            sendError(res, 400, 'FIRST_COMMENT_INVALID', 'kind must be cta, links or sources.');
            return;
        }
        const outcome = await retryFirstComment(getTenantId(req), id, raw as CommentPlatform | undefined, rawKind as CommentKind | undefined);
        if (!outcome.ok) {
            if (outcome.code === 'NOT_FOUND') {
                res.status(404).json({ error: outcome.message });
                return;
            }
            sendError(res, 409, outcome.code === 'NOT_PUBLISHED' ? 'FIRST_COMMENT_NOT_PUBLISHED' : 'FIRST_COMMENT_NOT_FAILED', outcome.message);
            return;
        }
        log('info', 'posts.first_comment_retry', { post_id: id, platforms: outcome.queued, kinds: outcome.kinds });
        res.status(202).json({ queued: outcome.queued, kinds: outcome.kinds });
    } catch (err) {
        log('error', 'api.first_comment_retry_failed', describeError(err));
        res.status(500).json({ error: 'Failed to retry the first comment.' });
    }
});

router.post('/posts/scheduled/:id/archive', canOperate, (req, res) => setPostArchived(req, res, true));
router.delete('/posts/scheduled/:id/archive', canOperate, (req, res) => setPostArchived(req, res, false));

/**
 * Retry (or fast-forward) one scheduled post from the dashboard's "Publish now" button.
 *
 * This is the fix for a real production incident: the button used to call
 * `POST /posts/scheduled` with `publish_now: true` — the CREATE path — which starts
 * `fbId`/`igId` at `null` with no memory of the row it was retrying. For a `platform: 'both'`
 * post where Facebook had already succeeded and Instagram had timed out, clicking the button
 * again published Facebook a second time. This route shares `attemptPublish` with
 * `publishDuePosts()` instead, so a platform already recorded in `published_post_id` is
 * skipped here exactly as it is in the cron sweep — see the doc comment on
 * `publishedPlatforms()` above for the full incident.
 *
 * The claim accepts `PENDING` (publish early, before the cron would have reached it) or
 * `FAILED` (retry) — never `PUBLISHING` (another attempt is already in flight) or `PUBLISHED`
 * (nothing left to do). Scoped to this tenant's own row, the same `creator_id =
 * getTenantId(req)` convention as the PUT/DELETE handlers on this resource above.
 */
router.post('/posts/scheduled/:id/publish-now', canOperate, async (req, res) => {
    try {
        const { id } = req.params;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Scheduled post not found.' });
            return;
        }

        const creatorId = getTenantId(req);

        // The same atomic claim publishDuePosts() uses, narrowed to one id and one tenant
        // instead of "every row due now", and widened to also accept FAILED — retrying a
        // failed publish is the whole point of this endpoint. The creator join happens in the
        // same statement, on the row the claim just returned, rather than as a second
        // creator-scoped query.
        const claim = await pool.query(
            `WITH claimed AS (
                UPDATE scheduled_posts
                   SET status = 'PUBLISHING', claimed_at = NOW(), attempts = attempts + 1
                 WHERE id = $1 AND creator_id = $2 AND status IN ('PENDING', 'FAILED')
             RETURNING *
            )
            SELECT claimed.*, c.page_access_token, c.instagram_page_id, c.facebook_page_id
              FROM claimed
              JOIN creators c ON c.id = claimed.creator_id`,
            [id, creatorId]
        );

        if (claim.rows.length === 0) {
            // Distinguish "no such row" from "exists but is not claimable right now" (already
            // publishing from a concurrent click, or already published) — a flat 404 for both
            // would send the operator looking for a post that is not missing, it is just done.
            const existing = await pool.query(
                'SELECT status FROM scheduled_posts WHERE id = $1 AND creator_id = $2',
                [id, creatorId]
            );
            if (existing.rows.length === 0) {
                res.status(404).json({ error: 'Scheduled post not found.' });
                return;
            }
            sendError(res, 409, 'POST_NOT_PUBLISHABLE', { status: existing.rows[0].status },
                `Cannot publish now — this post is already ${existing.rows[0].status}.`);
            return;
        }

        const post = claim.rows[0];
        log('info', 'publish.now_requested', { post_id: post.id });

        try {
            await publishClaimedPost(post, {
                id: post.creator_id,
                page_access_token: post.page_access_token,
                instagram_page_id: post.instagram_page_id,
                facebook_page_id: post.facebook_page_id,
            });
        } catch (err: any) {
            if (err instanceof TikTokInboxFullError || err instanceof InstagramProcessingHeldError) {
                // Not a failure: the row is PENDING again with the reason on it.
                res.status(409).json({ error: err.message });
                return;
            }
            log('error', 'publish.now_failed', {
                post_id: post.id,
                fb_post_id: err instanceof PublishAttemptError ? err.fbId : null,
                ig_media_id: err instanceof PublishAttemptError ? err.igId : null,
                ...describeError(err),
            });

            // Re-read rather than trust the claimed row's now-stale PUBLISHING status —
            // attemptPublish already wrote the real outcome. Same reasoning as the
            // create-time publish_now branch: a 2xx for a row that is actually FAILED read as
            // success to every caller. This mirrors that branch's 502 shape exactly, down to
            // the field names, so the dashboard's existing publishFailure() parser needs no
            // changes to understand it.
            const failedRow = await pool.query('SELECT * FROM scheduled_posts WHERE id = $1', [post.id]);
            res.status(502).json({
                ...failedRow.rows[0],
                status: 'FAILED',
                error: err.message,
            });
            return;
        }

        const finalRow = await pool.query('SELECT * FROM scheduled_posts WHERE id = $1', [post.id]);
        res.status(200).json(finalRow.rows[0]);
    } catch (err) {
        log('error', 'api.publish_now_failed', describeError(err));
        res.status(500).json({ error: 'Failed to publish this post.' });
    }
});

router.get('/posts/live', async (req, res) => {
    try {
        const creator = await getTenant(getTenantId(req), [
            'page_access_token', 'instagram_page_id', 'facebook_page_id'
        ]);

        if (!creator) {
            res.json([]);
            return;
        }

        const token = creator.page_access_token;
        const fbPageId = creator.facebook_page_id;
        const igUserId = creator.instagram_page_id;

        const livePosts: any[] = [];
        const promises: Promise<any>[] = [];

        // Fetch FB Page Posts
        if (fbPageId && token) {
            promises.push(
                axios.get(`https://graph.facebook.com/${API_VERSION}/${fbPageId}/feed`, {
                    params: {
                        fields: 'id,message,created_time,full_picture,permalink_url',
                        access_token: token,
                        limit: 10
                    }
                }).then(response => {
                    const posts = response.data?.data || [];
                    posts.forEach((p: any) => {
                        livePosts.push({
                            id: p.id,
                            platform: 'facebook',
                            caption: p.message || '',
                            media_url: p.full_picture || null,
                            permalink: p.permalink_url || null,
                            timestamp: p.created_time
                        });
                    });
                }).catch(err => {
                    log('warn', 'api.live_posts_facebook_failed', describeError(err));
                })
            );
        }

        // Fetch IG Media Posts
        if (igUserId && token) {
            promises.push(
                axios.get(`https://graph.facebook.com/${API_VERSION}/${igUserId}/media`, {
                    params: {
                        fields: 'id,caption,media_url,permalink,timestamp,media_type',
                        access_token: token,
                        limit: 10
                    }
                }).then(response => {
                    const media = response.data?.data || [];
                    media.forEach((m: any) => {
                        livePosts.push({
                            id: m.id,
                            platform: 'instagram',
                            caption: m.caption || '',
                            media_url: m.media_url || null,
                            permalink: m.permalink || null,
                            timestamp: m.timestamp
                        });
                    });
                }).catch(err => {
                    log('warn', 'api.live_posts_instagram_failed', describeError(err));
                })
            );
        }

        await Promise.all(promises);

        // Sort posts descending by timestamp
        livePosts.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

        res.json(livePosts);
    } catch (err) {
        log('error', 'api.live_posts_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch live posts from Meta.' });
    }
});

router.post('/upload', canOperate, async (req, res) => {
    try {
        const { filename, mime_type, base64_data } = req.body;

        if (!filename || !mime_type || !base64_data) {
            sendError(res, 400, 'UPLOAD_FIELDS_REQUIRED', 'filename, mime_type, and base64_data are required.');
            return;
        }

        // /api/uploads/:id echoes this value back as Content-Type to anyone who asks, on the
        // same origin the dashboard is served from. Pin it to what Meta will actually ingest.
        if (!ALLOWED_MIME_TYPES.has(mime_type)) {
            sendError(res, 400, 'UPLOAD_TYPE_UNSUPPORTED', { mimeType: String(mime_type) },
                `Unsupported file type "${mime_type}". Allowed: ${[...ALLOWED_MIME_TYPES].join(', ')}.`);
            return;
        }

        // Clean base64 string if it contains data URI prefix
        const base64Clean = base64_data.replace(/^data:[^;]+;base64,/, '');

        // Decode base64 to binary buffer
        const buffer = Buffer.from(base64Clean, 'base64');

        // Measure the decoded bytes, and measure them *after* stripping the prefix — the old
        // check ran on the raw string and counted the data-URI header as payload.
        //
        // Vercel hard-caps the request body at 4.5MB and this endpoint takes base64 JSON, so
        // ~3.3MB of file is the true ceiling: the old 10MB limit could never be reached, the
        // platform 413'd first with nothing useful to show the user.
        if (buffer.length > MAX_UPLOAD_BYTES) {
            sendError(res, 400, 'UPLOAD_TOO_LARGE', { maxMb: MAX_UPLOAD_BYTES / 1024 / 1024, maxBytes: MAX_UPLOAD_BYTES },
                'File is too large. This endpoint tops out at 3.2MB because Vercel caps the whole request at 4.5MB and the file is sent as base64. For anything bigger, write it straight into media_uploads over the database connection.');
            return;
        }

        // Through the store rather than straight to SQL: `getMediaStore()` puts the bytes in
        // Supabase Storage when it is configured (Settings → Media storage), in Postgres if not.
        // The URL is /api/uploads/<id> on this origin either way.
        //
        // `creator_id` arrived with v12. The row is still served unauthenticated by UUID —
        // Meta cURLs it — so this is attribution and cleanup-on-delete, not access control.
        const store = await getMediaStore();
        const { id: newUploadId } = await store.put({
            creatorId: getTenantId(req),
            filename,
            mimeType: mime_type,
            data: buffer,
        });

        const protocol = req.headers['x-forwarded-proto'] || 'http';
        const host = req.get('host');
        const publicUrl = store.publicUrl(newUploadId, `${protocol}://${host}`);

        res.status(201).json({
            id: newUploadId,
            url: publicUrl,
            filename
        });
    } catch (err) {
        if (err instanceof R2LimitError) {
            sendError(res, 409, 'R2_LIMIT', err.params, err.message);
            return;
        }
        log('error', 'media.upload_failed', describeError(err));
        res.status(500).json({ error: 'Failed to handle file upload.' });
    }
});

// ─── Direct Message Inbox & Chat ─────────────────────────────────────────────

/**
 * `conversations.platform` (v26) as the inbox reads it: 'instagram', 'facebook' or null.
 *
 * The list selects `c.*`, so on a database without v26 the key is simply absent; this answers
 * null for that, for a thread v26 could not attribute, and for anything that is not one of the
 * two — the inbox then shows no platform rather than a guess.
 *
 * `ConversationPlatform` also names 'whatsapp' since v50, and this still answers null for it: no
 * WhatsApp thread is written yet, and the dashboard does not know the value (`UI.platformTag`).
 * The phase that writes the first WhatsApp thread widens this together with the dashboard.
 */
export function conversationPlatformOf(value: unknown): ConversationPlatform | null {
    return value === 'instagram' || value === 'facebook' ? value : null;
}

/** `messages.sender` (v26) the same way: one of the four, or null (absent column, old row). */
export function messageSenderOf(value: unknown): MessageSender | null {
    return value === 'customer' || value === 'ai' || value === 'operator' || value === 'automation' ? value : null;
}

/**
 * `?search=` matches the sender — `username` and `instagram_user_id`, the two identity columns the
 * table has (there is no display name) — with a parameterised ILIKE.
 * The dashboard used to search only the 20 rows it had; now the server searches every thread of
 * the tenant, and the count answers for the same filter so "showing N of M" stays honest.
 */
export function conversationSearchPattern(raw: unknown): string | null {
    const term = typeof raw === 'string' ? raw.trim().slice(0, 100) : '';
    if (!term) return null;
    // `%`, `_` and `\` are LIKE metacharacters; escaped so a typed underscore matches an underscore.
    return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * The conversation list's query: each thread with what its row and its preview need of the newest message, and how many messages it has.
 *
 * One lateral per fact instead of a correlated subselect per column, so the newest message is read once. The preview needs more than its
 * text: a carousel is stored as the placeholder "[Structured Template]" with its cards in `raw_payload`, so the card count and the first
 * card's title are lifted out of the JSON here (paths, not the whole body: an inbound row's `raw_payload` is the entire Meta event).
 * The message count is the thread header's. `last_inbound_message_at` and `last_operator_at` (the `fx` lateral) are the two facts the inbox's "Needs you" flag and window countdown read (DM plan S8). They come from
 * `messages`, not from the v39 column `last_inbound_at`: only a sales turn stamps that one, so it is stale for a person who wrote again
 * after the bot was paused, which is exactly the thread the countdown is for.
 */
export function conversationsQuery(where: string, limitParam: number, offsetParam: number): string {
    return `SELECT c.*,
                lm.text AS last_message_text,
                lm.direction AS last_message_direction,
                lm.message_type AS last_message_type,
                lm.cards AS last_message_cards,
                lm.card_title AS last_message_card_title,
                mc.n AS message_count,
                fx.last_inbound_message_at,
                fx.last_operator_at
         FROM conversations c
         LEFT JOIN LATERAL (
             SELECT m.text, m.direction, m.message_type,
                    CASE WHEN jsonb_typeof(m.raw_payload #> '{attachment,payload,elements}') = 'array'
                         THEN jsonb_array_length(m.raw_payload #> '{attachment,payload,elements}') END AS cards,
                    m.raw_payload #>> '{attachment,payload,elements,0,title}' AS card_title
               FROM messages m
              WHERE m.conversation_id = c.id
              ORDER BY m.created_at DESC
              LIMIT 1
         ) lm ON TRUE
         LEFT JOIN LATERAL (
             SELECT COUNT(m2.id)::int AS n FROM messages m2 WHERE m2.conversation_id = c.id
         ) mc ON TRUE
         LEFT JOIN LATERAL (
             SELECT MAX(m3.created_at) FILTER (WHERE m3.direction = 'inbound') AS last_inbound_message_at,
                    MAX(m3.created_at) FILTER (WHERE m3.direction = 'outbound' AND m3.sender = 'operator') AS last_operator_at
               FROM messages m3 WHERE m3.conversation_id = c.id
         ) fx ON TRUE
         WHERE ${where}
         ORDER BY c.last_message_at DESC
         LIMIT $${limitParam} OFFSET $${offsetParam}`;
}

router.get('/conversations', async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
        const page = parseInt(req.query.page as string) || 1;
        const offset = (page - 1) * limit;

        const tenantId = getTenantId(req);
        const pattern = conversationSearchPattern(req.query.search);

        // `profile_name` (v40) is searched too, so a customer is findable by the name on their profile. The column does not exist until
        // `npm run migrate` has run, and a search is the only query that names it (the list reads `c.*`), so a search that fails with
        // "undefined column" is asked again without it rather than turned into a 500.
        const run = async (withName: boolean) => {
            const params: unknown[] = [tenantId];
            let where = 'c.creator_id = $1';
            if (pattern) {
                params.push(pattern);
                const n = params.length;
                where += ` AND (c.username ILIKE $${n} OR c.instagram_user_id ILIKE $${n}${withName ? ` OR c.profile_name ILIKE $${n}` : ''})`;
            }
            const rows = await pool.query(conversationsQuery(where, params.length + 1, params.length + 2), [...params, limit, offset]);
            const count = await pool.query(`SELECT COUNT(*)::int as total FROM conversations c WHERE ${where}`, params);
            return { rows, count };
        };

        let answered;
        try {
            answered = await run(Boolean(pattern));
        } catch (err: any) {
            if (!pattern || err?.code !== '42703') throw err;
            answered = await run(false);
        }
        const { rows: result, count: countRes } = answered;
        // How many times a person opened the links sent in each thread (DM plan S11): its own optional lookup, so a database without the
        // tracked-links tables answers the list without counts rather than not at all.
        // And what the assistant is set to (UX US1, FR-006): each item's `effective_ai` is read from it, and the page's "assistant is off" strip
        // too. Its own optional lookup, like the clicks: null when it cannot be read, and then every item says only what its own switch says.
        // And the stored copy's names for the ads that started these threads (A3: the "from ad" chip). Its own optional lookup: no name is the
        // title Meta sent with the click, never a failed list.
        // And the ads switch that lengthens a click-to-message thread's reply window (`reply_window_ends_at`, `replyWindow.ts`): read once, and
        // never a failure (an unreadable setting is "off").
        const [clicks, assistant, adNames, extendedWindow] = await Promise.all([
            loadLinkClicks(tenantId, result.rows.map((row) => String(row.id))),
            loadAssistantState(tenantId),
            adNamesFor(tenantId, result.rows.map((row) => adIdOf(row)).filter((id): id is string => Boolean(id))),
            readExtendedWindow(tenantId),
        ]);

        res.json({
            // Always carries `platform`, null included, so the inbox reads one shape before and
            // after v26 is applied. `conversationView` does the same for v40's profile columns and v39's sales state,
            // and adds `handled_at`, `window_ends_at` and `effective_ai` (v45, UX US1).
            data: result.rows.map((row) => conversationView(row, conversationPlatformOf(row.platform), clicks.get(String(row.id)), assistant, adNames, extendedWindow)),
            // `{ configured, is_active, sales_mode, sales_test_senders }`, or null: the same state the items' `effective_ai` came from, so the page
            // can repaint a thread the moment its own switch is flipped, and say once, at the top, why nobody is being answered.
            assistant,
            pagination: {
                page,
                limit,
                total: countRes.rows[0].total,
                totalPages: Math.ceil(countRes.rows[0].total / limit)
            }
        });
    } catch (err) {
        log('error', 'api.conversations_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch conversations.' });
    }
});

/**
 * One conversation, as the list item it is (INBOX-L1): what a reloaded or shared `#/inbox?c=<id>` opens when the thread is not among the newest
 * 100 the list holds. Scoped to the session's tenant exactly as `GET /conversations` is (the same query, `c.creator_id = $1`): another
 * workspace's id, an id that is not a UUID and one that does not exist are all the same 404, so the route cannot tell whose it is.
 * `conversationSummary` is also what Mark handled answers with, so the item is the same shape everywhere.
 */
router.get('/conversations/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }
        const item = await conversationSummary(getTenantId(req), id);
        if (!item) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }
        res.json(item);
    } catch (err) {
        log('error', 'api.conversation_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch the conversation.' });
    }
});

/** The most rows one answer of `GET /conversations/:id/messages` holds when the inbox asks for a page or a poll. */
export const MESSAGES_ANSWER_MAX = 200;

/**
 * Which of a thread's messages `GET /conversations/:id/messages` answers: the query string in, the SQL and its parameters out (`$1` is
 * the conversation). Pure. Every answer reaches the page oldest first; `newestFirst` says the rows come back the other way and are turned.
 *
 *   (nothing)          the newest 100, the route's only answer before it had pages: a dashboard still cached from then asks this way
 *   limit=N            the newest N (1–200): what a thread opens on
 *   limit=N&before=M   the N before message M: the page above, when the operator scrolls to the top
 *   since=T            what was stored at or after T, up to 200: a poll, which asks from a little before the newest message it shows
 *
 * `before` is a message id, not a time: a time that went through JSON has lost its microseconds, and two rows stored by one transaction
 * share theirs, so a page cut at a time could skip a row or show it twice. Ties are broken by id, the same way on every page.
 */
export function messagesQuery(query: Record<string, unknown>):
    | { ok: true; sql: string; params: unknown[]; newestFirst: boolean }
    | { ok: false; error: string } {
    const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
    const given = (value: unknown): boolean => value !== undefined && value !== null && value !== '';
    const limitRaw = first(query.limit);
    const before = first(query.before);
    const since = first(query.since);
    const limit = Math.min(Math.max(parseInt(String(limitRaw), 10) || 100, 1), MESSAGES_ANSWER_MAX);

    if (given(before) && given(since)) return { ok: false, error: 'Ask for the messages before one, or since a time, not both.' };
    if (given(since)) {
        const at = Date.parse(String(since));
        if (!Number.isFinite(at)) return { ok: false, error: '`since` is not a time.' };
        return {
            ok: true, newestFirst: false,
            sql: 'SELECT * FROM messages WHERE conversation_id = $1 AND created_at >= $2 ORDER BY created_at ASC, id ASC LIMIT $3',
            params: [new Date(at).toISOString(), given(limitRaw) ? limit : MESSAGES_ANSWER_MAX],
        };
    }
    if (given(before)) {
        if (!isUuid(before)) return { ok: false, error: '`before` is not a message id.' };
        // A row comparison against the cursor's own (created_at, id): a cursor that is not in this conversation compares as NULL, and the
        // answer is empty rather than another thread's history.
        return {
            ok: true, newestFirst: true,
            sql: 'SELECT * FROM messages WHERE conversation_id = $1 AND (created_at, id) < (SELECT b.created_at, b.id FROM messages b WHERE b.id = $3 AND b.conversation_id = $1) ORDER BY created_at DESC, id DESC LIMIT $2',
            params: [limit, before],
        };
    }
    if (given(limitRaw)) {
        return { ok: true, newestFirst: true, sql: 'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2', params: [limit] };
    }
    // DESC then reverse, not ASC: with ASC LIMIT 100 a thread froze at message 101 —
    // the UI appends only unseen ids, so every newer DM, including the one being
    // answered, was invisible and the 5s poll refetched the same first 100 forever.
    return { ok: true, newestFirst: true, sql: 'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 100', params: [] };
}

router.get('/conversations/:id/messages', async (req, res) => {
    try {
        const { id } = req.params;

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        const page = messagesQuery(req.query as Record<string, unknown>);
        if (!page.ok) {
            res.status(400).json({ error: page.error });
            return;
        }

        // Ownership is checked on the conversation rather than filtered on the messages: this
        // endpoint took a `conversation_id` from the URL and returned its whole history with no
        // check at all, so any authenticated session could read any tenant's DMs by id.
        const owner = await pool.query(
            'SELECT 1 FROM conversations WHERE id = $1 AND creator_id = $2',
            [id, getTenantId(req)]
        );
        if (owner.rows.length === 0) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        const messages = await pool.query(page.sql, [id, ...page.params]);
        // Turned back to chronological when the query took the newest end: the client renders
        // oldest-first. `sender` (v26) is always present, null before v26 and on old rows.
        const ordered = page.newestFirst ? messages.rows.reverse() : messages.rows;
        const rows = ordered.map((row) => ({ ...row, sender: messageSenderOf(row.sender) }));
        // `ai` on the AI's replies (which model) and `delivery` on the customer's messages (is the reply failing): read-side extras that
        // never fail the list. See src/services/inboxDetail.ts for where each comes from and how sure it is.
        res.json(annotateMessages(rows, await loadMessageExtras(getTenantId(req), rows)));
    } catch (err) {
        log('error', 'api.messages_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch message history.' });
    }
});

/**
 * Look the sender up again, if the throttle allows: how the inbox fills in a thread written before v40, and refreshes a picture link
 * (Meta's expire after a few days) the first time the operator opens the thread in a day. The same `refreshSenderProfile` the DM pipeline
 * calls, so the same claim: one attempt per thread per day, one an hour while none has succeeded. An operator who opens fifty threads
 * makes at most fifty lookups, once.
 *
 * Always 200 with `{ refreshed, reason }` for anything that is not a bad request: a lookup that fails is the normal outcome for a person who
 * has blocked the account, and the dashboard's answer to it is to keep showing initials.
 */
router.post('/conversations/:id/refresh-profile', canOperate, async (req, res) => {
    try {
        const { id } = req.params;
        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        const found = await pool.query(
            `SELECT c.id, c.instagram_user_id, c.platform, cr.page_access_token
               FROM conversations c
               JOIN creators cr ON cr.id = c.creator_id
              WHERE c.id = $1 AND c.creator_id = $2`,
            [id, getTenantId(req)]
        );
        const conv = found.rows[0];
        if (!conv) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }
        // Only the Instagram User Profile API is wired: a Messenger sender has a different one, and a thread no DM has attributed yet
        // (platform NULL, written before v26) is not guessed at.
        if (conversationPlatformOf(conv.platform) !== 'instagram') {
            res.json({ refreshed: false, reason: 'skipped' });
            return;
        }

        const result = await refreshSenderProfile({
            conversationId: id,
            igsid: String(conv.instagram_user_id),
            token: conv.page_access_token ? decryptSecret(conv.page_access_token) : null,
        });
        res.json({
            refreshed: result.outcome === 'refreshed',
            reason: result.outcome,
            ...(result.profile ? { profile: profileView(result.profile as unknown as Record<string, unknown>) } : {}),
        });
    } catch (err) {
        log('error', 'api.refresh_profile_failed', describeError(err));
        res.status(500).json({ error: 'Failed to refresh the profile.' });
    }
});

/**
 * A person's reply to a WhatsApp thread from the inbox: `sendWhatsAppReply` (`kind: 'operator'`), then the bot is paused exactly as the Instagram
 * branch pauses it (a person has taken the thread over). The sender decides whether the message may go at all, with no request to Meta for a refusal:
 *
 *   window closed        409 `WHATSAPP_WINDOW_CLOSED` with `closes_at`: WhatsApp allows no free-form message 24 hours after the customer's last one
 *   connection invalid   409: Meta refused the token (or the number's payment): reconnect in Settings
 *   billable blocked     409: the free replies are used up and replies that cost money are switched off
 *   anything else        502: Meta did not take it, and nothing was stored or paused
 */
async function replyOnWhatsApp(res: Response, input: { conversationId: string; tenantId: string; text: unknown }): Promise<void> {
    const { conversationId, tenantId, text } = input;
    if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
    }
    // Over the limit is refused, not cut: the shaper would cut it at a sentence, and a person who typed a long answer has to know it was not all sent.
    if (Array.from(text).length > TEXT_BODY_MAX) {
        res.status(400).json({ error: `A WhatsApp message is at most ${TEXT_BODY_MAX} characters.` });
        return;
    }
    log('info', 'inbox.manual_reply', { conversation_id: conversationId, chars: text.length, channel: 'whatsapp' });

    const result = await sendWhatsAppReply({ creatorId: tenantId, conversationId, kind: 'operator', body: { text } });
    if (!result.ok) {
        switch (result.reason) {
            case 'window_closed': {
                const closesAt = result.closesAt?.toISOString() ?? null;
                sendError(
                    res, 409, 'WHATSAPP_WINDOW_CLOSED', { closes_at: closesAt },
                    'The 24-hour WhatsApp window has closed: a reply is possible once the customer writes again.',
                    { closes_at: closesAt }
                );
                return;
            }
            case 'conversation_not_found':
            case 'not_whatsapp':
                res.status(404).json({ error: 'Conversation not found.' });
                return;
            case 'connection_invalid':
            case 'billable_blocked':
                res.status(409).json({ error: result.detail });
                return;
            default:
                log('error', 'api.manual_send_failed', { conversation_id: conversationId, channel: 'whatsapp', reason: result.reason, code: result.code });
                res.status(502).json({ error: 'WhatsApp did not accept the message.' });
                return;
        }
    }

    await pool.query(
        'UPDATE conversations SET last_message_at = NOW(), is_bot_active = false WHERE id = $1 AND creator_id = $2',
        [conversationId, tenantId]
    );
    res.json({ success: true, message: 'Message sent manually. Bot is paused for this thread.' });
}

/** `conversations.entry_source` as an object (JSONB arrives parsed; text is parsed here), or null. */
function parseEntrySource(value: unknown): { kind?: unknown; platform?: unknown; at?: unknown } | null {
    let v = value;
    if (typeof v === 'string') {
        try { v = JSON.parse(v); } catch { return null; }
    }
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Meta refused a send for the messaging window: code 10 with subcode 2018278 (Messenger) or 2534022 (Instagram). Pure. */
export function isMessagingWindowRefusal(err: unknown): boolean {
    return metaErrorCode(err) === 10 && [2018278, 2534022].includes(metaErrorSubcode(err) ?? 0);
}

/** The 409 for a reply past Meta's window on an Instagram or Facebook thread. WhatsApp's own is `WHATSAPP_WINDOW_CLOSED`. `closedAt` is null when Meta said it and the time is not known. */
function sendWindowClosed(res: Response, closedAt: string | null): void {
    sendError(
        res, 409, 'WINDOW_CLOSED', { closedAt },
        'Meta accepts replies only within 24 hours of the customer\'s last message.',
        { closedAt }
    );
}

router.post('/conversations/:id/messages', canOperate, async (req, res) => {
    try {
        const { id } = req.params;
        const { text } = req.body;

        if (!text) {
            res.status(400).json({ error: 'Message text is required.' });
            return;
        }

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        const tenantId = getTenantId(req);

        // Fetch conversation and creator credentials. Scoped to the tenant: unscoped, this
        // sent a DM from another tenant's Instagram account, using their access token.
        const convRes = await pool.query(
            `SELECT c.*, cr.page_access_token, cr.facebook_page_id
             FROM conversations c
             JOIN creators cr ON cr.id = c.creator_id
             WHERE c.id = $1 AND c.creator_id = $2`,
            [id, tenantId]
        );

        if (convRes.rows.length === 0) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        const conv = convRes.rows[0];

        // A WhatsApp thread (v50) is answered through WhatsApp's own sender, never Instagram's Send API: the contact is a WhatsApp user id there,
        // and the tenant's token and number live in `platform_connections`, not `creators`. Whatever the sender refuses (a closed 24 h window, a
        // billable message nobody agreed to, a connection Meta refused) is answered before anything is written or the bot is paused.
        if (conv.platform === 'whatsapp') {
            await replyOnWhatsApp(res, { conversationId: id, tenantId, text });
            return;
        }

        // A thread outlives the connection that made it (v34: a tenant can be disconnected): nothing to send it with.
        if (!conv.page_access_token) {
            sendError(res, 409, 'META_NOT_CONNECTED', NOT_CONNECTED_MESSAGE);
            return;
        }

        // A reply the customer's window no longer accepts is refused HERE, before Meta is asked (R1-I1): Meta's refusal came back as a 500 with its
        // English, and the page toasted it raw. The rule is `replyWindow.ts`, the same one the list sends as `reply_window_ends_at`. A manual send
        // is `messaging_type: RESPONSE` with no message tag, so it is the standard 24 hours, or an ad conversation's longer window when the
        // owner turned `ads.extended_window` on. A thread whose customer has never written has no window to be past: it is not refused.
        const lastInbound = await pool.query(
            `SELECT MAX(created_at) AS last_inbound_message_at FROM messages WHERE conversation_id = $1 AND direction = 'inbound'`,
            [id]
        );
        const closed = replyWindowClosed({
            lastInboundAt: lastInboundOf({ last_inbound_message_at: lastInbound.rows[0]?.last_inbound_message_at, last_inbound_at: conv.last_inbound_at }),
            entrySource: parseEntrySource(conv.entry_source),
            extendedWindow: await readExtendedWindow(tenantId),
        });
        if (closed.closed) {
            const closedAt = closed.closedAt.toISOString();
            log('info', 'inbox.manual_reply_refused', { conversation_id: conv.id, reason: 'window_closed' });
            sendWindowClosed(res, closedAt);
            return;
        }

        // Send message to Instagram
        // Length, not content: this line used to put the operator's message body — and by
        // implication the private conversation it belongs to — into the log stream.
        log('info', 'inbox.manual_reply', { conversation_id: conv.id, chars: text.length });
        const metaPayload = { text };
        // Selected straight from `creators`, so it has not passed through the tenant service.
        // A Facebook thread is answered through `/{page-id}/messages`, exactly as the webhook's
        // AI reply is (resolveDmPageId). This route never passed the page id, so every manual
        // reply to a Messenger user went to `/me/messages`, which only resolves for Instagram.
        // `platform` is v26; a thread written before it (NULL) keeps the old behaviour.
        const pageId = conv.platform === 'facebook' && conv.facebook_page_id ? String(conv.facebook_page_id) : undefined;
        await sendDirectMessage(conv.instagram_user_id, metaPayload, decryptSecret(conv.page_access_token), pageId);

        // Save message to database & pause the bot to avoid fighting the user.
        // `sender = 'operator'` (v26): the inbox tags this as the operator's reply, not the AI's.
        await pool.query(
            `INSERT INTO messages (conversation_id, creator_id, direction, message_type, text, raw_payload, sender)
             VALUES ($1, $2, 'outbound', 'text', $3, $4, 'operator')`,
            [id, tenantId, text, JSON.stringify(metaPayload)]
        );

        await pool.query(
            'UPDATE conversations SET last_message_at = NOW(), is_bot_active = false WHERE id = $1 AND creator_id = $2',
            [id, tenantId]
        );

        res.json({ success: true, message: 'Message sent manually. Bot is paused for this thread.' });
    } catch (err: any) {
        // Meta can still refuse for the window when ours said open (a customer message we never stored, a clock a little apart): the same answer,
        // not a 500 carrying Meta's English. Code 10 with subcode 2018278 (Messenger) or 2534022 (Instagram); 551 is not it ("not available").
        if (isMessagingWindowRefusal(err)) {
            log('warn', 'api.manual_send_window_refused', describeError(err));
            sendWindowClosed(res, null);
            return;
        }
        log('error', 'api.manual_send_failed', describeError(err));
        res.status(500).json({ error: err.message || 'Failed to send message.' });
    }
});

router.put('/conversations/:id/toggle-bot', canOperate, async (req, res) => {
    try {
        const { id } = req.params;
        const { is_bot_active } = req.body;

        if (typeof is_bot_active !== 'boolean') {
            res.status(400).json({ error: 'is_bot_active must be a boolean.' });
            return;
        }

        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        // Turning the bot back ON for a conversation a person had (it was paused: a manual reply, a handoff, an echo) also clears
        // `ai_disclosed_at`, so the bot's next reply says it is automated again. Meta asks for the disclosure "when a chat moves
        // from human to automated" (DM plan §2, S8). `CASE` reads the OLD `is_bot_active`, so switching on a bot that is already on
        // (a second tab, a repeated click) is not a hand-back and changes nothing else.
        const result = await pool.query(
            `UPDATE conversations
                SET is_bot_active = $1::boolean,
                    ai_disclosed_at = CASE WHEN $1::boolean AND is_bot_active IS NOT TRUE THEN NULL ELSE ai_disclosed_at END
              WHERE id = $2 AND creator_id = $3
          RETURNING *`,
            [is_bot_active, id, getTenantId(req)]
        );

        if (result.rows.length === 0) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        // The AI is the one answering again, so a conversation in the `handoff` stage is no longer waiting for a person: the stage goes
        // back to `new`, which is what the bot already treats `handoff` as on its next turn (`salesFactsBlock`, `REPLY_MOVES`), so it changes
        // nothing about what the bot says. It is what ends "Needs you" in the inbox for a thread whose bot is on. A separate statement
        // and best effort: `stage` is a v39 column, and a database that is behind must not lose the toggle for it.
        const row = result.rows[0];
        if (is_bot_active) {
            try {
                const reset = await pool.query(
                    `UPDATE conversations SET stage = 'new' WHERE id = $1 AND creator_id = $2 AND stage = 'handoff'`,
                    [id, getTenantId(req)]
                );
                if (reset.rowCount) row.stage = 'new';
            } catch (err) {
                log('warn', 'api.toggle_bot_stage_reset_failed', describeError(err));
            }
        }

        res.json(row);
    } catch (err) {
        log('error', 'api.toggle_bot_failed', describeError(err));
        res.status(500).json({ error: 'Failed to toggle bot.' });
    }
});

/**
 * One conversation as the list item it is (the same query, so the same fields): what "Mark handled" answers, so the page can replace its
 * copy of the thread. Null when there is no such thread for this tenant.
 */
async function conversationSummary(tenantId: string, id: string) {
    const found = await pool.query(conversationsQuery('c.creator_id = $1 AND c.id = $2', 3, 4), [tenantId, id, 1, 0]);
    const row = found.rows[0];
    if (!row) return null;
    const adId = adIdOf(row);
    const [clicks, assistant, adNames, extendedWindow] = await Promise.all([
        loadLinkClicks(tenantId, [id]), loadAssistantState(tenantId), adNamesFor(tenantId, adId ? [adId] : []), readExtendedWindow(tenantId),
    ]);
    return conversationView(row, conversationPlatformOf(row.platform), clicks.get(id), assistant, adNames, extendedWindow);
}

/**
 * "Mark handled" and its undo (UX US1, audit IN-01, FR-003). A thread answered from the Instagram app (the only way to answer once Meta's
 * 24 h window has closed) is not recorded anywhere, so it stayed "Needs you" and in every count forever; this is the way out.
 *
 *   POST    sets `conversations.handled_at` (v45): the thread leaves To do and every "needs you" count, and stays findable in the inbox.
 *   DELETE  clears it: the thread is back in To do if it still needs a person.
 *
 * A new inbound message clears the stamp by itself (the upsert in `src/webhook/messaging.ts`), so "handled" never hides a customer who
 * asks again. Neither direction touches the thread's AI switch, stage or messages: it changes what the OWNER sees, not who answers.
 * Operators and owners (the people who can reply); scoped to the session's tenant; both directions are written to the audit log, with the
 * conversation id and never the person's handle or words.
 *
 * The answer is the thread as a list item. A database that has not had v45 applied cannot say: 503 with the migration hint.
 */
async function setConversationHandled(req: Request, res: Response, handled: boolean): Promise<void> {
    try {
        const id = req.params.id;
        if (!isUuid(id)) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }
        const tenantId = getTenantId(req);

        // `RETURNING handled_at` so the answer has the stamp even if the summary below cannot be built.
        const updated = await pool.query(
            handled
                ? 'UPDATE conversations SET handled_at = NOW() WHERE id = $1 AND creator_id = $2 RETURNING id, handled_at'
                : 'UPDATE conversations SET handled_at = NULL WHERE id = $1 AND creator_id = $2 RETURNING id, handled_at',
            [id, tenantId]
        );
        if (updated.rows.length === 0) {
            res.status(404).json({ error: 'Conversation not found.' });
            return;
        }

        await writeAudit(await actorFromSession(req.session), {
            action: handled ? AUDIT_ACTIONS.dmConversationHandled : AUDIT_ACTIONS.dmConversationUnhandled,
            targetType: 'conversation', targetId: id, detail: { tenant_id: tenantId },
        });
        log('info', handled ? 'inbox.marked_handled' : 'inbox.unmarked_handled', { conversation_id: id, creator_id: tenantId });

        let summary = null;
        try {
            summary = await conversationSummary(tenantId, id);
        } catch (err) {
            // The change is made and recorded: a summary that cannot be built is not a failed request.
            log('warn', 'api.handled_summary_failed', describeError(err));
        }
        res.json(summary ?? { id, handled_at: updated.rows[0].handled_at ? new Date(updated.rows[0].handled_at).toISOString() : null });
    } catch (err) {
        log('error', 'api.conversation_handled_failed', describeError(err));
        if (isMissingSchema(err)) {
            res.status(503).json({ error: ATTENTION_MIGRATION_HINT, migrationPending: true });
            return;
        }
        res.status(500).json({ error: 'Failed to update the conversation.' });
    }
}

router.post('/conversations/:id/handled', canOperate, (req, res) => setConversationHandled(req, res, true));
router.delete('/conversations/:id/handled', canOperate, (req, res) => setConversationHandled(req, res, false));

/**
 * The sales funnel of this tenant's DMs over the last 7, 30 (the default) or 90 days: conversations by the step they reached, the plan's
 * rates and the bot's reply time (DM plan S12; the card on the inbox page). Counts and rates only, scoped to the session's tenant, and
 * readable by every role, like the inbox it sits in. See `services/dmFunnel.ts` for what each number means.
 */
router.get('/dm/funnel', async (req, res) => {
    const days = parseDmFunnelWindow(req.query.days);
    if (days === null) {
        res.status(400).json({ error: 'days must be 7, 30 or 90.' });
        return;
    }
    try {
        res.set('Cache-Control', 'no-store').json(await loadDmFunnel(getTenantId(req), days));
    } catch (err) {
        if (isMissingSchema(err)) {
            res.status(503).json({ error: 'The database is behind: apply the pending migrations with `npm run migrate` (v38 tracked links, v39 sales state), then reload.' });
            return;
        }
        log('error', 'api.dm_funnel_failed', describeError(err));
        res.status(500).json({ error: 'Failed to build the funnel.' });
    }
});

// ─── AI Agent Settings ───────────────────────────────────────────────────────

router.get('/settings/ai', async (req, res) => {
    try {
        const creatorId = getTenantId(req);

        const agentRes = await pool.query('SELECT * FROM ai_agents WHERE creator_id = $1', [creatorId]);
        // Meta vision's settings, for the card under the agent's form (`services/perception/museSettings.ts`): the three switches, who it answers, the daily
        // cap and what is spent, and whether a Meta key can answer. Its own lookups, so a failure is `null` here and the card says so: it never fails the
        // agent's settings, and what it could not read is never shown as "everything off".
        const muse = await loadMuseView(creatorId);
        if (agentRes.rows.length === 0) {
            const defaults = { configured: false, is_active: true, engine: DEFAULT_DM_ENGINE, gemini_fallback: DEFAULT_GEMINI_FALLBACK, sales_mode: DEFAULT_SALES_MODE, sales_test_senders: [], model: DEFAULT_MODEL };
            const answering = await describeDmAnswering(defaults, () => resolveRoute('dm', creatorId));
            // In the language this tenant's DMs speak (its profile's `dm` surface), not the owner's by default.
            const { language } = await profileContextOrLegacy(creatorId, 'dm');
            res.json({
                system_prompt: starterPersona(language.code),
                knowledge_base: '',
                model: DEFAULT_MODEL,
                temperature: 0.7,
                is_active: true,
                engine: DEFAULT_DM_ENGINE,
                gemini_fallback: DEFAULT_GEMINI_FALLBACK,
                sales_mode: DEFAULT_SALES_MODE,
                sales_test_senders: [],
                muse,
                answering,
            });
            return;
        }

        // The model the agent actually answers with, not the raw column. A value the supported
        // list no longer has falls back at reply time, and the dashboard's picker holds only
        // that list's options, so the raw value would render as an empty selection.
        const agent = agentRes.rows[0];
        const model = resolveModel(agent.model);
        // Who answers right now, resolved on the server (`services/dmAnswering.ts`): the page's status line and the read-only "Answers with" line
        // are built from this, so a part the server cannot resolve is `null` and the page leaves it out.
        const answering = await describeDmAnswering({ ...agent, model }, () => resolveRoute('dm', creatorId));
        res.json({ ...agent, model, muse, answering });
    } catch (err) {
        log('error', 'api.ai_settings_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to fetch AI settings.' });
    }
});

const ENGINE_MIGRATION_HINT = 'The database is missing migration v37 (src/config/migration_v37_dm_engine.sql), which adds the DM engine columns. Apply it with `npm run migrate`, then try again.';
const SALES_MIGRATION_HINT = 'The database is missing migration v39 (src/config/migration_v39_dm_sales_state.sql), which adds the DM sales columns. Apply it with `npm run migrate`, then try again.';

/**
 * The sales-turn choice in a settings body (`sales_mode`, `sales_test_senders`), validated. Both optional, like the engine's: a dashboard that
 * predates the picker sends neither, and then nothing about the sales turn changes. Present and wrong is a 400, never a silent default: a typo
 * must not quietly leave the one account the owner meant to test with off the list, or put customers on a mode they did not pick.
 */
function salesChoiceOf(body: Record<string, unknown>): { sales_mode?: SalesMode; sales_test_senders?: string[] } | { error: string } {
    const choice: { sales_mode?: SalesMode; sales_test_senders?: string[] } = {};
    const { sales_mode, sales_test_senders } = body;
    if (sales_mode !== undefined && sales_mode !== null && sales_mode !== '') {
        if (!isSalesMode(sales_mode)) return { error: `Unknown sales mode: choose ${SALES_MODES.map((m) => `"${m}"`).join(', ')}.` };
        choice.sales_mode = sales_mode;
    }
    if (sales_test_senders !== undefined && sales_test_senders !== null) {
        const parsed = parseTestSenders(sales_test_senders);
        if ('error' in parsed) return { error: parsed.error };
        choice.sales_test_senders = parsed.senders;
    }
    return choice;
}

/**
 * The reply-engine choice in a settings or sandbox body (`engine`, `gemini_fallback`), validated. Both are optional: an older
 * dashboard sends neither, and then nothing about the engine changes. Present and wrong is a 400, never a silent default: a typo must
 * not quietly put a tenant's DMs on the engine they did not pick.
 */
function engineChoiceOf(body: Record<string, unknown>): { engine?: DmEngine; gemini_fallback?: boolean } | { error: string } {
    const choice: { engine?: DmEngine; gemini_fallback?: boolean } = {};
    const { engine, gemini_fallback } = body;
    if (engine !== undefined && engine !== null && engine !== '') {
        if (!isDmEngine(engine)) return { error: `Unknown engine: choose ${DM_ENGINES.map((e) => `"${e}"`).join(' or ')}.` };
        choice.engine = engine;
    }
    if (gemini_fallback !== undefined && gemini_fallback !== null) {
        if (typeof gemini_fallback !== 'boolean') return { error: 'gemini_fallback must be true or false.' };
        choice.gemini_fallback = gemini_fallback;
    }
    return choice;
}

/** The engine's controls: the platform admin's alone since the page shows them to no one else (#361). */
const ENGINE_ONLY_FIELDS = ['engine', 'model', 'temperature', 'gemini_fallback'] as const;

router.post('/settings/ai', canOperate, async (req, res) => {
    try {
        // Anyone who can operate may save the prompt, the knowledge and the sales fields, but the engine, model, temperature and fallback are
        // the platform admin's. A tab opened before the page hid them still sends them, so they are DROPPED, not refused: the rest of its Save
        // goes through and the stored values stay (a body without them is the statement it always was).
        let body = req.body ?? {};
        if (req.session?.role !== 'platform_admin') {
            const dropped = ENGINE_ONLY_FIELDS.filter((f) => body[f] !== undefined);
            if (dropped.length > 0) {
                body = { ...body };
                for (const f of dropped) delete body[f];
                log('info', 'ai.settings_engine_fields_ignored', { creator_id: getTenantId(req), fields: dropped.join(',') });
            }
        }
        const { system_prompt, knowledge_base, model, temperature, is_active } = body;

        if (!system_prompt) {
            res.status(400).json({ error: 'System prompt is required.' });
            return;
        }

        const engineChoice = engineChoiceOf(body);
        if ('error' in engineChoice) {
            res.status(400).json({ error: engineChoice.error });
            return;
        }
        const salesChoice = salesChoiceOf(body);
        if ('error' in salesChoice) {
            res.status(400).json({ error: salesChoice.error });
            return;
        }

        const creatorId = getTenantId(req);
        // The model and the temperature are the platform admin's controls (R1-A2): a save from a page that hides them names neither, and then an
        // EXISTING row keeps its stored model and temperature (they are not in the update list). A body that names either is the statement it always was.
        const keepModelAndTemperature = model === undefined && temperature === undefined;

        // `parseFloat(temperature) || 0.7` silently rewrote a deliberate 0 — the setting that
        // makes replies reproducible — into the default.
        const parsedTemperature = Number.parseFloat(temperature);
        const finalTemperature = Number.isFinite(parsedTemperature) ? parsedTemperature : 0.7;

        // Switching the bot ON asks for what it answers from: a hand-off rule, on top of the six activation fields (P30). Only the
        // switch: saving a prompt on a bot that is already on, or off, never asks (`assertDmSwitchOn`).
        if (is_active !== false) await assertDmSwitchOn(creatorId);

        // The engine columns (v37) are written only when the body names them, so a save that does not (an older dashboard, a
        // script) is the statement it always was and leaves the engine as it is. A new row takes the columns' defaults.
        const columns = ['creator_id', 'system_prompt', 'knowledge_base', 'model', 'temperature', 'is_active'];
        const values: unknown[] = [
            creatorId,
            system_prompt,
            knowledge_base || '',
            // Stored as it will run: a retired or mistyped model would fall back at reply
            // time anyway, and saving the fallback keeps the row honest about it.
            resolveModel(model),
            finalTemperature,
            is_active !== false
        ];
        if (engineChoice.engine !== undefined) { columns.push('engine'); values.push(engineChoice.engine); }
        if (engineChoice.gemini_fallback !== undefined) { columns.push('gemini_fallback'); values.push(engineChoice.gemini_fallback); }
        // The sales columns (v39) likewise: only when the body names them, so a save that does not leaves the mode and the list as they are.
        if (salesChoice.sales_mode !== undefined) { columns.push('sales_mode'); values.push(salesChoice.sales_mode); }
        if (salesChoice.sales_test_senders !== undefined) { columns.push('sales_test_senders'); values.push(salesChoice.sales_test_senders); }

        const result = await pool.query(
            `INSERT INTO ai_agents (${columns.join(', ')})
             VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
             ON CONFLICT (creator_id) 
             DO UPDATE SET 
                ${columns.slice(1).filter((c) => !keepModelAndTemperature || (c !== 'model' && c !== 'temperature')).map((c) => `${c} = EXCLUDED.${c}`).join(',\n                ')}
             RETURNING *`,
            values
        );

        if (engineChoice.engine !== undefined || engineChoice.gemini_fallback !== undefined) {
            log('info', 'dm.engine_set', { creator_id: creatorId, engine: result.rows[0]?.engine, gemini_fallback: result.rows[0]?.gemini_fallback });
        }
        if (salesChoice.sales_mode !== undefined || salesChoice.sales_test_senders !== undefined) {
            log('info', 'dm.sales_mode_set', {
                creator_id: creatorId, sales_mode: result.rows[0]?.sales_mode, test_senders: Array.isArray(result.rows[0]?.sales_test_senders) ? result.rows[0].sales_test_senders.length : 0,
            });
        }

        // Who answers after this save, resolved on the server like the GET's: a save can change the engine and the sales mode, which the status line shows.
        const saved = result.rows[0];
        const answering = saved ? await describeDmAnswering({ ...saved, model: resolveModel(saved.model) }, () => resolveRoute('dm', creatorId)) : undefined;
        res.json(answering ? { ...saved, answering } : saved);
    } catch (err) {
        if (err instanceof ProfileIncomplete) {
            res.status(err.status).json(profileIncompleteBody(err));
            return;
        }
        // The engine columns come from v37: a database that has not had it applied yet says which migration, not "Failed".
        if (isMissingSchema(err) && /\b(engine|gemini_fallback)\b/.test(String((err as { message?: unknown } | null)?.message))) {
            log('error', 'api.ai_settings_update_failed', describeError(err));
            res.status(500).json({ error: ENGINE_MIGRATION_HINT, migrationPending: true });
            return;
        }
        // The sales columns come from v39, the same way.
        if (isMissingSchema(err) && /\b(sales_mode|sales_test_senders)\b/.test(String((err as { message?: unknown } | null)?.message))) {
            log('error', 'api.ai_settings_update_failed', describeError(err));
            res.status(500).json({ error: SALES_MIGRATION_HINT, migrationPending: true });
            return;
        }
        log('error', 'api.ai_settings_update_failed', describeError(err));
        res.status(500).json({ error: 'Failed to update AI settings.' });
    }
});

/**
 * The DM assistant's main switch on its own (R1-A1): the page's switch acts at once, so it cannot go through `POST /settings/ai`, which writes the
 * prompt, the knowledge and the model from the body (a switch-only body would blank them, or be refused for lacking a prompt). This writes ONE column,
 * `is_active`, and nothing else: an existing row's other columns are never in the statement, and a tenant with no row yet gets one holding only what the
 * screen already shows (the starter persona, an empty knowledge base, the columns' defaults). Turning it ON asks the agent gate exactly as the full save
 * does (`assertDmSwitchOn`: only when it was not on already), so a 409 `PROFILE_INCOMPLETE` leaves the switch where it was and writes nothing.
 */
router.post('/settings/ai/active', canOperate, async (req, res) => {
    try {
        const active = req.body?.is_active;
        if (typeof active !== 'boolean') {
            res.status(400).json({ error: 'is_active must be true or false.' });
            return;
        }
        const creatorId = getTenantId(req);
        if (active) await assertDmSwitchOn(creatorId);
        const { language } = await profileContextOrLegacy(creatorId, 'dm');
        const result = await pool.query(
            `INSERT INTO ai_agents (creator_id, system_prompt, knowledge_base, is_active)
             VALUES ($1, $2, '', $3)
             ON CONFLICT (creator_id) DO UPDATE SET is_active = EXCLUDED.is_active
             RETURNING *`,
            [creatorId, starterPersona(language.code), active]
        );
        log('info', 'dm.switch_set', { creator_id: creatorId, is_active: active });
        const agent = result.rows[0] ?? { is_active: active };
        const answering = await describeDmAnswering({ ...agent, model: resolveModel(agent.model) }, () => resolveRoute('dm', creatorId));
        res.json({ is_active: agent.is_active !== false, answering });
    } catch (err) {
        if (err instanceof ProfileIncomplete) {
            res.status(err.status).json(profileIncompleteBody(err));
            return;
        }
        log('error', 'api.ai_switch_failed', describeError(err));
        res.status(500).json({ error: 'Failed to update AI settings.' });
    }
});

/**
 * Meta vision's settings (docs/specs/005-muse-sees T037): the three switches, who it answers and the daily cap. **Owner only** (`canAdminister`, not
 * `canOperate`): the switches decide whether a customer's photos, reels and voice notes are sent to Meta's models, which is the owner's call, and the
 * cap is his money. Validated whole before anything is written (`parseMuseInput`: a typo is a 400 naming it); the answer is the new `muse` block, so
 * the card shows what the server holds. A save that changes nothing writes nothing, and one that changes something is a `muse.settings_changed` ledger
 * row whose detail has counts and switch states and never a sender id. Only the SESSION's tenant is ever written.
 */
router.post('/settings/ai/muse', canAdminister, async (req, res) => {
    const parsed = parseMuseInput(req.body);
    if (!parsed.ok) {
        res.status(400).json({ error: parsed.problem.error, code: 'MUSE_INVALID', field: parsed.problem.field });
        return;
    }
    try {
        const creatorId = getTenantId(req);
        const saved = await saveMuseSettings(creatorId, parsed.input, req.session?.userId ?? null);
        if (saved.changed.length > 0) {
            await writeAudit(await actorFromSession(req.session), {
                action: AUDIT_ACTIONS.museSettingsChanged, targetType: 'tenant', targetId: creatorId, detail: museAuditDetail(saved.after, saved.changed),
            });
            log('info', 'muse.settings_set', {
                creator_id: creatorId, changed: saved.changed, dm_media: saved.after.switches.dm_media, voice: saved.after.switches.voice,
                memory: saved.after.switches.memory, allow_count: saved.after.allowSenders.length, daily_usd: saved.after.dailyUsd,
            });
        }
        res.json(await buildMuseView(creatorId, saved.after));
    } catch (err) {
        log('error', 'api.muse_settings_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the Meta vision settings.' });
    }
});

/**
 * The 30-day clean-up setting (U2, `src/services/autoArchive.ts`): whether failed posts and expired hand-offs older than N days are put away by the daily
 * sweep. Changing it is the **owner's** (`canAdminister`), like every switch that changes what the dashboard counts; reading it is any member's (no tenant
 * read is gated by role: `api.test.ts`, and the value is a number and a switch). GET answers what the sweep will use (ON at 30 days when nothing is
 * saved). POST validates whole (`enabled` a boolean, `days` a whole number 7-365) and writes the SESSION's tenant only; a save that changes nothing
 * writes no audit row, and one that changes something is `settings.auto_archive_write` with the two values and no content.
 */
router.get('/settings/auto-archive', async (req, res) => {
    try {
        res.json({ ...(await getAutoArchive(getTenantId(req))), minDays: AUTO_ARCHIVE_MIN_DAYS, maxDays: AUTO_ARCHIVE_MAX_DAYS, defaultDays: AUTO_ARCHIVE_DEFAULT_DAYS });
    } catch (err) {
        log('error', 'api.auto_archive_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the clean-up setting.' });
    }
});

router.post('/settings/auto-archive', canAdminister, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body['enabled'] !== 'boolean') {
        res.status(400).json({ error: 'enabled must be true or false.', code: 'AUTO_ARCHIVE_INVALID', field: 'enabled' });
        return;
    }
    const days = validDays(body['days']);
    if (days === null) {
        res.status(400).json({ error: `days must be a whole number from ${AUTO_ARCHIVE_MIN_DAYS} to ${AUTO_ARCHIVE_MAX_DAYS}.`, code: 'AUTO_ARCHIVE_INVALID', field: 'days' });
        return;
    }
    try {
        const creatorId = getTenantId(req);
        const before = await getAutoArchive(creatorId);
        const saved = await saveAutoArchive(creatorId, { enabled: body['enabled'], days }, req.session?.userId ?? null);
        if (before.enabled !== saved.enabled || before.days !== saved.days) {
            await writeAudit(await actorFromSession(req.session), {
                action: AUDIT_ACTIONS.settingsAutoArchiveWrite, targetType: 'tenant', targetId: creatorId,
                detail: { enabled: saved.enabled, days: saved.days, was_enabled: before.enabled, was_days: before.days },
            });
            log('info', 'settings.auto_archive_set', { creator_id: creatorId, enabled: saved.enabled, days: saved.days });
        }
        res.json({ ...saved, minDays: AUTO_ARCHIVE_MIN_DAYS, maxDays: AUTO_ARCHIVE_MAX_DAYS, defaultDays: AUTO_ARCHIVE_DEFAULT_DAYS });
    } catch (err) {
        log('error', 'api.auto_archive_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the clean-up setting.' });
    }
});

/**
 * The comments under every Instagram and Facebook post (v63, `src/services/postComments.ts`): the workspace switch, the two call-to-action templates and the
 * links text. The owner's (`canAdminister`) to change, like the 30-day clean-up above; reading it is any member's (the composer shows the template as its
 * placeholder). GET answers what the publisher will use (ON with the built-in defaults and the links prefilled from the infographic brand when nothing is
 * saved, `stored: false`). POST validates whole and writes the SESSION's tenant only; one that changes something is `settings.post_comments_write` with the
 * switch and the texts' lengths.
 */
router.get('/settings/post-comments', async (req, res) => {
    try {
        const { stored, ...setting } = await getPostComments(getTenantId(req));
        res.json({ ...setting, stored, max: COMMENT_TEXT_MAX, defaults: { ctaKeyword: DEFAULT_CTA_KEYWORD, ctaPlain: DEFAULT_CTA_PLAIN } });
    } catch (err) {
        log('error', 'api.post_comments_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the comment settings.' });
    }
});

router.post('/settings/post-comments', canAdminister, async (req, res) => {
    const checked = validatePostComments(req.body);
    if (!checked.ok) {
        res.status(400).json({ error: checked.error, code: 'POST_COMMENTS_INVALID', field: checked.field });
        return;
    }
    try {
        const creatorId = getTenantId(req);
        const before = await getPostComments(creatorId);
        await savePostComments(creatorId, checked.setting, req.session?.userId ?? null);
        const s = checked.setting;
        if (!before.stored || before.enabled !== s.enabled || before.ctaKeyword !== s.ctaKeyword || before.ctaPlain !== s.ctaPlain || before.links !== s.links) {
            await writeAudit(await actorFromSession(req.session), {
                action: AUDIT_ACTIONS.settingsPostCommentsWrite, targetType: 'tenant', targetId: creatorId,
                detail: { enabled: s.enabled, was_enabled: before.enabled, cta_keyword_length: s.ctaKeyword.length, cta_plain_length: s.ctaPlain.length, links_length: s.links.length },
            });
            log('info', 'settings.post_comments_set', { creator_id: creatorId, enabled: s.enabled });
        }
        res.json({ ...s, stored: true, max: COMMENT_TEXT_MAX, defaults: { ctaKeyword: DEFAULT_CTA_KEYWORD, ctaPlain: DEFAULT_CTA_PLAIN } });
    } catch (err) {
        log('error', 'api.post_comments_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the comment settings.' });
    }
});

router.post('/settings/ai/test', canOperate, async (req, res) => {
    try {
        const { system_prompt, knowledge_base, user_message, model, temperature } = req.body;

        if (!user_message) {
            res.status(400).json({ error: 'user_message is required.' });
            return;
        }

        // The engine on screen, like the model and temperature below: the test runs what the operator is about to save, so a
        // pick made before saving is what is tested. Absent (an older form): the saved engine, which is what a customer meets.
        const engineChoice = engineChoiceOf(req.body);
        if ('error' in engineChoice) {
            res.status(400).json({ error: engineChoice.error });
            return;
        }

        // The model and temperature on screen, when the form sends them. Until it did, the
        // sandbox ran the SAVED pair, so a test after changing the picker tested the wrong
        // model. Both are optional (an older form omits them) and validated like a save: a
        // model must be one the server runs, a temperature must be 0–1.
        const present = (v: unknown) => v !== undefined && v !== null && v !== '';
        let modelOverride: string | undefined;
        if (present(model)) {
            if (typeof model !== 'string' || !SUPPORTED_MODELS.has(model)) {
                res.status(400).json({ error: 'Unknown model — pick one from the list.' });
                return;
            }
            modelOverride = model;
        }
        let temperatureOverride: number | undefined;
        if (present(temperature)) {
            const parsed = Number(temperature);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
                res.status(400).json({ error: 'Temperature must be a number between 0 and 1.' });
                return;
            }
            temperatureOverride = parsed;
        }

        const creatorId = getTenantId(req);

        const mockConvId = '00000000-0000-0000-0000-000000000000';

        // This used to upsert the draft prompt into the live ai_agents row and never put the
        // old one back, so trying a throwaway idea in the tester overwrote the tuned
        // production prompt. A test run must not write anything: pass the draft through.
        const reply = await generateDmReply(mockConvId, user_message, creatorId, {
            system_prompt: typeof system_prompt === 'string' && system_prompt.trim() ? system_prompt : undefined,
            knowledge_base: typeof knowledge_base === 'string' ? knowledge_base : undefined,
            model: modelOverride,
            temperature: temperatureOverride,
            engine: engineChoice.engine,
            gemini_fallback: engineChoice.gemini_fallback,
        });

        // null means the agent is switched off. Say that, rather than rendering an empty reply
        // that looks like the model returned nothing.
        if (reply.kind === 'off') {
            res.status(409).json({ error: 'The AI agent is turned off — enable it to run a test.' });
            return;
        }

        // The AI providers engine failed and nothing stood in for it: a customer would have been sent nothing, and the operator
        // testing it should see why rather than an empty bubble. 502, never 401 or 403, which the dashboard reads as "signed out".
        if (reply.kind === 'handoff') {
            const also = reply.fallbackFailure ? ` Gemini failed too: ${reply.fallbackFailure.message}` : '';
            res.status(502).json({ error: `The AI providers engine failed (${reply.failure.reason}): ${reply.failure.message}${also}` });
            return;
        }

        // Which engine wrote it, so the sandbox can say so. `fell_back`: AI providers failed and Gemini answered in its place.
        res.json({
            ...reply.response,
            engine: reply.engine,
            ...(reply.fellBackFrom ? { fell_back: true, fallback_reason: reply.fellBackFrom.reason } : {}),
        });
    } catch (err: any) {
        log('error', 'api.ai_test_failed', describeError(err));
        res.status(500).json({ error: err.message || 'Simulation call failed.' });
    }
});

// ─── Webhook Verify Token ───────────────────────────────────────────────────
// Meta re-checks this value every time a webhook subscription is created or its
// callback URL changes. Keeping it in the database means it can be rotated from
// the dashboard and takes effect on the next request — no redeploy, and no
// dependency on an environment variable that can silently drift or be emptied.

router.get('/settings/webhook-token', async (req, res) => {
    try {
        const creator = await getTenant(getTenantId(req), ['webhook_verify_token']);
        const dbToken: string | null = creator?.webhook_verify_token ?? null;
        const proto = req.headers['x-forwarded-proto'] || 'https';

        res.json({
            configuredInDatabase: Boolean(dbToken),
            configuredInEnv: Boolean(process.env.META_VERIFY_TOKEN),
            // Never return the token itself. A masked preview is enough to tell
            // whether the saved value is the one you think it is.
            preview: dbToken
                ? `${dbToken.slice(0, 3)}${'•'.repeat(Math.max(dbToken.length - 5, 3))}${dbToken.slice(-2)}`
                : null,
            length: dbToken ? dbToken.length : 0,
            webhookUrl: `${proto}://${req.get('host')}/webhook`,
        });
    } catch (err: any) {
        // `err.message` here is Postgres driver text — it names tables and columns to anyone
        // who can reach the endpoint. Keep the detail in the logs.
        log('error', 'api.verify_token_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read verify token.' });
    }
});

router.post('/settings/webhook-token', canAdminister, async (req, res) => {
    try {
        const raw = req.body?.token;
        if (typeof raw !== 'string') {
            res.status(400).json({ error: 'A verify token string is required.' });
            return;
        }
        const token = raw.trim();

        if (token.length < 8) {
            res.status(400).json({ error: 'Verify token must be at least 8 characters.' });
            return;
        }
        if (/\s/.test(token)) {
            res.status(400).json({ error: 'Verify token cannot contain spaces or line breaks.' });
            return;
        }

        // Scoped to one row on purpose: an unscoped UPDATE ... WHERE is_active
        // would overwrite every creator's token at once.
        const creatorId = getTenantId(req);

        const { rowCount } = await pool.query(
            'UPDATE creators SET webhook_verify_token = $1 WHERE id = $2',
            [token, creatorId]
        );

        if (!rowCount) {
            res.status(404).json({ error: 'No active creator account found.' });
            return;
        }

        invalidateTenantCache();

        // The verify token decides whether Meta will accept a webhook subscription change at
        // all, and production has had it empty before. Worth knowing who last set it.
        await writeAudit(await actorFromSession(req.session), {
            action: AUDIT_ACTIONS.settingsWebhookTokenWrite,
            targetType: 'creator',
            targetId: creatorId,
            detail: { verify_value_changed: true, value_length: token.length },
        });

        res.json({
            success: true,
            message: 'Verify token saved. Paste the same value into Meta\u2019s webhook configuration — it works immediately, no redeploy needed.',
        });
    } catch (err: any) {
        log('error', 'api.verify_token_save_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save verify token.' });
    }
});

// ─── Webhook handshake check ────────────────────────────────────────────────
// Meta's verification is a plain GET the server can make against itself, so "will Meta accept
// my subscription change?" no longer has to be answered by trying it in Meta's console and
// reading an opaque `Callback verification failed: HTTP 403`. The request goes to the app's
// own PUBLIC base URL (the address Meta would call), not to localhost, so it also proves the
// deployment that answers that address holds this token. Owner only, like the token itself.
//
// A POST, not a GET: it is an action — it sends a request out with the tenant's secret — and
// every GET below resolveTenant is an ungated read (api.test.ts "gates no read").

/** The origin this request arrived on, for `getPublicBaseUrl`'s last-resort fallback. */
function publicOriginOf(req: Request): string | null {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0]!.trim();
    const host = req.get('host');
    return host ? `${proto}://${host}` : null;
}

export type WebhookCheckReason = 'ok' | 'no_token' | 'no_base_url' | 'rejected' | 'mismatch' | 'unexpected' | 'unreachable';

router.post('/settings/webhook-token/check', canAdminister, async (req, res) => {
    const answer = (ok: boolean, reason: WebhookCheckReason, status: number | null, detail: string, url?: string) => {
        res.json({ ok, reason, status, detail, url: url ?? null });
    };
    try {
        const creator = await getTenant(getTenantId(req), ['webhook_verify_token']);
        const token: string | null = creator?.webhook_verify_token ?? null;
        if (!token) {
            answer(false, 'no_token', null, 'No verify token is saved for this account yet.');
            return;
        }
        const base = await getPublicBaseUrl(publicOriginOf(req));
        if (!base) {
            answer(false, 'no_base_url', null, 'The public site address is not set (Settings → TikTok app → site address).');
            return;
        }
        const url = `${base}/webhook`;
        const challenge = crypto.randomBytes(12).toString('hex');
        let status: number;
        let body: string;
        try {
            const r = await metaHttp.get(url, {
                params: { 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': challenge },
                timeout: 10_000,
                responseType: 'text',
                transformResponse: [(d: unknown) => d],
                validateStatus: () => true,
                maxRedirects: 0,
            });
            status = r.status;
            body = typeof r.data === 'string' ? r.data : String(r.data ?? '');
        } catch (err: any) {
            // An error message may echo the request it failed on, query string and all — the
            // verify token must never reach the response (or the log) that way.
            const redact = (text: string) => text.split(token).join('[token]');
            log('warn', 'api.webhook_check_unreachable', {
                url, code: err?.code ?? null, message: redact(String(err?.message ?? '')),
            });
            const why = redact(String(err?.code || err?.message || 'network error'));
            answer(false, 'unreachable', null, `Could not reach ${url}: ${why}`, url);
            return;
        }
        if (status === 200 && body === challenge) {
            answer(true, 'ok', status, 'The deployment answered the challenge with this token.', url);
        } else if (status === 403) {
            answer(false, 'rejected', status, 'The deployment refused this token: it holds a different verify token than the one saved here.', url);
        } else if (status === 200) {
            answer(false, 'mismatch', status, 'The address answered 200 but not with the challenge — something other than this app is at that URL.', url);
        } else {
            answer(false, 'unexpected', status, `The address answered HTTP ${status}.`, url);
        }
    } catch (err) {
        log('error', 'api.webhook_check_failed', describeError(err));
        res.status(500).json({ error: 'Failed to check the webhook handshake.' });
    }
});

// ─── Public site settings ───────────────────────────────────────────────────
// The values the public pages print: the WhatsApp number, the contact email and the Eid
// coupon expiry (src/services/publicPages.ts). One set for the whole deployment, so platform
// admins only — the same 404-for-everyone-else the TikTok app settings use. The write also
// carries `canAdminister` (a platform admin always acts as owner), because every mutating
// route below resolveTenant must carry a role guard (api.test.ts); it runs second so anyone
// who is not a platform admin still gets the 404, never a 403 that confirms the route.

function requirePlatformAdmin(req: Request, res: Response, next: NextFunction): void {
    if (req.session?.role !== 'platform_admin') {
        res.status(404).json({ error: 'Not found.' });
        return;
    }
    next();
}

async function siteSettingsPayload() {
    const site = await describeSiteSettings();
    return { ...site, whatsappUrl: whatsappUrl(site.whatsappNumber) };
}

router.get('/settings/site', requirePlatformAdmin, async (_req, res) => {
    try {
        res.json(await siteSettingsPayload());
    } catch (err) {
        log('error', 'api.site_settings_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the public site settings.' });
    }
});

router.post('/settings/site', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        const body = req.body ?? {};
        const updatedBy = req.session?.userId ?? null;
        const changed: string[] = [];

        // Each field is optional: absent means "leave it", an empty string means "clear it",
        // and clearing hands the value back to the environment fallback (or to nothing, which
        // removes the element from the public pages; the contact email alone falls back to
        // DEFAULT_CONTACT_EMAIL instead). Every field is validated before any is written, so
        // a refused value never leaves the other two half-saved; `field` names the input the
        // dashboard marks.
        const fields = [
            {
                name: 'whatsappNumber', key: APP_SETTING_KEYS.siteWhatsappNumber, log: 'whatsapp_number',
                normalise: normaliseWhatsappNumber,
                error: 'The WhatsApp number must be digits in international format without the +, e.g. 9665xxxxxxxx.',
            },
            {
                name: 'contactEmail', key: APP_SETTING_KEYS.siteContactEmail, log: 'contact_email',
                normalise: normaliseContactEmail,
                error: 'That does not look like an email address.',
            },
            {
                name: 'eidCouponsExpire', key: APP_SETTING_KEYS.siteEidCouponsExpire, log: 'eid_coupons_expire',
                normalise: normaliseIsoDay,
                error: 'The Eid coupon expiry must be a date, YYYY-MM-DD.',
            },
        ] as const;

        const writes: Array<{ key: (typeof fields)[number]['key']; value: string | null; log: string }> = [];
        for (const f of fields) {
            const input = body[f.name];
            if (typeof input !== 'string') continue;
            const raw = input.trim();
            const value = raw ? f.normalise(raw) : null;
            if (raw && !value) {
                res.status(400).json({ error: f.error, field: f.name });
                return;
            }
            writes.push({ key: f.key, value, log: f.log });
        }
        for (const w of writes) {
            await setSetting(w.key, w.value, updatedBy);
            changed.push(w.log);
        }

        if (changed.length === 0) {
            res.status(400).json({ error: 'Nothing to save.' });
            return;
        }
        log('info', 'api.site_settings_written', { changed, user_id: updatedBy });
        res.json(await siteSettingsPayload());
    } catch (err) {
        log('error', 'api.site_settings_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the public site settings.' });
    }
});

// ─── DM sales follow-up delay ───────────────────────────────────────────────
// `dm.sales.followup_minutes` (DM plan §7, S9): how long after a sales DM sends a link the ONE follow-up nudge is due. An operator setting, not a
// constant: 0 to 1320 minutes, four hours when unset, 0 switches follow-ups off. One value for the whole deployment, so platform admins only, under
// the same rules as the public site settings above (404 for everyone else; the write also carries `canAdminister`).

async function salesFollowupPayload() {
    return { minutes: await getFollowupMinutes(), defaultMinutes: FOLLOWUP_MINUTES_DEFAULT, min: FOLLOWUP_MINUTES_MIN, max: FOLLOWUP_MINUTES_MAX };
}

router.get('/settings/sales-followup', requirePlatformAdmin, async (_req, res) => {
    try {
        res.json(await salesFollowupPayload());
    } catch (err) {
        log('error', 'api.sales_followup_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the follow-up delay.' });
    }
});

router.post('/settings/sales-followup', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        const body = req.body ?? {};
        // `minutes` absent is nothing to save; null or empty is "go back to the default".
        if (typeof body !== 'object' || !('minutes' in body)) {
            res.status(400).json({ error: 'Nothing to save.' });
            return;
        }
        const parsed = followupMinutesInput(body.minutes);
        if ('error' in parsed) {
            res.status(400).json({ error: parsed.error, field: 'minutes' });
            return;
        }
        const updatedBy = req.session?.userId ?? null;
        await setSetting(APP_SETTING_KEYS.dmSalesFollowupMinutes, parsed.minutes === null ? null : String(parsed.minutes), updatedBy);
        log('info', 'api.sales_followup_written', { minutes: parsed.minutes, user_id: updatedBy });
        res.json(await salesFollowupPayload());
    } catch (err) {
        log('error', 'api.sales_followup_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the follow-up delay.' });
    }
});

// ─── DM sales A/B wording ─────────────────────────────────────────────────────────────────────
// The owner's wording experiment for the sales turn (DM plan S14, `src/services/dmSales/variants.ts`): two or three variants of how to open the first
// reply and how to word the offer of the link, their shares of NEW conversations, and a switch. One row per TENANT in `app_settings`
// (`dm.variants.<creator id>`, keyed by the session's tenant and never by anything the client sent), so anyone who may read the AI settings may read it
// and an operator may write it, like the settings it sits under. Saving sends nothing to anyone; what it changes is the next sales turn.

async function salesVariantsPayload(creatorId: string) {
    const { config, saved } = await readVariantState(creatorId);
    return {
        config,
        saved,
        /** The experiment would assign a new conversation right now. */
        running: activeVariants(config) !== null,
        slots: VARIANT_IDS,
        limits: { min: MIN_VARIANTS, max: MAX_VARIANTS, label: VARIANT_LABEL_MAX, text: VARIANT_TEXT_MAX, weight: VARIANT_WEIGHT_MAX, minSample: MIN_VARIANT_SAMPLE },
    };
}

router.get('/settings/sales-variants', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store').json(await salesVariantsPayload(getTenantId(req)));
    } catch (err) {
        log('error', 'api.sales_variants_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the wording experiment.' });
    }
});

router.post('/settings/sales-variants', canOperate, async (req, res) => {
    try {
        const creatorId = getTenantId(req);
        const parsed = parseVariantConfig(req.body);
        if (!parsed.ok) {
            res.status(400).json({ error: parsed.problems[0]!.message, code: 'VARIANTS_INVALID', problems: parsed.problems });
            return;
        }
        await saveVariantConfig(creatorId, parsed.config, req.session?.userId ?? null);
        await writeAudit(await actorFromSession(req.session), {
            action: AUDIT_ACTIONS.dmVariantsWrite, targetType: 'tenant', targetId: creatorId,
            detail: {
                enabled: parsed.config.enabled,
                variants: parsed.config.variants.map((v) => ({ id: v.id, weight: v.weight, opening_chars: v.opening.length, cta_chars: v.cta.length })),
            },
        });
        log('info', 'dm.variants_set', { creator_id: creatorId, enabled: parsed.config.enabled, variants: parsed.config.variants.length });
        res.json(await salesVariantsPayload(creatorId));
    } catch (err) {
        log('error', 'api.sales_variants_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the wording experiment.' });
    }
});

// ─── Handoff alerts and echo takeover (platform admin) ───────────────────────────────────────
//
// `GET/POST /settings/notify`, `POST /settings/notify/test` and `POST /settings/notify/test-email`: the Telegram bot and the email address
// (Resend) the owner is told on when a conversation needs a person (src/services/notify.ts, notifyEmail.ts), and the switch that lets an echo
// of his own reply pause the assistant (src/webhook/echo.ts). All live in `app_settings`, one set for the deployment, so, like the public-site
// settings above, they are for platform admins only: anyone else gets the same 404 a stranger would. The bot token and the Resend API key are
// never in an answer: `{ set, last4 }` is all the card is ever told of either.

async function notifySettingsPayload() {
    const [telegram, email, echo] = await Promise.all([readTelegramSettings(), readEmailSettings(), readEchoSettings()]);
    return {
        telegram: describeTelegramSettings(telegram),
        email: describeEmailSettings(email),
        echo: { takeover: echo.takeover, ownerAppIds: echo.extraOwnerAppIds, documentedAppIds: [...PAGE_INBOX_APP_IDS] },
    };
}

router.get('/settings/notify', requirePlatformAdmin, async (_req, res) => {
    try {
        res.json(await notifySettingsPayload());
    } catch (err) {
        log('error', 'api.notify_settings_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the alert settings.' });
    }
});

router.post('/settings/notify', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        const body = req.body ?? {};
        const updatedBy = req.session?.userId ?? null;

        // Everything is checked before anything is written, so a refused field never leaves the others half saved. `field` names the
        // input the dashboard marks.
        const telegram = parseTelegramInput(body.telegram);
        if (!telegram.ok) {
            res.status(400).json({ error: telegram.error, field: telegram.field });
            return;
        }
        const email = parseEmailInput(body.email);
        if (!email.ok) {
            res.status(400).json({ error: email.error, field: email.field });
            return;
        }
        let echoInput: { takeover?: boolean; ownerAppIds?: string[] } | undefined;
        if (body.echo !== undefined) {
            const echo = (body.echo && typeof body.echo === 'object' ? body.echo : {}) as Record<string, unknown>;
            echoInput = {};
            if (echo['takeover'] !== undefined) {
                if (typeof echo['takeover'] !== 'boolean') {
                    res.status(400).json({ error: 'takeover must be true or false.', field: 'takeover' });
                    return;
                }
                echoInput.takeover = echo['takeover'];
            }
            if (echo['ownerAppIds'] !== undefined) {
                const ids = parseOwnerAppIds(echo['ownerAppIds']);
                if ('error' in ids) {
                    res.status(400).json({ error: ids.error, field: 'ownerAppIds' });
                    return;
                }
                echoInput.ownerAppIds = ids.ids;
            }
        }

        if (Object.keys(telegram.value).length === 0 && Object.keys(email.value).length === 0 && Object.keys(echoInput ?? {}).length === 0) {
            res.status(400).json({ error: 'Nothing to save.' });
            return;
        }

        // Alerts cannot be switched on while half the address is missing: they would be on, and silent.
        const after = mergeTelegram(await readTelegramSettings(), telegram.value);
        if (after.enabled && (!after.token || !after.chatId)) {
            res.status(400).json({ error: 'Save the bot token and the chat id first: alerts need both.', field: 'enabled' });
            return;
        }

        // The same for email: on needs the key and an address (the saved one, else the site contact email).
        const emailAfter = mergeEmail(await readEmailSettings(), email.value);
        if (emailAfter.enabled && (!emailAfter.apiKey || !(emailAfter.to || emailAfter.defaultTo))) {
            res.status(400).json({ error: 'Save the Resend API key first: email alerts need it.', field: 'emailEnabled' });
            return;
        }

        await saveTelegramInput(telegram.value, updatedBy);
        await saveEmailInput(email.value, updatedBy);
        if (echoInput) await saveEchoInput(echoInput, updatedBy);

        // Which settings changed, never their values: the token is one of them.
        log('info', 'api.notify_settings_written', {
            user_id: updatedBy,
            changed: [
                ...Object.keys(telegram.value).map((k) => `telegram.${k}`),
                ...Object.keys(email.value).map((k) => `email.${k}`),
                ...Object.keys(echoInput ?? {}).map((k) => `echo.${k}`),
            ],
        });

        // Saving a new key is the owner's whole set-up, so the server tries it at once with one test email and the card shows the result: no
        // second click to find out it works. It never fails the save (the test returns a result, whatever happens), and it is skipped when
        // the key was removed.
        const emailTest = typeof email.value.apiKey === 'string' ? await sendTestEmail(req.body?.lang === 'en' ? 'en' : 'ar') : undefined;
        if (emailTest) log('info', 'api.notify_email_test', { after: 'save', ok: emailTest.ok, reason: emailTest.ok ? null : emailTest.reason, status: emailTest.ok ? null : emailTest.status });
        res.json({ ...(await notifySettingsPayload()), ...(emailTest ? { emailTest } : {}) });
    } catch (err) {
        log('error', 'api.notify_settings_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the alert settings.' });
    }
});

// ─── Monitoring (platform admin) ─────────────────────────────────────────────────────────────
// `GET/POST /settings/monitoring`: the dead-man ping URL (a free Healthchecks.io check, say) the drain GETs after a good run, at most every 5 minutes
// (src/services/monitoring.ts). The URL is a secret (it carries the check's id): encrypted at rest, `{ set, last4 }` is all any answer says of it.
// Platform admins only, the same 404 for everyone else.

router.get('/settings/monitoring', requirePlatformAdmin, async (_req, res) => {
    try {
        res.json(await describeMonitoringSettings());
    } catch (err) {
        log('error', 'api.monitoring_settings_read_failed', describeError(err));
        res.status(500).json({ error: 'Failed to read the monitoring settings.' });
    }
});

router.post('/settings/monitoring', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        const pingUrl = req.body?.pingUrl;
        if (typeof pingUrl !== 'string') {
            res.status(400).json({ error: 'pingUrl must be a string (empty removes it).', field: 'pingUrl' });
            return;
        }
        if (!(await saveMonitoringPingUrl(pingUrl, req.session?.userId ?? null))) {
            res.status(400).json({ error: 'The ping URL must be a full https:// address.', field: 'pingUrl' });
            return;
        }
        // That it changed, never its value: the URL is a secret.
        log('info', 'api.monitoring_settings_written', { user_id: req.session?.userId ?? null, changed: ['ping_url'], removed: pingUrl.trim() === '' });
        res.json(await describeMonitoringSettings());
    } catch (err) {
        log('error', 'api.monitoring_settings_write_failed', describeError(err));
        res.status(500).json({ error: 'Failed to save the monitoring settings.' });
    }
});

router.post('/settings/notify/test', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        // The dashboard's language, so the test reads like the alerts will: Arabic unless the screen is English.
        const result = await sendTestMessage(req.body?.lang === 'en' ? 'en' : 'ar');
        log('info', 'api.notify_test', { ok: result.ok, reason: result.ok ? null : result.reason, status: result.ok ? null : result.status });
        res.json(result);
    } catch (err) {
        log('error', 'api.notify_test_failed', describeError(err));
        res.status(500).json({ error: 'Failed to send the test message.' });
    }
});

// The same button for the email address: sends with what is SAVED (the key never travels in this request) and answers ok / rejected (Resend's
// status and its message, scrubbed of the key) / unreachable / not_configured. Never a 500 for Resend saying no: that is the answer.
router.post('/settings/notify/test-email', requirePlatformAdmin, canAdminister, async (req, res) => {
    try {
        const result = await sendTestEmail(req.body?.lang === 'en' ? 'en' : 'ar');
        log('info', 'api.notify_email_test', { after: 'button', ok: result.ok, reason: result.ok ? null : result.reason, status: result.ok ? null : result.status });
        res.json(result);
    } catch (err) {
        log('error', 'api.notify_email_test_failed', describeError(err));
        res.status(500).json({ error: 'Failed to send the test email.' });
    }
});

export default router;
