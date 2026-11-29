/**
 * The personal-data scan (FR-006): counts and keyed hashes, never values; each kind by its own rule; no false alarm at an ordinary number.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeScans, scanPii, type PiiKind } from './pii.js';

/** A stand-in for `personKey` that shows what it was given, so a test can read the normalised value that was keyed. */
const key = (normalised: string) => `K(${normalised})`;
const scan = (text: string) => scanPii(text, key);
const counts = (text: string) => scan(text).counts;

describe('scanPii: each kind', () => {
    it('finds an email, once however often it is repeated, and lowercases it', () => {
        const out = scan('Write to Sami@Example.COM or sami@example.com, or admin@example.org.');
        assert.deepEqual(out.counts, { email: 2 });
        assert.deepEqual(out.keys.sort(), ['email:K(admin@example.org)', 'email:K(sami@example.com)']);
    });

    it('finds Egyptian mobiles written three ways as ONE number', () => {
        const out = scan('اتصل على 01012345678 أو +20 101 234 5678 أو 0020 10 1234 5678');
        assert.deepEqual(out.counts, { phone: 1 });
        assert.deepEqual(out.keys, ['phone:K(201012345678)']);
    });

    it('finds a Saudi mobile with and without the country code, as one number', () => {
        const out = scan('جوال 0551234567 و +966 55 123 4567');
        assert.deepEqual(out.counts, { phone: 1 });
        assert.deepEqual(out.keys, ['phone:K(966551234567)']);
    });

    it('reads Arabic-Indic digits: «٠١٠١٢٣٤٥٦٧٨» is the same number as 01012345678', () => {
        assert.deepEqual(scan('رقمي ٠١٠١٢٣٤٥٦٧٨').keys, ['phone:K(201012345678)']);
    });

    it('finds an international number with a plus and a national one written with separators', () => {
        assert.deepEqual(counts('Call +44 20 7946 0958 today'), { phone: 1 });
        assert.deepEqual(counts('Office (02) 3456-7890'), { phone: 1 });
    });

    it('finds an Egyptian national id (a real date, a governorate code) and not a lookalike', () => {
        assert.deepEqual(counts('الرقم القومي 29001011234567'), { national_id_eg: 1 });
        assert.deepEqual(counts('29013321234567'), {}, 'month 13 is not a date');
        assert.deepEqual(counts('29001019934567'), {}, 'governorate 99 does not exist');
        assert.deepEqual(counts('49001011234567'), {}, 'century digit 4');
    });

    it('finds a Saudi national id or iqama by its check digit', () => {
        assert.deepEqual(counts('الهوية 1000000008'), { national_id_sa: 1 });
        assert.deepEqual(counts('الهوية 1000000009'), {}, 'wrong check digit');
        assert.deepEqual(counts('3000000008'), {}, 'must start with 1 or 2');
    });

    it('finds a card number by the Luhn check, with spaces or dashes, and not a number that fails it', () => {
        assert.deepEqual(counts('card 4111 1111 1111 1111'), { card: 1 });
        assert.deepEqual(counts('card 4111-1111-1111-1111'), { card: 1 });
        assert.deepEqual(counts('card 4111 1111 1111 1112'), {});
    });

    it('finds an IBAN by mod 97, with the length of its country', () => {
        assert.deepEqual(counts('IBAN SA03 8000 0000 6080 1016 7519'), { iban: 1 });
        assert.deepEqual(counts('EG380019000500000000263180002'), { iban: 1 });
        assert.deepEqual(counts('SA03 8000 0000 6080 1016 7518'), {}, 'wrong check digits: not an IBAN, and its groups are not taken for a card or a phone');
        assert.deepEqual(counts('iban SA0380000000608010167519 and 1000 0000 08'), { iban: 1 }, 'the IBAN is the longest valid prefix, not the words after it');
        assert.deepEqual(counts('EG38001900050000000026318000'), {}, 'an Egyptian IBAN is 29 characters');
    });
});

describe('scanPii: no false alarms, no double counting', () => {
    it('leaves ordinary numbers alone: years, prices, page numbers, versions, ids of other lengths', () => {
        assert.deepEqual(counts('In 2026 the workshop costs 1500 EGP, see page 12, version 3.4.5, order 123456, 12,500.75'), {});
        assert.deepEqual(counts('Reference 1234567 and 98765432 and 0.5'), {});
    });

    it('counts a stretch of text once: a 14-digit id that passes Luhn is an id, not also a card', () => {
        const id = '29001011234567';
        assert.deepEqual(counts(id), { national_id_eg: 1 });
        // A 16-digit card number that contains a valid-looking phone pattern is a card only.
        assert.deepEqual(counts('4111111111111111'), { card: 1 });
    });

    it('counts distinct values, not occurrences, and merges the passages of one document by key', () => {
        const into = { counts: {} as Partial<Record<PiiKind, number>>, keys: new Set<string>() };
        mergeScans(into, scan('sami@example.com and 01012345678'));
        mergeScans(into, scan('again sami@example.com and a new one lena@example.com'));
        assert.deepEqual(into.counts, { email: 2, phone: 1 });
        assert.equal(into.keys.size, 3);
    });

    it('is empty for text with nothing in it, and for anything that is not text', () => {
        assert.deepEqual(scan('Registration opens on Sunday.'), { counts: {}, keys: [] });
        assert.deepEqual(scanPii(undefined, key), { counts: {}, keys: [] });
        assert.deepEqual(scanPii(42, key), { counts: {}, keys: [] });
    });
});

describe('scanPii: values never leave', () => {
    it('returns counts and KEYED values only: the raw number or address is nowhere in what it returns', () => {
        const text = 'Contact sami@example.com, phone 01012345678, id 29001011234567, card 4111111111111111, iban SA0380000000608010167519, residence 1000000008.';
        // The real key function (HMAC) is used here: the raw values must not appear in its output.
        process.env['TOKEN_ENCRYPTION_KEY'] ??= 'a'.repeat(64);
        const out = scanPii(text);
        const json = JSON.stringify(out);
        for (const raw of ['sami@example.com', '01012345678', '1012345678', '29001011234567', '4111111111111111', 'SA0380000000608010167519', '1000000008']) {
            assert.equal(json.includes(raw), false, raw);
        }
        assert.deepEqual(Object.keys(out.counts).sort(), ['card', 'email', 'iban', 'national_id_eg', 'national_id_sa', 'phone']);
        for (const k of out.keys) assert.match(k, /^[a-z_]+:[0-9a-f]{64}$/);
    });
});
