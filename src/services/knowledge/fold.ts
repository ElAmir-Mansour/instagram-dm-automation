/**
 * Folding for search (FR-020), and the words of a question (FR-021): ONE function folds both the passages that are indexed and the question that is asked, so a
 * word is found whichever way it was spelt. Pure.
 *
 * `foldForSearch` is NFKC first (which turns the presentation forms a PDF carries, U+FB50 to U+FEFF, into ordinary letters), then Latin lower case, no tatweel, no
 * tashkeel, the alef and hamza forms (أ إ آ ٱ) as a bare alef, alef maksura as yeh, and the digits: Arabic-Indic (٠–٩) and Persian (۰–۹) become Latin, so «٢٠٢٦» is
 * found by "2026". The keyword configuration (`kb_ar`, migration v62) then stems the folded words.
 *
 * **It does NOT fold teh marbuta (ة) into heh (ه), which `normalizeArabic` and the plan's FR-020 do.** Measured on PostgreSQL 17.11's Arabic stemmer (K1, the first thing
 * the plan said the golden set would decide): «الدورة», «للدورة» and «بالدورة» all stem to `دور`, but folded to «الدوره» and «للدوره» they stay whole, so a question that
 * says «الدورة» would miss a document that says «للدورة». The stemmer strips ة itself. `knowledge.pg.test.ts` pins the measurement.
 *
 * `queryTerms` keeps a question's content words: the Arabic and English stopwords go (Postgres's `arabic` configuration has no stopword list, so «في», «من», «على»
 * would all stay), letters and digits are kept and everything else is a separator. `tsQueryText` joins them with `or`, because an AND over a whole natural question
 * would almost never match.
 */

const ARABIC_INDIC = /[\u0660-\u0669]/g;
const PERSIAN = /[\u06F0-\u06F9]/g;

/** The text as the index sees it. Empty for anything that is not a string. */
export function foldForSearch(text: unknown): string {
    if (typeof text !== 'string' || text === '') return '';
    return text
        .normalize('NFKC')
        .toLowerCase()
        // Tatweel is decoration («تـــم» is «تم»); the tashkeel block and the superscript alef are marks a person typing a question leaves out.
        .replace(/\u0640/g, '')
        .replace(/[\u064B-\u0655\u0670]/g, '')
        .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
        .replace(/\u0649/g, '\u064A')
        .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(PERSIAN, (d) => String(d.charCodeAt(0) - 0x06F0))
        .replace(/\s+/g, ' ')
        .trim();
}

/** Arabic stopwords, already folded (the question is folded before it is compared). Function words and question words: none carries what a document is about. */
const AR_STOP = [
    'في', 'من', 'علي', 'الي', 'عن', 'مع', 'هذا', 'هذه', 'ذلك', 'تلك', 'هناك', 'هنا', 'التي', 'الذي', 'الذين', 'اللتي', 'هل', 'ما', 'ماذا', 'كيف', 'متي', 'اين', 'لماذا', 'كم',
    'ايه', 'ازاي', 'فين', 'امتي', 'ليه', 'عايز', 'عاوز', 'او', 'ام', 'ثم', 'لكن', 'بل', 'قد', 'لقد', 'كان', 'كانت', 'يكون', 'تكون', 'هو', 'هي', 'هم', 'انا', 'انت', 'نحن',
    'ان', 'انه', 'انها', 'كل', 'بعض', 'غير', 'بين', 'حتي', 'عند', 'لدي', 'اي', 'ايضا', 'فقط', 'لا', 'لم', 'لن', 'ليس', 'يا', 'اذا', 'اذ', 'كما', 'ذا', 'لو', 'بدون', 'تم', 'يتم',
];
const EN_STOP = [
    'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'about', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did',
    'have', 'has', 'had', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'my', 'your', 'our', 'their', 'this', 'that', 'these', 'those', 'what', 'which', 'who', 'whom', 'when',
    'where', 'why', 'how', 'can', 'could', 'should', 'would', 'will', 'shall', 'may', 'might', 'not', 'no', 'if', 'then', 'than', 'so', 'there', 'here', 'any', 'some', 'tell', 'please',
];
const STOP: ReadonlySet<string> = new Set([...AR_STOP.map(foldForSearch), ...EN_STOP]);

/** The longest question that is searched: the rest is cut (FR edge case: 1,000 characters). */
export const QUERY_MAX_CHARS = 1000;
/** At most this many distinct words go into one query: more only slows the index and a question has no use for them. */
export const QUERY_MAX_TERMS = 24;

/** The content words of a question, folded, without stopwords or one-letter words, each once, in the order asked. Never throws. */
export function queryTerms(question: unknown): string[] {
    const folded = foldForSearch(typeof question === 'string' ? question.slice(0, QUERY_MAX_CHARS) : '');
    const seen = new Set<string>();
    for (const word of folded.split(/[^\p{L}\p{N}]+/u)) {
        if (word.length < 2 || STOP.has(word) || seen.has(word)) continue;
        seen.add(word);
        if (seen.size >= QUERY_MAX_TERMS) break;
    }
    return [...seen];
}

/** The words as `websearch_to_tsquery` text: `a or b or c`. Letters and digits only, so nothing a person typed can be an operator. Empty when there is no word. */
export function tsQueryText(terms: readonly string[]): string {
    return terms.filter((t) => /^[\p{L}\p{N}]+$/u.test(t)).join(' or ');
}
