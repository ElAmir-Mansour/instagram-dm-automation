/**
 * An in-app link `#/<page>/<sub>` only works for a page that takes a sub-path. The dashboard's routes are flat (`#/ads_proposals`), so
 * `#/ads/proposals` opened nothing (TST-1). Only Help takes a sub-path (`#/help/<article>`).
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';

const TAKES_SUBPATH = new Set(['help']);

describe('in-app links name a real route', () => {
    it('no href="#/<page>/…" outside the pages that take a sub-path', () => {
        const files = [
            'dashboard/index.html',
            ...readdirSync('dashboard/js').filter((f) => f.endsWith('.js')).map((f) => `dashboard/js/${f}`),
            ...readdirSync('dashboard/js/pages').filter((f) => f.endsWith('.js')).map((f) => `dashboard/js/pages/${f}`),
        ];
        const bad: string[] = [];
        for (const file of files) {
            const source = readFileSync(file, 'utf8');
            for (const m of source.matchAll(/href="#\/([a-z_]+)\/[^"]*"/g)) if (!TAKES_SUBPATH.has(m[1]!)) bad.push(`${file}: ${m[0]}`);
        }
        assert.deepEqual(bad, []);
    });
});
