/**
 * Chunking (FR-005, plan §3): clean text becomes passages that keep their structure. Pure.
 *
 * Structure first. A heading sets the `heading_path` of everything under it («الدورات › الأسعار»); a table and a question-and-answer pair stay in one
 * passage (a table too big for one passage splits between rows and repeats its header row); a paragraph is packed with its neighbours of the same section up to the
 * target size (about 400 tokens, `estimateTokens`) and never across a heading. A paragraph bigger than the target is cut at sentence ends, with an overlap of about
 * 10% carried into the next piece: overlap exists only inside one long paragraph, never between two sections. A sentence longer than the hard limit is cut at a word.
 *
 * The passage's `text` is what people and models are shown; the heading is its path, not a line of it. The keyword index reads `searchText`: the heading path and the
 * text, folded (`foldForSearch`), so a word in a heading finds the passage under it.
 */
import { detectLang, estimateTokens, type KbLang } from './normalize.js';
import { foldForSearch } from './fold.js';

export const CHUNK_TARGET_TOKENS = 400;
/** Never more than this many characters in one passage, whatever the text looks like (a 6,000-character passage is about 1,700 tokens). */
export const CHUNK_HARD_CHARS = 6000;
/** The share of a long paragraph's end repeated at the start of its next piece. */
const OVERLAP = 0.1;
/** How a heading path is written. */
export const HEADING_SEPARATOR = ' › ';

export interface KbChunkDraft {
    ord: number;
    headingPath: string;
    text: string;
    searchText: string;
    lang: KbLang;
    tokens: number;
    /** The block is a table or a question-and-answer pair: kept whole, so never merged with a neighbour. */
    atomic: boolean;
}

interface Block { text: string; atomic: boolean; path: string }

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;
const QUESTION = /^\s*(?:q|question|س|سؤال|السؤال)\s*[:：.\-–)]/i;
const ANSWER = /^\s*(?:a|answer|ج|جواب|الجواب|إجابة|الإجابة)\s*[:：.\-–)]/i;
const SENTENCE_END = /(?<=[.!?؟۔…]|\n)\s+/u;

/** Split the text into blocks with the heading path each sits under. */
function toBlocks(text: string): Block[] {
    const blocks: Block[] = [];
    const stack: Array<{ level: number; title: string }> = [];
    const pathOf = () => stack.map((h) => h.title).join(HEADING_SEPARATOR);
    const lines = text.split('\n');
    let para: string[] = [];
    const flush = () => {
        if (para.length === 0) return;
        const body = para.join('\n').trim();
        para = [];
        if (body) blocks.push({ text: body, atomic: false, path: pathOf() });
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const h = HEADING.exec(line);
        if (h) {
            flush();
            const level = h[1]!.length;
            while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
            stack.push({ level, title: h[2]!.trim() });
            continue;
        }
        if (TABLE_ROW.test(line)) {
            flush();
            const rows: string[] = [line.trim()];
            while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1]!)) rows.push(lines[++i]!.trim());
            blocks.push({ text: rows.join('\n'), atomic: true, path: pathOf() });
            continue;
        }
        if (line.trim() === '') { flush(); continue; }
        para.push(line);
    }
    flush();
    return mergeQuestionsAndAnswers(blocks);
}

/** A question block followed by an answer block of the same section is one atomic block. */
function mergeQuestionsAndAnswers(blocks: Block[]): Block[] {
    const out: Block[] = [];
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]!;
        const next = blocks[i + 1];
        if (!b.atomic && QUESTION.test(b.text) && !ANSWER.test(b.text) && next && !next.atomic && next.path === b.path && ANSWER.test(next.text)) {
            out.push({ text: `${b.text}\n${next.text}`, atomic: true, path: b.path });
            i++;
        } else if (!b.atomic && QUESTION.test(b.text) && b.text.split('\n').some((l) => ANSWER.test(l))) {
            // Question and answer already on adjacent lines of one paragraph.
            out.push({ ...b, atomic: true });
        } else out.push(b);
    }
    return out;
}

/** Cut one long run of text into pieces of about `target` tokens at sentence ends, with the overlap; a piece never passes the hard limit. */
function cutLong(text: string, target: number): string[] {
    const sentences = text.split(SENTENCE_END).map((s) => s.trim()).filter(Boolean);
    const pieces: string[] = [];
    let cur: string[] = [];
    let curTokens = 0;
    const push = () => {
        if (cur.length) pieces.push(cur.join(' ').trim());
    };
    for (const sentence of sentences) {
        for (const part of hardSplit(sentence)) {
            const t = estimateTokens(part);
            if (cur.length > 0 && curTokens + t > target) {
                push();
                // The overlap: the last sentences of the piece just closed, up to about a tenth of the target.
                const keep: string[] = [];
                let kept = 0;
                for (let k = cur.length - 1; k >= 0 && kept < target * OVERLAP; k--) {
                    keep.unshift(cur[k]!);
                    kept += estimateTokens(cur[k]!);
                }
                cur = kept < target * 0.5 ? keep : [];
                curTokens = cur.reduce((n, s) => n + estimateTokens(s), 0);
            }
            cur.push(part);
            curTokens += t;
        }
    }
    push();
    return pieces;
}

/** A sentence longer than the hard limit, cut at spaces. */
function hardSplit(sentence: string): string[] {
    if (sentence.length <= CHUNK_HARD_CHARS) return [sentence];
    const parts: string[] = [];
    let rest = sentence;
    while (rest.length > CHUNK_HARD_CHARS) {
        let at = rest.lastIndexOf(' ', CHUNK_HARD_CHARS);
        if (at < CHUNK_HARD_CHARS / 2) at = CHUNK_HARD_CHARS;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    return parts;
}

/** A table too big for one passage: split between rows, the header row (and the rule under it) repeated on every piece. */
function cutTable(text: string, target: number): string[] {
    const rows = text.split('\n');
    const header = rows.length >= 2 && TABLE_RULE.test(rows[1]!) ? rows.slice(0, 2) : [];
    const body = rows.slice(header.length);
    const pieces: string[] = [];
    let cur: string[] = [];
    let tokens = estimateTokens(header.join('\n'));
    for (const row of body) {
        const t = estimateTokens(row);
        if (cur.length > 0 && (tokens + t > target || [...header, ...cur, row].join('\n').length > CHUNK_HARD_CHARS)) {
            pieces.push([...header, ...cur].join('\n'));
            cur = [];
            tokens = estimateTokens(header.join('\n'));
        }
        cur.push(row.length > CHUNK_HARD_CHARS ? row.slice(0, CHUNK_HARD_CHARS) : row);
        tokens += t;
    }
    if (cur.length) pieces.push([...header, ...cur].join('\n'));
    return pieces;
}

/**
 * The passages of a clean text, in order, numbered from 0. `target` is the size in tokens (the golden set tunes it later). Empty text gives no passage. A document with
 * no heading has an empty `headingPath` everywhere.
 */
export function chunkText(text: string, options: { target?: number } = {}): KbChunkDraft[] {
    const target = options.target && options.target > 50 ? options.target : CHUNK_TARGET_TOKENS;
    const blocks = toBlocks(text);
    const out: KbChunkDraft[] = [];
    const emit = (path: string, body: string, atomic: boolean) => {
        const t = body.trim();
        if (!t) return;
        out.push({
            ord: out.length, headingPath: path, text: t,
            searchText: foldForSearch(path ? `${path}\n${t}` : t),
            lang: detectLang(t), tokens: estimateTokens(t), atomic,
        });
    };

    let run: { path: string; parts: string[]; tokens: number } | null = null;
    const closeRun = () => {
        if (run && run.parts.length) emit(run.path, run.parts.join('\n\n'), false);
        run = null;
    };
    for (const b of blocks) {
        const tokens = estimateTokens(b.text);
        if (b.atomic) {
            closeRun();
            if (tokens <= target && b.text.length <= CHUNK_HARD_CHARS) emit(b.path, b.text, true);
            else if (TABLE_ROW.test(b.text.split('\n')[0]!)) for (const piece of cutTable(b.text, target)) emit(b.path, piece, true);
            else for (const piece of cutLong(b.text, target)) emit(b.path, piece, true);
            continue;
        }
        if (tokens > target || b.text.length > CHUNK_HARD_CHARS) {
            closeRun();
            for (const piece of cutLong(b.text, target)) emit(b.path, piece, false);
            continue;
        }
        if (run && (run.path !== b.path || run.tokens + tokens > target)) closeRun();
        if (!run) run = { path: b.path, parts: [], tokens: 0 };
        run.parts.push(b.text);
        run.tokens += tokens;
    }
    closeRun();
    return out;
}
