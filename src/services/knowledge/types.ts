/**
 * The knowledge base's vocabulary (K1, docs/specs/008-knowledge-base): the statuses a document passes through, who may see it, what may be uploaded,
 * the limits, and the one place that names a document's private storage key. Pure: nothing here reads a database or a clock.
 */

/** Where a document stands. `uploading`: the row exists and the file has not arrived. `needs_review` / `needs_text`: read, but kept out of the index (K2 sets them). */
export const KB_STATUSES = ['uploading', 'queued', 'reading', 'indexing', 'ready', 'needs_review', 'needs_text', 'failed'] as const;
export type KbStatus = (typeof KB_STATUSES)[number];

/** Who may see a document. Every document starts `staff`; only the workspace owner makes one `public`. */
export const KB_VISIBILITIES = ['staff', 'public'] as const;
export type KbVisibility = (typeof KB_VISIBILITIES)[number];

/** The audience of a search: staff see both kinds, a customer-facing caller sees `public` only (a literal at its one call site, never a parameter a request can set). */
export type KbAudience = 'staff' | 'public';

export const KB_SOURCE_KINDS = ['file', 'text', 'web', 'sitemap_page', 'subtitles'] as const;
export type KbSourceKind = (typeof KB_SOURCE_KINDS)[number];

/** The platform's limits when nothing is saved (FR-001, FR-045). `kb.platform` overrides them (`settings.ts`). */
export const KB_DEFAULT_UPLOAD_CAP_MB = 25;
export const KB_DEFAULT_BUDGET_MB = 250;
/** The ceilings a saved value is clamped to: a file over 100 MB cannot be read in one function, and the database is 500 MB in all. */
export const KB_MAX_UPLOAD_CAP_MB = 100;
export const KB_MAX_BUDGET_MB = 400;

/** A pasted text: at most this many characters (about 500 pages), so one request body stays far under Vercel's 4.5 MB. */
export const KB_MAX_PASTE_CHARS = 1_000_000;

/** A title: 1 to 300 characters (the column's CHECK). */
export const KB_TITLE_MAX = 300;

/** How long a signed upload may be used, and how long a link to the original lives (FR-017). */
export const KB_UPLOAD_TTL_S = 15 * 60;
export const KB_LINK_TTL_S = 5 * 60;

/** What K1 reads. K2 adds pdf, docx, pptx, csv, srt and vtt here and in `read/`. */
export type KbFileKind = 'txt' | 'md';

export interface KbFileType {
    kind: KbFileKind;
    /** The type the object is stored as. */
    mime: string;
}

const TEXT_MIMES = new Set(['text/plain']);
const MARKDOWN_MIMES = new Set(['text/markdown', 'text/x-markdown']);
/** Browsers send these for a `.md` file they do not know, or for any file they cannot name. The extension decides; the bytes are checked when read. */
const GENERIC_MIMES = new Set(['', 'application/octet-stream']);

/**
 * What a file is, from its name and the type the browser reported, or null when it is not one K1 reads. The extension is the rule: a name
 * with no extension, or one K1 does not read, is refused, and a type that contradicts the extension (an image named notes.txt) is refused too.
 * The bytes are checked again when the file is read (`readText`): a type is only what the browser said.
 */
export function kbFileType(filename: unknown, mime: unknown): KbFileType | null {
    if (typeof filename !== 'string') return null;
    const m = /\.([A-Za-z0-9]{1,10})$/.exec(filename.trim());
    if (!m) return null;
    const ext = m[1]!.toLowerCase();
    const reported = (typeof mime === 'string' ? mime.split(';')[0]!.trim().toLowerCase() : '');
    if (ext === 'txt' && (TEXT_MIMES.has(reported) || GENERIC_MIMES.has(reported))) return { kind: 'txt', mime: 'text/plain' };
    if ((ext === 'md' || ext === 'markdown') && (MARKDOWN_MIMES.has(reported) || TEXT_MIMES.has(reported) || GENERIC_MIMES.has(reported))) return { kind: 'md', mime: 'text/markdown' };
    return null;
}

/**
 * The private storage key of one version of one document: `kb/<workspace>/<document>/v<version>`. No file name goes into it (a name can hold a person's name and
 * is never logged). Every key a knowledge file has starts with `kb/`: the public upload route refuses such a key (`storage.ts`), and the table refuses a key that does not.
 */
export function kbStorageKey(creatorId: string, docId: string, version: number): string {
    return `kb/${creatorId.toLowerCase()}/${docId.toLowerCase()}/v${version}`;
}

/** Is this a knowledge base object key? The one test the public paths use to refuse it. */
export function isKbKey(key: unknown): boolean {
    return typeof key === 'string' && /^(?:r2:)?kb\//.test(key);
}

/** A document as the dashboard reads it. Counts by kind, never values; no storage key and no file name beyond what the person typed as the title. */
export interface KbDocumentView {
    id: string;
    title: string;
    source_kind: string;
    mime: string | null;
    bytes: number;
    visibility: KbVisibility;
    status: KbStatus;
    status_reason: string | null;
    status_at: string;
    lang: string | null;
    pages: number | null;
    tokens: number | null;
    chunk_count: number;
    pii: Record<string, number>;
    pii_confirmed: boolean;
    flagged_passages: number;
    expires_on: string | null;
    version: number;
    live_version: number;
    uploaded_by: string | null;
    created_at: string;
    updated_at: string;
    ready_at: string | null;
}
