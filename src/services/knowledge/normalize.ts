/**
 * Reading text (FR-004), the part K1 needs: bytes become clean text, and clean text is told apart by language. Pure.
 *
 * `decodeText` refuses what is not text: a NUL byte, a byte sequence that is not UTF-8, or text that is mostly replacement characters. A file whose bytes do not
 * match its extension is refused, never indexed. `normalizeText` then makes ONE kind of text from every source: NFKC (which also turns the presentation forms
 * U+FB50 to U+FEFF a PDF holds into letters), no control, direction-changing or zero-width characters (they can reorder a line or hide a word, so what a person sees
 * is what is indexed), `\n` line ends, tidy spaces, and at most one blank line in a row. The two joiners an Arabic or Persian word needs (ZWNJ, ZWJ) are kept.
 */

const INVISIBLE_FORMAT = /(?!\p{Join_Control})\p{Cf}/gu;
const LINE_SEPARATORS = /[\u2028\u2029]/g;
/** The controls except the line break (U+000A) and the tab (U+0009), which are layout. */
const CONTROL_EXCEPT_LAYOUT = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export class NotTextError extends Error {
    constructor(readonly reason: 'binary' | 'encoding' | 'empty') {
        super(`Not readable as text: ${reason}`);
        this.name = 'NotTextError';
    }
}

/**
 * The text in `bytes`, decoded as UTF-8 (a byte order mark is dropped). Throws `NotTextError` for a NUL byte (a binary file), for bytes that are not valid UTF-8, and
 * for nothing at all. Never returns a string with replacement characters in it.
 */
export function decodeText(bytes: Uint8Array): string {
    if (bytes.length === 0) throw new NotTextError('empty');
    if (bytes.includes(0)) throw new NotTextError('binary');
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
        throw new NotTextError('encoding');
    }
    return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

/** Clean text, as described in the header. Empty for anything that is not a string. */
export function normalizeText(raw: unknown): string {
    if (typeof raw !== 'string' || raw === '') return '';
    return raw
        .normalize('NFKC')
        .replace(/\r\n?/g, '\n')
        .replace(LINE_SEPARATORS, '\n')
        .replace(CONTROL_EXCEPT_LAYOUT, '')
        .replace(INVISIBLE_FORMAT, '')
        // A no-break space and every other space character is a plain space; a tab is one too (a tab in a table is a column gap, which a space keeps readable).
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ +\n/g, '\n')
        .replace(/\n +/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export type KbLang = 'ar' | 'en' | 'mixed';

const ARABIC_LETTER = /[؀-ۿݐ-ݿࢠ-ࣿ]/g;
const LATIN_LETTER = /[A-Za-z]/g;

/** The language of a block by its letters: Arabic when it has far more Arabic letters than Latin, English for the reverse, mixed in between. No letters: English (nothing to tell). */
export function detectLang(text: string): KbLang {
    const ar = (text.match(ARABIC_LETTER) ?? []).length;
    const en = (text.match(LATIN_LETTER) ?? []).length;
    if (ar + en === 0) return 'en';
    const share = ar / (ar + en);
    if (share >= 0.8) return 'ar';
    if (share <= 0.2) return 'en';
    return 'mixed';
}

/** How many tokens a text is, roughly: characters ÷ 3.6 for Arabic letters and ÷ 4 for the rest (the spike calibrates the ratio; plan §3). At least 1 for any text. */
export function estimateTokens(text: string): number {
    if (!text) return 0;
    const ar = (text.match(ARABIC_LETTER) ?? []).length;
    return Math.max(1, Math.ceil(ar / 3.6 + (text.length - ar) / 4));
}
