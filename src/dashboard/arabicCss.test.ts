// Arabic on the reading edge, 13 px small text, and targets that are never thin (RESULTS-L4, R1-X7).
// Each rule is pinned by reading the stylesheets: the dashboard has no build step and no layout engine in tests.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('dashboard/css/styles.css', 'utf8');
const tokens = readFileSync('dashboard/css/tokens.css', 'utf8');

/** The declarations of the single rule whose selector line is exactly `selector`. */
function rule(source: string, selector: string): string {
    const re = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm');
    const m = re.exec(source);
    assert.ok(m, `a rule for ${selector}`);
    return m![1]!;
}

describe('Arabic numbers on the reading edge (RESULTS-L4)', () => {
    it('stat values keep plaintext (so "74%" stays whole) and sit on the right in RTL', () => {
        assert.match(rule(css, '.stat-value'), /unicode-bidi: plaintext/);
        assert.match(css, /html\[dir='rtl'\] \.stat-value \{ text-align: right; \}/);
    });
    it('the RTL rule comes after the base rule, so it wins at equal weight', () => {
        assert.ok(css.indexOf("html[dir='rtl'] .stat-value") > css.indexOf('\n.stat-value {'));
    });
    it('the comment no longer claims plaintext keeps digits on the reading edge', () => {
        assert.doesNotMatch(css, /while the block stays on the reading edge/);
    });
    it('the competitor figures, which copy the pattern, are on the right too', () => {
        assert.match(css, /html\[dir='rtl'\] \.growth-competitor-stats dd \{ text-align: right; \}/);
    });
});

describe('small Arabic text is 13 px (R1-X7)', () => {
    it('--fs-100 is 12 px by default and 13 px on an Arabic root', () => {
        assert.match(tokens, /--fs-100: 0\.75rem;/);
        assert.match(tokens, /:root:lang\(ar\) \{ --fs-100: 0\.8125rem; \}/);
    });
    it('the Arabic rule comes after the base token, so it wins', () => {
        assert.ok(tokens.indexOf(':root:lang(ar)') > tokens.indexOf('--fs-100: 0.75rem;'));
    });
    it('index.html starts on lang="ar", so the selector matches before the script runs', () => {
        assert.match(readFileSync('dashboard/index.html', 'utf8'), /<html lang="ar" dir="rtl">/);
    });
});

describe('targets are never thin (R1-X7)', () => {
    it('.btn and .icon-button have a 44 px minimum inline size', () => {
        assert.match(rule(css, '.btn'), /min-inline-size: var\(--tap-target\)/);
        assert.match(rule(css, '.icon-button'), /min-inline-size: var\(--tap-target\)/);
        assert.match(tokens, /--tap-target: 44px;/);
    });
    it('the Log date chips keep their tight fit: no inline floor at 480 px and below', () => {
        assert.match(css, /\.activity-range \.btn \{ min-inline-size: 0; \}/);
    });
    it('.msg-attachment-link is 44 x 44', () => {
        const r = rule(css, '.msg-attachment-link');
        assert.match(r, /min-block-size: var\(--tap-target\)/);
        assert.match(r, /min-inline-size: var\(--tap-target\)/);
    });
    it('a switch keeps a 46 x 26 track and gets a 44 px hit area through ::after', () => {
        assert.match(rule(css, '.switch'), /width: 46px; height: 26px/);
        const m = /\.switch-track::after \{ content: ''; position: absolute; inset-block: -(\d+)px; inset-inline: 0; \}/.exec(css);
        assert.ok(m, 'the hit-area pseudo-element');
        assert.ok(26 + 2 * Number(m![1]) >= 44, 'tall enough');
    });
    it('every summary is at least 44 px high', () => {
        assert.match(rule(css, 'summary'), /min-block-size: var\(--tap-target\)/);
    });
});
