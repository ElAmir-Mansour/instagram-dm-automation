/**
 * The personal-data scan (FR-006, plan §4). Pure: it takes text and a keying function and returns COUNTS and keyed hashes. A value never leaves this function: not into a
 * log, an audit row, an error message or the return value (`logFieldNames.test.ts` and `pii.test.ts` pin that).
 *
 * What it finds, with the rule that keeps it from crying wolf at every number:
 *   email                 an address
 *   iban                  two letters, two digits and the rest, with the mod-97 check (Egypt is 29 characters, Saudi Arabia 24)
 *   national_id_eg        14 digits: century digit 2 or 3, a real YYMMDD, a governorate code
 *   card                  13 to 19 digits that pass the Luhn check
 *   national_id_sa        10 digits starting 1 (citizen) or 2 (resident) that pass the check digit
 *   phone                 +country numbers, Egyptian mobiles (01[0125]…), Saudi mobiles (05…), and 8 to 15 digits written with separators
 * The digits are folded first (Arabic-Indic and Persian to Latin). Once a stretch of text is taken by one kind it is not counted again as another (a 14-digit
 * national id that happens to pass Luhn is an id, not a card).
 *
 * `keys` are the keyed hashes (`personKey`) of each DISTINCT normalised identifier, prefixed with its kind, so the erasure flow can find the documents that hold a
 * person's email, phone or id without reading them. The same number written two ways («01012345678», «+20 101 234 5678») is one key.
 */
import { personKey } from '../../config/crypto.js';

export const PII_KINDS = ['email', 'iban', 'national_id_eg', 'card', 'national_id_sa', 'phone'] as const;
export type PiiKind = (typeof PII_KINDS)[number];

export interface PiiScan {
    /** How many distinct values of each kind were found (a value repeated ten times counts once). Only kinds that were found are present. */
    counts: Partial<Record<PiiKind, number>>;
    /** `<kind>:<personKey(normalised)>`, one per distinct value. */
    keys: string[];
}

export const EMPTY_SCAN: Readonly<PiiScan> = Object.freeze({ counts: {}, keys: [] });

const toLatinDigits = (text: string): string => text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));

const EGYPT_GOVERNORATES = new Set(['01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17', '18', '19', '21', '22', '23', '24', '25', '26', '27', '28', '29', '31', '32', '33', '34', '35', '88']);

function luhn(digits: string): boolean {
    let sum = 0;
    let double = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let d = digits.charCodeAt(i) - 48;
        if (double) { d *= 2; if (d > 9) d -= 9; }
        sum += d;
        double = !double;
    }
    return sum % 10 === 0;
}

/** mod-97 over the IBAN with the country and check digits moved to the end and letters turned into 10..35. */
function ibanValid(iban: string): boolean {
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
    const country = iban.slice(0, 2);
    if (country === 'EG' && iban.length !== 29) return false;
    if (country === 'SA' && iban.length !== 24) return false;
    const moved = iban.slice(4) + iban.slice(0, 4);
    let rem = 0;
    for (const ch of moved) {
        const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
        for (const digit of v) rem = (rem * 10 + (digit.charCodeAt(0) - 48)) % 97;
    }
    return rem === 1;
}

function egyptIdValid(id: string): boolean {
    if (!/^[23]\d{13}$/.test(id)) return false;
    const year = (id[0] === '2' ? 1900 : 2000) + Number(id.slice(1, 3));
    const month = Number(id.slice(3, 5));
    const day = Number(id.slice(5, 7));
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
    return EGYPT_GOVERNORATES.has(id.slice(7, 9));
}

/** The Saudi national id / iqama check: the digits in odd places (1st, 3rd ...) are doubled, and the sum of all is a multiple of 10. */
function saudiIdValid(id: string): boolean {
    if (!/^[12]\d{9}$/.test(id)) return false;
    let sum = 0;
    for (let i = 0; i < 10; i++) {
        let d = id.charCodeAt(i) - 48;
        if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
        sum += d;
    }
    return sum % 10 === 0;
}

/** One phone number as digits in one shape: the country code first, no leading zero, no `00` prefix. */
function normalisePhone(raw: string): string {
    let d = raw.replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    else if (/^01[0125]\d{8}$/.test(d)) d = `20${d.slice(1)}`;
    else if (/^05\d{8}$/.test(d)) d = `966${d.slice(1)}`;
    return d;
}

interface Hit { kind: PiiKind; value: string; start: number; end: number }

/** The scan. `key` is the keyed hash (default `personKey`); a test passes its own so no key is needed. Never throws on text; throws only if `key` does. */
export function scanPii(input: unknown, key: (normalised: string) => string = personKey): PiiScan {
    if (typeof input !== 'string' || input === '') return { counts: {}, keys: [] };
    const text = toLatinDigits(input);
    const taken: Array<[number, number]> = [];
    const free = (start: number, end: number) => !taken.some(([s, e]) => start < e && end > s);
    const hits: Hit[] = [];
    const add = (kind: PiiKind, value: string, start: number, end: number) => {
        if (!free(start, end)) return;
        taken.push([start, end]);
        hits.push({ kind, value, start, end });
    };
    const run = (pattern: RegExp, handle: (m: RegExpExecArray) => void) => {
        for (const m of text.matchAll(pattern)) handle(m as RegExpExecArray);
    };

    run(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, (m) => add('email', m[0].toLowerCase(), m.index!, m.index! + m[0].length));

    // The pattern is greedy and joins the next word's groups ("SA03… 1000 0000"), so the longest PREFIX of its groups that is a valid IBAN is taken, never the whole match.
    run(/(?<![A-Za-z0-9])[A-Za-z]{2}\d{2}(?:[ ]?[A-Za-z0-9]{4}){2,7}(?:[ ]?[A-Za-z0-9]{1,4})?(?![A-Za-z0-9])/g, (m) => {
        const tokens = m[0].split(' ');
        let best: { iban: string; length: number } | null = null;
        let joined = '';
        let length = 0;
        for (let i = 0; i < tokens.length; i++) {
            joined += tokens[i]!;
            length += tokens[i]!.length + (i > 0 ? 1 : 0);
            if (joined.length >= 15 && ibanValid(joined.toUpperCase())) best = { iban: joined.toUpperCase(), length };
        }
        if (best) add('iban', best.iban, m.index!, m.index! + best.length);
    });

    run(/(?<!\d)[23]\d{13}(?!\d)/g, (m) => { if (egyptIdValid(m[0])) add('national_id_eg', m[0], m.index!, m.index! + m[0].length); });

    // Phones that say what they are: a plus or `00` and a country code, or an Egyptian / Saudi mobile with its own prefix. A bare ten digits starting 10 or 55 is NOT
    // a phone here: it is as likely a Saudi id or an order number, and the id check below decides the first.
    run(/(?<![\w+])(?<!\d[ .-])(?:\+|00)\d[\d\s().-]{6,18}\d(?!\d)/g, (m) => {
        const digits = m[0].replace(/\D/g, '').replace(/^00/, '');
        if (digits.length >= 8 && digits.length <= 15) add('phone', normalisePhone(m[0]), m.index!, m.index! + m[0].length);
    });
    run(/(?<![\d])(?:\+?20|0)1[0125]\d{8}(?!\d)/g, (m) => add('phone', normalisePhone(m[0]), m.index!, m.index! + m[0].length));
    run(/(?<![\d])(?:\+?966|0)5\d{8}(?!\d)/g, (m) => add('phone', normalisePhone(m[0]), m.index!, m.index! + m[0].length));

    // A card is a whole token: not glued to letters, and not one group of a longer run of digit groups (an IBAN's groups of four look like a card's).
    run(/(?<![\dA-Za-z])(?<!\d[ -])(?:\d[ -]?){12,18}\d(?![\dA-Za-z])(?![ -]\d)/g, (m) => {
        const digits = m[0].replace(/\D/g, '');
        if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) add('card', digits, m.index!, m.index! + m[0].length);
    });

    run(/(?<!\d)[12]\d{9}(?!\d)/g, (m) => { if (saudiIdValid(m[0])) add('national_id_sa', m[0], m.index!, m.index! + m[0].length); });

    // A national number written with separators: 3 or 4 groups of digits ("011 2345 6789", "(02) 3456-7890").
    run(/(?<![\w+.])\(?\d{2,4}\)?[ -]\d{3,4}[ -]\d{3,4}(?:[ -]\d{2,4})?(?![\d])/g, (m) => {
        const digits = m[0].replace(/\D/g, '');
        if (digits.length >= 8 && digits.length <= 15) add('phone', normalisePhone(m[0]), m.index!, m.index! + m[0].length);
    });

    const distinct = new Map<string, PiiKind>();
    for (const h of hits) distinct.set(`${h.kind}\u0000${h.value}`, h.kind);
    const counts: Partial<Record<PiiKind, number>> = {};
    const keys: string[] = [];
    for (const [id, kind] of distinct) {
        counts[kind] = (counts[kind] ?? 0) + 1;
        keys.push(`${kind}:${key(id.slice(kind.length + 1))}`);
    }
    return { counts, keys };
}

/** Add two scans (the passages of one document): counts summed per kind is wrong for repeats, so values are merged by key, not count. */
export function mergeScans(into: { counts: Partial<Record<PiiKind, number>>; keys: Set<string> }, scan: PiiScan): void {
    for (const k of scan.keys) {
        if (into.keys.has(k)) continue;
        into.keys.add(k);
        const kind = k.slice(0, k.indexOf(':')) as PiiKind;
        into.counts[kind] = (into.counts[kind] ?? 0) + 1;
    }
}
