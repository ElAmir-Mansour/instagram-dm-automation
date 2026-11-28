/** scripts/fix-tanween.mjs: the rewrite is right, idempotent, and leaves the letter form alone. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixTanween } from './fix-tanween.mjs';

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
});
