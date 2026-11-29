/**
 * The knowledge base's routes, under `/api/knowledge` (K1, docs/specs/008-knowledge-base). Mounted BELOW `resolveTenant` and behind `requireModule('knowledge')`
 * (`MODULE_API_PREFIXES`), so every route acts as the session's workspace (`getTenantId(req)`, never a body or a path) and a workspace without the module gets 404 `MODULE_OFF`.
 *
 * Roles (FR-033), each route naming its own guard:
 *   viewer    GET /documents · GET /documents/:id · GET /documents/:id/passages · GET /passages/:id · POST /documents/:id/link · POST /search
 *   operator  POST /uploads/sign · POST /documents/:id/uploaded · POST /documents/text · DELETE /documents/:id
 *   owner     PATCH /documents/:id (visibility) · POST /documents/:id/review (confirm personal data, clear flagged passages)
 *
 *   POST   /uploads/sign              { filename, mime, size, title? }   → 201 { document, upload: { url, method, headers, expiresAt } }   the browser PUTs the file to `upload.url`
 *   POST   /documents/:id/uploaded                                      → { document }   the file arrived: queue it (`kb.ingest`)
 *   POST   /documents/text            { title, text }                    → 201 { document }
 *   GET    /documents                                                    → { documents, totals, limits }
 *   GET    /documents/:id                                                → { document }
 *   PATCH  /documents/:id             { visibility: 'staff' | 'public' } → { document }
 *   POST   /documents/:id/review      { pii?: 'confirm', chunks?: ids | 'all' } → { document, confirmed, cleared }
 *   GET    /documents/:id/passages    ?filter=flagged                    → { passages }
 *   POST   /documents/:id/link                                           → { url, expires_in_seconds }   the original, for 5 minutes (audited)
 *   DELETE /documents/:id                                                → { deleted, passages }
 *   POST   /search                    { q }                              → { hits, words }   words only (K1). POST, so the question is in the body and never in a URL or a request log (FR-036)
 *   GET    /passages/:id                                                 → { passage }
 *
 * A document id from another workspace, or no document, is 404 `KB_DOCUMENT_NOT_FOUND`: it never confirms that an id exists elsewhere. Audit rows (`kb.*`) carry ids and
 * counts, never a title, a file name or any text.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { drainInline } from '../jobs/drain.js';
import { actorFromSession, AUDIT_ACTIONS, writeAudit } from '../services/audit.js';
import { sendError } from '../services/errorCodes.js';
import {
    confirmUpload, deleteDocument, flaggedPassages, KbError, openPassage, originalLink, pasteText, reviewDocument, searchDocuments, setVisibility, signDocumentUpload,
} from '../services/knowledge/documents.js';
import { getDocumentView, listDocuments, workspaceTotals } from '../services/knowledge/store.js';
import { readPlatformSettings } from '../services/knowledge/settings.js';
import { KB_VISIBILITIES, type KbVisibility } from '../services/knowledge/types.js';
import { getTenantId, requireTenantRole } from '../services/tenant.js';
import { describeError, log } from '../utils/log.js';
import { waitUntil } from '../utils/waitUntil.js';

export const knowledgeRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Handler = (req: Request, res: Response) => Promise<void>;

/** One place for every route's errors: a `KbError` is the answer with its registered code, anything else a logged 500. */
function handle(event: string, fallback: string, fn: Handler) {
    return async (req: Request, res: Response): Promise<void> => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof KbError) {
                sendError(res, err.status, err.code, err.params, err.message);
                return;
            }
            log('error', event, { creator_id: req.session?.tenantId ?? null, ...describeError(err) });
            res.status(500).json({ error: fallback });
        }
    };
}

const missing = (res: Response) => sendError(res, 404, 'KB_DOCUMENT_NOT_FOUND', {}, 'That document does not exist in this workspace.');
const idOf = (req: Request): string | null => (typeof req.params['id'] === 'string' && UUID.test(req.params['id']) ? req.params['id'] : null);

async function audit(req: Request, action: string, docId: string, detail: Record<string, unknown>): Promise<void> {
    await writeAudit(await actorFromSession(req.session), { action, targetType: 'kb_document', targetId: docId, detail: { creator_id: getTenantId(req), ...detail } });
}

/** A queued document starts reading at once rather than at the next drain (the Heroku worker's pass is up to two minutes away). Never throws into the response. */
function kickDrain(): void {
    waitUntil(drainInline().catch(() => undefined));
}

// ─── Reading (viewer) ──────────────────────────────────────────────────────────────────────────────

knowledgeRouter.get('/documents', requireTenantRole('viewer'), handle('kb.list_failed', 'Failed to read the documents.', async (req, res) => {
    const creatorId = getTenantId(req);
    const [documents, totals, platform] = await Promise.all([listDocuments(creatorId), workspaceTotals(creatorId), readPlatformSettings()]);
    res.json({ documents, totals, limits: { upload_cap_mb: platform.uploadCapMb } });
}));

knowledgeRouter.get('/documents/:id', requireTenantRole('viewer'), handle('kb.read_failed', 'Failed to read the document.', async (req, res) => {
    const id = idOf(req);
    const document = id ? await getDocumentView(getTenantId(req), id) : null;
    if (!document) { missing(res); return; }
    res.json({ document });
}));

knowledgeRouter.get('/documents/:id/passages', requireTenantRole('viewer'), handle('kb.passages_failed', 'Failed to read the passages.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    res.json({ passages: await flaggedPassages(getTenantId(req), id) });
}));

knowledgeRouter.get('/passages/:id', requireTenantRole('viewer'), handle('kb.passage_failed', 'Failed to read the passage.', async (req, res) => {
    const passage = await openPassage(getTenantId(req), String(req.params['id'] ?? ''));
    res.json({ passage });
}));

// POST, not GET: a question can be about a person or a salary, and request logs record URLs. It reads, and changes nothing.
knowledgeRouter.post('/search', requireTenantRole('viewer'), handle('kb.search_failed', 'Failed to search the documents.', async (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const out = await searchDocuments(getTenantId(req), body['q']);
    res.json({ hits: out.hits, words: out.terms });
}));

knowledgeRouter.post('/documents/:id/link', requireTenantRole('viewer'), handle('kb.link_failed', 'Failed to make the link.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    const link = await originalLink(getTenantId(req), id);
    await audit(req, AUDIT_ACTIONS.kbFileLink, id, { expires_in_seconds: link.expiresInSeconds });
    res.json({ url: link.url, expires_in_seconds: link.expiresInSeconds });
}));

// ─── Adding and removing (operator) ────────────────────────────────────────────────────────────────

knowledgeRouter.post('/uploads/sign', requireTenantRole('operator'), handle('kb.sign_failed', 'Failed to prepare the upload.', async (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const out = await signDocumentUpload(getTenantId(req), req.session?.userId ?? null, { filename: body['filename'], mime: body['mime'], size: body['size'], title: body['title'] });
    await audit(req, AUDIT_ACTIONS.kbDocumentUpload, out.document.id, { source_kind: 'file', size: out.document.bytes });
    res.status(201).json(out);
}));

knowledgeRouter.post('/documents/text', requireTenantRole('operator'), handle('kb.text_failed', 'Failed to add the text.', async (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const document = await pasteText(getTenantId(req), req.session?.userId ?? null, { title: body['title'], text: body['text'] });
    await audit(req, AUDIT_ACTIONS.kbDocumentUpload, document.id, { source_kind: 'text', size: document.bytes });
    res.status(201).json({ document });
    kickDrain();
}));

knowledgeRouter.post('/documents/:id/uploaded', requireTenantRole('operator'), handle('kb.confirm_failed', 'Failed to start reading the file.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    const document = await confirmUpload(getTenantId(req), id);
    res.json({ document });
    kickDrain();
}));

knowledgeRouter.delete('/documents/:id', requireTenantRole('operator'), handle('kb.delete_failed', 'Failed to delete the document.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    const out = await deleteDocument(getTenantId(req), id);
    await audit(req, AUDIT_ACTIONS.kbDocumentDeleted, id, { passages: out.passages, file_queued: out.fileQueued });
    res.json({ deleted: true, passages: out.passages });
}));

// ─── Who may see it (owner) ────────────────────────────────────────────────────────────────────────

knowledgeRouter.patch('/documents/:id', requireTenantRole('owner'), handle('kb.visibility_failed', 'Failed to change who can see the document.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    const wanted = (req.body as { visibility?: unknown } | undefined)?.visibility;
    if (typeof wanted !== 'string' || !(KB_VISIBILITIES as readonly string[]).includes(wanted)) {
        res.status(400).json({ error: 'visibility must be "staff" or "public".' });
        return;
    }
    const out = await setVisibility(getTenantId(req), id, wanted as KbVisibility);
    await audit(req, AUDIT_ACTIONS.kbVisibilityChange, id, { before: out.before, after: wanted });
    res.json({ document: out.document });
}));

knowledgeRouter.post('/documents/:id/review', requireTenantRole('owner'), handle('kb.review_failed', 'Failed to save the review.', async (req, res) => {
    const id = idOf(req);
    if (!id) { missing(res); return; }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const out = await reviewDocument(getTenantId(req), id, req.session?.userId ?? null, { pii: body['pii'], chunks: body['chunks'] });
    await audit(req, AUDIT_ACTIONS.kbReview, id, { pii_confirmed: out.confirmed, passages_cleared: out.cleared });
    res.json(out);
}));
