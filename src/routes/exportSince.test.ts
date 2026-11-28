/**
 * The Log's CSV export honours `since` (LOG-1): "Export 23" holds the 23 rows the date chip shows. The handler is pulled off the router
 * and run against a stubbed `pool.query`; what is asserted is the SQL and its bound parameters. Nothing reaches Postgres.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { pool } from '../config/db.js';
import { createDownloadToken } from '../middleware/auth.js';
import { setLogSink } from '../utils/log.js';
import apiRouter, { exportScopeFor } from './api.js';

const TENANT = '11111111-1111-4111-8111-111111111111';

let restoreSink: (() => void) | undefined;
const savedEnv = { password: process.env.DASHBOARD_PASSWORD, secret: process.env.META_APP_SECRET };
const putEnv = (key: string, value: string | undefined): void => {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
};
before(() => {
    const previous = setLogSink(() => {});
    restoreSink = () => setLogSink(previous);
    process.env.DASHBOARD_PASSWORD = 'dashboard-password';
    process.env.META_APP_SECRET = 'meta-app-secret';
});
after(() => {
    restoreSink?.();
    putEnv('DASHBOARD_PASSWORD', savedEnv.password);
    putEnv('META_APP_SECRET', savedEnv.secret);
});

async function exportWith(query: Record<string, unknown>) {
    const stack = (apiRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } }> }).stack;
    const layer = stack.find((l) => l.route?.path === '/interactions/export' && l.route.methods.get);
    assert.ok(layer, 'GET /interactions/export must be mounted');
    const handle = layer!.route!.stack[layer!.route!.stack.length - 1]!.handle;
    const res = {
        statusCode: 200, body: null as unknown,
        status(code: number) { this.statusCode = code; return this; },
        json(payload: unknown) { this.body = payload; return this; },
        setHeader() { return this; },
        send(payload: unknown) { this.body = payload; return this; },
    };
    const sent: Array<{ sql: string; params: unknown[] }> = [];
    const original = pool.query;
    (pool as unknown as { query: unknown }).query = async (sql: string, params: unknown[] = []) => {
        sent.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
        return { rows: [], rowCount: 0 };
    };
    try {
        const dl = `${TENANT}~${createDownloadToken(exportScopeFor(TENANT))}`;
        await handle({ query: { dl, ...query }, params: {}, body: {}, headers: {} }, res, () => {});
    } finally {
        (pool as unknown as { query: unknown }).query = original;
    }
    return { res, sent };
}

describe('GET /interactions/export?since=', () => {
    it('narrows the rows to the window, with the instant bound as a parameter', async () => {
        const { res, sent } = await exportWith({ since: '2026-11-21T22:30:00.000Z', outcome: 'actionable' });
        assert.equal(res.statusCode, 200);
        assert.equal(sent.length, 1);
        assert.match(sent[0]!.sql, /i\.timestamp >= \$\d+::timestamptz/);
        assert.ok(sent[0]!.params.includes('2026-11-21T22:30:00.000Z'));
        assert.ok(!sent[0]!.sql.includes('2026-11-21'), 'the value is bound, never interpolated');
    });

    it('without since the log is not narrowed by time', async () => {
        const { res, sent } = await exportWith({});
        assert.equal(res.statusCode, 200);
        assert.doesNotMatch(sent[0]!.sql, /i\.timestamp >=/);
    });

    it('refuses a since that is not a date-time, and runs no query', async () => {
        for (const bad of ['yesterday', '2026-02-31', "1; DROP TABLE interactions", 'x'.repeat(60)]) {
            const { res, sent } = await exportWith({ since: bad });
            assert.equal(res.statusCode, 400, bad);
            assert.deepEqual(sent, [], 'no query for a refused value');
        }
    });
});
