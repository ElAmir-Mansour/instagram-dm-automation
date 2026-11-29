/**
 * Folding and the words of a question (FR-020, FR-021): the index and the query go through ONE function, so a word is found whichever way it was spelt.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { foldForSearch, queryTerms, QUERY_MAX_TERMS, tsQueryText } from './fold.js';

describe('foldForSearch', () => {
    it('folds the alef and hamza forms, alef maksura, tashkeel and tatweel, and keeps teh marbuta (the stemmer strips it itself)', () => {
        assert.equal(foldForSearch('أَحْمَد'), 'احمد');
        assert.equal(foldForSearch('إسلام آمن'), 'اسلام امن');
        assert.equal(foldForSearch('مدرسة'), 'مدرسة', 'ة is NOT folded into ه: «الدوره» does not stem on Postgres, «الدورة» does (knowledge.pg.test.ts)');
        assert.equal(foldForSearch('على'), 'علي');
        assert.equal(foldForSearch('تـــم'), 'تم');
    });

    it('turns Arabic-Indic and Persian digits into Latin digits, so «٢٠٢٦» is found by 2026', () => {
        assert.equal(foldForSearch('سنة ٢٠٢٦'), 'سنة 2026');
        assert.equal(foldForSearch('۱۲۳۴'), '1234');
    });

    it('turns presentation forms (what a PDF holds) into ordinary letters', () => {
        assert.equal(foldForSearch('ﻣﺮﺣﺒﺎ'), foldForSearch('مرحبا'));
    });

    it('lowercases Latin text and is empty for anything that is not text', () => {
        assert.equal(foldForSearch('Workshop PRICE'), 'workshop price');
        assert.equal(foldForSearch(undefined), '');
        assert.equal(foldForSearch(42), '');
        assert.equal(foldForSearch(''), '');
    });

    it('is the same function for a spelling with and without the marks (what makes index and query meet)', () => {
        assert.equal(foldForSearch('الدَّورة'), foldForSearch('الدورة'));
        assert.equal(foldForSearch('أَحْمَد'), foldForSearch('احمد'));
    });
});

describe('queryTerms', () => {
    it('keeps the content words of an Arabic question and drops the question words and function words', () => {
        assert.deepEqual(queryTerms('ما هي مواعيد التسجيل في دورة البرمجة؟'), ['مواعيد', 'التسجيل', 'دورة', 'البرمجة']);
    });

    it('drops the dialect question words too, so a dialect question keeps its content', () => {
        assert.deepEqual(queryTerms('امتى بيبدأ التسجيل في الدورة؟'), ['بيبدا', 'التسجيل', 'الدورة']);
    });

    it('keeps the content words of an English question', () => {
        assert.deepEqual(queryTerms('What are the prices of the workshop?'), ['prices', 'workshop']);
    });

    it('keeps each word once, in the order asked, and numbers as words', () => {
        assert.deepEqual(queryTerms('price price 2026 Price'), ['price', '2026']);
    });

    it('is empty for a question with no letters or digits, an emoji, a link alone, or only stopwords', () => {
        assert.deepEqual(queryTerms('؟؟'), []);
        assert.deepEqual(queryTerms('🙂🙂'), []);
        assert.deepEqual(queryTerms('what is the'), []);
        assert.deepEqual(queryTerms(null), []);
    });

    it('cuts a very long question and caps the words', () => {
        const long = Array.from({ length: 200 }, (_, i) => `كلمه${String.fromCharCode(0x0627 + (i % 20))}${'ب'.repeat(1 + (i % 7))}${i}`).join(' ');
        assert.ok(queryTerms(long).length <= QUERY_MAX_TERMS);
        assert.deepEqual(queryTerms('x'.repeat(5000)).length, 1);
    });
});

describe('tsQueryText', () => {
    it('joins the words with `or`', () => {
        assert.equal(tsQueryText(['مواعيد', 'تسجيل']), 'مواعيد or تسجيل');
        assert.equal(tsQueryText([]), '');
    });

    it('lets nothing a person typed be an operator: only letters and digits go in', () => {
        assert.equal(tsQueryText(['a', "b'c", 'd & e', '-f', '"g"', 'h)', 'x:*']), 'a');
        // ...and queryTerms never produces such a term in the first place.
        assert.deepEqual(queryTerms('price & (cost) -free "exact" a|b'), ['price', 'cost', 'free', 'exact']);
    });
});
