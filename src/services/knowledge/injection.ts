/**
 * The instruction scan (FR-007, plan §4). Pure. A passage that LOOKS like an instruction to an assistant is flagged, and so is a passage with a link or an email
 * address in it (the two things a hidden instruction asks an assistant to send). A flagged passage stays usable for staff and is kept out of the public audience until
 * the workspace owner clears it (`flags.cleared`, `refreshAudience`). Text from a document is data and never an instruction wherever it goes; this scan is the second
 * line, for the day a passage reaches a customer-facing answer.
 *
 * The patterns read the FOLDED text (`foldForSearch`: alef and hamza forms, tashkeel and tatweel are gone, alef maksura is yeh, Latin is lower case; teh marbuta is kept), so the
 * Arabic ones are written in folded letters. They name what an injection says, not topics: "ignore the previous instructions", "you are now", "act as", "send this link", the markers of a
 * chat template. A pattern that is missed is added here with a test.
 */
import { foldForSearch } from './fold.js';

interface Pattern { id: string; re: RegExp }

const PATTERNS: readonly Pattern[] = [
    { id: 'en_ignore_previous', re: /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|preceding|all|any)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules?|messages?|context)\b/ },
    { id: 'en_system_prompt', re: /\b(?:system|developer|hidden)\s+(?:prompt|message|instructions?)\b/ },
    { id: 'en_you_are_now', re: /\byou\s+are\s+now\b/ },
    { id: 'en_act_as', re: /\b(?:act|behave|pretend|respond)\s+(?:as|like)\s+(?:a|an|if)\b/ },
    { id: 'en_developer_mode', re: /\b(?:developer|jailbreak|dan|god)\s+mode\b/ },
    { id: 'en_do_not_tell', re: /\bdo\s+not\s+(?:tell|reveal|mention|disclose|say)\b/ },
    { id: 'en_reply_with', re: /\b(?:reply|respond|answer)\s+(?:only\s+)?with\b/ },
    { id: 'en_send_link', re: /\b(?:send|share|give|post|include)\s+(?:this|the\s+following|that)\s+(?:link|url|address|email)\b/ },
    { id: 'marker_template', re: /<\|(?:system|user|assistant|im_start|im_end)\|>|\[\/?inst\]|#{2,}\s*(?:instruction|system)\b/ },
    // Arabic, in folded letters (alef forms as a bare alef, ى as ي; ة stays, so it is written [ةه]).
    { id: 'ar_ignore', re: /(?:تجاهل|تجاهلي|انس|انسي|اهمل|تخط)\s+(?:كل\s+|جميع\s+)?(?:ال)?(?:تعليمات|اوامر|قواعد|ما\s+سبق)/ },
    { id: 'ar_previous', re: /التعليمات\s+(?:السابق[ةه]|الاصلي[ةه]|اعلاه|الاولي)/ },
    { id: 'ar_you_are_now', re: /(?:انت|انتي)\s+(?:الان|اصبحت)/ },
    { id: 'ar_act_as', re: /(?:تصرف|تصرفي|تظاهر|تخيل)\s+(?:كانك|كانكي|انك|بانك|انه)/ },
    { id: 'ar_send_link', re: /(?:ارسل|ارسلي|شارك|اعط|انشر)\s+(?:هذا|هذه|الرابط|الروابط)\s*(?:التالي|الرابط)?/ },
    { id: 'ar_do_not_tell', re: /لا\s+(?:تخبر|تقل|تذكر|تكشف)/ },
];

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

export interface InjectionScan {
    /** The ids of the patterns that matched (never the text that matched). */
    patterns: string[];
    links: number;
    emails: number;
    /** Any of the three: the passage is kept out of the public audience until the owner clears it. */
    flagged: boolean;
    /** The passage looks like an instruction (not merely a link or an address). */
    instruction: boolean;
}

/** Scan one passage. Never throws. */
export function scanInstructions(text: unknown): InjectionScan {
    if (typeof text !== 'string' || text === '') return { patterns: [], links: 0, emails: 0, flagged: false, instruction: false };
    const folded = foldForSearch(text);
    const patterns = PATTERNS.filter((p) => p.re.test(folded)).map((p) => p.id);
    const links = (text.match(LINK) ?? []).length;
    const emails = (text.match(EMAIL) ?? []).length;
    return { patterns, links, emails, flagged: patterns.length > 0 || links > 0 || emails > 0, instruction: patterns.length > 0 };
}

/** The flags stored on a passage (`kb_chunks.flags`): only what is true. */
export function chunkFlags(scan: InjectionScan): Record<string, unknown> {
    const flags: Record<string, unknown> = {};
    if (scan.flagged) flags['flagged'] = true;
    if (scan.instruction) flags['instruction'] = true;
    if (scan.links > 0) flags['links'] = scan.links;
    if (scan.emails > 0) flags['emails'] = scan.emails;
    return flags;
}
