/**
 * Reading text (FR-004): bytes that are not text are refused; text is made clean, the same from every source; the language and size are told from the letters.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeText, detectLang, estimateTokens, normalizeText, NotTextError } from './normalize.js';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('decodeText', () => {
    it('decodes UTF-8, Arabic included, and drops a byte order mark', () => {
        assert.equal(decodeText(bytes('مرحبا Hello')), 'مرحبا Hello');
        assert.equal(decodeText(Uint8Array.from([0xEF, 0xBB, 0xBF, 0x61])), 'a');
    });

    it('refuses a binary file (a NUL byte), bytes that are not UTF-8, and nothing at all', () => {
        assert.throws(() => decodeText(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01])), (e: unknown) => e instanceof NotTextError && e.reason === 'binary');
        assert.throws(() => decodeText(Uint8Array.from([0xFF, 0xFE, 0xFA, 0x41])), (e: unknown) => e instanceof NotTextError && e.reason === 'encoding');
        assert.throws(() => decodeText(new Uint8Array(0)), (e: unknown) => e instanceof NotTextError && e.reason === 'empty');
    });

    it('never returns text with replacement characters in it (a legacy Windows-1256 file is refused, not indexed as garbage)', () => {
        const windows1256 = Uint8Array.from([0xE3, 0xD1, 0xCD, 0xC8, 0xC7]); // «مرحبا» in Windows-1256: not valid UTF-8
        assert.throws(() => decodeText(windows1256), NotTextError);
    });
});

describe('normalizeText', () => {
    it('makes one kind of line end and tidy spaces, and at most one blank line in a row', () => {
        assert.equal(normalizeText('a\r\nb\r\n\r\n\r\n\r\nc  \t d'), 'a\nb\n\nc d');
    });

    it('removes zero-width, direction-changing and control characters, so what is seen is what is indexed', () => {
        assert.equal(normalizeText('pa​ss‮word⁦x⁩\u0007﻿'), 'passwordx');
    });

    it('keeps the two joiners an Arabic or Persian word needs', () => {
        assert.equal(normalizeText('می‌خواهم'), 'می‌خواهم');
    });

    it('turns presentation forms into letters and no-break spaces into spaces (NFKC)', () => {
        assert.equal(normalizeText('ﻣﺮﺣﺒﺎ x'), 'مرحبا x');
    });

    it('is empty for anything that is not a string', () => {
        assert.equal(normalizeText(undefined), '');
        assert.equal(normalizeText(7), '');
        assert.equal(normalizeText('   \n  '), '');
    });
});

describe('detectLang and estimateTokens', () => {
    it('tells Arabic, English and mixed text by their letters', () => {
        assert.equal(detectLang('مواعيد التسجيل في الدورة'), 'ar');
        assert.equal(detectLang('Registration opens on Sunday'), 'en');
        assert.equal(detectLang('تعلم Python وتطبيق REST على الخادم'), 'mixed');
        assert.equal(detectLang('2026 ... 12'), 'en');
    });

    it('estimates about 400 tokens for 1,440 Arabic or 1,600 Latin characters (the plan\'s ratios)', () => {
        assert.ok(Math.abs(estimateTokens('ب'.repeat(1440)) - 400) <= 1);
        assert.ok(Math.abs(estimateTokens('a'.repeat(1600)) - 400) <= 1);
        assert.equal(estimateTokens(''), 0);
        assert.equal(estimateTokens('a'), 1);
    });
});
