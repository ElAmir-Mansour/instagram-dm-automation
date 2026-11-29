/**
 * The knowledge base's platform limits: how big one file may be, and how much of the database the knowledge tables may use (FR-001, FR-045).
 *
 * One JSON row, `kb.platform` = `{ upload_cap_mb, budget_mb }`, read through `getSetting`. Unset, unreadable or out of range values are the defaults or the ceiling: a bad row
 * never turns the knowledge base off or lets it past the database's plan. The Settings card that edits it comes with the platform card in K3 (docs/specs/008-knowledge-base
 * plan §11); until then it is a row the platform admin can set.
 */
import { APP_SETTING_KEYS, getSetting } from '../appSettings.js';
import { KB_DEFAULT_BUDGET_MB, KB_DEFAULT_UPLOAD_CAP_MB, KB_MAX_BUDGET_MB, KB_MAX_UPLOAD_CAP_MB } from './types.js';

export interface KbPlatformSettings {
    uploadCapMb: number;
    budgetMb: number;
}

const wholeMb = (value: unknown, fallback: number, max: number): number => (typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), max) : fallback);

/** The limits in a stored value. Pure. */
export function parsePlatformSettings(raw: string | null): KbPlatformSettings {
    let parsed: Record<string, unknown> = {};
    try {
        const value = raw ? JSON.parse(raw) : {};
        if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
        // an unreadable row is the defaults
    }
    return {
        uploadCapMb: wholeMb(parsed['upload_cap_mb'], KB_DEFAULT_UPLOAD_CAP_MB, KB_MAX_UPLOAD_CAP_MB),
        budgetMb: wholeMb(parsed['budget_mb'], KB_DEFAULT_BUDGET_MB, KB_MAX_BUDGET_MB),
    };
}

export async function readPlatformSettings(): Promise<KbPlatformSettings> {
    return parsePlatformSettings(await getSetting(APP_SETTING_KEYS.kbPlatform));
}
