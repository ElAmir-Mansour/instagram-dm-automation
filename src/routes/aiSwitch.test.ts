/**
 * The DM assistant's main switch on its own (R1-A1): `POST /settings/ai/active`, and the `answering` block `GET /settings/ai` adds.
 *
 * The switch acts at once from the page, so it cannot go through `POST /settings/ai`, which writes the prompt, the knowledge and the model from the
 * body. What is pinned, read from the SQL that ran against a stand-in that applies the statement's own `DO UPDATE SET` list:
 *
 *   - a switch-only save changes `is_active` and NOTHING else in the stored row (prompt, knowledge, model, temperature, engine, sales mode);
 *   - turning it ON asks the agent gate exactly as the full save does, and a refusal writes nothing and leaves the switch where it was;
 *   - turning it OFF, and ON when it was on already, never ask;
 *   - a tenant with no row yet gets one holding the starter persona, which the screen already shows;
 *   - `describeDmAnswering` resolves who answers (on or off, the sales mode, the engine and model, the fallback) and leaves a part it could not
 *     resolve as `null`, never a guess.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { defaultProfile } from '../services/profile/defaults.js';
import { setPlatformOwner } from '../services/profile/testDb.js';
import { throughJsonb } from '../services/profile/testSupport.js';
import { describeDmAnswering } from '../services/dmAnswering.js';
import { AiError } from '../services/llm/errors.js';
import { invalidateTenantCache } from '../services/tenant.js';
import { addNewcomer, installOnboardingWorld, NEW_OWNER_USER, NEWCOMER, OWNER, type OnboardingWorld } from '../services/wizard/testDb.js';
import { setLogSink } from '../utils/log.js';
import apiRouter from './api.js';
import type { CreatorProfile } from '../services/profile/types.js';

interface Layer { route?: { path: string; methods: Record<string, boolean>; stack: { handle: any }[] } }
interface Reply { status: number; body: any }

async function run(method: 'get' | 'post', routePath: string, body: unknown = {}, tenant = NEWCOMER, role: 'user' | 'platform_admin' = 'user'): Promise<Reply> {
    const layer = (apiRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === routePath && l.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${routePath} must be mounted`);
    const reply: Reply = { status: 200, body: null };
    const res = {
        status(code: number) { reply.status = code; return this; },
        json(payload: unknown) { reply.body = payload; return this; },
        setHeader() { return this; },
        set() { return this; },
    } as unknown as Response;
    const req = {
        method: method.toUpperCase(), originalUrl: routePath, params: {}, query: {}, headers: {}, body,
        session: { userId: NEW_OWNER_USER, role, tenantId: tenant }, tenantRole: 'owner',
    } as unknown as Request;
    for (const inner of layer!.route!.stack) {
        let advanced = false;
        await inner.handle(req, res, (() => { advanced = true; }) as NextFunction);
        if (!advanced) break;
    }
    return reply;
}

const STORED = {
    creator_id: NEWCOMER, system_prompt: 'Saved prompt', knowledge_base: 'Saved knowledge', model: 'gemini-3.5-flash', temperature: 0.3,
    is_active: false, engine: 'providers', gemini_fallback: false, sales_mode: 'test', sales_test_senders: ['123456'],
};

/** A tenant that finished the wizard but has no hand-off rule: the one thing the DM switch asks for on top. */
const NO_HANDOFF: CreatorProfile = (() => {
    const p = structuredClone(defaultProfile({ lang: 'en', rules: [] }));
    p.identity = { ...p.identity, display_name: { ar: '', en: 'Nour Shop' }, kind: 'shop', niche: 'Linen homewares', timezone: 'Europe/London' };
    p.offers = [{ id: 'main', kind: 'product', name: 'Linen throw', order_via: 'dm', url: '', price: '', facts: [], bullets: [], keyword: '', primary: true }];
    return p;
})();
const READY: CreatorProfile = (() => {
    const p = structuredClone(NO_HANDOFF);
    p.dm.handoff = { when: 'A refund', message: 'A person will reply.' };
    return p;
})();

let world: OnboardingWorld;
let agents: Map<string, Record<string, unknown>>;
let restoreSink: (() => void) | undefined;

beforeEach(() => {
    invalidateTenantCache();
    const previous = setLogSink(() => {});
    restoreSink = () => setLogSink(previous);
    world = installOnboardingWorld();
    setPlatformOwner(world.db, OWNER);
    agents = new Map();
    world.db.routes.push([/^SELECT is_active FROM ai_agents WHERE creator_id = \$1$/, ([id]) => ({ rows: agents.has(id) ? [{ is_active: agents.get(id)!.is_active }] : [] })]);
    world.db.routes.push([/^SELECT \* FROM ai_agents WHERE creator_id = \$1$/, ([id]) => ({ rows: agents.has(id) ? [{ ...agents.get(id)! }] : [] })]);
    // The upsert as Postgres runs it: a new row takes the inserted columns, an existing one only the columns the DO UPDATE SET list names.
    world.db.routes.push([/^INSERT INTO ai_agents /, (params, sql) => {
        const columns = /INSERT INTO ai_agents \(([^)]*)\)/.exec(sql)![1]!.split(',').map((c) => c.trim());
        const slots = /VALUES \((.*)\) ON CONFLICT/.exec(sql)![1]!.split(',').map((c) => c.trim());
        const inserted: Record<string, unknown> = {};
        columns.forEach((column, i) => {
            const param = /^\$(\d+)$/.exec(slots[i]!);
            inserted[column] = param ? params[Number(param[1]) - 1] : slots[i] === "''" ? '' : slots[i];
        });
        const id = inserted.creator_id as string;
        const existing = agents.get(id);
        if (!existing) {
            agents.set(id, { engine: 'gemini', gemini_fallback: true, sales_mode: 'off', sales_test_senders: [], model: 'gemini-2.5-flash', temperature: 0.7, ...inserted });
        } else {
            for (const assignment of /DO UPDATE SET (.*?) RETURNING/.exec(sql)![1]!.split(',')) {
                const [column, value] = assignment.split('=').map((s) => s.trim()) as [string, string];
                existing[column] = inserted[value.replace('EXCLUDED.', '')];
            }
        }
        return { rows: [{ ...agents.get(id)! }] };
    }]);
});

afterEach(() => {
    world.restore();
    restoreSink?.();
    invalidateTenantCache();
});

const finished = (profile: CreatorProfile = READY) => addNewcomer(world, throughJsonb(profile), { status: 'completed', filled_by: 'tenant', completed_at: new Date() });
const isGate = (reply: Reply): boolean => reply.status === 409 && reply.body?.code === 'PROFILE_INCOMPLETE';

describe('POST /settings/ai/active', () => {
    it('changes is_active and nothing else in the stored row, whichever way it goes', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED });
        const on = await run('post', '/settings/ai/active', { is_active: true });
        assert.equal(on.status, 200, JSON.stringify(on.body));
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED, is_active: true });
        const off = await run('post', '/settings/ai/active', { is_active: false });
        assert.equal(off.status, 200);
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED, is_active: false });
        assert.equal(off.body.is_active, false);
    });

    it('writes only is_active on conflict: the statement itself names no other column in its update list', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED });
        await run('post', '/settings/ai/active', { is_active: true });
        const insert = world.db.statements.find((s) => /^INSERT INTO ai_agents/.test(s.sql))!;
        assert.match(insert.sql, /DO UPDATE SET is_active = EXCLUDED\.is_active RETURNING \*$/);
    });

    it('creates the row of a tenant that has none, with the starter persona the screen shows and the columns\' defaults', async () => {
        finished();
        const off = await run('post', '/settings/ai/active', { is_active: false });
        assert.equal(off.status, 200, JSON.stringify(off.body));
        const row = agents.get(NEWCOMER)!;
        assert.equal(row.is_active, false);
        assert.equal(typeof row.system_prompt, 'string');
        assert.ok((row.system_prompt as string).length > 0);
        assert.equal(row.knowledge_base, '');
    });

    it('asks the agent gate when turning ON: a refusal is a 409 PROFILE_INCOMPLETE, writes nothing and leaves the switch off', async () => {
        finished(NO_HANDOFF);
        agents.set(NEWCOMER, { ...STORED });
        const reply = await run('post', '/settings/ai/active', { is_active: true });
        assert.ok(isGate(reply), JSON.stringify(reply.body));
        assert.equal(reply.body.agent, 'dm');
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED });
        assert.equal(world.db.statements.some((s) => /^INSERT INTO ai_agents/.test(s.sql)), false);
    });

    it('never asks for turning OFF, or ON when it was on already', async () => {
        finished(NO_HANDOFF);
        agents.set(NEWCOMER, { ...STORED, is_active: true });
        assert.equal(isGate(await run('post', '/settings/ai/active', { is_active: true })), false);
        assert.equal((await run('post', '/settings/ai/active', { is_active: false })).status, 200);
    });

    it('refuses a body that is not exactly true or false, before reading or writing anything', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED });
        for (const body of [{}, { is_active: 'true' }, { is_active: 1 }, { is_active: null }, undefined]) {
            const reply = await run('post', '/settings/ai/active', body);
            assert.equal(reply.status, 400, JSON.stringify(body));
        }
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED });
    });
});

describe('POST /settings/ai from a page that hides the engine controls (R1-A2)', () => {
    const save = (body: Record<string, unknown>, role: 'user' | 'platform_admin' = 'user') => run('post', '/settings/ai', { system_prompt: 'New prompt', knowledge_base: 'New knowledge', is_active: false, ...body }, NEWCOMER, role);

    it('keeps the stored model, temperature, engine and fallback when the body names none of them, and writes the texts and the switch', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED, is_active: false });
        const reply = await save({});
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED, system_prompt: 'New prompt', knowledge_base: 'New knowledge', is_active: false });
        const insert = world.db.statements.find((s) => /^INSERT INTO ai_agents/.test(s.sql))!;
        assert.doesNotMatch(insert.sql.slice(insert.sql.indexOf('DO UPDATE')), /model|temperature|engine|gemini_fallback/);
    });

    it('still writes the model and the temperature when the body names them: the platform admin\'s save is what it always was', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED, is_active: false });
        const reply = await save({ model: 'gemini-3.8-flash', temperature: 0.1, engine: 'gemini', gemini_fallback: true }, 'platform_admin');
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED, system_prompt: 'New prompt', knowledge_base: 'New knowledge', is_active: false, model: 'gemini-3.8-flash', temperature: 0.1, engine: 'gemini', gemini_fallback: true });
    });

    it('drops them from anyone else\'s save, a tab opened before the deploy included: the texts save, the engine stays', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED, is_active: false });
        const reply = await save({ model: 'gemini-3.8-flash', temperature: 0.1, engine: 'gemini', gemini_fallback: true });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(agents.get(NEWCOMER), { ...STORED, system_prompt: 'New prompt', knowledge_base: 'New knowledge', is_active: false });
    });

    it('answers with who answers after the save, so the status line repaints', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED, is_active: false });
        const reply = await save({ sales_mode: 'on' });
        assert.equal(reply.body.answering.salesMode, 'on');
        assert.equal(reply.body.answering.active, false);
    });
});

describe('GET /settings/ai: the resolved answering block', () => {
    it('is there for a stored row and for a tenant with none, and says whether the assistant is on', async () => {
        finished();
        agents.set(NEWCOMER, { ...STORED, is_active: true });
        const stored = await run('get', '/settings/ai');
        assert.equal(stored.status, 200);
        assert.equal(stored.body.answering.active, true);
        assert.equal(stored.body.answering.salesMode, 'test');
        assert.equal(stored.body.answering.testSenders, 1);
        assert.equal(stored.body.answering.engine, 'providers');
        agents.clear();
        const none = await run('get', '/settings/ai');
        // No row: nothing answers (`decideAgent` says `unconfigured`), whatever the screen's default switch shows.
        assert.equal(none.body.answering.configured, false);
        assert.equal(none.body.answering.active, false);
        assert.equal(none.body.answering.engine, 'gemini');
    });
});

describe('describeDmAnswering', () => {
    const route = async () => ({ provider: 'meta', model: 'muse-spark-1.3' });
    const row = { is_active: true, engine: 'gemini', gemini_fallback: true, sales_mode: 'on', sales_test_senders: [], model: 'gemini-2.5-flash' };

    it('names the route that writes the reply when the sales assistant is on, with the Gemini fallback', async () => {
        const a = await describeDmAnswering(row, route);
        assert.deepEqual(a, { configured: true, active: true, engine: 'gemini', salesMode: 'on', testSenders: null, usesLayer: true, label: 'Meta muse-spark-1.3', salesLabel: 'Meta muse-spark-1.3', routeFailed: false, fallback: 'gemini' });
    });

    it('names Gemini and its model, with no fallback to speak of, when the layer is not in use', async () => {
        const a = await describeDmAnswering({ ...row, sales_mode: 'off' }, async () => { throw new Error('must not be asked'); });
        assert.equal(a.usesLayer, false);
        assert.equal(a.label, 'gemini-2.5-flash');
        assert.equal(a.fallback, null);
    });

    it('in Test mode two answerers are named: the route for the listed senders, the engine for everyone else', async () => {
        const gemini = await describeDmAnswering({ ...row, sales_mode: 'test', sales_test_senders: ['111111'], engine: 'gemini' }, route);
        assert.equal(gemini.salesLabel, 'Meta muse-spark-1.3');
        assert.equal(gemini.label, 'gemini-2.5-flash');
        const providers = await describeDmAnswering({ ...row, sales_mode: 'test', sales_test_senders: ['111111'], engine: 'providers' }, route);
        assert.equal(providers.label, 'Meta muse-spark-1.3');
        const off = await describeDmAnswering({ ...row, sales_mode: 'off', engine: 'providers' }, route);
        assert.equal(off.salesLabel, null);
        assert.equal(off.label, 'Meta muse-spark-1.3');
    });

    it('counts the test senders only in Test mode, and says the fallback is off when it is', async () => {
        const a = await describeDmAnswering({ ...row, sales_mode: 'test', sales_test_senders: ['111111', '222222'], gemini_fallback: false }, route);
        assert.equal(a.testSenders, 2);
        assert.equal(a.fallback, null);
    });

    it('says the route cannot answer when the layer refuses (a fact), and leaves the label out when it fails otherwise (not knowing)', async () => {
        const refused = await describeDmAnswering(row, async () => { throw new AiError({ kind: 'no_provider', provider: 'meta', model: '', message: 'No AI provider is ready' }); });
        assert.equal(refused.routeFailed, true);
        assert.equal(refused.label, null);
        const unknown = await describeDmAnswering(row, async () => { throw new Error('db down'); });
        assert.equal(unknown.routeFailed, null);
        assert.equal(unknown.label, null);
    });

    it('is off when the row says so', async () => {
        assert.equal((await describeDmAnswering({ ...row, is_active: false }, route)).active, false);
    });
});
