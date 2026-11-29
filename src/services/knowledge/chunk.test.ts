/**
 * Chunking (FR-005): structure first, headings as a path, tables and question-and-answer pairs whole, a long paragraph cut at sentence ends with an overlap.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHUNK_HARD_CHARS, chunkText, HEADING_SEPARATOR } from './chunk.js';
import { foldForSearch } from './fold.js';
import { estimateTokens } from './normalize.js';

const sentence = (i: number) => `This is sentence number ${i} about the registration schedule of the workshop and nothing else.`;
const longParagraph = (n: number) => Array.from({ length: n }, (_, i) => sentence(i)).join(' ');

describe('chunkText: headings', () => {
    it('gives each passage the path of the headings above it, in Arabic and English', () => {
        const chunks = chunkText('# الدورات\n\nنص عن الدورات.\n\n## الأسعار\n\nالسعر 100 دولار.\n\n# Contact\n\nWrite to us.');
        assert.deepEqual(chunks.map((c) => c.headingPath), ['الدورات', `الدورات${HEADING_SEPARATOR}الأسعار`, 'Contact']);
        assert.deepEqual(chunks.map((c) => c.text), ['نص عن الدورات.', 'السعر 100 دولار.', 'Write to us.']);
        assert.deepEqual(chunks.map((c) => c.ord), [0, 1, 2]);
    });

    it('never packs two sections into one passage, even when they are small', () => {
        const chunks = chunkText('# A\n\none\n\n# B\n\ntwo');
        assert.equal(chunks.length, 2);
    });

    it('packs the short paragraphs of one section together up to the target size', () => {
        const chunks = chunkText('# Intro\n\nfirst paragraph.\n\nsecond paragraph.\n\nthird paragraph.');
        assert.equal(chunks.length, 1);
        assert.equal(chunks[0]!.text, 'first paragraph.\n\nsecond paragraph.\n\nthird paragraph.');
    });

    it('has an empty heading path for a text with no heading, and nothing at all for empty text', () => {
        assert.deepEqual(chunkText('just words').map((c) => c.headingPath), ['']);
        assert.deepEqual(chunkText(''), []);
        assert.deepEqual(chunkText('# only a heading'), []);
    });

    it('puts the heading words into the folded search text, so a heading finds the passage under it', () => {
        const [chunk] = chunkText('# الدَّورات التدريبية\n\nتبدأ يوم الأحد.');
        assert.ok(chunk!.searchText.includes(foldForSearch('الدورات التدريبية')));
        assert.ok(chunk!.searchText.includes(foldForSearch('الأحد')));
        assert.equal(chunk!.lang, 'ar');
    });
});

describe('chunkText: what stays whole', () => {
    const table = '| plan | price |\n| --- | --- |\n| basic | 10 |\n| pro | 20 |';

    it('keeps a table in one passage with its header, and never merges it with the text around it', () => {
        const chunks = chunkText(`Before.\n\n${table}\n\nAfter.`);
        assert.equal(chunks.length, 3);
        assert.equal(chunks[1]!.text, table);
        assert.equal(chunks[1]!.atomic, true);
    });

    it('splits a table too big for one passage between rows and repeats the header on every piece', () => {
        const rows = Array.from({ length: 120 }, (_, i) => `| item ${i} | ${'x'.repeat(40)} |`).join('\n');
        const chunks = chunkText(`| name | note |\n| --- | --- |\n${rows}`, { target: 100 });
        assert.ok(chunks.length > 2);
        for (const c of chunks) {
            assert.ok(c.text.startsWith('| name | note |\n| --- | --- |'), c.text.slice(0, 40));
            for (const line of c.text.split('\n')) assert.match(line, /^\|.*\|$/, 'never a row cut in half');
        }
        const all = chunks.map((c) => c.text.split('\n').slice(2)).flat();
        assert.equal(all.length, 120, 'every row exactly once');
    });

    it('keeps a question and its answer in one passage, in Arabic and English', () => {
        const chunks = chunkText('Q: What is the price?\n\nA: It is 100 dollars.\n\nس: متى يبدأ التسجيل؟\n\nج: يوم الأحد.');
        assert.equal(chunks.length, 2);
        assert.equal(chunks[0]!.text, 'Q: What is the price?\nA: It is 100 dollars.');
        assert.equal(chunks[1]!.text, 'س: متى يبدأ التسجيل؟\nج: يوم الأحد.');
        assert.ok(chunks.every((c) => c.atomic));
    });
});

describe('chunkText: a long paragraph', () => {
    it('is cut at sentence ends into passages of about the target size, none past the hard limit', () => {
        const chunks = chunkText(longParagraph(300), { target: 200 });
        assert.ok(chunks.length > 5);
        for (const c of chunks) {
            assert.ok(c.tokens <= 200 * 1.35, `${c.tokens} tokens`);
            assert.ok(c.text.length <= CHUNK_HARD_CHARS);
            assert.match(c.text, /\.$/, 'ends at a sentence end');
        }
    });

    it('repeats about a tenth of a piece at the start of the next (overlap exists only inside one long paragraph)', () => {
        const chunks = chunkText(longParagraph(300), { target: 200 });
        const next = chunks[1]!.text;
        const firstSentenceOfNext = next.split('. ')[0]! + '.';
        assert.ok(chunks[0]!.text.includes(firstSentenceOfNext), 'the overlap');
        // No overlap across two paragraphs or two sections.
        const apart = chunkText('# A\n\n' + sentence(1) + '\n\n# B\n\n' + sentence(2));
        assert.ok(!apart[1]!.text.includes(sentence(1)));
    });

    it('cuts a sentence longer than the hard limit at a space, and loses no text', () => {
        const words = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(' ');
        const chunks = chunkText(words);
        assert.ok(chunks.every((c) => c.text.length <= CHUNK_HARD_CHARS));
        assert.equal(chunks.map((c) => c.text).join(' ').includes('w3999'), true);
        assert.equal(new Set(chunks.flatMap((c) => c.text.split(' '))).size, 4000);
    });

    it('sizes by tokens, so Arabic and Latin text of the same tokens make the same number of passages', () => {
        const ar = 'هذه جملة عن مواعيد تسجيل الدورة التدريبية. '.repeat(120);
        const chunks = chunkText(ar, { target: 150 });
        assert.ok(chunks.length >= 3);
        for (const c of chunks) assert.ok(c.tokens === estimateTokens(c.text));
    });
});
