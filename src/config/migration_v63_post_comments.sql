SET LOCAL lock_timeout = '5s'; -- fail in 5 s rather than queue every publish sweep behind a long query on scheduled_posts; LOCAL ends with the runner's per-file transaction
-- Migration v63: three comments under a post (src/services/firstComment.ts, src/services/postComments.ts). Idempotent. Safe to re-run.
--
-- v61 gave a Meta row ONE first comment (`first_comment`). It stays exactly as it is and now means the SOURCES, the third of three comments: a row that
-- already carries it (a scheduled explainer's numbered sources) posts it as the sources comment, unchanged. The other two are:
--
--   scheduled_posts.comment_cta      this post's OWN call to action, or NULL to use the workspace's template (app_settings `comments.under_posts.<tenant>`).
--                                    At most 2,200 characters, Instagram's limit for a comment; the application checks first, the CHECK is the net under it.
--   scheduled_posts.comment_keyword  the DM keyword of this post (a reel's campaign keyword, known at Approve), or NULL. With one, the workspace's
--                                    "with a keyword" template is used at publish time; without, the plain one. At most 100 characters.
--   scheduled_posts.comment_skip     which of the automatic comments this post turns off: 'cta' and/or 'links'. NULL = none turned off.
--
-- The state of each comment stays in `first_comment_status` (v61, JSONB, no change): the sources keep their plain `instagram` / `facebook` keys, and the other
-- two use `cta_instagram`, `cta_facebook`, `links_instagram`, `links_facebook`.
--
-- Nothing back-fills. A post that is already PUBLISHED, or already queued, is unchanged; a post scheduled BEFORE this migration and not yet published gets the
-- workspace's call to action and links when it goes out (they are read from the settings at publish time, not stored on the row).
--
-- Rollout: `npm run migrate` BEFORE the merge: the publisher reads these columns off the claimed row (`SELECT *`). Merging deploys at once.

-- Nullable with no default, so Postgres changes the catalog only and rewrites no row of the table the publish sweep scans every minute.
ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS comment_cta TEXT
    CONSTRAINT scheduled_posts_comment_cta_len CHECK (comment_cta IS NULL OR char_length(comment_cta) <= 2200);

ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS comment_keyword TEXT
    CONSTRAINT scheduled_posts_comment_keyword_len CHECK (comment_keyword IS NULL OR char_length(comment_keyword) <= 100);

ALTER TABLE scheduled_posts ADD COLUMN IF NOT EXISTS comment_skip TEXT[];

COMMENT ON COLUMN scheduled_posts.comment_cta IS
    'This post''s own call-to-action comment (Instagram and Facebook), max 2200 characters. NULL = use the workspace template. See migration_v63.';
COMMENT ON COLUMN scheduled_posts.comment_keyword IS
    'The DM keyword of this post, for the workspace''s call-to-action template that has one. NULL = none. See migration_v63.';
COMMENT ON COLUMN scheduled_posts.comment_skip IS
    'Automatic comments this post turns off: cta and/or links. NULL = none. See migration_v63.';
