SET LOCAL lock_timeout = '5s'; -- every statement here is a new object or a new configuration: nothing existing is rewritten; LOCAL ends with the runner's per-file transaction
-- Migration v62: the knowledge base's documents and passages (src/services/knowledge/, docs/specs/008-knowledge-base). Idempotent. Safe to re-run.
--
-- A company workspace keeps its own documents here: pasted text, TXT and Markdown in K1 (the other readers, the vectors, the answers and the quality set come in
-- later phases and need no new column of THIS file: v62 holds everything K1 and K2 write). The original file is NOT in the database: it is an object in private
-- storage (a `kb/` key in R2, never a `media_uploads` row, never served by /api/uploads). Only text, counts and keyed hashes live here.
--
--   kb_documents       one source in one workspace: title, kind, the storage key of the original, the SHA-256 of its bytes (one document per content per workspace),
--                      who may see it (`visibility`: staff, or public once the owner says so), where it stands (`status` and `status_reason`), the personal-data
--                      COUNTS by kind and the keyed hashes (`pii_keys`, HMAC, never a value) the erasure flow finds a document by, the instruction flags, an optional
--                      expiry date, and the version swap pair (`version` the one being built, `live_version` the one answers use; 0 = nothing answerable yet).
--   kb_chunks          one passage of a document: its text, the same text folded for search (`search_text`), the keyword index (`tsv`, generated), and `live` / `public_ok`:
--                      `live` marks the version answers use; `public_ok` = the document is public AND the passage carries no instruction flag AND any personal data was
--                      confirmed AND the document has not expired. `refreshAudience(docId)` is the ONE writer of `public_ok`.
--   kb_object_deletions  the storage keys to remove after a delete, drained right after it and by the daily retention sweep (the same pattern as media_object_deletions).
--
-- The keyword configuration `kb_ar` copies Postgres's `arabic` (Snowball) and gives ASCII words the English stemmer: English terms inside an Arabic document must not
-- go through the Arabic stemmer. It is created only if absent (a `pg_ts_config` check), because CREATE TEXT SEARCH CONFIGURATION has no IF NOT EXISTS.
--
-- Every row carries its workspace (`creator_id` NOT NULL, ON DELETE CASCADE: removing a workspace removes its knowledge) and row level security is on, deny by default
-- like every table (v11). RLS is not the wall: the app connects as a role that bypasses it. The wall is the `creator_id` in every statement, which
-- src/services/knowledge/isolation.test.ts enforces over the whole source.
--
-- Rollout: `npm run migrate` BEFORE the merge: the routes read these tables, and the drain runs `kb.ingest` jobs and the sweep reads `kb_object_deletions`. Merging deploys at
-- once. The module is off for every workspace except the platform owner's until the platform admin ticks it, so nothing is written until someone uploads.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'kb_ar') THEN
        CREATE TEXT SEARCH CONFIGURATION kb_ar (COPY = arabic);
        ALTER TEXT SEARCH CONFIGURATION kb_ar ALTER MAPPING FOR asciiword, asciihword, hword_asciipart WITH english_stem;
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS kb_documents (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_id       UUID NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
    title            TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
    source_kind      TEXT NOT NULL DEFAULT 'file' CHECK (source_kind IN ('file', 'text', 'web', 'sitemap_page', 'subtitles')),
    -- The file name as uploaded, or a canonical URL later. Never part of the storage key and never logged.
    source_ref       TEXT,
    mime             TEXT,
    bytes            BIGINT NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    -- The private object (`kb/<creator>/<doc>/v<version>`, no file name in it). NULL once nothing is stored for the row.
    storage_key      TEXT CHECK (storage_key IS NULL OR storage_key LIKE 'kb/%'),
    content_sha256   TEXT,
    visibility       TEXT NOT NULL DEFAULT 'staff' CHECK (visibility IN ('staff', 'public')),
    status           TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'queued', 'reading', 'indexing', 'ready', 'needs_review', 'needs_text', 'failed')),
    status_reason    TEXT,
    status_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lang             TEXT,
    pages            INT,
    tokens           INT,
    chunk_count      INT NOT NULL DEFAULT 0,
    -- Counts by kind ({ email: 2, phone: 1 }), never values; and personKey() HMACs of the identifiers found, so an erasure can find a document without reading it.
    pii              JSONB NOT NULL DEFAULT '{}'::jsonb,
    pii_keys         TEXT[] NOT NULL DEFAULT '{}',
    pii_confirmed_at TIMESTAMPTZ,
    pii_confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    -- { instruction: n, links: n, scanned_pages: n, reversed: bool, ... }
    flags            JSONB NOT NULL DEFAULT '{}'::jsonb,
    expires_on       DATE,
    refresh_days     INT,
    next_refresh_at  TIMESTAMPTZ,
    version          INT NOT NULL DEFAULT 1,
    live_version     INT NOT NULL DEFAULT 0,
    embed_model      TEXT,
    uploaded_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ready_at         TIMESTAMPTZ
);

-- One document per content per workspace. A new table, so IF NOT EXISTS cannot keep an older, weaker index of the same name (migration v15's lesson).
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_documents_creator_sha ON kb_documents (creator_id, content_sha256) WHERE content_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_kb_documents_creator_status ON kb_documents (creator_id, status);
CREATE INDEX IF NOT EXISTS idx_kb_documents_creator_visibility ON kb_documents (creator_id, visibility);
CREATE INDEX IF NOT EXISTS idx_kb_documents_pii_keys ON kb_documents USING GIN (pii_keys);

ALTER TABLE kb_documents ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE kb_documents IS
    'The knowledge base: one source (file, pasted text) of one workspace. The original is a private object (kb/ key), never a media_uploads row. See migration_v62.';

CREATE TABLE IF NOT EXISTS kb_chunks (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doc_id       UUID NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
    creator_id   UUID NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
    doc_version  INT NOT NULL,
    live         BOOLEAN NOT NULL DEFAULT FALSE,
    -- public AND no instruction flag AND personal data confirmed AND not expired: written only by refreshAudience(), in the transaction of any change that affects it.
    public_ok    BOOLEAN NOT NULL DEFAULT FALSE,
    ord          INT NOT NULL,
    page_from    INT,
    page_to      INT,
    heading_path TEXT NOT NULL DEFAULT '',
    lang         TEXT,
    tokens       INT NOT NULL DEFAULT 0,
    -- The passage as shown to people and models.
    text         TEXT NOT NULL,
    -- The same text folded (alef and hamza forms, tashkeel, tatweel, digits, case): what the keyword index reads.
    search_text  TEXT NOT NULL,
    tsv          TSVECTOR GENERATED ALWAYS AS (to_tsvector('kb_ar', search_text)) STORED,
    flags        JSONB NOT NULL DEFAULT '{}'::jsonb,
    start_second INT
);

CREATE INDEX IF NOT EXISTS idx_kb_chunks_creator_live ON kb_chunks (creator_id, live, public_ok);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks (doc_id, doc_version);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_tsv ON kb_chunks USING GIN (tsv);

ALTER TABLE kb_chunks ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE kb_chunks IS
    'One passage of a knowledge base document: its text, the folded text, the generated keyword index, live (the version answers use) and public_ok (may a customer-facing answer use it). See migration_v62.';

CREATE TABLE IF NOT EXISTS kb_object_deletions (
    storage_key TEXT PRIMARY KEY,
    queued_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE kb_object_deletions ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE kb_object_deletions IS
    'Knowledge base files to remove from private storage: queued by a delete or a replace, drained right after and by the daily retention sweep. See migration_v62.';
