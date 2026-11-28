/**
 * Who answers the DM bot's messages right now, as one resolved answer for the dashboard (`GET /api/settings/ai` -> `answering`).
 *
 * The AI settings page draws a status line ("On · the sales assistant answers everyone with ... · if it fails, Gemini answers once") and,
 * for anyone but the platform admin, one read-only line ("Answers with: ..."). Both are built from this, never from a hardcoded sentence,
 * so each part is a fact the server resolved: the switch, the sales mode, who the sales assistant answers, the engine that writes the
 * reply and its model, and the fallback. A part the server could not resolve is `null` and the page leaves it out; nothing is guessed.
 *
 * Pure over what it is given, except `routeOf`, which the route hands in (`resolveRoute('dm', tenant)`): a test passes its own.
 * Nothing here reads a key or returns a secret: a provider's label and a model id are the whole of what comes out.
 */
import { providerName } from './llm/registry.js';
import { isAiError } from './llm/errors.js';
import type { DmEngine } from './dmEngine.js';
import type { SalesMode } from './dmSales/mode.js';

export interface DmAnswering {
    /** The tenant has an agent row. Without one nothing answers (`decideAgent`: `unconfigured`), whatever the screen's default switch shows. */
    configured: boolean;
    /** The bot's main switch as stored, and answering at all: false for a tenant with no row. */
    active: boolean;
    engine: DmEngine;
    salesMode: SalesMode;
    /** How many senders Test answers; `null` when the mode is not Test. */
    testSenders: number | null;
    /** The AI providers layer writes the replies: the engine is `providers`, or the sales assistant is on (it always goes through the layer). */
    usesLayer: boolean;
    /**
     * What writes the reply for the people who get the ordinary assistant: "Meta muse-spark-1.3" (the layer's `dm` route) when the engine is
     * `providers` or the sales assistant answers everyone, else the Gemini model ("gemini-2.5-flash"). In Test mode that is what everyone NOT
     * on the list gets. `null` when it could not be resolved.
     */
    label: string | null;
    /** What the sales assistant writes with (the layer's `dm` route) while the sales mode is not Off; `null` when Off or unresolved. */
    salesLabel: string | null;
    /** The layer has no route that can answer (no key, no provider). `null`: unknown, or the layer is not in use. */
    routeFailed: boolean | null;
    /** What answers once if the layer fails: `'gemini'`, or `null` (the layer is not in use, or the fallback is off). */
    fallback: 'gemini' | null;
}

export interface AnsweringRow {
    /** `false`: the tenant has no agent row yet (the GET's defaults are being described). */
    configured?: boolean;
    is_active?: boolean | null;
    engine?: string | null;
    gemini_fallback?: boolean | null;
    sales_mode?: string | null;
    sales_test_senders?: unknown;
    /** The model the Gemini engine answers with (already resolved against the supported list). */
    model?: string | null;
}

export interface RouteLike { provider: string; model: string }

/** "Meta muse-spark-1.3": the provider's name and the model, the name left out when the model id already starts with it ("gemini-2.5-flash"). */
function labelOf(provider: string, model: string): string {
    const name = providerName(provider);
    if (!model) return name;
    const first = name.split(' ').pop() ?? name;
    return model.toLowerCase().startsWith(first.toLowerCase()) ? model : `${name} ${model}`;
}

export async function describeDmAnswering(row: AnsweringRow, routeOf: () => Promise<RouteLike>): Promise<DmAnswering> {
    const engine: DmEngine = row.engine === 'providers' ? 'providers' : 'gemini';
    const salesMode: SalesMode = row.sales_mode === 'test' || row.sales_mode === 'on' ? row.sales_mode : 'off';
    const usesLayer = engine === 'providers' || salesMode !== 'off';
    const geminiModel = typeof row.model === 'string' && row.model ? row.model : null;
    const geminiLabel = geminiModel ? labelOf('gemini', geminiModel) : null;
    let layerLabel: string | null = null;
    let routeFailed: boolean | null = null;
    if (usesLayer) {
        try {
            const route = await routeOf();
            layerLabel = labelOf(route.provider, route.model);
            routeFailed = false;
        } catch (err) {
            // A route that cannot answer is a fact (the layer says why); anything else is not knowing.
            routeFailed = isAiError(err) ? true : null;
        }
    }
    const configured = row.configured !== false;
    return {
        configured,
        active: configured && row.is_active !== false,
        engine,
        salesMode,
        testSenders: salesMode === 'test' ? (Array.isArray(row.sales_test_senders) ? row.sales_test_senders.length : 0) : null,
        usesLayer,
        // Everyone gets the layer's reply when the engine is `providers` or the sales assistant is On; Test sends only the listed senders there.
        label: engine === 'providers' || salesMode === 'on' ? layerLabel : geminiLabel,
        salesLabel: salesMode === 'off' ? null : layerLabel,
        routeFailed,
        fallback: usesLayer && row.gemini_fallback !== false ? 'gemini' : null,
    };
}
