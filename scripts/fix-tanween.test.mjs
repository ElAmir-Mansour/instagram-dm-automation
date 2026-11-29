/** scripts/fix-tanween.mjs: the rewrite is right, idempotent, and leaves the letter form alone. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { COPY_FILES, fixTanween } from './fix-tanween.mjs';
import { TANWEEN_FILES } from './check-register.mjs';

describe('fix-tanween', () => {
    it('moves the fathatan onto the letter before the alif', () => {
        assert.deepEqual(fixTanween('شكراً وأولاً'), { out: 'شكرًا وأولًا', n: 2 });
    });
    it('keeps a shadda in place: «ردّاً» becomes «ردًّا»', () => {
        assert.deepEqual(fixTanween('ردّاً'), { out: 'ردًّا', n: 1 });
    });
    it('is idempotent, and leaves other tanween alone', () => {
        const once = fixTanween('جداً، ومساءً، وجزءًا').out;
        assert.equal(once, 'جدًا، ومساءً، وجزءًا');
        assert.equal(fixTanween(once).n, 0);
    });
    it('covers the pages, the Eid page and every public page, and the guard reads the same list', () => {
        for (const f of ['dashboard/js/pages/analytics.js', 'dashboard/js/pages/growth.js', 'dashboard/eid.html', 'public/privacy.html', 'public/landing.html']) {
            assert.ok(COPY_FILES.includes(f), f);
        }
        assert.deepEqual(COPY_FILES, TANWEEN_FILES);
    });
    it('leaves none in any of those files, and a second pass changes nothing', () => {
        for (const f of COPY_FILES) {
            const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
            assert.equal(fixTanween(text).n, 0, f);
        }
    });
});
