/**
 * The automatic comments under a published post: up to THREE, in this order, each its own Meta comment (v61 first comment, v63 three comments).
 *
 *   1. the call to action, 2. the owner's links, 3. the sources.
 *
 * Where each text comes from is `postComments.ts`. A Meta row (`instagram`, `facebook`, `both`) is worked on once it has REALLY gone live (`attemptPublish`'s
 * PUBLISHED write, never while Instagram is still processing a reel and the row is held): `queueFirstComments` decides which of the three have something to
 * say, writes each one `pending` per platform that has an id, and queues the FIRST of them; `runFirstCommentJob` posts one comment with the Page token the
 * publisher used and, when it has finished (for any outcome), queues the next `pending` one. That chain is what puts them under the post in order, and a
 * comment that failed does not stop the next.
 *
 * Rules that make it safe, kept by every one of the three:
 *   - It NEVER touches `scheduled_posts.status`. The post is already public; a comment that fails is a note on the card (`first_comment_status`) with its own Retry.
 *   - It never posts twice. The dedupe key is post + platform + kind (+ the retry number); the call goes through `withRetry({ creates: true })`, so a timeout
 *     that may have landed is not repeated; the job marks itself `sending` BEFORE the call, so a run that died after the call and is re-run by the queue's
 *     reaper does not post again: it finds `sending`, and says so on the card instead.
 *   - It never throws for what Meta answered. A failed comment is written as `failed` and the job ends; only a database error throws (and is retried: the
 *     claim is a state change, so the retry finds `sending` and fails closed, as above).
 *   - The text is read again when the job runs (a comment the owner cleared, or switched off for the workspace, after the post went out is dropped quietly).
 *   - A row that carries only `first_comment` (v61: a scheduled explainer's sources) posts it as the sources comment, under its old `instagram` /
 *     `facebook` state keys and its old dedupe key.
 *   - TikTok and YouTube rows carry none (the routes refuse it).
 *   - The app's own comments never fire a keyword reply: see `isOwnAutoComment` and the guard in `webhook/comments.ts`.
 */
import { decryptSecret } from '../config/crypto.js';
import { queryOne, queryRows } from '../db/query.js';
import type { FirstCommentEntry, FirstCommentStatus } from '../db/rows.js';
import { getJobQueue } from '../jobs/queue.js';
import type { FirstCommentPayload } from '../jobs/types.js';
import { log } from '../utils/log.js';
import { publishFirstComment } from './instagram.js';
import { publishedPlatforms } from './publishedIds.js';
import {
    commentKindsFor, COMMENT_KINDS, getPostCommentsForPublish, resolveCommentText, type CommentKind, type CommentSource,
} from './postComments.js';

/** Instagram's limit for a comment; Facebook's is far higher. */
export const FIRST_COMMENT_MAX = 2200;

export type CommentPlatform = 'instagram' | 'facebook';
export const COMMENT_PLATFORMS: readonly CommentPlatform[] = ['instagram', 'facebook'];

export { COMMENT_KINDS, type CommentKind };

/** The sources keep the v61 key, so a job queued before v63 still has the key it was queued with. */
export function firstCommentDedupeKey(postId: string, platform: CommentPlatform, attempt: number, kind: CommentKind = 'sources'): string {
    const base = kind === 'sources' ? `fc:${postId}:${platform}` : `fc:${postId}:${platform}:${kind}`;
    return attempt > 0 ? `${base}:${attempt}` : base;
}

type StateKey = keyof FirstCommentStatus;

/** Where one comment's state lives in `first_comment_status`: the sources keep the plain platform key (v61), the others are `<kind>_<platform>`. */
export function stateKeyOf(kind: CommentKind, platform: CommentPlatform): StateKey {
    return (kind === 'sources' ? platform : `${kind}_${platform}`) as StateKey;
}

export type FirstCommentCheck = { ok: true; provided: boolean; value: string | null } | { ok: false; error: string };

/**
 * A request's `first_comment`: absent means "not sent" (`provided: false`), null or blank means clear it, a string is trimmed and held to 2,200 characters.
 * Refused for a row that is not Instagram or Facebook (`platform` is the EFFECTIVE platform).
 */
export function validateFirstComment(raw: unknown, platform: unknown, field: 'first_comment' | 'comment_cta' = 'first_comment'): FirstCommentCheck {
    if (raw === undefined) return { ok: true, provided: false, value: null };
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: `${field} must be text.` };
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) return { ok: true, provided: true, value: null };
    if (platform !== 'instagram' && platform !== 'facebook' && platform !== 'both') {
        return { ok: false, error: field === 'first_comment' ? 'A first comment can only go under an Instagram or Facebook post.' : 'A comment can only go under an Instagram or Facebook post.' };
    }
    if (value.length > FIRST_COMMENT_MAX) {
        return { ok: false, error: `${field} is ${value.length} characters; the limit is ${FIRST_COMMENT_MAX}.` };
    }
    return { ok: true, provided: true, value };
}

/** Which platforms a row of this platform comments on, given the ids it published. */
export function commentTargets(platform: unknown, ids: { fb: string | null; ig: string | null }): CommentPlatform[] {
    const out: CommentPlatform[] = [];
    if ((platform === 'instagram' || platform === 'both') && ids.ig) out.push('instagram');
    if ((platform === 'facebook' || platform === 'both') && ids.fb) out.push('facebook');
    return out;
}

function entry(status: FirstCommentEntry['status'], attempt: number, extra: { id?: string; error?: string } = {}): FirstCommentEntry {
    return { status, at: new Date().toISOString(), attempt, ...extra };
}

/** Write one platform's entry. With `onlyFrom`, only when the entry is in that state now (an atomic compare-and-set); returns whether it wrote. */
async function writeEntry(
    postId: string, platform: StateKey, next: FirstCommentEntry, onlyFrom?: FirstCommentEntry['status'] | 'absent',
): Promise<boolean> {
    const guard = onlyFrom === undefined ? ''
        : onlyFrom === 'absent' ? ' AND (first_comment_status IS NULL OR first_comment_status -> $2::text IS NULL)'
            : ` AND first_comment_status -> $2::text ->> 'status' = '${onlyFrom}'`;
    const rows = await queryRows<{ id: string }>(
        `UPDATE scheduled_posts
            SET first_comment_status = jsonb_set(COALESCE(first_comment_status, '{}'::jsonb), ARRAY[$2::text], $3::jsonb)
          WHERE id = $1${guard}
      RETURNING id`,
        [postId, platform, JSON.stringify(next)]
    );
    return rows.length > 0;
}

/** The post fields the comments are made from, as the publisher has them. */
export type QueuePost = { id: string; creator_id: string | null; platform: unknown } & CommentSource;

/**
 * After `attemptPublish` wrote PUBLISHED: for each platform that is live, mark every comment that has something to say `pending` and queue the FIRST of them;
 * each job queues the next when it ends (see `runFirstCommentJob`). Never throws: the post is public and must stay PUBLISHED whatever happens here. A comment
 * that already has an entry (an earlier attempt, a republish) is left alone: Retry is the way to run it again.
 */
export async function queueFirstComments(post: QueuePost, ids: { fbId: string | null; igId: string | null }): Promise<void> {
    try {
        if (!post.creator_id) return;
        const targets = commentTargets(post.platform, { fb: ids.fbId, ig: ids.igId });
        if (targets.length === 0) return;
        // The workspace's switch and texts are read only for a post that could use them: a post with its own sources and the comments off still posts the sources.
        const setting = await getPostCommentsForPublish(post.creator_id);
        const kinds = commentKindsFor(post, setting);
        if (kinds.length === 0) return;
        for (const platform of targets) {
            let first: CommentKind | null = null;
            for (const kind of kinds) {
                if (await writeEntry(post.id, stateKeyOf(kind, platform), entry('pending', 0), 'absent')) first ??= kind;
            }
            if (!first) continue;
            await enqueueKind({ postId: post.id, creatorId: post.creator_id, platform, kind: first, attempt: 0 }).catch(async (err) => {
                await writeEntry(post.id, stateKeyOf(first!, platform), entry('failed', 0, { error: 'The comment could not be queued. Press Retry.' })).catch(() => undefined);
                throw err;
            });
        }
    } catch (err: any) {
        log('error', 'first_comment.queue_failed', { post_id: post.id, error_message: String(err?.message ?? err).slice(0, 200) });
    }
}

async function enqueueKind(p: { postId: string; creatorId: string; platform: CommentPlatform; kind: CommentKind; attempt: number }): Promise<void> {
    await getJobQueue().enqueue({
        kind: 'post.first_comment',
        payload: { postId: p.postId, creatorId: p.creatorId, platform: p.platform, kind: p.kind, attempt: p.attempt },
        dedupeKey: firstCommentDedupeKey(p.postId, p.platform, p.attempt, p.kind),
        creatorId: p.creatorId,
    });
}

/** What the card shows for a Meta Error: short, without Meta's code boilerplate. */
function reasonOf(err: any): string {
    const message = String(err?.message ?? err ?? 'Unknown error').replace(/\s+/g, ' ').trim();
    return message.slice(0, 300) || 'Unknown error';
}

/**
 * After one comment has ended (posted, failed, dropped), queue the next one of the same platform that is still `pending`, in the order call to action, links,
 * sources. A comment that is not pending (posted, failed, never made) is skipped over: a failed call to action never holds back the links.
 */
async function queueNext(creatorId: string, postId: string, platform: CommentPlatform, after: CommentKind): Promise<void> {
    // A database error here is thrown, on purpose: the job is retried, finds its own entry already ended (see `postOne`) and gets here again. Swallowing it
    // would leave the next comment `pending` for good, with no Retry offered for it.
    const row = await queryOne<{ status: string; first_comment_status: FirstCommentStatus | null }>(
        'SELECT status, first_comment_status FROM scheduled_posts WHERE id = $1 AND creator_id = $2', [postId, creatorId]
    );
    if (!row) return;
    for (const kind of COMMENT_KINDS.slice(COMMENT_KINDS.indexOf(after) + 1)) {
        const waiting = row.first_comment_status?.[stateKeyOf(kind, platform)];
        if (waiting?.status !== 'pending') continue;
        try {
            await enqueueKind({ postId, creatorId, platform, kind, attempt: waiting.attempt });
        } catch (err: any) {
            // The queue itself refused: the comment is marked failed with a way forward (Retry), and the ones after it are not held back by this job.
            await writeEntry(postId, stateKeyOf(kind, platform), entry('failed', waiting.attempt, { error: 'The comment could not be queued. Press Retry.' }), 'pending').catch(() => undefined);
            log('error', 'first_comment.queue_next_failed', { post_id: postId, platform, after, error_message: String(err?.message ?? err).slice(0, 200) });
        }
        return;
    }
}

/**
 * The `post.first_comment` job: ONE of the three comments on ONE platform. See the file's header for what it guarantees. Returns normally for every outcome
 * Meta can cause, and queues the next comment when this one has ended.
 */
export async function runFirstCommentJob(payload: FirstCommentPayload): Promise<void> {
    const kind: CommentKind = payload.kind ?? 'sources';
    const ended = await postOne(payload, kind);
    if (ended) await queueNext(payload.creatorId, payload.postId, payload.platform, kind);
}

/** Returns true when this comment ended in a state the next one may follow (anything but "this job had nothing to do"). */
async function postOne(payload: FirstCommentPayload, kind: CommentKind): Promise<boolean> {
    const { postId, creatorId, platform, attempt } = payload;
    const key = stateKeyOf(kind, platform);
    const logBase = { post_id: postId, platform, kind, attempt };

    // The claim: pending -> sending, only on a row that is really PUBLISHED. Whoever finds anything else must not call Meta.
    const claimed = await queryOne<CommentSource & { published_post_id: string | null }>(
        `UPDATE scheduled_posts
            SET first_comment_status = jsonb_set(first_comment_status, ARRAY[$2::text], $4::jsonb)
          WHERE id = $1 AND creator_id = $3 AND status = 'PUBLISHED'
            AND first_comment_status -> $2::text ->> 'status' = 'pending'
      RETURNING first_comment, comment_cta, comment_keyword, comment_skip, published_post_id`,
        [postId, key, creatorId, JSON.stringify(entry('sending', attempt))]
    );

    if (!claimed) {
        const row = await queryOne<{ status: string; first_comment_status: FirstCommentStatus | null }>(
            'SELECT status, first_comment_status FROM scheduled_posts WHERE id = $1 AND creator_id = $2', [postId, creatorId]
        );
        const current = row?.first_comment_status?.[key];
        if (row && current?.status === 'sending') {
            // An earlier run of this job called Meta (or was about to) and never wrote the result. It may have posted: do not post again.
            await writeEntry(postId, key, entry('failed', attempt, {
                error: 'The earlier attempt did not finish, so the comment may already be under the post. Check the post, then press Retry only if it is missing.',
            }), 'sending');
            log('warn', 'first_comment.interrupted', logBase);
            return true;
        }
        // A re-run (the queue's reaper) of a comment that already ended, on a post that is live: the earlier run may have died after writing its result and
        // before queueing the next comment, which would leave that one `pending` for good. Continuing is safe: `queueNext` only queues a comment that is still
        // `pending`, and the queue drops a job whose dedupe key is already taken.
        if (row?.status === 'PUBLISHED' && (current === undefined || current.status === 'posted' || current.status === 'failed')) {
            log('info', 'first_comment.continued', { ...logBase, entry_status: current?.status ?? null });
            return true;
        }
        log('info', 'first_comment.skipped', { ...logBase, post_status: row?.status ?? null, entry_status: current?.status ?? null });
        return false;
    }

    // The sources are the post's own and need no setting; the other two read the workspace's, as they are NOW.
    const setting = await getPostCommentsForPublish(creatorId);
    const text = resolveCommentText(kind, claimed, setting);
    if (!text) {
        // The owner cleared the text, or switched the comments off, after the post went out: nothing to say.
        await queryRows(`UPDATE scheduled_posts SET first_comment_status = first_comment_status - $2::text WHERE id = $1 RETURNING id`, [postId, key]);
        log('info', 'first_comment.cleared_before_send', logBase);
        return true;
    }

    const ids = publishedPlatforms(claimed.published_post_id ?? null);
    const objectId = platform === 'instagram' ? ids.ig : ids.fb;
    if (!objectId) {
        await writeEntry(postId, key, entry('failed', attempt, { error: `The post has no ${platform === 'instagram' ? 'Instagram' : 'Facebook'} id to comment under.` }));
        log('warn', 'first_comment.no_target', logBase);
        return true;
    }

    const creator = await queryOne<{ page_access_token: string | null }>('SELECT page_access_token FROM creators WHERE id = $1', [creatorId]);
    if (!creator?.page_access_token) {
        await writeEntry(postId, key, entry('failed', attempt, { error: 'Meta is not connected for this account.' }));
        log('warn', 'first_comment.not_connected', logBase);
        return true;
    }

    let result: { id: string | null };
    try {
        result = await publishFirstComment(platform, objectId, text, decryptSecret(creator.page_access_token));
    } catch (err: any) {
        await writeEntry(postId, key, entry('failed', attempt, { error: reasonOf(err) }));
        log('warn', 'first_comment.failed', { ...logBase, meta_code: err?.metaCode ?? null, error_message: reasonOf(err) });
        return true;
    }
    await writeEntry(postId, key, entry('posted', attempt, result.id ? { id: result.id } : {}));
    log('info', 'first_comment.posted', { ...logBase, comment_id: result.id });
    return true;
}

export type RetryOutcome =
    | { ok: true; queued: CommentPlatform[]; kinds: CommentKind[] }
    | { ok: false; code: 'NOT_FOUND' | 'NOT_PUBLISHED' | 'NOT_FAILED'; message: string };

/**
 * Retry failed comments: only an entry whose status is `failed` (with `only`, just that platform; with `kind`, just that comment). Each moves back to pending
 * with the next attempt number, which makes a new dedupe key; per platform the FIRST of them is queued, and it queues the rest in order. A comment that is
 * posted, waiting or in flight is never queued again.
 */
export async function retryFirstComment(creatorId: string, postId: string, only?: CommentPlatform, kind?: CommentKind): Promise<RetryOutcome> {
    const row = await queryOne<{ status: string; first_comment_status: FirstCommentStatus | null }>(
        'SELECT status, first_comment_status FROM scheduled_posts WHERE id = $1 AND creator_id = $2', [postId, creatorId]
    );
    if (!row) return { ok: false, code: 'NOT_FOUND', message: 'Scheduled post not found.' };
    if (row.status !== 'PUBLISHED') return { ok: false, code: 'NOT_PUBLISHED', message: 'The comments go out once the post is published.' };
    const failed: Array<{ platform: CommentPlatform; kind: CommentKind }> = [];
    for (const platform of COMMENT_PLATFORMS) {
        if (only && platform !== only) continue;
        for (const k of COMMENT_KINDS) {
            if (kind && k !== kind) continue;
            if (row.first_comment_status?.[stateKeyOf(k, platform)]?.status === 'failed') failed.push({ platform, kind: k });
        }
    }
    if (failed.length === 0) return { ok: false, code: 'NOT_FAILED', message: 'There is no failed comment to retry.' };

    const queued = new Set<CommentPlatform>();
    const queuedKinds = new Set<CommentKind>();
    for (const platform of COMMENT_PLATFORMS) {
        let first: { kind: CommentKind; attempt: number } | null = null;
        for (const item of failed.filter((f) => f.platform === platform)) {
            const attempt = (row.first_comment_status?.[stateKeyOf(item.kind, platform)]?.attempt ?? 0) + 1;
            // Compare-and-set: two clicks queue it once.
            if (!(await writeEntry(postId, stateKeyOf(item.kind, platform), entry('pending', attempt), 'failed'))) continue;
            queuedKinds.add(item.kind);
            first ??= { kind: item.kind, attempt };
        }
        if (!first) continue;
        try {
            await enqueueKind({ postId, creatorId, platform, kind: first.kind, attempt: first.attempt });
            queued.add(platform);
        } catch (err: any) {
            await writeEntry(postId, stateKeyOf(first.kind, platform), entry('failed', first.attempt, { error: 'The comment could not be queued. Press Retry.' })).catch(() => undefined);
            log('error', 'first_comment.retry_queue_failed', { post_id: postId, platform, error_message: String(err?.message ?? err).slice(0, 200) });
        }
    }
    if (queued.size === 0) return { ok: false, code: 'NOT_FAILED', message: 'There is no failed comment to retry.' };
    return { ok: true, queued: [...queued], kinds: [...queuedKinds] };
}
