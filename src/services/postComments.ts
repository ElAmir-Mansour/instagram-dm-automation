/**
 * The three comments under a post (v63): what each says and where the text comes from. The posting itself is `firstComment.ts`.
 *
 *   1. the CALL TO ACTION: the post's own (`scheduled_posts.comment_cta`), else the workspace's template (this file's setting): one with `{keyword}` for a
 *      post that has a DM keyword (`comment_keyword`, a reel's), one for a post without;
 *   2. the LINKS: one free text for the workspace, under every post while it is set, unless the post turns it off (`comment_skip`);
 *   3. the SOURCES: only a post's own (`first_comment`, v61: an explainer's numbered sources, or what the composer's sources field holds). Nothing here
 *      writes sources for a post that has none.
 *
 * The workspace setting is `comments.under_posts.<tenant>` in `app_settings` (never a constant, never an env var): the switch for the AUTOMATIC comments
 * (1 from the template, and 2), the two templates and the links text. A post's own call to action and its sources are the owner's explicit choice and are
 * not behind the switch. NOTHING STORED MEANS OFF: the owner has not seen the wording yet, so no automatic comment goes out until he has opened the card
 * (on the Brand page), which shows the built-in defaults and the links prefilled from what the workspace already knows (the infographic brand's site,
 * handle and socials) as a draft, and pressed Save with the switch on. From then on a post scheduled before this existed gets the same comments when it
 * goes out.
 *
 * The texts are read when a comment is queued and again when its job runs, never copied onto the row: a post scheduled yesterday uses today's wording, and an
 * owner who switches the comments off stops the ones not yet sent.
 */
import { queryRows } from '../db/query.js';
import { getSetting, setSetting, tenantSettingKey, TENANT_SETTING_PREFIXES } from './appSettings.js';
import { log } from '../utils/log.js';
import { getStudioSettings } from './studio/settings.js';

/** Instagram's limit for a comment; Facebook's is far higher. */
export const COMMENT_TEXT_MAX = 2200;

export const COMMENT_KINDS = ['cta', 'links', 'sources'] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];

/** Short فصحى, editable: the owner's wording replaces them on the Brand page. No names, handles or product in shared code. */
export const DEFAULT_CTA_KEYWORD = 'اكتب «{keyword}» في تعليق هنا، فيصلك الرابط في الرسائل الخاصة.';
export const DEFAULT_CTA_PLAIN = 'أعجبك المنشور؟ احفظه وشاركه مع من قد يفيده، وتابعنا لمزيد من المحتوى.';

export interface PostCommentsSetting {
    /** Off stops the automatic call to action and the links for the whole workspace. A post's own call to action and its sources are not affected. */
    enabled: boolean;
    /** Contains `{keyword}`. Empty = no call to action under a post that has a keyword (unless the post has its own). */
    ctaKeyword: string;
    /** Never contains `{keyword}`. Empty = no call to action under a post without one. */
    ctaPlain: string;
    /** Free text, at most 2,200 characters. Empty = no links comment. */
    links: string;
}

const SOCIAL_NAMES_AR: Record<string, string> = {
    instagram: 'إنستجرام', youtube: 'يوتيوب', linkedin: 'لينكدإن', x: 'إكس', tiktok: 'تيك توك', facebook: 'فيسبوك', github: 'جيت هب',
};
const SOCIAL_NAMES_EN: Record<string, string> = {
    instagram: 'Instagram', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X', tiktok: 'TikTok', facebook: 'Facebook', github: 'GitHub',
};

/** The links text a workspace that never wrote one starts with, from the infographic brand: its site, its handle and the networks it is on. Pure. */
export function prefillLinks(infographic: { site?: unknown; handle?: unknown; socials?: unknown; language?: unknown } | null | undefined): string {
    if (!infographic) return '';
    const site = typeof infographic.site === 'string' ? infographic.site.trim() : '';
    const handle = typeof infographic.handle === 'string' ? infographic.handle.trim() : '';
    const socials = Array.isArray(infographic.socials) ? infographic.socials.filter((s): s is string => typeof s === 'string') : [];
    const ar = infographic.language === 'ar';
    const names = socials.map((s) => (ar ? SOCIAL_NAMES_AR : SOCIAL_NAMES_EN)[s]).filter((n): n is string => !!n);
    const lines: string[] = [];
    if (handle && names.length > 0) lines.push(ar ? `تابعنا على ${names.join(' · ')}: ${handle}` : `Follow on ${names.join(' · ')}: ${handle}`);
    else if (handle) lines.push(ar ? `تابعنا: ${handle}` : `Follow: ${handle}`);
    else if (names.length > 0) lines.push(ar ? `تابعنا على ${names.join(' · ')}` : `Follow on ${names.join(' · ')}`);
    if (site) lines.push(`🔗 ${site}`);
    return lines.join('\n').slice(0, COMMENT_TEXT_MAX);
}

/**
 * The setting read strictly. Nothing stored, or a value that cannot be read, is OFF with the built-in defaults as the draft the card shows: no automatic comment
 * goes out for a workspace whose owner has not saved the setting. `prefill` is the links text when none is stored.
 */
export function parsePostComments(raw: string | null | undefined, prefill: string): PostCommentsSetting {
    const defaults: PostCommentsSetting = { enabled: false, ctaKeyword: DEFAULT_CTA_KEYWORD, ctaPlain: DEFAULT_CTA_PLAIN, links: prefill };
    if (!raw) return defaults;
    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
        const o = value as Record<string, unknown>;
        const text = (v: unknown, fallback: string): string => (typeof v === 'string' ? v.trim().slice(0, COMMENT_TEXT_MAX) : fallback);
        return {
            enabled: o['enabled'] === true,
            ctaKeyword: text(o['cta_keyword'], DEFAULT_CTA_KEYWORD),
            ctaPlain: text(o['cta_plain'], DEFAULT_CTA_PLAIN),
            links: text(o['links'], prefill),
        };
    } catch {
        return defaults;
    }
}

/** What the card on the Brand page is shown: the stored setting, or the defaults (switched off) with the links prefilled as a draft. `stored` says whether anything was ever saved. */
export async function getPostComments(creatorId: string): Promise<PostCommentsSetting & { stored: boolean }> {
    const raw = await getSetting(tenantSettingKey(TENANT_SETTING_PREFIXES.postComments, creatorId));
    let prefill = '';
    // Only a workspace that never saved a links text needs the prefill: skip the studio read otherwise.
    const needsPrefill = !raw || !/"links"\s*:/.test(raw);
    if (needsPrefill) {
        try { prefill = prefillLinks((await getStudioSettings(creatorId)).infographic); } catch { prefill = ''; }
    }
    return { ...parsePostComments(raw, prefill), stored: !!raw };
}

/**
 * The same, for the publisher: a setting that cannot be read (a database hiccup) must never stop a post's own comments and must never post something the
 * owner switched off, so it answers "automatic comments off" and says so in the log.
 */
export async function getPostCommentsForPublish(creatorId: string): Promise<PostCommentsSetting> {
    try {
        // Nothing stored is OFF, so the publisher never needs the draft's prefill (and never reads the Studio settings).
        const raw = await getSetting(tenantSettingKey(TENANT_SETTING_PREFIXES.postComments, creatorId));
        return parsePostComments(raw, '');
    } catch (err: any) {
        log('warn', 'post_comments.settings_unreadable', { creator_id: creatorId, error_message: String(err?.message ?? err).slice(0, 200) });
        return { enabled: false, ctaKeyword: '', ctaPlain: '', links: '' };
    }
}

export type PostCommentsCheck = { ok: true; setting: PostCommentsSetting } | { ok: false; error: string; field: string };

/** A save, validated whole: the switch a boolean, three texts of at most 2,200 characters, `{keyword}` in the keyword template and not in the plain one. */
export function validatePostComments(body: unknown): PostCommentsCheck {
    const o = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    if (typeof o['enabled'] !== 'boolean') return { ok: false, error: 'enabled must be true or false.', field: 'enabled' };
    const field = (name: string, key: string): { ok: true; value: string } | { ok: false; error: string; field: string } => {
        const v = o[key];
        if (typeof v !== 'string') return { ok: false, error: `${name} must be text.`, field: key };
        const value = v.trim();
        if (value.length > COMMENT_TEXT_MAX) return { ok: false, error: `${name} has ${value.length} characters; the limit is ${COMMENT_TEXT_MAX}.`, field: key };
        return { ok: true, value };
    };
    const a = field('The call to action with a keyword', 'cta_keyword');
    if (!a.ok) return a;
    const b = field('The call to action without a keyword', 'cta_plain');
    if (!b.ok) return b;
    const c = field('The links', 'links');
    if (!c.ok) return c;
    if (a.value && !a.value.includes('{keyword}')) return { ok: false, error: 'The call to action with a keyword must contain {keyword}.', field: 'cta_keyword' };
    if (b.value.includes('{keyword}')) return { ok: false, error: 'The call to action without a keyword cannot contain {keyword}: there is no keyword to put in it.', field: 'cta_plain' };
    return { ok: true, setting: { enabled: o['enabled'], ctaKeyword: a.value, ctaPlain: b.value, links: c.value } };
}

export async function savePostComments(creatorId: string, setting: PostCommentsSetting, updatedBy: string | null): Promise<void> {
    await setSetting(
        tenantSettingKey(TENANT_SETTING_PREFIXES.postComments, creatorId),
        JSON.stringify({ v: 1, enabled: setting.enabled, cta_keyword: setting.ctaKeyword, cta_plain: setting.ctaPlain, links: setting.links }),
        updatedBy,
    );
}

/** The fields of a post row the comments are made from. */
export interface CommentSource {
    first_comment?: string | null;
    comment_cta?: string | null;
    comment_keyword?: string | null;
    comment_skip?: string[] | null;
}

/** Keyword placeholders in a template. A keyword is one word or a short phrase: it is put in as typed. */
export function fillKeyword(template: string, keyword: string): string {
    return template.split('{keyword}').join(keyword);
}

/** The text of one comment for this post, or '' when there is none to post. Pure. */
export function resolveCommentText(kind: CommentKind, row: CommentSource, setting: PostCommentsSetting): string {
    const skip = row.comment_skip ?? [];
    let text = '';
    if (kind === 'sources') {
        text = row.first_comment?.trim() ?? '';
    } else if (kind === 'cta') {
        if (skip.includes('cta')) return '';
        const own = row.comment_cta?.trim();
        if (own) text = own;
        else if (setting.enabled) {
            const keyword = row.comment_keyword?.trim() ?? '';
            text = keyword && setting.ctaKeyword ? fillKeyword(setting.ctaKeyword, keyword) : setting.ctaPlain;
        }
    } else {
        if (skip.includes('links') || !setting.enabled) return '';
        text = setting.links;
    }
    return text.trim().slice(0, COMMENT_TEXT_MAX);
}

/** The kinds that have something to post, in the order they appear under the post: call to action, links, sources. */
export function commentKindsFor(row: CommentSource, setting: PostCommentsSetting): CommentKind[] {
    return COMMENT_KINDS.filter((kind) => resolveCommentText(kind, row, setting) !== '');
}

/** Validates the two per-post choices a request can carry. `skip` is `['cta'|'links']`-only. */
export function validateCommentSkip(raw: unknown): { ok: true; provided: boolean; value: string[] | null } | { ok: false; error: string } {
    if (raw === undefined) return { ok: true, provided: false, value: null };
    if (raw === null) return { ok: true, provided: true, value: null };
    if (!Array.isArray(raw) || raw.some((x) => x !== 'cta' && x !== 'links')) return { ok: false, error: 'comment_skip must be a list of "cta" and "links".' };
    const unique = [...new Set(raw as string[])];
    return { ok: true, provided: true, value: unique.length ? unique : null };
}

/** For the keyword self-comment guard: is this comment id one this app posted under a post (any of the three, either platform)? */
export async function isOwnAutoComment(creatorId: string, commentId: string): Promise<boolean> {
    const rows = await queryRows<{ one: number }>(
        `SELECT 1 AS one FROM scheduled_posts
          WHERE creator_id = $1 AND first_comment_status IS NOT NULL
            AND jsonb_path_exists(first_comment_status, '$.*.id ? (@ == $cid)', jsonb_build_object('cid', $2::text))
          LIMIT 1`,
        [creatorId, commentId],
    );
    return rows.length > 0;
}
