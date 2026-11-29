/**
 * Row shapes for the tables this application reads.
 *
 * Why this file exists: `pool.query()` resolves to `QueryResult<any>`, so `result.rows[0].foo`
 * typechecks for every `foo` that has ever been imagined. `strict` and
 * `noUncheckedIndexedAccess` are both on in tsconfig.json, and they buy almost nothing on the
 * paths that matter, because every one of those paths starts at a `pool.query` or at a webhook
 * body typed `any`. That is the mechanism by which a file full of unchecked Meta JSON compiles
 * without a single complaint — and why `interactions.platform` could be written by the
 * application for months while existing in no migration.
 *
 * These types are hand-maintained against `schema.sql` and `src/config/migration_v*.sql`.
 * That is a real cost and worth naming: nothing enforces that they still match the database.
 * They are still worth having, because the failure mode they prevent — a renamed or misspelled
 * column read as `undefined` and silently written into a Meta API call — is the one this
 * codebase has actually suffered. A generated schema (pg-to-ts, kysely-codegen) would close
 * the gap properly and is recommended in ARCHITECTURE.md; it needs a live connection at build
 * time, which this project does not have in CI today.
 *
 * Convention: columns are optional here **only** when the column is genuinely nullable in the
 * database. Selecting a subset of columns is expressed at the call site with `Pick<>`, so the
 * type says which columns the query actually asked for.
 */
import type { RenderLogo } from '../services/brand/resolve.js';
import type { ClipDirection, ClipEdit } from '../services/monteur/editor.js';
import type { Carousel, ExampleCarousel } from '../services/studio/carouselTypes.js';
import type { DraftFinding } from '../services/explainers/spec.js';
import type { Perception } from '../services/perception/types.js';
import type {
    ExplainerConfig, ExplainerLanguage, ExplainerLengthTier, ExplainerSoundMode, ExplainerWriter, InfographicConfig, InfographicSocial, InfographicTheme,
    MonteurConfig, MonteurStyle,
} from '../services/studio/settingsTypes.js';

export type { ClipDirection, ClipEdit } from '../services/monteur/editor.js';

export type { MonteurConfig, MonteurPlatform } from '../services/studio/settingsTypes.js';

export type {
    ExplainerCharacter, ExplainerConfig, ExplainerLanguage, ExplainerLengthTier, ExplainerSoundMode, ExplainerTrack, ExplainerWriter,
} from '../services/studio/settingsTypes.js';

/** Postgres `TIMESTAMP WITH TIME ZONE` arrives as a Date through `pg`'s default parser. */
export type Timestamptz = Date;

// ─── creators ───────────────────────────────────────────────────────────────────────────

export interface CreatorRow {
    id: string;
    /** Null since v34, with `page_access_token`: no Meta connection. */
    instagram_page_id: string | null;
    facebook_page_id: string | null;
    /**
     * Stored `enc:v1:...` — always read through `src/services/tenant.ts`, never raw. Null since v34: a tenant created by
     * name has no Meta connection yet, and every reader treats null as "not connected" (skipped), never as an error.
     * The database forbids page ids without one (`creators_meta_ids_need_token`).
     */
    page_access_token: string | null;
    is_active: boolean;
    name: string | null;
    meta_user_id: string | null;
    token_status: string | null;
    token_last_checked_at: Timestamptz | null;
    token_error: string | null;
    webhook_verify_token: string | null;
    /** v34: the handle and site the operator typed when creating the tenant by name; the draft's inputs. */
    instagram_username: string | null;
    website_url: string | null;
    /** v35: the Facebook Page's name when it was connected by Login. NULL for a connection made by pasting a token. */
    meta_page_name: string | null;
    /** v35: when Login made the connection (the wizard's comment test counts events after it). */
    meta_connected_at: Timestamptz | null;
    /** v35: when the Page was subscribed to the webhook and the subscription read back. NULL: not subscribed, or not confirmed. */
    meta_webhook_subscribed_at: Timestamptz | null;
    created_at: Timestamptz;
}

// ─── campaigns ──────────────────────────────────────────────────────────────────────────

/** How `trigger_keyword` is tested against a comment. See src/utils/arabic.ts. */
export type KeywordMatchMode = 'substring' | 'word';

export interface CampaignRow {
    id: string;
    creator_id: string | null;
    /** Null means the campaign applies to every post. */
    post_id: string | null;
    /** A comma-separated list, matched after Arabic normalisation per `match_mode`. */
    trigger_keyword: string;
    dm_template: string;
    public_reply_template: string | null;
    /**
     * v14. NOT NULL DEFAULT 'substring' in the database, so it is never absent on a row —
     * but a query that does not select it still yields `undefined`, which is why every
     * consumer goes through `normalizeMatchMode`.
     */
    match_mode: KeywordMatchMode;
    is_active: boolean;
    /**
     * v45. When the owner archived the campaign, or NULL. An archived campaign never matches a comment and is listed under the Archived
     * filter. Separate from `is_active` (paused): pausing is the reversible everyday switch, archiving is "put it away".
     */
    archived_at: Timestamptz | null;
    created_at: Timestamptz;
}

// ─── interactions ───────────────────────────────────────────────────────────────────────

export type InteractionStatus = 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';

export interface InteractionRow {
    id: string;
    campaign_id: string | null;
    /** Backfilled by v12; written directly by the webhook since the tenancy pass. */
    creator_id: string | null;
    /** UNIQUE — this is the comment pipeline's idempotency claim. */
    comment_id: string;
    sender_username: string;
    post_id: string;
    status: InteractionStatus | string;
    error_log: string | null;
    platform: string | null;
    /**
     * v41. The platform-scoped id (IGSID / PSID) the private reply went to, from Meta's response: what a later DM carries as `sender.id`.
     * NULL for a row written before v41, for one whose reply never went out, and for one that landed on a retry.
     */
    recipient_id: string | null;
    timestamp: Timestamptz;
}

// ─── conversations & messages ───────────────────────────────────────────────────────────

export interface ConversationRow {
    id: string;
    creator_id: string;
    /**
     * The contact's platform-scoped id: an IGSID on Instagram, a PSID on Facebook and, from v50, the BSUID on a WhatsApp thread (the column keeps
     * its name). A BSUID cannot collide with a numeric IGSID or PSID, so `unique_creator_user` (creator_id, instagram_user_id) stays valid.
     */
    instagram_user_id: string;
    status: string | null;
    is_bot_active: boolean;
    /** When the automated-service disclosure was last sent on this thread. */
    ai_disclosed_at: Timestamptz | null;
    last_message_at: Timestamptz | null;
    created_at: Timestamptz;
    /**
     * v26. Which network the thread is on, from the webhook's `object` (or, for a job queued
     * before v26, the page id the event was addressed to). NULL for a thread no DM has reached
     * since v26 and the migration could not attribute exactly.
     */
    platform: ConversationPlatform | null;
    /** v39. The sales flow's stage (`Stage` in dmSales/types.ts): decided by the code. 'new' until a sales turn has run. */
    stage: string;
    /** v39. What the person's last message was (`Intent`), or null before a sales turn. */
    last_intent: string | null;
    /** v39. The offer in play: an id from the creator's profile. */
    offer_id: string | null;
    /** v39. The offers whose link this conversation has been sent. */
    offers_linked: string[];
    last_link_at: Timestamptz | null;
    /** v39. Qualifying questions asked so far; the flow allows two. */
    qualifier_turns: number;
    /** v39. Insults so far: one calm line, then the bot pauses. */
    abuse_strikes: number;
    /** v39. When the person last wrote. */
    last_inbound_at: Timestamptz | null;
    handoff_at: Timestamptz | null;
    handoff_reason: string | null;
    /** v39. When they asked to be left alone. Nothing is sent after it. */
    opted_out_at: Timestamptz | null;
    followups_sent: number;
    source_campaign_id: string | null;
    /** v42. The A/B wording arm (A, B or C) the sales turn assigned: once, for good. NULL: never assigned. */
    sales_variant: string | null;
    /**
     * v45. When the owner pressed "Mark handled", or NULL. A handled thread is left out of To do and the attention counts until a new
     * inbound message is stored, which clears it. NOT `MessageRow.handled_at` (v14): that marks a pipeline outcome on one inbound message.
     */
    handled_at: Timestamptz | null;
    /**
     * v50. WhatsApp: the contact's phone number in E.164 digits when Meta sends `wa_id`, else NULL. Never required: the BSUID in `instagram_user_id`
     * identifies the thread. Absent on a row read before v50 is applied, which is why this and the next four fields are optional: nothing may
     * depend on the column being there.
     */
    wa_phone?: string | null;
    /** v50. WhatsApp: `contacts[].profile.username` when present. The contact's profile NAME is the existing `profile_name` (v40). */
    wa_username?: string | null;
    /** v50. WhatsApp: the parent BSUID, when enabled. */
    wa_parent_user_id?: string | null;
    /** v50. How the thread began, set on the first inbound only. See `ConversationEntrySource`. NULL until one is set. */
    entry_source?: ConversationEntrySource | null;
    /** v50. WhatsApp: the end of the click-to-WhatsApp free-entry window, or NULL. With `last_inbound_at` it decides whether a free-form reply may go out. */
    free_window_expires_at?: Timestamptz | null;
    /** v54. Later Meta ad referrals on a conversation whose `entry_source` is already set, newest first, at most 10 (`src/services/ads/attribution.ts`). */
    ad_touches?: AdTouch[];
    /** v54. Why the bot cannot answer this conversation at all, or NULL. See `ConversationNoReplyReason`. */
    no_reply_reason?: ConversationNoReplyReason | null;
}

/** v54. `conversations.no_reply_reason`: Meta Business AI holds the thread (send error 100/2534037), so the bot's sends are refused until the owner takes it back. */
export type ConversationNoReplyReason = 'business_ai_owns_thread';

/** v54. One later ad referral, in `conversations.ad_touches`. */
export interface AdTouch {
    ad_id: string | null;
    ref: string | null;
    platform: 'instagram' | 'messenger';
    at: string;
}

/**
 * v54. What Meta's click-to-message referral carries about the ad (`referral.ads_context_data`), as Meta sent it: the ad's title and its media links.
 * Stored on the conversation (privacy.html says so); never shown to the model unless `ads.bot_context` is on.
 */
export interface AdsContextData {
    ad_title?: string;
    photo_url?: string;
    video_url?: string;
    post_id?: string;
}

/**
 * v50. What `conversations.entry_source` holds: how a thread began. `ref` is the short code a link or QR carried (and `label` the owner's name for
 * that link, copied when the thread began: a link renamed or deleted later does not rewrite how an old thread began), `ad_id`, `ctwa_clid` and
 * `headline` come from a click-to-WhatsApp referral, and `at` is when the first inbound arrived (ISO 8601). A QR code and a short link are both `link`.
 * v54: `ctm` is a click-to-message ad on Instagram Direct or Messenger (`ad_id`, our own `ref` when the app made the ad, `platform`, `ads_context_data`).
 */
export interface ConversationEntrySource {
    kind: 'link' | 'qr' | 'ctwa' | 'ctm' | 'ig_bridge' | 'ice_breaker' | 'organic';
    ref?: string;
    label?: string;
    ad_id?: string;
    ctwa_clid?: string;
    headline?: string;
    /** v54, `ctm` only: which network's click-to-message ad (Instagram Direct or Messenger). */
    platform?: 'instagram' | 'messenger';
    /** v54, `ctm` only: the ad's title and media links Meta sent with the referral. */
    ads_context_data?: AdsContextData;
    at: string;
}

/** v26. `conversations.platform`. `whatsapp` since v50. */
export type ConversationPlatform = 'instagram' | 'facebook' | 'whatsapp';

export type MessageDirection = 'inbound' | 'outbound';

/**
 * v26. `messages.sender`: who wrote the row. `automation` is reserved for campaign DMs and their
 * public fallbacks, which are not stored in `messages` today. NULL = written before v26.
 */
export type MessageSender = 'customer' | 'ai' | 'operator' | 'automation';

export interface MessageRow {
    id: string;
    conversation_id: string;
    creator_id: string | null;
    direction: MessageDirection;
    message_type: string | null;
    text: string;
    payload: string | null;
    /**
     * The entire Meta event, kept forever with no retention policy until
     * `pruneRawPayloads` was added. Both a storage cost and a standing privacy exposure —
     * it holds message bodies and Meta user ids for people who never interacted again.
     */
    raw_payload: unknown | null;
    /** UNIQUE where not null — the DM pipeline's *dedupe* claim, not its progress marker. */
    meta_message_id: string | null;
    /**
     * v14. When the pipeline reached a terminal outcome for this inbound message: a reply
     * sent, the bot paused, the agent switched off, or a failure that retrying cannot fix.
     * NULL on an inbound row means the work is unfinished and a retry may pick it up.
     * Always NULL on outbound rows — they are the record of a reply, not a thing to answer.
     */
    handled_at: Timestamptz | null;
    /** v14. Visibility timeout for the re-entrant inbound claim. */
    reply_claimed_at: Timestamptz | null;
    /** v14. How many times the pipeline has claimed this inbound message. */
    reply_attempts: number;
    /** v26. Who wrote it; NULL on rows written before v26 that the migration could not attribute. */
    sender: MessageSender | null;
    /** v39. On a sales-turn reply: { intent, stage, next_action, offer_id, handoff_reason, engine, latency_ms, guard }. NULL on every other row. */
    ai_meta: Record<string, unknown> | null;
    /**
     * v50. Outbound WhatsApp only: the latest status Meta reported. NULL on every other row. Absent on a row read before v50 is applied, which is
     * why this and the seven fields below are optional: nothing may depend on the column being there.
     */
    delivery_status?: MessageDeliveryStatus | null;
    /** v50. With `delivery_status = 'failed'`: Meta's error code (131047, 131026, ...). */
    delivery_error_code?: number | null;
    /** v50. With `delivery_status = 'failed'`: Meta's title or details. */
    delivery_error?: string | null;
    /** v50. From the status webhook's `pricing.category`: `service`, `utility`, `marketing`, `authentication`, ... */
    pricing_category?: string | null;
    /** v50. From the status webhook's `pricing.type`: `free_customer_service`, `free_entry_point`, `regular`, ... */
    pricing_type?: string | null;
    /** v50. From the status webhook's `pricing.billable`. */
    billable?: boolean | null;
    /**
     * v50. Inbound WhatsApp only: why the agent did not answer (`agent_off`, `not_test_sender`, `handed_off`, `window_closed`, `opted_out`,
     * `billable_blocked`, `provider_unavailable`, `unsupported_type`, `failure`). Free text in the database, so the vocabulary can grow without a migration.
     */
    no_reply_reason?: string | null;
    /** v50. The inbound media saved to our store. PRIVATE: never served by the public upload route. SET NULL when the upload is deleted. */
    media_upload_id?: string | null;
    /**
     * v60. Inbound with no words only: what Meta Muse understood from the media (a description or a transcript, never the media), written once. NULL means
     * perception never ran for the row, which is every row until a tenant switches it on. Absent on a row read before v60 is applied, so nothing may depend on it.
     */
    perception?: Perception | null;
    created_at: Timestamptz;
}

/** v50. `messages.delivery_status`. A `read` may arrive without a `delivered`; the code keeps the column monotonic. */
export type MessageDeliveryStatus = 'sent' | 'delivered' | 'read' | 'played' | 'failed';

/** v50. `contact_consents.category`. */
export type ContactConsentCategory = 'service' | 'updates' | 'marketing';
/** v50. `contact_consents.action`. */
export type ContactConsentAction = 'granted' | 'withdrawn';
/** v50. `contact_consents.source`: where the grant or withdrawal came from. */
export type ContactConsentSource = 'agent_offer' | 'stop_phrase' | 'user_preferences' | 'owner' | 'in_app_signup';

/**
 * v50. A `contact_consents` row: one grant or withdrawal of consent, append-only. A contact's current state is the newest row per
 * (`creator_id`, `contact_ref`, `category`). `conversation_id` is SET NULL when the thread is deleted, so the evidence outlives it.
 */
export interface ContactConsentRow {
    id: string;
    creator_id: string;
    conversation_id: string | null;
    /** The channel the consent was given on. The column has no CHECK: the writers use these three. */
    platform: ConversationPlatform;
    /** The platform's id for the person: a BSUID, an IGSID or a PSID. */
    contact_ref: string;
    category: ContactConsentCategory;
    action: ContactConsentAction;
    source: ContactConsentSource;
    /** The exact text the person saw or sent, if any. */
    wording: string | null;
    created_at: Timestamptz;
}

/**
 * v50. A `channel_usage` row: the monthly ledger, one row per bucket (the primary key is every column down to `market`). It feeds the free-replies
 * meter and the cost estimate.
 */
export interface ChannelUsageRow {
    creator_id: string;
    /** `whatsapp`. */
    platform: string;
    /** The `phone_number_id` the usage was counted on. */
    external_account_id: string;
    /** `YYYY-MM`, in the messaging account's timezone. */
    period: string;
    /** Meta's pricing category. */
    category: string;
    /** Meta's pricing type. */
    pricing_type: string;
    /** The recipient's calling-code market: `EG`, `SA` or `other`. */
    market: string;
    /** Delivered (or read) statuses, counted once per `wamid`. */
    delivered: number;
    /** Of those, the ones Meta marked billable. */
    billable: number;
    /** NUMERIC(10,4), so pg returns it as a string. */
    est_cost_usd: string;
}

// ─── scheduled posts ────────────────────────────────────────────────────────────────────

/**
 * `both` means Instagram + Facebook — it predates TikTok and keeps that meaning. A TikTok post
 * is always its own row (`tiktok`), linked to its Meta sibling by `group_id` (v18).
 */
export type SchedulePlatform = 'instagram' | 'facebook' | 'both' | 'tiktok' | 'youtube';

/**
 * `PROCESSING` and `IN_INBOX` arrived with TikTok (v18), whose publish is asynchronous:
 * `PROCESSING` — uploaded, TikTok still ingesting; `IN_INBOX` — delivered to the creator's
 * TikTok inbox, where they finish the post. There is no CHECK on the column, so these are the
 * vocabulary by convention — every reader that filters on status is listed in
 * migration_v18_tiktok.sql.
 */
export type ScheduleStatus = 'PENDING' | 'PUBLISHING' | 'PROCESSING' | 'IN_INBOX' | 'PUBLISHED' | 'FAILED';

/**
 * `carousel` (v20) is several images in `media_urls`: an Instagram CAROUSEL container, a
 * Facebook multi-photo feed post, or a TikTok photo post. On TikTok, `image` is a single-photo
 * post and `video` the only other type.
 */
export type SchedulePostType = 'image' | 'video' | 'reel' | 'story' | 'feed' | 'carousel';

/** One platform's first comment (v61). `sending` is the call in flight; `posted` carries Meta's comment id; `failed` carries the reason. */
export interface FirstCommentEntry {
    status: 'pending' | 'sending' | 'posted' | 'failed';
    id?: string;
    error?: string;
    at: string;
    /** 0 for the first try, one more for each Retry. Names the job's dedupe key. */
    attempt: number;
}
/**
 * Where each comment stands, per platform. The sources (v61, `first_comment`) keep the plain `instagram` / `facebook` keys; the call to action and the links
 * (v63) use `cta_<platform>` and `links_<platform>`.
 */
export type FirstCommentStatus = {
    instagram?: FirstCommentEntry; facebook?: FirstCommentEntry;
    cta_instagram?: FirstCommentEntry; cta_facebook?: FirstCommentEntry;
    links_instagram?: FirstCommentEntry; links_facebook?: FirstCommentEntry;
};

export interface ScheduledPostRow {
    id: string;
    creator_id: string | null;
    platform: SchedulePlatform | string;
    /**
     * `video`, not `reel`, for anything cross-posted: `publishFacebookPost` has no `reel`
     * branch and falls through to a text-only feed post with the media silently dropped.
     */
    post_type: SchedulePostType | string;
    caption: string | null;
    /** For a carousel, always `media_urls[0]`, so readers that know only this column keep working. */
    media_url: string | null;
    /** v20. A carousel's images in slide order; NULL for every other row. */
    media_urls: string[] | null;
    cover_url: string | null;
    scheduled_time: Timestamptz;
    status: ScheduleStatus | string;
    error_log: string | null;
    published_post_id: string | null;
    attempts: number;
    claimed_at: Timestamptz | null;
    /** v18. Ties the rows one composer submission created (e.g. a `both` row and its `tiktok` sibling). */
    group_id: string | null;
    /** v18. TikTok's `publish_id`, written the moment the upload is initialised. */
    external_publish_id: string | null;
    /** v18. When the reconcile sweep last asked TikTok about a PROCESSING row. */
    status_checked_at: Timestamptz | null;
    /** v19. TikTok per-post options; NULL means inbox mode. See `TikTokPostOptions`. */
    platform_options: TikTokPostOptions | null;
    /** v22. Instagram reach levers; NULL when none were chosen. See `MetaPostOptions`. */
    meta_options: MetaPostOptions | null;
    /**
     * v45. When the owner archived the post, or NULL. An archived post is excluded from "Needs attention" and the attention summary
     * (`src/services/attention.ts`), and `publishDuePosts` skips it (the reconcile sweeps still run on a row already in flight). Not a delete:
     * the row and its media stay.
     */
    /** v61. The first comment to post under the post once it is live (Instagram, Facebook), at most 2,200 characters; NULL = none. */
    first_comment: string | null;
    /** v61. Where each platform's first comment stands. NULL = nothing was queued. Never changes `status`. See `FirstCommentStatus`. */
    first_comment_status: FirstCommentStatus | null;
    /** v63. This post's own call to action; NULL = the workspace's template. At most 2,200 characters. */
    comment_cta: string | null;
    /** v63. This post's DM keyword (a reel's), for the workspace's call-to-action template that has one. */
    comment_keyword: string | null;
    /** v63. Automatic comments this post turns off: 'cta' and/or 'links'. NULL = none. */
    comment_skip: string[] | null;
    archived_at: Timestamptz | null;
    created_at: Timestamptz;
}

/**
 * The Instagram reach levers a Meta row carries in `meta_options` (v22, GROWTH.md §4). Each is
 * optional, validated by `validateMetaOptions` (src/services/metaOptions.ts), and applied at
 * publish time only where Instagram takes it, so an edit that changes the post type leaves
 * the stored value harmless rather than wrong.
 */
export interface MetaPostOptions {
    /** A single image's alt text, ≤ 1000 characters (Instagram's limit). */
    alt_text?: string;
    /** A carousel's, aligned with `media_urls`; null or absent for a slide with none. */
    alt_texts?: (string | null)[];
    /** Up to 3 Instagram usernames, without the @. Feed image, reel or carousel. */
    collaborators?: string[];
    /** Reels only: shown to non-followers first. */
    trial_reel?: { graduation: TrialReelGraduation };
}

/** `trial_params.graduation_strategy`: graduate by hand in the app, or automatically on performance. */
export type TrialReelGraduation = 'MANUAL' | 'SS_PERFORMANCE';

/**
 * What a TikTok row carries in `platform_options` (v19). Direct Post takes every choice TikTok's
 * editor would otherwise ask for up front, because there is no editor step.
 */
export type TikTokPrivacyLevel = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';
export interface TikTokPostOptions {
    mode: 'direct' | 'inbox';
    privacy_level?: TikTokPrivacyLevel;
    allow_comment?: boolean;
    /** Video only — a TikTok photo post has no duet or stitch, so photo rows never carry these. */
    allow_duet?: boolean;
    allow_stitch?: boolean;
    brand_organic?: boolean;
    brand_content?: boolean;
    /** Video only, like duet and stitch: TikTok's photo post has no AI-generated label to set. */
    is_aigc?: boolean;
    /**
     * Photo posts only (v20), either mode: TikTok's photo title, at most 90 UTF-16 units. Absent
     * means the caption's first line, worked out at publish time so a caption edit carries over.
     */
    title?: string;
    /** Photo posts, direct mode only (v20). Absent means true. */
    auto_add_music?: boolean;
    /** When the creator ticked "I agree to post this" — TikTok requires express consent. */
    consent_at?: string;
}

// ─── platform connections (v18) ─────────────────────────────────────────────────────────

/** `whatsapp` since v50: one row per tenant WhatsApp number, `external_account_id` being the `phone_number_id`. */
export type ConnectionPlatform = 'tiktok' | 'youtube' | 'whatsapp';
export type ConnectionStatus = 'active' | 'invalid' | 'revoked';

export interface PlatformConnectionRow {
    id: string;
    creator_id: string;
    platform: ConnectionPlatform;
    /** TikTok `open_id` — per-app, and what TikTok webhooks identify the account by. YouTube: the channel id. */
    external_account_id: string;
    display_name: string | null;
    avatar_url: string | null;
    scopes: string[];
    /** `enc:v1:...`. Only ever read through src/services/tiktokConnections.ts. */
    access_token: string | null;
    access_expires_at: Timestamptz | null;
    /** `enc:v1:...`. May rotate on every refresh. */
    refresh_token: string | null;
    refresh_expires_at: Timestamptz | null;
    status: ConnectionStatus;
    last_error: string | null;
    last_refreshed_at: Timestamptz | null;
    refresh_claimed_at: Timestamptz | null;
    connected_by_user_id: string | null;
    /**
     * TikTok only, v44: the `user.info.profile` fields read at connect time (`StoredTikTokProfile` in tiktokConnections.ts), or null.
     * Absent on a row read before v44 is applied, which is why it is optional: nothing may depend on the column being there.
     */
    profile?: unknown;
    /**
     * v50. The owner's choices for the connection (JSONB, NOT NULL, default `{}`). WhatsApp: `{ allow_billable, free_tier_alert_at }`. Facts read from the
     * platform live in `profile`, never here. Absent on a row read before v50 is applied, which is why it is optional.
     */
    settings?: Record<string, unknown>;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export interface AppSettingRow {
    key: string;
    /** `enc:v1:...` when `is_secret`. */
    value: string | null;
    is_secret: boolean;
    updated_at: Timestamptz;
    updated_by: string | null;
}

/**
 * The app-wide counterpart of `rate_limit_counters` (v14).
 *
 * Meta's app-level limit is a pool shared by every tenant, so it cannot be counted per
 * creator — and `rate_limit_counters.creator_id` is NOT NULL with a foreign key, so there is
 * no sentinel row to use.
 */
export interface AppRateLimitCounterRow {
    bucket: string;
    window_start: Timestamptz;
    count: number;
}

// ─── media ──────────────────────────────────────────────────────────────────────────────

export interface MediaUploadRow {
    id: string;
    creator_id: string | null;
    filename: string;
    mime_type: string;
    /** BYTEA. NULL once the bytes are in Supabase Storage (migration v23, src/services/storage.ts). */
    data: Buffer | null;
    /** `<creator_id>/<id><ext>` in the Storage bucket `media`, `private/<creator_id>/<id><ext>` in the private bucket `media-private` (v51), or NULL for a legacy BYTEA row. */
    storage_path: string | null;
    /** BIGINT, so pg returns it as a string. */
    size_bytes: string | null;
    /** TRUE for a customer's file (WhatsApp inbound media): never served by the public /api/uploads/:id. Migration v51; absent before it. */
    is_private?: boolean;
    created_at: Timestamptz;
}

/** An object whose row was deleted, waiting to be removed from Storage (migration v23). */
export interface MediaObjectDeletionRow {
    storage_path: string;
    queued_at: Timestamptz;
    attempts: number;
    last_error: string | null;
}

// ─── identity ───────────────────────────────────────────────────────────────────────────

export interface UserRow {
    id: string;
    email: string;
    password_hash: string;
    role: 'platform_admin' | 'user' | string;
    /** Bumping this invalidates every session token the user holds. */
    token_version: number;
    is_active: boolean;
    last_login_at: Timestamptz | null;
    created_at: Timestamptz;
}

export interface MembershipRow {
    user_id: string;
    creator_id: string;
    role: string;
    created_at: Timestamptz;
}

// ─── ai agents ──────────────────────────────────────────────────────────────────────────

export interface AiAgentRow {
    id: string;
    creator_id: string;
    is_active: boolean;
    system_prompt: string;
    knowledge_base: string | null;
    model: string | null;
    temperature: number | null;
    /** v37: what writes the DM reply. `gemini` is the call the bot has always made; `providers` goes through the AI providers layer (purpose `dm`). */
    engine: 'gemini' | 'providers';
    /** v37: when the `providers` engine fails, answer once with Gemini (true) or send nothing (false). */
    gemini_fallback: boolean;
    /** v39: the DM sales turn. `off` is the old path (the default); `test` answers only `sales_test_senders`; `on` answers everyone. */
    sales_mode: 'off' | 'test' | 'on';
    /** v39: with `sales_mode = 'test'`, the sender ids (IGSIDs on Instagram) the sales turn answers. */
    sales_test_senders: string[];
    /**
     * v50: the WhatsApp agent. `off` (the default) stores inbound messages and answers nobody; `test` answers only `whatsapp_test_senders`; `everyone`
     * answers all (the API refuses it until the go-live gate). Absent on a row read before v50 is applied, which is why this and the next field are
     * optional: a missing value means `off`.
     */
    whatsapp_mode?: 'off' | 'test' | 'everyone';
    /** v50: with `whatsapp_mode = 'test'`, the BSUIDs or E.164 digits the agent answers on WhatsApp. */
    whatsapp_test_senders?: string[];
}

// ─── Carousel Studio (v21) ──────────────────────────────────────────────────────────────
//
// The shapes STUDIO.md §3 names. They live here, beside the rows whose JSONB columns hold
// them, the way `TikTokPostOptions` lives beside `platform_options`. The generator
// (src/services/studio/generate.ts) is written against these too.

export type LessonStatus = 'new' | 'indexing' | 'indexed' | 'failed';

/** What a lesson teaches, as the worker's Gemini pass read it off the video. */
export interface LessonNotes {
    /** 2–4 sentences, Arabic. */
    summary: string;
    /** What it teaches, 3–10. `t` is seconds into the video. */
    points: { title: string; detail: string; t?: number }[];
    /** Prompts shown on screen, verbatim. */
    prompts: { text: string; t?: number }[];
    /** Products used, e.g. "NotebookLM". */
    tools: string[];
    demos: { title: string; result: string; t?: number }[];
}

/** A `course_lessons` row. The contract calls it `LessonRow`, so it is named that here too. */
export interface LessonRow {
    id: string;
    creator_id: string;
    /** "1.2", "8.3"; "I.1" for intro videos, "G.1" for the Gemini apps. */
    lesson_no: string;
    section_no: number | null;
    section_title: string | null;
    title: string;
    /** Absolute, on the Mac. Only the worker can open it. */
    video_path: string;
    /** NUMERIC: select it as `duration_s::float8` or `pg` hands back a string. */
    duration_s: number | null;
    status: LessonStatus;
    notes: LessonNotes | null;
    indexed_at: Timestamptz | null;
    error: string | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export type MomentKind = 'slide' | 'ui' | 'result' | 'code' | 'prompt' | 'other';

/** A `lesson_moments` row as the API and the generator see it (STUDIO.md §3 `Moment`). */
export interface Moment {
    id: string;
    lesson_id: string;
    /** Seconds into the video. NUMERIC: select it as `t::float8`. */
    t: number;
    description: string;
    kind: MomentKind;
    /** No annotation arrows or scribbles, nothing loading or blank. */
    clean: boolean;
    /** `/api/uploads/<id>`, a 480px JPEG. */
    thumb_url: string | null;
}

/** A still for a slide: which lesson, when, and how to frame it. 1 = the whole frame. */
export interface ShotSpec {
    lessonId: string;
    t: number;
    zoom: number;
    /** The point of the frame to centre on, 0..1. */
    focusX: number;
    focusY: number;
    desc?: string;
}

export type DraftAngle = 'auto' | 'tips' | 'steps' | 'mistakes' | 'compare' | 'prompt' | 'overview';

/** What the operator asked for. Stored as given, after validation, in `carousel_drafts.input`. */
export interface DraftInput {
    /** 0–3 lessons to ground the post in. */
    lessonIds: string[];
    /** Free-text topic; required when `lessonIds` is empty. */
    idea?: string;
    angle?: DraftAngle;
    /** 6–10, default 8. */
    slides?: number;
    /** Else suggested. */
    keyword?: string;
    /** `#RRGGBB`, else picked from the palette. */
    accent?: string;
}

/** The keyword → DM campaign a draft proposes. `create: false` reuses an active one. */
export interface DraftCampaign {
    keyword: string;
    variants: string[];
    dm: string;
    create: boolean;
}

/** Upload URLs in slide order: `ig` 1080×1350, `tt` 1080×1920. `job_id` is the render that made them. */
export interface DraftRender {
    ig: string[];
    tt: string[];
    rendered_at: string;
    job_id: string;
}

export type DraftTikTokIntent = 'none' | 'queue' | 'scheduled';

export interface DraftSchedule {
    scheduled_time: string;
    meta_row_id: string;
    tiktok: DraftTikTokIntent;
    tiktok_row_id: string | null;
    /** The operator's "made public on TikTok" tick — unaudited direct posts go out private. */
    tiktok_public_done: boolean;
}

export type DraftStatus = 'generating' | 'rendering' | 'ready' | 'scheduled' | 'failed';

export interface CarouselDraftRow {
    id: string;
    creator_id: string;
    status: DraftStatus;
    input: DraftInput;
    carousel: Carousel | null;
    /** Keyed by `ShotRef.name`; generated drafts name theirs `m-<momentId>`. */
    shots: Record<string, ShotSpec> | null;
    campaign: DraftCampaign | null;
    render: DraftRender | null;
    schedule: DraftSchedule | null;
    error: string | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export type StudioJobKind =
    | 'scan_library' | 'index_lesson' | 'render_carousel'
    /** The Monteur (v24, MONTEUR.md §3). */
    | 'pick_folder' | 'monteur_scan' | 'monteur_transcribe' | 'monteur_render'
    /** Claude on the Mac (v28, MONTEUR.md §6.3). */
    | 'monteur_think'
    /** v31: an infographic, written by Claude when the payload asks, then rendered. */
    | 'render_infographic'
    /** v55: an ad proposal drafted by Claude on the owner's Mac (Ads A7, src/services/ads/proposals/service.ts). */
    | 'ads_think'
    /**
     * v59, illustrated explainers (src/services/explainers/): the script written by Claude on the Mac (`explainer_write`, the only one that is
     * Claude's work), the narration voiced and timed (`explainer_voice`), the scenes drawn by looping on the server (`explainer_draw`), and the
     * two videos and the cover rendered (`explainer_render`). Payloads and results: contracts/worker-jobs.md.
     */
    | 'explainer_write' | 'explainer_voice' | 'explainer_draw' | 'explainer_render';
export type StudioJobStatus = 'pending' | 'claimed' | 'done' | 'failed';

export interface ScanLibraryPayload { root: string }
export interface IndexLessonPayload { lessonId: string; video_path: string; lesson_no: string; title: string }
/**
 * Each shot carries its lesson's `video_path`, so the worker needs no second lookup. `brand`,
 * `cta` and `facts` are the tenant's settings at the moment the render was queued (v1.1): the
 * templates read every colour, font and CTA word from them, never from constants.
 */
export interface RenderCarouselPayload {
    draftId: string;
    carousel: Carousel;
    shots: Record<string, ShotSpec & { video_path: string }>;
    brand: BrandKit & { logo?: RenderLogo };
    cta: CtaSlideWords;
    facts: string[];
}

export interface StudioJobRow {
    id: string;
    creator_id: string;
    kind: StudioJobKind;
    payload:
        | ScanLibraryPayload | IndexLessonPayload | RenderCarouselPayload
        | PickFolderPayload | MonteurScanPayload | MonteurTranscribePayload | MonteurRenderPayload | MonteurThinkPayload | AdsThinkPayload
        | RenderInfographicPayload
        | ExplainerWritePayload | ExplainerVoicePayload | ExplainerDrawPayload | ExplainerRenderPayload;
    status: StudioJobStatus;
    progress: string | null;
    /**
     * v59. A pending job is claimable only once this has passed (default: the moment it was queued, so every other kind is unaffected). A
     * paused drawing queues its next `explainer_draw` for the hour the provider's allowance resets.
     */
    not_before: Timestamptz;
    claimed_at: Timestamptz | null;
    /** Moved by every progress call. A claim older than 15 minutes by this is claimable again. */
    heartbeat_at: Timestamptz | null;
    attempts: number;
    result: unknown;
    error: string | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

// ── Per-tenant Studio settings (STUDIO.md §10) ──
// Nothing about one creator is in code. `defaultStudioSettings()` (src/services/studio/settings.ts)
// is the neutral fallback; each tenant's row is merged over it section by section.

export type StudioDisplayFont = 'Cairo' | 'Tajawal' | 'IBM Plex Sans Arabic' | 'Inter';

export interface BrandKit {
    /** Shown in the UI. */
    name: string;
    /** The slide sign-off: the brand in Latin letters and in the tenant's own script, e.g. "MY BRAND" · "علامتي". */
    signature: { latin: string; local: string };
    /** Accents to rotate through, `#RRGGBB`. */
    palette: string[];
    colors: { ink: string; paper: string; muted: string };
    fonts: { display: StudioDisplayFont; mono: 'JetBrains Mono' };
    direction: 'rtl' | 'ltr';
    /** One theme in v1; the field exists so more can be added. */
    theme: 'dark-grid';
}

export interface VoiceProfile {
    language: 'ar' | 'en';
    /** Free-text voice guide the writer follows. */
    guide: string;
    digits: 'arabic-indic' | 'latin';
    /** Words and topics the writer must never use, e.g. an unpublished section. */
    avoid?: string[];
}

export interface ProductInfo {
    name: string;
    /** With any referral code. */
    url: string;
    /** Short facts usable on slides, e.g. "٣٤ درس". */
    facts: string[];
    /** The ✅ lines in the DM. */
    dmBullets: string[];
}

/** The last slide's words, per platform. */
export interface CtaSlideWords {
    igAsk: string;
    igSub: string;
    save: string;
    ttHeadline: string;
    ttPill: string;
    ttSub: string;
    follow: string;
    swipe: string;
}

export interface CtaConfig {
    /** The Instagram caption's ask, with `{keyword}`. */
    instagramAsk: string;
    /** The TikTok caption's line, e.g. link in bio. */
    tiktokLine: string;
    /** With `{username}` `{question}` `{pitch}` `{url}` `{bullets}`. */
    dmTemplate: string;
    slide: CtaSlideWords;
}

/** Local posting times (`HH:MM`) in an IANA timezone. */
export interface ScheduleConfig { timezone: string; slots: string[]; tiktok_default: boolean }

/** The folder the worker scans. Null until the tenant sets it. */
export interface LibraryConfig { root: string | null }

export interface StudioSettings {
    brand: BrandKit;
    voice: VoiceProfile;
    product: ProductInfo;
    cta: CtaConfig;
    schedule: ScheduleConfig;
    library: LibraryConfig;
    /** Carousels the tenant approved, as few-shot examples (a `reference` one is another creator's); null = none of its own. */
    examples: ExampleCarousel[] | null;
    /** v24. The Monteur's folder, daily run and output (MONTEUR.md §1). */
    monteur: MonteurConfig;
    /** v31. The brand an infographic is drawn in, and where Schedule posts it. */
    infographic: InfographicConfig;
    /** v59. The look and sound of illustrated explainers: style, characters, voices, writer, music library (src/services/explainers/). */
    explainer: ExplainerConfig;
}

export interface StudioSettingsRow extends StudioSettings {
    creator_id: string;
    updated_at: Timestamptz;
}

export interface StudioWorkerRow {
    id: string;
    creator_id: string;
    name: string;
    /** SHA-256 hex of the token. The token itself is shown once and never stored. */
    token_hash: string;
    last_seen_at: Timestamptz | null;
    created_at: Timestamptz;
    revoked_at: Timestamptz | null;
}

// ─── The Monteur (v24, MONTEUR.md) ──────────────────────────────────────────────────────
//
// A folder on the creator's machine, the videos found in it, the reels cut from them, and the
// lessons learnt from past reels. The worker does the file work as Studio jobs; the app picks,
// writes and schedules.

/** One spoken word: seconds from the start of the source (2 decimals), and its text. */
export type TranscriptWord = [t0: number, t1: number, text: string];

export type MonteurSourceStatus = 'transcribing' | 'transcribed' | 'picking' | 'rendering' | 'done' | 'no_clips' | 'failed';

/** What a pick cost and saw, kept on the source for the record. */
export interface SourcePick {
    model: string | null;
    tokens_in: number;
    tokens_out: number;
    /** How many clips the Monteur proposed, before code dropped any. */
    considered: number;
    /** The Marketer's call, when there was one. */
    copy?: { model: string | null; tokens_in: number; tokens_out: number };
    /** The Editor's call (MONTEUR.md §6.2), when there was one; `error` when it failed and the reels went without edits. */
    edit?: { model: string | null; tokens_in: number; tokens_out: number; error?: string };
    /**
     * The clips the Monteur chose, saved before the Marketer's call: a failed copy is retried
     * without sending the whole transcript to the pick again. Cleared by a manual retry.
     */
    saved?: { topic: string | null; clips: unknown[] };
    /** Why the proposed clips were not kept, when none was (the source is `no_clips`). */
    problems?: string[];
}

export interface MonteurSourceRow {
    id: string;
    creator_id: string;
    /** The worker's sha1 of the size, the first MiB and the last MiB. UNIQUE per tenant. */
    content_key: string;
    /** Absolute, on the worker's machine. */
    path: string;
    name: string;
    /** BIGINT, so pg returns it as a string. */
    size_bytes: string | null;
    /** NUMERIC: select it as `duration::float8`. */
    duration: number | null;
    status: MonteurSourceStatus;
    /** The whole transcript. Never selected by a list, never sent to the dashboard. */
    words: TranscriptWord[] | null;
    pick: SourcePick | null;
    /** Pick attempts; the third failure fails the source. */
    attempts: number;
    /** The pick sweep's claim. One older than 10 minutes is claimable again. */
    claimed_at: Timestamptz | null;
    error: string | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export type ClipStatus = 'rendering' | 'review' | 'scheduled' | 'rejected' | 'failed';

/** The words that go out with a reel (MONTEUR.md §5 `ClipCopy`). */
export interface ClipCopy {
    /** Instagram + Facebook, ready to post: hook line, body, the keyword ask, hashtags. */
    caption: string;
    /** Ready to post: hook line, body, the tenant's TikTok line, hashtags. */
    tiktok_caption: string;
    /** 3–5, without '#', already inside both captions. */
    hashtags: string[];
    /** The comment keyword on the CTA card. */
    keyword: string;
    /** Other spellings that trigger the same DM. */
    variants: string[];
    /** True = create the keyword campaign on approve (an active one that answers it is reused). */
    keyword_create: boolean;
    /** The full DM, from the tenant's template. `{username}` is filled at send time. */
    dm: string;
    alt_text: string;
}

/**
 * The worker's render. `job_id` is the render that made it: only the clip's latest may land. The
 * URLs are rebuilt from their upload ids on `app.public_base_url`, never the worker's strings.
 */
export interface ClipRender {
    video_url: string;
    /** The same cut with TikTok's CTA ("link in bio"); null when TikTok and YouTube were off. Their siblings fall back to `video_url`. */
    tiktok_video_url: string | null;
    cover_url: string;
    duration: number;
    job_id: string;
    rendered_at: string;
}

export interface ClipSchedule {
    scheduled_time: string;
    meta_row_id: string | null;
    tiktok_row_id: string | null;
    /** The YouTube Short's row, when YouTube is one of the Monteur's platforms. Absent before v30. */
    youtube_row_id?: string | null;
    campaign_id: string | null;
    /** What the TikTok sibling went out as: SELF_ONLY until TikTok audits the app. */
    tiktok_privacy?: TikTokPrivacyLevel | null;
}

/** The Monteur's sub-scores, each 0–3 (MONTEUR.md §6.1). `rank = 3·hook + alone + payoff + send`. */
export interface ClipScores { hook: number; alone: number; payoff: number; send: number }

export type HookType = 'promise' | 'problem' | 'intent' | 'question';

export interface ClipDraftRow {
    id: string;
    creator_id: string;
    source_id: string;
    /** 1 = the Monteur's best. */
    rank: number;
    status: ClipStatus;
    /** NUMERIC: select as `start_s::float8`. Seconds into the source. */
    start_s: number;
    end_s: number;
    /** The on-screen hook, at most 60 characters. */
    title: string;
    /** The spoken opening line, from the transcript. */
    hook: string;
    why: string | null;
    /** NUMERIC, 0–10: round(rank / 1.8). */
    score: number | null;
    /** The video's main idea, as the Monteur put it. */
    topic: string | null;
    hook_type: HookType | null;
    scores: ClipScores | null;
    /** The clip's own words, for the 90-day dedupe. */
    text: string | null;
    copy: ClipCopy;
    /**
     * v27. The Editor's pro edits (MONTEUR.md §6.2), `t` on the clip's clock; `[]` for none — a
     * failed Editor call, or a clip cut before v27. Sent with every render of the clip.
     */
    edits: ClipEdit[];
    /**
     * v29. The Editor's human touches (MONTEUR.md §6.2), all on the clip's clock; null for none — the
     * setting off, a failed Editor call, or a clip cut before v29. Sent with every render of the clip
     * while `monteur.human` is on.
     */
    direction: ClipDirection | null;
    render: ClipRender | null;
    schedule: ClipSchedule | null;
    /**
     * Why the render failed (a `failed` clip), or — on a clip in `review` — why the last automatic
     * approve (`monteur.mode = 'auto'`) was refused.
     */
    error: string | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export interface StudioLesson { rule: string; evidence: string }

/** What the Analyst's lessons were learnt from. */
export interface LessonBasis {
    posts: number;
    from: string | null;
    to: string | null;
    /** `post_insights.id`s. */
    post_ids: string[];
}

export interface StudioLessonRow {
    id: string;
    creator_id: string;
    status: 'running' | 'done' | 'failed';
    lessons: StudioLesson[] | null;
    summary: string | null;
    basis: LessonBasis | null;
    model: string | null;
    error: string | null;
    created_at: Timestamptz;
    /** Selected by the lessons view only: the run's call is a `monteur_think` job (MONTEUR.md §6.3). */
    thinking?: boolean;
}

/** `pick_folder`: the worker shows the native folder dialog with this title. */
export interface PickFolderPayload { prompt: string }

/**
 * `monteur_scan`: the new videos among the top level of `folder` (`monteur.source = 'folder'`), or
 * among `files` (`'course'`: the course library's next lessons, in lesson order, with `folder`
 * null). Either way at most `limit` are taken.
 */
export interface MonteurScanPayload {
    folder: string | null;
    /** Course mode only: absolute paths, in the order to take them. The first `limit` new ones are taken. */
    files?: string[];
    limit: number;
    /** Every content key the tenant already has: those files are skipped. */
    known: string[];
    extensions: string[];
    /** A file younger than this may still be copying. */
    min_age_s: number;
}

export interface MonteurTranscribePayload { sourceId: string; path: string; language: 'ar' | 'en' }

/** `monteur_render`: one reel. `words` are relative to the clip (0 = `start`). */
export interface MonteurRenderPayload {
    clipId: string;
    sourceId: string;
    path: string;
    start: number;
    end: number;
    title: string;
    words: TranscriptWord[];
    /** Instagram and Facebook: `slide.igAsk` + «keyword», then `slide.igSub`. */
    cta: { line1: string; line2: string };
    /** A second MP4 with TikTok's CTA (`slide.ttPill`, `slide.ttSub`), or null when TikTok is off. */
    cta_tiktok: { line1: string; line2: string } | null;
    /** `style` is the tenant's `monteur.style`; a worker that doesn't know it renders 'classic'. */
    brand: { accent: string; font: StudioDisplayFont; direction: 'rtl' | 'ltr'; style: MonteurStyle; logo?: RenderLogo };
    /** Seconds into the clip. */
    cover_at: number;
    /** The Editor's pro edits, `t` in seconds on the clip's clock; `[]` renders the reel without any. */
    edits: ClipEdit[];
    /**
     * The Editor's human touches (MONTEUR.md §6.2), `t` on the clip's clock. All three are absent
     * when the clip has no plan or `monteur.human` is off, and the worker renders as before.
     * `cuts`, `freezes` and `behind` are for a talking head: the worker drops them for landscape.
     */
    direction?: Pick<ClipDirection, 'cuts' | 'doodles' | 'freezes' | 'transitions'>;
    /** The caption words the highlighter swipes: each word's start. */
    emphasis?: number[];
    /** Big words set behind the speaker. */
    behind?: ClipDirection['behind'];
}

/**
 * `monteur_think` (v28, MONTEUR.md §6.3): one of the Monteur's model calls, answered on the Mac by
 * the claude CLI on the owner's plan. `request` is the call's stable id and `try` its attempt;
 * `retired` is set when a Retry starts the source over.
 */
export interface MonteurThinkPayload {
    request: string;
    try: number;
    step: 'pick' | 'copy' | 'edit' | 'analyst' | 'probe';
    purpose: string;
    model: string;
    system: string;
    user: string;
    /** JSON Schema, converted from the Gemini `responseSchema` (think.ts `toJsonSchema`). */
    schema: Record<string, unknown>;
    retired?: true;
}

/**
 * An `ads_think` (v55, Ads A7): Claude on the owner's Mac drafts an ad proposal. The worker (aicourse-captions
 * scripts/studio/adsThinkJob.mjs) answers it exactly as it answers a `monteur_think`, with a `MonteurThinkResult`.
 * Aggregates only: `user` is the proposal input (src/services/ads/proposals/input.ts), never customer data.
 */
export interface AdsThinkPayload {
    proposalId: string;
    /** 1, or 2 after the one regeneration the checks allow. */
    attempt: number;
    task: 'draft_campaign' | 'review';
    purpose: 'ads_draft' | 'ads_review';
    model: string;
    system: string;
    user: string;
    /** JSON Schema (contracts/ai-proposal.schema.md). */
    schema: Record<string, unknown>;
}

/** What the worker sends back for a `monteur_think`, as `completeJob` stores it. */
export interface MonteurThinkResult {
    /** Claude's `structured_output`, or its `result` text when there was none. */
    output: unknown;
    model: string;
    usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number };
}

// ─── Growth & SEO hub (v22, GROWTH.md) ──────────────────────────────────────────────────

export type InsightPlatform = 'instagram' | 'facebook' | 'tiktok';

/**
 * One post's numbers. Every key is optional because a metric the platform did not return is
 * ABSENT, never 0: the API reports it as null, and "unknown" never reads as "nobody saw it".
 */
export interface PostMetrics {
    views?: number;
    reach?: number | null;
    likes?: number;
    comments?: number;
    saved?: number;
    shares?: number;
    total_interactions?: number;
    follows?: number;
    profile_visits?: number;
    /** Instagram `ig_reels_avg_watch_time`; Facebook `post_video_avg_time_watched`. Milliseconds. */
    avg_watch_time_ms?: number | null;
    /** Instagram `ig_reels_video_view_total_time`, milliseconds. */
    video_view_total_time_ms?: number;
    /** Instagram `reels_skip_rate`: the share of a reel's views that left within 3 seconds, 0–100. */
    skip_rate?: number;
    /** Facebook `post_video_views` (3-second plays). */
    video_views?: number | null;
    reposts?: number;
    /** Facebook: `post_clicks`. */
    clicks?: number;
}

export interface PostInsightRow {
    id: string;
    creator_id: string;
    platform: InsightPlatform;
    /** The platform's id, so posts published outside the app count too. */
    media_id: string;
    /** The app's own row, when the app published it. */
    scheduled_post_id: string | null;
    /** REELS, CAROUSEL_ALBUM, IMAGE, VIDEO, TEXT. */
    media_type: string | null;
    permalink: string | null;
    caption: string | null;
    thumbnail_url: string | null;
    published_at: Timestamptz | null;
    metrics: PostMetrics;
    fetched_at: Timestamptz;
}

/**
 * One account-day. `followers` is the follower total: Instagram's `followers_count` on the day a
 * sync ran, Facebook's `page_follows` (a running total, never summed).
 */
export interface AccountDayMetrics {
    followers?: number;
    reach?: number;
    views?: number;
    accounts_engaged?: number;
    /** Instagram `profile_views` (total_value); Facebook `page_views_total`. */
    profile_views?: number;
    follows?: number;
    unfollows?: number;
    website_clicks?: number;
    total_interactions?: number;
    likes?: number;
    comments?: number;
    saves?: number;
    shares?: number;
    profile_links_taps?: number;
    /** Instagram `reach` / `views` with `breakdown=follow_type`: who the content reached. */
    reach_followers?: number;
    reach_non_followers?: number;
    views_followers?: number;
    views_non_followers?: number;
    /** Instagram `reach` with `breakdown=media_product_type`: REEL, POST, CAROUSEL_CONTAINER, STORY. */
    reach_by_surface?: Record<string, number>;
    /** Instagram `follower_count` (100+ followers only): new followers that day. */
    new_followers?: number;
    /** Facebook `page_post_engagements`. */
    post_engagements?: number;
}

/**
 * `day` is selected as `to_char(day, 'YYYY-MM-DD')` everywhere: pg's default parser turns a
 * DATE into a Date at LOCAL midnight, which shifts a day on any server not running in UTC.
 */
export interface AccountInsightsDailyRow {
    creator_id: string;
    platform: InsightPlatform | string;
    day: string;
    metrics: AccountDayMetrics;
}

export interface HashtagSet {
    name: string;
    /** Each with its leading #. */
    tags: string[];
}

export interface GrowthAudience {
    /** ISO 3166-1 alpha-2, upper case, e.g. 'SA'. */
    countries?: string[];
    /** ISO 639-1, lower case, e.g. 'ar'. */
    languages?: string[];
    /** IANA, e.g. 'Europe/London'. The best-times heatmap is drawn in it. */
    timezone?: string;
}

export interface GrowthSettings {
    keywords: string[];
    hashtag_sets: HashtagSet[];
    /** Instagram usernames, lower case, without the @. */
    competitors: string[];
    audience: GrowthAudience;
    /** The follower count the tenant is aiming at (v24). A whole number above zero. */
    goal_followers: number;
    /** The view count the tenant is aiming at (v24). A whole number above zero. */
    goal_views: number;
}

/** A platform's state, as `/api/growth/status` reports it. */
export type GrowthPlatformStatus = 'ok' | 'missing_permission' | 'not_connected';

/** What one sync of one platform did. */
export interface GrowthPlatformSync {
    status: GrowthPlatformStatus | 'error';
    /** post_insights rows written. */
    posts: number;
    /** Of those, rows whose insights edge answered. */
    with_insights: number;
    /** account_insights_daily rows written. */
    days: number;
    /** A usage header passed 80%, or Meta throttled: the optional calls stopped early. */
    throttled: boolean;
    error: string | null;
}

/** `growth_settings.last_sync`: the last run, so the status endpoint can report it without Meta. */
export interface GrowthSyncState {
    finished_at: string;
    instagram: GrowthPlatformSync;
    facebook: GrowthPlatformSync;
    /** From `debug_token`, or null when it could not be asked. */
    scopes: string[] | null;
    missing: string[];
    /**
     * Metric names Meta refused (#100) under this API version, by request kind (`ig_feed`,
     * `fb_post`, …), so later runs don't ask again. Cleared when `API_VERSION` changes.
     */
    unsupported?: { version: string; metrics: Record<string, string[]> };
    /** Followers when the sync ran, per platform, for the "100+ followers" notes. */
    followers?: { instagram: number | null; facebook: number | null };
}

export interface GrowthSettingsRow extends GrowthSettings {
    creator_id: string;
    updated_at: Timestamptz | null;
    last_sync_at: Timestamptz | null;
    last_sync: GrowthSyncState | null;
}

// ── Infographics (v31, src/services/studio/infographics.ts) ──

export type InfographicStatus = 'writing' | 'rendering' | 'ready' | 'failed' | 'scheduled';

export interface InfographicRender {
    job_id: string;
    mp4_url: string;
    gif_url: string;
    cover_url: string;
    gif_width: number | null;
    gif_fps: number | null;
    /** The model that wrote the spec, when this render's job wrote it. */
    model: string | null;
}

export interface InfographicSchedule {
    scheduled_time: string;
    group_id: string;
    row_ids: string[];
}

export interface InfographicRow {
    id: string;
    creator_id: string;
    topic: string;
    notes: string | null;
    language: 'ar' | 'en';
    theme: InfographicTheme;
    /** "Both themes" was asked: once this one is written, a copy in this theme is rendered (jobs.ts). */
    pair_theme: InfographicTheme | null;
    status: InfographicStatus;
    /** What the template draws (InfographicSpec in infographics.ts). Null until Claude has written it. */
    spec: unknown;
    caption: string | null;
    /** v32: the comments experts are likely to post, each with a reply (InfographicReview). */
    review: { objections: { comment: string; reply: string }[] } | null;
    render: InfographicRender | null;
    schedule: InfographicSchedule | null;
    job_id: string | null;
    error: string | null;
    /** v33: the Creator Profile version the words were written under (profile/stamp.ts). Null: none stored then, or before v33. Never in the view. */
    profile_version: number | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

/**
 * `write` is there when Claude must write the spec first (a new infographic, or Rewrite): the
 * worker answers it as a `monteur_think`, then renders the answer. Without it, `spec` is rendered.
 */
export interface RenderInfographicPayload {
    infographicId: string;
    theme: InfographicTheme;
    /** Sets the page's direction: Arabic is right to left. */
    language: 'ar' | 'en';
    brand: {
        name: { ar: string; en: string }; site: string; handle: string; socials: InfographicSocial[];
        primary: string; accent: string; photo: string | null;
        /** Brand Kit: appended last, and only when the tenant has a logo. */
        logo?: RenderLogo;
    };
    spec?: unknown;
    write?: { model: string; purpose: string; system: string; user: string; schema: Record<string, unknown> };
}

// ── Illustrated explainers (v59, src/services/explainers/) ──

export type ExplainerStatus = 'writing' | 'draft' | 'voicing' | 'drawing' | 'review' | 'rendering' | 'ready' | 'scheduled' | 'failed';
/** What `failed_step` records: the step that failed, and so the state a retry goes back to (state.ts `RETRY_STATUS`). */
export type ExplainerStep = 'write' | 'voice' | 'draw' | 'render' | 'schedule';
export type ExplainerDrawStatus = 'pending' | 'drawing' | 'done' | 'failed' | 'skipped';

export interface ExplainerSource { title: string; by: string; year: string; url: string }
export interface ExplainerReply { q: string; a: string }

/** What the draft is made of besides its scenes (which are rows of their own). */
export interface ExplainerDraft {
    /** Who wrote it: Claude on the Mac, or Gemini on the server. Absent on a draft that predates the setting. */
    writer?: ExplainerWriter;
    captions: { meta: string; youtube: { title: string; description: string }; tiktok: string };
    /** Lists the sources. */
    first_comment: string;
    /** Likely objections, each with an answer. */
    replies: ExplainerReply[];
    sources: ExplainerSource[];
    /** The spoken words ÷ the narrator's pace (spec.ts `estimateSeconds`). */
    est_seconds: number;
    /** What the checks found that the owner may still approve over: scene count, length, sources (spec.ts `checkDraft`). */
    warnings: DraftFinding[];
}

/** One picture of a scene: `url` is `/api/uploads/<media_id>` on our own address. */
export interface ExplainerPicture {
    media_id: string;
    url: string;
    seed: number;
    provider: string;
    model: string;
    prompt_hash: string;
    at: string;
}

/** `version` is the `draft_version` the narration had when it was voiced: another number means the audio is out of date. */
export interface ExplainerAudio {
    url: string;
    media_id: string;
    duration: number;
    voice: string;
    version: number;
    words_version: number;
    /** Some scene could not be aligned to the audio: its times were spread by word count, and the owner is asked to check them. */
    fallback: boolean;
}

/** The words of each scene with their times, for subtitles: `{ "<position>": [[start, end, "word"], …] }`. */
export type ExplainerWords = Record<string, [number, number, string][]>;

export interface ExplainerRender {
    vertical_url: string;
    horizontal_url: string;
    cover_url: string;
    duration: number;
    sound_mode: ExplainerSoundMode;
    version: number;
    job_id: string;
}

export interface ExplainerSchedule {
    scheduled_time: string;
    group_id: string;
    row_ids: string[];
}

export interface ExplainerRow {
    id: string;
    creator_id: string;
    status: ExplainerStatus;
    /** The step that failed, while `status` is `failed`: what Retry runs again. */
    failed_step: ExplainerStep | null;
    /** The reason of the last failure or pause, in words the owner reads. */
    error: string | null;
    topic: string;
    language: ExplainerLanguage;
    length_tier: ExplainerLengthTier;
    sound_mode: ExplainerSoundMode;
    /** A track's key in `studio_settings.explainer.music`. Needed before a render when `sound_mode` is `music`. */
    music_track_id: string | null;
    subtitles: boolean;
    notes: string | null;
    source_links: { url: string }[];
    title: string | null;
    draft: ExplainerDraft | null;
    /** +1 on every writer result and every save of narration: audio made at an older number is out of date (`audio.version`). */
    draft_version: number;
    rewrite_note: string | null;
    audio: ExplainerAudio | null;
    words: ExplainerWords | null;
    render: ExplainerRender | null;
    schedule: ExplainerSchedule | null;
    /** The studio job working on it now: the result of any other job is dropped, as an infographic's is. */
    job_id: string | null;
    /** Set while drawing waits for the image provider's allowance to reset. */
    draw_paused_until: Timestamptz | null;
    created_at: Timestamptz;
    updated_at: Timestamptz;
}

export interface ExplainerSceneRow {
    id: string;
    explainer_id: string;
    /** The explainer's tenant: every query names it. */
    creator_id: string;
    /** 0-based; renumbered when the owner saves the list. */
    position: number;
    /** The sentence as shown on screen. */
    narration: string;
    /** What the narrator says: English terms spelled the way an Arabic voice says them. */
    spoken: string;
    /** At most 4 words or a number; empty for none. Drawn by the renderer, never by the image model. */
    label: string;
    /** English, for the image model. */
    brief: string;
    /** Keys of `studio_settings.explainer.characters`. */
    characters: string[];
    /** Keeps the previous scene's picture. */
    continues: boolean;
    /** NUMERIC: select it as `start_s::float8` or `pg` hands back a string. Null until the narration is voiced. */
    start_s: number | null;
    /** NUMERIC: select it as `end_s::float8`. */
    end_s: number | null;
    picture: ExplainerPicture | null;
    /** The last three pictures, newest first: what a redraw can go back to. */
    pictures: ExplainerPicture[];
    draw_status: ExplainerDrawStatus;
    draw_error: string | null;
    draw_note: string | null;
    draw_attempts: number;
    updated_at: Timestamptz;
}

/** What the image provider's free allowance has been used for, per provider and UTC day. Platform-wide: the provider account is the owner's. */
export interface ImageAllowanceRow {
    provider: string;
    /** A DATE: select it as `day::text`, or `pg` turns it into a Date at local midnight. */
    day: string;
    /** NUMERIC: select it as `units::float8`. Estimated, not billed. */
    units: number;
    pictures: number;
    /** When the provider said the free allocation was used up. */
    exhausted_at: Timestamptz | null;
}

/**
 * `explainer_write`: Claude on the owner's Mac researches (web search and fetch only) and writes the script. The app builds `write`
 * (prompts and schema); the worker answers with `ExplainerWriteResult`.
 */
export interface ExplainerWritePayload {
    explainer_id: string;
    language: ExplainerLanguage;
    length_tier: ExplainerLengthTier;
    topic: string;
    notes: string | null;
    source_links: string[];
    rewrite_note?: string;
    previous_draft?: unknown;
    characters: { key: string; name: string; description: string }[];
    style: string;
    bounds: { scenes_min: number; scenes_max: number; seconds_min: number; seconds_max: number; pace: number };
    write: { model: string; system: string; user: string; schema: Record<string, unknown> };
}

/** What the writer answers (contracts/writer-output.schema.json): the draft before it is split into rows. */
export interface ExplainerWriterOutput {
    title: string;
    scenes: { narration: string; spoken: string; label: string; brief: string; characters: string[]; continues: boolean; source_ids: number[] }[];
    captions: { meta: string; youtube: { title: string; description: string }; tiktok: string };
    first_comment: string;
    replies: ExplainerReply[];
    sources: ExplainerSource[];
}

export interface ExplainerWriteResult {
    written: ExplainerWriterOutput;
    model: string;
    usage?: unknown;
    /**
     * How many rounds of web reading the Mac's writer did: 0 means it wrote from memory, with no page read. Absent means unknown, which is NOT 0
     * (an older worker does not send it, and the server's Gemini writer has grounding instead). The app flags a 0 as `research_limited`.
     */
    research_rounds?: number;
}

/** `explainer_voice`: the narration voiced and timed. `version` is the `draft_version` it was asked for: a result for another is stale. */
export interface ExplainerVoicePayload {
    explainer_id: string;
    version: number;
    language: ExplainerLanguage;
    voice: string;
    style: string;
    scenes: { position: number; spoken: string }[];
    chunk_seconds_max: number;
}

export interface ExplainerVoiceResult {
    audio: { url: string; duration: number; voice: string; fallback: boolean };
    version: number;
    scenes: { position: number; start: number; end: number }[];
    words: ExplainerWords;
}

/** `explainer_draw`: the worker loops on the server's `draw-next` route until nothing is pending, the allowance is spent, or scenes keep failing. */
export interface ExplainerDrawPayload {
    explainer_id: string;
}

export type ExplainerDrawResult = { state: 'done' } | { state: 'paused'; until: string } | { state: 'failed' };

/** `explainer_render`: the two videos and the cover, from the pictures, the audio and the chosen sound. */
export interface ExplainerRenderPayload {
    explainer_id: string;
    version: number;
    title: string;
    language: ExplainerLanguage;
    subtitles: boolean;
    sound_mode: ExplainerSoundMode;
    music?: { url: string; credit_required: boolean };
    sfx: boolean;
    audio: { url: string; duration: number };
    scenes: { position: number; start: number; end: number; label: string; picture_url: string }[];
    words: ExplainerWords;
    brand: { name: string; handle: string; site: string; photo_url?: string; logo?: RenderLogo };
    title_color: string;
    motion: 'layers' | 'still';
    formats: ('vertical' | 'horizontal')[];
}

export interface ExplainerRenderResult {
    vertical_url: string;
    horizontal_url: string;
    cover_url: string;
    duration: number;
    version: number;
    sound_mode: ExplainerSoundMode;
}

// ── Creator Profile (v33, src/services/profile/) ──

// The profile's own types live next to the code that validates and views them; they are re-exported here
// so a row type and the shape of its `profile` column are imported from one place.
export type {
    Address, ArabicRegister, AudienceLevel, ContentRulePreset, CreatorKind, CreatorProfile, Digits, Domain, EmojiLevel, FaqItem, Lang, MatchMode, Offer,
    OfferCampaign, OfferKind, OnCamera, OrderVia, Presenter, ProfileTheme, Pronouns, Surface,
} from '../services/profile/types.js';

/** Who wrote a profile version (the CHECK on `creator_profile_versions.source`). */
export type ProfileSource = 'backfill' | 'wizard' | 'user' | 'admin';

export interface CreatorProfileRow {
    creator_id: string;
    /**
     * Whatever the JSONB holds, so `unknown`: read through `upgradeProfile`, which merges it over the
     * defaults, and never trusted as a `CreatorProfile`.
     */
    profile: unknown;
    /** The optimistic lock: a write names the version it read and loses when another got there first. */
    version: number;
    /** Set when the profile first held everything activation needs; null until then. */
    activated_at: Timestamptz | null;
    updated_by: string | null;
    updated_at: Timestamptz | null;
}

/** One row per version ever stored: version 1 is the backfill (or the first save), every save adds one. */
export interface CreatorProfileVersionRow {
    creator_id: string;
    version: number;
    profile: unknown;
    source: ProfileSource;
    updated_by: string | null;
    created_at: Timestamptz | null;
}

// ── Onboarding (v34) ──

/** Where a tenant is in the wizard. A tenant with no `onboarding` row reads as `completed` (D14). */
export type OnboardingStatus = 'invited' | 'in_progress' | 'completed';

/** One row per tenant; every tenant that existed when v34 was applied was inserted `completed`. */
export interface OnboardingRow {
    creator_id: string;
    status: OnboardingStatus;
    current_step: string | null;
    steps: Record<string, unknown>;
    filled_by: 'tenant' | 'admin' | null;
    started_at: Timestamptz | null;
    completed_at: Timestamptz | null;
}

/** A single-use link: only the sha256 of its 32-byte token is stored. */
export interface InviteRow {
    id: string;
    token_hash: string;
    creator_id: string;
    email: string | null;
    membership_role: 'owner' | 'operator' | 'viewer';
    purpose: 'join' | 'reset';
    user_id: string | null;
    created_by: string | null;
    created_at: Timestamptz;
    expires_at: Timestamptz;
    first_opened_at: Timestamptz | null;
    open_count: number;
    used_at: Timestamptz | null;
    used_by: string | null;
    revoked_at: Timestamptz | null;
}

export type ProfileDraftStatus = 'queued' | 'fetching' | 'drafting' | 'ready' | 'failed' | 'superseded';

/** What the AI read about a tenant, awaiting their confirmation. No agent reads this: agents read `creator_profiles`. */
export interface ProfileDraftRow {
    id: string;
    creator_id: string;
    origin: 'admin_create' | 'wizard' | 'redraft' | null;
    requested_by: string | null;
    inputs: unknown;
    inputs_hash: string;
    prompt_version: string;
    status: ProfileDraftStatus;
    attempts: number;
    next_attempt_at: Timestamptz | null;
    lease_until: Timestamptz | null;
    lease_owner: string | null;
    sources: unknown;
    sources_status: unknown;
    draft: unknown;
    partial: boolean | null;
    usage: unknown;
    error: string | null;
    error_kind: string | null;
    created_at: Timestamptz | null;
    updated_at: Timestamptz | null;
    finished_at: Timestamptz | null;
}

export type VoiceExampleKind = 'dm_reply' | 'caption' | 'comment_dm' | 'comment_public';

/** A proof sample: shown (verdict null), then approved, edited or rejected. A rejected one is never used in a prompt. */
export interface VoiceExampleRow {
    id: string;
    creator_id: string;
    profile_version: number | null;
    kind: VoiceExampleKind;
    input: unknown;
    model_output: string;
    final_text: string | null;
    verdict: 'approved' | 'edited' | 'rejected' | null;
    verdict_by: 'tenant' | 'admin' | null;
    tenant_confirmed_at: Timestamptz | null;
    model: string | null;
    created_at: Timestamptz;
}

/** The funnel: names, steps and enum props only, never a field's value. */
export interface OnboardingEventRow {
    id: string;
    creator_id: string;
    user_id: string | null;
    actor: 'tenant' | 'admin';
    event: string;
    step: string | null;
    props: Record<string, unknown>;
    at: Timestamptz;
}

/** One AI provider call. `creator_id` is null for spend that belongs to no tenant (an operator's key test). */
export interface AiUsageRow {
    id: string;
    creator_id: string | null;
    purpose: string;
    provider: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    /** NUMERIC: `pg` hands it back as a string. */
    usd: string;
    priced: boolean;
    outcome: string;
    elapsed_ms: number | null;
    at: Timestamptz;
}
