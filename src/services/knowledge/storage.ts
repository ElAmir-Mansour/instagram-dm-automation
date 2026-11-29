/**
 * Private storage for the knowledge base's original files (plan §2, README D3).
 *
 * WHERE. Until the owner creates the separate `kb-private` bucket (D3's recommendation), the files live under the private prefix `kb/` of the CURRENT media R2 bucket, through
 * the same client (`R2StorageClient`) and the same free-tier guard (`r2Usage.ts`) the media uses. `kbStorageConfig()` is the ONE function that decides which bucket and
 * which credentials: moving to a bucket of its own is a change to that function and nothing else.
 *
 * NEVER SERVED. A knowledge file has no `media_uploads` row, so `/api/uploads/:id` cannot find it; and `storage.ts` refuses a row whose key starts `kb/` besides (`isKbKey`),
 * in `open`, `get` and `directUrl`, so not even a planted row reaches one. The only way to a file's bytes is `signDownload`: a link that lives five minutes, made after a fresh
 * membership check by the route and audited (`kb.file_link`).
 *
 * The key is `kb/<workspace>/<document>/v<version>` and names no file. Nothing here logs a key or a size with it: a log line holds ids and counts.
 *
 * Every call goes through `R2StorageClient.send`, which counts the operation against R2's free tier before it is sent, and a signed upload counts one Class A when it is signed.
 * An R2 limit or a counter that cannot be read stops the upload (`KbStorageError`), as it stops a media upload.
 */
import { queryRows } from '../../db/query.js';
import { describeError, log } from '../../utils/log.js';
import { getMediaConfigs, type R2Config } from '../appSettings.js';
import { R2StorageClient } from '../r2Storage.js';
import { assertR2Room, R2CounterError, R2LimitError } from '../r2Usage.js';
import { MAX_REMOVE_PER_REQUEST, StorageApiError, type ObjectStorageClient, type SignedUpload } from '../supabaseStorage.js';
import { KB_LINK_TTL_S, KB_UPLOAD_TTL_S } from './types.js';

export class KbStorageError extends Error {
    constructor(readonly reason: 'unconfigured' | 'limit' | 'unreachable' | 'missing', message: string) {
        super(message);
        this.name = 'KbStorageError';
    }
}

/**
 * The bucket and credentials the knowledge base's files use, or null when R2 is not set up. TODAY: the media bucket's. LATER: the credentials of a `kb-private`
 * bucket (platform setting), with this function the only line that changes.
 */
export async function kbStorageConfig(): Promise<R2Config | null> {
    return (await getMediaConfigs()).r2;
}

let override: ObjectStorageClient | null | undefined;
/** Tests: answer for storage. `null` = not configured; `undefined` = the real one again. Returns the previous value. */
export function setKbStorage(next: ObjectStorageClient | null | undefined): ObjectStorageClient | null | undefined {
    const previous = override;
    override = next;
    return previous;
}

async function client(): Promise<ObjectStorageClient> {
    if (override !== undefined) {
        if (override === null) throw new KbStorageError('unconfigured', 'Private storage for documents is not set up.');
        return override;
    }
    const config = await kbStorageConfig();
    if (!config) throw new KbStorageError('unconfigured', 'Private storage for documents is not set up.');
    return new R2StorageClient(config);
}

/** What went wrong with storage, as an error the routes map: the free allowance, an unreadable counter, or Cloudflare itself. */
function failure(err: unknown, event: string): KbStorageError {
    if (err instanceof KbStorageError) return err;
    if (err instanceof R2LimitError) {
        log('warn', event, { reason: 'limit' });
        return new KbStorageError('limit', 'The free storage allowance is used up.');
    }
    if (err instanceof R2CounterError) {
        log('error', event, { reason: 'counter', ...describeError(err) });
        return new KbStorageError('limit', 'The storage allowance could not be read.');
    }
    if (err instanceof StorageApiError && err.status === 404) return new KbStorageError('missing', 'The file is not in storage.');
    log('error', event, { reason: 'unreachable', ...describeError(err) });
    return new KbStorageError('unreachable', 'Private storage did not answer.');
}

/** A URL the browser PUTs the file to, valid 15 minutes. `declaredBytes` is checked against the free storage first (an upload on its way counts). */
export async function signUpload(key: string, mime: string, declaredBytes: number): Promise<SignedUpload> {
    try {
        const c = await client();
        if (override === undefined) await assertR2Room(declaredBytes);
        return await c.createSignedUploadUrl(key, mime, { expiresSeconds: KB_UPLOAD_TTL_S });
    } catch (err) {
        throw failure(err, 'kb.storage_sign_failed');
    }
}

/** What is stored at `key`: its size, or null when nothing is. */
export async function headFile(key: string): Promise<{ size: number | null } | null> {
    try {
        const found = await (await client()).headObject(key);
        return found ? { size: found.size } : null;
    } catch (err) {
        throw failure(err, 'kb.storage_head_failed');
    }
}

/** Store bytes the server holds (a pasted text). The free storage is checked first. */
export async function putFile(key: string, data: Buffer, mime: string): Promise<void> {
    try {
        const c = await client();
        if (override === undefined) await assertR2Room(data.length);
        await c.upload(key, data, mime);
    } catch (err) {
        throw failure(err, 'kb.storage_put_failed');
    }
}

/** The whole file, or null when it is not there. */
export async function readFile(key: string): Promise<Buffer | null> {
    try {
        return await (await client()).download(key);
    } catch (err) {
        throw failure(err, 'kb.storage_read_failed');
    }
}

/**
 * A link to the original that works `KB_LINK_TTL_S` seconds (five minutes), answering as plain text whatever the file was stored as (a Markdown or text file must never
 * be rendered as a page). Only R2 can make one.
 */
export async function signDownload(key: string): Promise<{ url: string; expiresInSeconds: number }> {
    try {
        const c = await client();
        if (!c.createSignedDownloadUrl) throw new KbStorageError('unconfigured', 'This storage cannot make a download link.');
        const url = await c.createSignedDownloadUrl(key, { contentType: 'text/plain; charset=utf-8', expiresSeconds: KB_LINK_TTL_S });
        return { url, expiresInSeconds: KB_LINK_TTL_S };
    } catch (err) {
        throw failure(err, 'kb.storage_link_failed');
    }
}

/** Remove objects. A key that is already gone is not an error. Returns how many were asked for. */
export async function removeFiles(keys: readonly string[]): Promise<number> {
    if (keys.length === 0) return 0;
    try {
        return await (await client()).remove(keys);
    } catch (err) {
        throw failure(err, 'kb.storage_remove_failed');
    }
}

export interface DeletionDrain { removed: number; failed: number; skipped: boolean; waiting?: number }

/**
 * Remove what the deletion queue holds (`kb_object_deletions`): right after a delete (a small `limit`) and on the daily retention sweep. A key leaves the queue only after
 * the storage said it is gone. With no storage configured nothing is attempted and the keys wait (logged), so a later configuration clears them. Never throws.
 * Platform-wide by nature: the queue holds keys, which name their workspace, and nothing else.
 */
export async function drainDeletions(limit = MAX_REMOVE_PER_REQUEST): Promise<DeletionDrain> {
    let keys: string[];
    try {
        keys = (await queryRows<{ storage_key: string }>('SELECT storage_key FROM kb_object_deletions ORDER BY queued_at, storage_key LIMIT $1', [limit])).map((r) => r.storage_key);
    } catch (err) {
        // A deployment whose database has not got migration v62 yet has no queue: nothing to drain.
        if ((err as { code?: string } | null)?.code === '42P01') return { removed: 0, failed: 0, skipped: true };
        log('error', 'kb.deletion_queue_unreadable', describeError(err));
        return { removed: 0, failed: 0, skipped: true };
    }
    if (keys.length === 0) return { removed: 0, failed: 0, skipped: false };
    try {
        await removeFiles(keys);
    } catch (err) {
        const unconfigured = err instanceof KbStorageError && err.reason === 'unconfigured';
        log(unconfigured ? 'warn' : 'error', 'kb.objects_waiting', { waiting: keys.length, reason: unconfigured ? 'storage_unconfigured' : 'remove_failed' });
        return { removed: 0, failed: unconfigured ? 0 : keys.length, skipped: unconfigured, waiting: keys.length };
    }
    try {
        await queryRows('DELETE FROM kb_object_deletions WHERE storage_key = ANY($1::text[]) RETURNING storage_key', [keys]);
    } catch (err) {
        log('error', 'kb.deletion_queue_clear_failed', describeError(err));
        return { removed: keys.length, failed: 0, skipped: false };
    }
    return { removed: keys.length, failed: 0, skipped: false };
}
