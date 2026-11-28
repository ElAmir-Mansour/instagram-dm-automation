// The Log's date chips on a phone (LOG-1 follow-up): sized to their content, the strip pushed the filter card 23 px past a 375 px
// screen (measured live on 28 Nov). On a phone it takes its own line and its width does not count toward the filter bar's.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('dashboard/css/styles.css', 'utf8');

describe('the Log date chips on a phone', () => {
    it('are contained inside a max-width 768 px block, after the base rule, so the strip cannot widen the card', () => {
        const base = css.indexOf('.activity-range { inline-size: max-content;');
        assert.ok(base > -1, 'the base rule');
        const phone = css.indexOf('.activity-range { contain: inline-size; flex: 1 0 100%;');
        assert.ok(phone > base, 'the phone rule comes after the base rule (a later base rule would win at the same specificity)');
        const opened = css.lastIndexOf('@media (max-width: 768px) {', phone);
        assert.ok(opened > base && !css.slice(opened, phone).includes('\n}\n'), 'inside the 768 px block');
        assert.equal(css.indexOf('.activity-range {', phone + 1), -1, 'no later rule for the strip overrides it');
    });

    it('fit all five chips at 480 px and below, with 8 px sides', () => {
        assert.match(css, /@media \(max-width: 480px\) \{\s*\/\*[^*]*\*\/\s*\.activity-range \.btn \{ padding-inline: var\(--space-2\); \}/);
    });
});
