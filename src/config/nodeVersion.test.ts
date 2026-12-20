/**
 * The Node major version agrees in .nvmrc, package.json engines and CI.
 *
 * Production and CI run Node 24, and package.json pins it in engines. The .nvmrc file lets nvm and fnm pick the same
 * major version for a local copy. This test fails when the three disagree, so a move to the next major version has to
 * change all three together.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

function majorVersion(value: string, source: string): string {
    const match = /(\d+)/.exec(value);
    assert.ok(match, `${source} does not name a Node major version`);
    return match[1]!;
}

describe('Node version', () => {
    it('agrees in .nvmrc, package.json engines and CI', () => {
        const nvmrc = majorVersion(readFileSync('.nvmrc', 'utf8'), '.nvmrc');
        const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as { engines?: { node?: string } };
        assert.ok(packageJson.engines?.node, 'package.json does not name a Node version in engines');
        const engines = majorVersion(packageJson.engines.node, 'package.json engines.node');
        const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
        const ciMatch = /node-version:\s*'?(\d+)/.exec(ci);
        assert.ok(ciMatch, 'CI does not name a Node version');
        assert.equal(nvmrc, engines, '.nvmrc and package.json engines.node disagree on the Node major version');
        assert.equal(ciMatch[1], engines, 'CI node-version and package.json engines.node disagree on the Node major version');
    });
});
