/**
 * What the knowledge base accepts and how it names things (types.ts), and its platform limits (settings.ts).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePlatformSettings } from './settings.js';
import { isKbKey, kbFileType, kbStorageKey, KB_DEFAULT_BUDGET_MB, KB_DEFAULT_UPLOAD_CAP_MB, KB_MAX_BUDGET_MB, KB_MAX_UPLOAD_CAP_MB } from './types.js';

describe('kbFileType: the types K1 reads', () => {
    it('accepts .txt and .md (and .markdown), by extension, whatever case', () => {
        assert.deepEqual(kbFileType('notes.txt', 'text/plain'), { kind: 'txt', mime: 'text/plain' });
        assert.deepEqual(kbFileType('NOTES.TXT', 'text/plain; charset=utf-8'), { kind: 'txt', mime: 'text/plain' });
        assert.deepEqual(kbFileType('guide.md', 'text/markdown'), { kind: 'md', mime: 'text/markdown' });
        assert.deepEqual(kbFileType('guide.markdown', 'text/x-markdown'), { kind: 'md', mime: 'text/markdown' });
        assert.deepEqual(kbFileType('دليل الدورات.md', ''), { kind: 'md', mime: 'text/markdown' });
    });

    it('accepts the generic types a browser sends for a file it cannot name: the extension decides, the bytes are checked when read', () => {
        assert.deepEqual(kbFileType('guide.md', 'application/octet-stream'), { kind: 'md', mime: 'text/markdown' });
        assert.deepEqual(kbFileType('notes.txt', ''), { kind: 'txt', mime: 'text/plain' });
        assert.deepEqual(kbFileType('guide.md', 'text/plain'), { kind: 'md', mime: 'text/markdown' });
    });

    it('refuses every other type, a missing extension, a type that contradicts the extension, and anything that is not a name', () => {
        for (const [name, mime] of [
            ['plan.pdf', 'application/pdf'], ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['a.pptx', ''], ['a.csv', 'text/csv'],
            ['a.srt', ''], ['a.vtt', 'text/vtt'], ['a.html', 'text/html'], ['a.exe', 'application/octet-stream'], ['a.txt.exe', 'text/plain'], ['notes', 'text/plain'],
            ['notes.', 'text/plain'], ['pic.txt', 'image/png'], ['a.md', 'text/html'],
        ] as Array<[string, string]>) assert.equal(kbFileType(name, mime), null, `${name} ${mime}`);
        for (const bad of [null, undefined, 42, {}, ['a.txt']]) assert.equal(kbFileType(bad, 'text/plain'), null);
    });
});

describe('kbStorageKey', () => {
    it('is kb/<workspace>/<document>/v<version>, lower case, and names no file', () => {
        assert.equal(kbStorageKey('AAAA1111-1111-4111-8111-111111111111', 'BBBB2222-2222-4222-8222-222222222222', 3), 'kb/aaaa1111-1111-4111-8111-111111111111/bbbb2222-2222-4222-8222-222222222222/v3');
        assert.equal(isKbKey(kbStorageKey('a', 'b', 1)), true);
    });
});

describe('the platform limits (kb.platform)', () => {
    it('are 25 MB a file and 250 MB of the database when nothing is saved, and when what is saved cannot be read', () => {
        for (const raw of [null, '', 'not json', '[]', '"x"', '{}', '{"upload_cap_mb":"big"}', '{"budget_mb":-5}', '{"upload_cap_mb":0}']) {
            assert.deepEqual(parsePlatformSettings(raw), { uploadCapMb: KB_DEFAULT_UPLOAD_CAP_MB, budgetMb: KB_DEFAULT_BUDGET_MB }, String(raw));
        }
    });

    it('take whole megabytes from a saved row, and never pass their ceilings (100 MB a file, 400 MB of a 500 MB database)', () => {
        assert.deepEqual(parsePlatformSettings('{"upload_cap_mb": 10.9, "budget_mb": 120}'), { uploadCapMb: 10, budgetMb: 120 });
        assert.deepEqual(parsePlatformSettings('{"upload_cap_mb": 5000, "budget_mb": 5000}'), { uploadCapMb: KB_MAX_UPLOAD_CAP_MB, budgetMb: KB_MAX_BUDGET_MB });
    });
});
