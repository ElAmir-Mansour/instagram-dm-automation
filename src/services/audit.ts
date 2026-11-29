/**
 * The audit trail for privileged actions.
 *
 * Before this, nothing recorded who changed what. Every admin mutation was a bare UPDATE from
 * a session that on this deployment is usually the shared `DASHBOARD_PASSWORD` — so "who
 * deactivated that tenant on Tuesday" had no answer anywhere, and the one irreversible action
 * in the product (data-subject erasure) was performed by hand in the SQL editor leaving no
 * trace at all.
 *
 * Two rules the writers here enforce:
 *
 *   1. **An audit write can never fail the action it is recording.** A failed INSERT is logged
 *      and swallowed. The alternative — 500ing a tenant update because the ledger table is
 *      missing — makes the whole admin surface depend on migration v15 having been applied,
 *      and an operator who cannot deactivate a tenant is worse off than one whose change went
 *      unrecorded. `written` in the return value says which happened.
 *
 *   2. **`detail` never holds a secret.** Callers pass the *names* of the fields they changed
 *      and the non-sensitive values. There is a redaction pass here as a backstop, keyed the
 *      same way `src/utils/log.ts` redacts, because a backstop is what catches the caller
 *      nobody reviewed.
 */
import type { PoolClient } from 'pg';
import { pool } from '../config/db.js';
import { queryRows } from '../db/query.js';
import { describeError, log } from '../utils/log.js';
import { clampLimit } from './adminGuards.js';

/**
 * Who did it.
 *
 * `userId` is null for a legacy shared-password session, which is the only kind that exists on
 * this deployment today (the `users` table is empty). That is not a gap to paper over: the
 * honest record is "somebody holding the dashboard password", and `LEGACY_ACTOR_EMAIL` says so
 * in the column an operator reads rather than leaving it blank and ambiguous.
 */
export interface AuditActor {
    userId: string | null;
    email: string | null;
}

/** Recorded in `actor_email` when the session carries no user identity at all. */
export const LEGACY_ACTOR_EMAIL = 'legacy:dashboard-password';

/** Anything a session can be, narrowed to what identifies the actor. */
export interface ActorSession {
    userId?: string | null;
    role?: string;
}

/**
 * The actor for a request.
 *
 * `email` is looked up rather than carried in the token, because the session payload has no
 * room for it and a stale email in an audit row is worse than a fresh one — this runs once per
 * mutating admin action, not on a hot path.
 */
export async function actorFromSession(session: ActorSession | undefined): Promise<AuditActor> {
    const userId = session?.userId ?? null;
    if (!userId) return { userId: null, email: LEGACY_ACTOR_EMAIL };

    try {
        const rows = await queryRows<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
        return { userId, email: rows[0]?.email ?? null };
    } catch (err) {
        // Same reasoning as a failed audit write: never fail the action over bookkeeping.
        log('warn', 'audit.actor_lookup_failed', describeError(err));
        return { userId, email: null };
    }
}

export interface AuditEntry {
    /** Dotted, lowercase, machine-stable. See AUDIT_ACTIONS. */
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    detail?: Record<string, unknown> | null;
}

/**
 * Every action name this codebase writes.
 *
 * A const object rather than free strings so that a typo is a compile error and so that the
 * `action` filter on `GET /api/admin/audit` has something to validate against. Renaming one
 * of these silently breaks whatever filter an operator saved, which is the same failure mode
 * `src/utils/log.ts` names for log events.
 */
export const AUDIT_ACTIONS = {
    tenantCreate: 'tenant.create',
    tenantUpdate: 'tenant.update',
    tenantTokenWrite: 'tenant.token_write',
    tenantTokenRecheck: 'tenant.token_recheck',
    userCreate: 'user.create',
    userUpdate: 'user.update',
    userPasswordSet: 'user.password_set',
    userPasswordChange: 'user.password_change',
    userSessionsRevoke: 'user.sessions_revoke',
    membershipGrant: 'membership.grant',
    membershipRevoke: 'membership.revoke',
    jobRetry: 'job.retry',
    jobCancel: 'job.cancel',
    erasureExecute: 'erasure.execute',
    settingsTokenWrite: 'settings.token_write',
    settingsTokenExtend: 'settings.token_extend',
    settingsTokenRecheck: 'settings.token_recheck',
    settingsWebhookTokenWrite: 'settings.webhook_token_write',
    tiktokConnect: 'tiktok.connect',
    tiktokDisconnect: 'tiktok.disconnect',
    settingsTikTokAppWrite: 'settings.tiktok_app_write',
    youtubeConnect: 'youtube.connect',
    youtubeDisconnect: 'youtube.disconnect',
    settingsYouTubeAppWrite: 'settings.youtube_app_write',
    /** A tenant's Facebook Page (and Instagram account) was connected with Facebook Login for Business (P27). `detail` names the ids, never a token. */
    metaConnect: 'meta.connect',
    /** A tenant's Meta connection was removed: the Page unsubscribed from the webhook and the ids and token deleted. */
    metaDisconnect: 'meta.disconnect',
    /**
     * Meta told us (its Deauthorize Callback, P33) that the person who connected a tenant removed the app: the connection was removed with
     * no dashboard session behind it. The actor is `META_DEAUTHORIZE_ACTOR_EMAIL`. `detail` names the ids and the outcome, never the person.
     */
    metaDeauthorize: 'meta.deauthorize',
    /** The Meta login settings (the switch, the configuration id) were changed by a platform admin. */
    settingsMetaLoginWrite: 'settings.meta_login_write',
    /**
     * A platform admin pressed "Send everything to AutoReply": the Meta app's webhook subscriptions (`POST /{app}/subscriptions`) that pointed elsewhere, were
     * off or lacked a field were set back to this deployment, and each connected Page was re-subscribed if it needed it. `detail` holds, per object, the host
     * and the fields before and after, and the outcome of each step: never a token.
     */
    metaWebhooksRepair: 'meta.webhooks_repair',
    /** The platform's Gemini key was saved (after Google accepted it) or removed, from Operations. */
    settingsGeminiKeyWrite: 'settings.gemini_key_write',
    /** The Supabase Storage config media goes to was saved (after Supabase accepted it) or removed. */
    settingsMediaStorageWrite: 'settings.media_storage_write',
    /** "Delete files once posted" was switched, or "Clean up now" deleted files. */
    settingsMediaCleanup: 'settings.media_cleanup',
    /** A Studio worker credential was minted. Its token acts as the tenant for claims and uploads. */
    studioWorkerCreate: 'studio.worker_create',
    /** A Studio worker credential was revoked; its token stopped working at that moment. */
    studioWorkerRevoke: 'studio.worker_revoke',
    /** Brand, voice, product, CTA, schedule or library settings changed. */
    studioSettingsWrite: 'studio.settings_write',
    /** A Studio draft became scheduled posts (and possibly a campaign). */
    studioSchedule: 'studio.schedule',
    /** The queued TikTok carousels went out as a batch of rows due now. */
    studioTikTokBatch: 'studio.tiktok_batch',
    /** A Monteur reel became scheduled posts (and possibly a campaign). */
    monteurApprove: 'monteur.approve',
    /** An infographic's MP4 became scheduled posts (v31). */
    infographicSchedule: 'studio.infographic_schedule',
    /** Growth keywords, hashtag sets, competitors or audience changed (GROWTH.md). */
    growthSettingsWrite: 'growth.settings_write',
    /** The tenants allowed to use the operator's Mac besides the owner were set, or reset to none (G1). */
    settingsMacBrainWrite: 'settings.mac_brain_write',
    /** The Creator Profile was changed by `PATCH /api/profile` (FLOWS.md §4.7). `detail.paths` names the sections that changed, never their values. */
    profileWrite: 'profile.write',
    /** A logo was set or removed (Brand Kit). `detail`: `{ change: 'set' | 'removed', version, width?, height?, alpha? }`. Never the URL or the colour. */
    brandLogoUpload: 'brand.logo_upload',
    /** An AI provider's API key was saved (after the provider accepted it) or removed, from Operations (P20c). `detail` names the provider, never the key. */
    settingsAiKeyWrite: 'settings.ai_key_write',
    /** AI providers, routes, prices or budgets changed (P20c). `detail` names what changed: providers, routes (provider/model/effort), models priced, budgets. */
    settingsAiConfigWrite: 'settings.ai_config_write',
    /** A link was made for a tenant (P17): a join invite for a new person, or a reset for an existing member. `detail` names the invite's id, purpose, role and expiry, never the link. */
    inviteCreate: 'invite.create',
    /** A link was replaced by a new one for the same person and tenant: the old one stopped working in the same step. */
    inviteRegenerate: 'invite.regenerate',
    /** A link was revoked before anybody used it. */
    inviteRevoke: 'invite.revoke',
    /** A link was used: an account was created, an existing one was added to the tenant, or a password was reset. Written with the person as the actor. */
    inviteAccept: 'invite.accept',
    /** The onboarding settings (invite lifetime, default role, session length, message, default rules) were changed from Settings. */
    settingsOnboardingWrite: 'settings.onboarding_write',
    /** A profile draft was started for a tenant (P24), by the operator or by the tenant's own wizard. `detail` names the draft, its origin and which inputs it was given, never their values. Starting one is what costs money; advancing it is not recorded. */
    onboardingDraftStart: 'onboarding.draft_start',
    /** The ice breakers or persistent menu draft was saved from Settings (S13). `detail` holds the counts and a fingerprint, never the questions. Nothing was sent to Instagram. */
    dmIceBreakersWrite: 'dm.ice_breakers_write',
    /** The owner pressed "Publish to Instagram" (S13): a profile-level write to Meta that every visitor to the account sees. `detail` holds what was set and removed, the counts and a fingerprint, and the outcome. */
    dmIceBreakersPublish: 'dm.ice_breakers_publish',
    /** The owner pressed "Remove from Instagram" (S13): the ice breakers and the persistent menu were deleted from the account's Instagram profile. */
    dmIceBreakersRemove: 'dm.ice_breakers_remove',
    /** The owner pressed "Mark handled" on a DM thread (UX US1): it left his To do and every "needs you" count until the person writes again. `detail` holds the tenant id, never the person's handle or words. */
    dmConversationHandled: 'dm.conversation_handled',
    /** The owner took "Mark handled" back: the thread is in his To do again if it still needs a person. */
    dmConversationUnhandled: 'dm.conversation_unhandled',
    /** The owner changed the automatic clean-up of old failed posts and expired hand-offs (U2, Settings → Messages & alerts). `detail` holds whether it is on and after how many days. */
    settingsAutoArchiveWrite: 'settings.auto_archive_write',
    /** The owner changed the comments under every post (v63, Brand page): the switch, the two call-to-action templates and the links text. `detail` holds the switch and the texts' lengths, never the texts. */
    settingsPostCommentsWrite: 'settings.post_comments_write',
    /** The daily sweep put away failed posts and expired hand-offs older than the tenant's limit (actor `system:auto-archive`). `detail` holds the counts and the limit, never a name or a message. */
    cleanupAutoArchive: 'cleanup.auto_archive',
    /** The A/B wording experiment of the DM sales turn was saved from AI settings (S14). `detail` holds whether it is running, the variants' ids and weights and the length of their texts, never the texts. */
    dmVariantsWrite: 'dm.variants_write',
    /** A tenant's WhatsApp number was connected (v50). `detail` names the ids and the scopes granted, never the token. */
    whatsappConnect: 'whatsapp.connect',
    /** The owner disconnected WhatsApp: the app was unsubscribed from the account (when Meta answered), the token wiped and the agent set to off. */
    whatsappDisconnect: 'whatsapp.disconnect',
    /** The WhatsApp agent's mode or test senders were changed from Settings. `detail` holds the mode and the count of senders, never the numbers. */
    whatsappAgentWrite: 'whatsapp.agent_write',
    /** The owner's WhatsApp billing choices (allow billable replies, the free-tier alert) were changed. */
    whatsappBillingWrite: 'whatsapp.billing_write',
    /** An entry link (QR code + short link) was made at Meta for the tenant's number. `detail` holds its code and tracking ref, never the message text. */
    whatsappEntryLinkCreate: 'whatsapp.entry_link_create',
    /** An entry link was deleted at Meta: printed codes and shared short links answer "expired" from then on. */
    whatsappEntryLinkDelete: 'whatsapp.entry_link_delete',
    /** The number's WhatsApp ice breakers and commands were changed from Settings. `detail` holds the counts, never the texts. */
    whatsappIceBreakersWrite: 'whatsapp.ice_breakers_write',
    /** The Meta ads settings for Boost (ad account, limits, the ads token) were changed. `detail` names which, never the token. */
    adsSettingsWrite: 'ads.settings_write',
    /** A boost was created at Meta, PAUSED (it spends nothing). `detail` holds the post, platform, budget, days and the outcome. */
    adsBoostCreate: 'ads.boost_create',
    /** The owner confirmed Activate: the boost's campaign, ad set and ad were set ACTIVE and it can spend up to its planned total. */
    adsBoostActivate: 'ads.boost_activate',
    /** A boost's campaign was paused. */
    adsBoostPause: 'ads.boost_pause',
    /** A boost's campaign was deleted at Meta. */
    adsBoostDelete: 'ads.boost_delete',
    /** A campaign in the ad account was paused or switched on from the Ads screen. `detail` holds the campaign id and the new status. */
    adsCampaignStatus: 'ads.campaign_status',
    /** A campaign's budget or end date was changed from the Ads screen. `detail` holds the campaign id, the amount and the end. */
    adsCampaignBudget: 'ads.campaign_budget',
    /** A campaign was deleted at Meta from the Ads screen. */
    adsCampaignDelete: 'ads.campaign_delete',
    /** A builder draft (A4) was created PAUSED: its stored copy and its chain of create ops. `detail` holds the goal, the destinations, the budget and the op ids. */
    adsDraftCreate: 'ads.draft_create',
    /** An ads write was queued (A2's paced queue). `detail` holds the op id, kind and target, never a token. */
    adsOpEnqueued: 'ads.op_enqueued',
    /** An ads op was applied at Meta. */
    adsOpApplied: 'ads.op_applied',
    /** An ads op failed at Meta. `detail` holds Meta's code. */
    adsOpFailed: 'ads.op_failed',
    /**
     * The spending guard paused every active campaign in a tenant's ad account because the month reached (or would pass) the monthly cap.
     * The actor is `ADS_GUARD_ACTOR_EMAIL`. `detail` holds the spend, the cap, the look-ahead and the campaign ids paused.
     */
    adsCapPaused: 'ads.cap_paused',
    adsProposalDecided: 'ads.proposal_decided',
    adsRuleSaved: 'ads.rule_saved',
    adsRuleActed: 'ads.rule_acted',
    adsAudienceCreated: 'ads.audience_created',
    adsCustomerListUploaded: 'ads.customer_list_uploaded',
    adsLeadFormSaved: 'ads.lead_form_saved',
    adsLegalSignoff: 'ads.legal_signoff',
    /** A platform admin switched the Ads Manager on or off for a tenant (`ads.enabled.<tenant>`). */
    adsEnabledChanged: 'ads.enabled_changed',
    /** A platform admin set a tenant's ads ceiling (`ads.ceiling.<tenant>`). `detail` holds both amounts. */
    adsCeilingChanged: 'ads.ceiling_changed',
    /** The owner set or cleared Meta's account spending limit from Settings. `detail` holds the amount asked for and what Meta read back. */
    adsSpendCapChanged: 'ads.spend_cap_changed',
    /** The owner changed where ads alerts go (Telegram chat id, email, language, kinds). `detail` names the fields, never the values. */
    adsAlertsWrite: 'ads.alerts_write',
    /** The owner turned an A3 switch on or off (`ads.bot_context`, `ads.extended_window`). `detail` holds the switches changed and their new values. */
    adsSwitchesWrite: 'ads.switches_write',
    /** A Custom Audience was deleted at Meta from the Audiences screen (A8). */
    adsAudienceDeleted: 'ads.audience_deleted',
    /** The owner recorded that a person asked to be left out of customer-list audiences (A8). `detail` holds counts only; the contact is stored hashed, never here. */
    adsCustomerListOptOut: 'ads.customer_list_opt_out',
    /** A request or a queued op named an ad object that is not this tenant's, or not in its current ad account (ads/ownership.ts). Refused
     *  with NOT_OWN_OBJECT. `detail` holds why, the id asked for and whose it was. */
    adsNotOwnObject: 'ads.not_own_object',
    /** A client tenant's owner turned sharing of its ad spend with the platform admin on or off (`ads.share_spend.<tenant>`). */
    adsShareSpendChanged: 'ads.share_spend_changed',
    /** The owner downloaded the leads CSV (A10). `detail` holds the row count and the form filter, never an answer, name, email or phone. */
    adsLeadsExported: 'ads.leads_exported',
    /** The owner started an illustrated explainer (v59). `detail` holds the language, length tier and sound choice, never the topic's words. */
    explainerCreated: 'explainer.created',
    /** The owner approved an explainer's script (gate 1): voicing starts. `detail` holds the draft version approved. */
    explainerApproved: 'explainer.approved',
    /** The owner approved an explainer's pictures (gate 2): rendering starts. `detail` holds the draft version and the number of scenes. */
    explainerPicturesApproved: 'explainer.pictures_approved',
    /** An explainer became scheduled posts (Instagram and Facebook, YouTube, TikTok). `detail` holds the platforms, the time and the group id. */
    explainerScheduled: 'explainer.scheduled',
    /** The owner deleted an explainer: its pictures, audio and videos are queued for deletion, except what a platform already holds. */
    explainerDeleted: 'explainer.deleted',
    /** A platform admin saved the explainers' image provider (account, token, caps). `detail` names the fields changed, never the token. */
    explainersProviderUpdated: 'explainers.provider_updated',
    /** A platform admin switched illustrated explainers on or off for a tenant (`explainers.enabled.<tenant>`). */
    explainersEnabledChanged: 'explainers.enabled_changed',
    /**
     * The owner changed Meta vision from the AI settings card (`muse.switches.<tenant>`, `muse.allow_senders.<tenant>`, `muse.daily_usd.<tenant>`). `detail` holds what
     * changed, the three switches' states, who it answers (nobody, a list, everyone) with the COUNT of people on the list, and the daily cap: never a sender id.
     */
    museSettingsChanged: 'muse.settings_changed',
    /** A platform admin changed which modules a workspace has (U3, `PUT /api/admin/tenants/:id/modules`). `detail` holds `before` and `after` (module ids), the Connect mode before and after, and the preset. */
    tenantModulesChanged: 'tenant.modules_changed',
    /** A workspace owner changed a team member's role (U3, Team). `detail` holds the user id, the workspace id, the role before and after, and `via: 'team'`. */
    membershipRoleChange: 'membership.role_change',
    /** A workspace owner saved who is told about handoffs and hot leads (U3). `detail` holds the two counts, never a user id. */
    notifyRoutingWrite: 'notify.routing_write',
    /** A person linked their own Telegram chat to the platform's bot (U3). `detail` holds the user id, never the chat id. */
    notifyTelegramLink: 'notify.telegram_link',
    /** A person unlinked their Telegram chat (U3). `detail` holds the user id, never the chat id. */
    notifyTelegramUnlink: 'notify.telegram_unlink',
    /** A document was added to the knowledge base (file or pasted text). `detail` holds the document id, its kind and size, never the title, the file name or any text. */
    kbDocumentUpload: 'kb.document_upload',
    /** A knowledge base document was made public or staff-only. `detail` holds the document id and the new visibility. */
    kbVisibilityChange: 'kb.visibility_change',
    /** The owner confirmed a document's personal data or cleared its flagged passages. `detail` holds the document id and counts, never a value. */
    kbReview: 'kb.review',
    /** A knowledge base document was deleted (its passages at once, its file within 24 hours). `detail` holds the document id and the passage count. */
    kbDocumentDeleted: 'kb.document_deleted',
    /** A signed link to a document's original file was made (it works 5 minutes). `detail` holds the document id. */
    kbFileLink: 'kb.file_link',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

const KNOWN_ACTIONS: ReadonlySet<string> = new Set(Object.values(AUDIT_ACTIONS));

export function isAuditAction(value: unknown): value is AuditAction {
    return typeof value === 'string' && KNOWN_ACTIONS.has(value);
}

/**
 * Keys whose values must never reach the ledger, matched case-insensitively on the key name.
 *
 * Deliberately the same pattern as `REDACT_KEY` in src/utils/log.ts. `detail` is JSONB and is
 * read back by an admin endpoint, so a token that landed here would be both persisted and
 * served — strictly worse than one in a log line.
 */
const REDACT_KEY = /(token|secret|password|passwd|api[-_]?key|authorization|signature|cookie)/i;
const REDACTED = '[redacted]';

/**
 * Strip anything secret-shaped out of a detail object.
 *
 * Shallow on purpose: audit details are flat by convention, and a recursive walk would invite
 * callers to pass whole request bodies — which is exactly how a token ends up in here.
 * Exported so the redaction rule itself is testable.
 *
 * The pattern cannot tell a fact about a secret from the secret itself: `token_status:
 * "invalid"` and `token: "EAAG..."` both match, and it blanks both. That is the safe
 * direction to be wrong in, so the pattern stays broad and the callers adapt — the convention
 * is to name a non-secret fact without the trigger word:
 *
 *     token_status  ->  result_status
 *     token_type    ->  credential_type
 *     (a token was written)  ->  credential_replaced: true
 *
 * This is not cosmetic. A `tenant.token_recheck` row whose only interesting fields were
 * `[redacted]` recorded that somebody pressed the button and nothing about what came back,
 * which is the half an operator actually needs.
 */
export function redactDetail(
    detail: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
    if (!detail) return null;

    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(detail)) {
        if (value === undefined) continue;
        out[key] = REDACT_KEY.test(key) ? REDACTED : value;
    }
    return out;
}

/** Just enough of `pg`'s surface to accept either the pool or a client inside a transaction. */
export interface AuditExecutor {
    query(sql: string, params?: unknown[]): Promise<{ rows: Array<{ id: string }> }>;
}

export interface AuditResult {
    /** False when the row could not be written — the action still happened. */
    written: boolean;
    id: string | null;
}

/**
 * Record one action. Never throws.
 *
 * `exec` takes a `PoolClient` when the action is itself transactional — erasure writes its
 * audit row inside the same transaction as the deletes, so there is no window in which rows
 * are gone and nothing says who removed them.
 */
export async function writeAudit(
    actor: AuditActor,
    entry: AuditEntry,
    exec: AuditExecutor | PoolClient = pool as unknown as AuditExecutor
): Promise<AuditResult> {
    try {
        const result = await exec.query(
            `INSERT INTO audit_log (actor_user_id, actor_email, action, target_type, target_id, detail)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)
             RETURNING id`,
            [
                actor.userId,
                actor.email,
                entry.action,
                entry.targetType ?? null,
                entry.targetId ?? null,
                JSON.stringify(redactDetail(entry.detail) ?? {}),
            ]
        );

        // Mirrors the action name into the log stream as well, so an alert can fire on a
        // privileged action without polling the table.
        log('info', 'audit.recorded', {
            audit_action: entry.action,
            target_type: entry.targetType ?? null,
            target_id: entry.targetId ?? null,
            actor_user_id: actor.userId,
        });

        return { written: true, id: result.rows[0]?.id ?? null };
    } catch (err) {
        // Never rethrow. The caller has already performed the action; failing here would
        // report a completed change as an error and invite the operator to repeat it.
        log('error', 'audit.write_failed', { audit_action: entry.action, ...describeError(err) });
        return { written: false, id: null };
    }
}

/** Newest first, bounded. */
export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;

/** Clamp a caller-supplied limit. See `clampLimit` for why "absent" is decided first. */
export function clampAuditLimit(raw: unknown): number {
    return clampLimit(raw, AUDIT_DEFAULT_LIMIT, AUDIT_MAX_LIMIT);
}

export interface AuditRow {
    id: string;
    actor_user_id: string | null;
    actor_email: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    detail: Record<string, unknown> | null;
    created_at: Date;
}

/** Postgres `undefined_table` — migration v15 has not been applied. */
export const PG_UNDEFINED_TABLE = '42P01';

export interface AuditListing {
    entries: AuditRow[];
    /**
     * True when the `audit_log` table does not exist. The dashboard needs to distinguish
     * "nothing has happened yet" from "the ledger is not there", because the second is a
     * deploy step and the first is not — and an empty array says the same thing for both.
     */
    migrationPending: boolean;
}

export async function listAudit(limit: number, action: string | null): Promise<AuditListing> {
    try {
        const entries = await queryRows<AuditRow>(
            `SELECT id, actor_user_id, actor_email, action, target_type, target_id, detail, created_at
               FROM audit_log
              WHERE ($2::text IS NULL OR action = $2)
              ORDER BY created_at DESC, id DESC
              LIMIT $1`,
            [limit, action]
        );
        return { entries, migrationPending: false };
    } catch (err: any) {
        if (err?.code === PG_UNDEFINED_TABLE) {
            return { entries: [], migrationPending: true };
        }
        throw err;
    }
}
