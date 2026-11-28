/**
 * Infographics (v31): what a spec must be, that the caption is about the GIF, what Claude is asked,
 * the worker's result, and the lifecycle — create, edit, render, copy, schedule, delete, and the
 * job's result and failure. The pool answers by SQL; nothing is published.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { setLogSink } from '../../utils/log.js';
import { brandColours, NO_BRAND } from '../brand/resolve.js';
import { setAiCaller, type AiCaller, type AiGenerateArgs, type AiGenerateResult } from '../aiProviders/generate.js';
import { MacBrainTenantRefused } from '../aiProviders/route.js';
import { BudgetRefused } from '../aiProviders/usage.js';
import { AiError } from '../llm/errors.js';
import { withProfileCache } from '../profile/cache.js';
import { defaultProfile } from '../profile/defaults.js';
import { profileReads } from '../profile/stampSupport.js';
import { installFakeDb, type FakeDb } from '../monteur/testDb.js';
import { THINK_MODEL } from '../monteur/think.js';
import { contextFor } from '../profile/context.js';
import { legacyBase } from '../profile/legacy.js';
import { StudioError } from './common.js';
import {
    BUDGETS, captionIssues, captionProblems, DIAGRAM_KINDS, headline, MAX_OBJECTIONS, parseInfographicResult, parseReview, primaryCaptionIssue, specProblems,
    payloadBrand, WRITE_SCHEMA, writeSystemPrompt, writeUserPrompt, type InfographicSpec,
} from './infographicSpec.js';
import { answerToWritten, layerWriteSchema, writeInfographicOnServer } from './infographicWriter.js';
import {
    copyInfographic, createInfographic, deleteInfographic, listInfographics, nextInfographicSlot, normaliseSpec, renderPayload, rerenderInfographic, scheduleInfographic, updateInfographic,
} from './infographics.js';
import { completeJob, failJob, STUDIO_JOB_KINDS } from './jobs.js';
import { ELAMIR_SETTINGS } from './testFixtures.js';

/** The owner's context on the infographic surface (a tech educator, tech, فصحى): what the tenant of these tests is. */
const OWNER_CTX = contextFor(legacyBase('ar'), 'infographic', null);

const TENANT = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const JOB = '33333333-3333-4333-8333-333333333333';
const up = (n: number) => `https://msg-response-auto.vercel.app/api/uploads/${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const NOW = Date.parse('2026-10-13T09:00:00Z'); // 12:00 in Riyadh

const column = (name: string): InfographicSpec['columns'][number] => ({
    name,
    hero: { kind: 'docs', badge: '10K+ docs' },
    kind: 'معرفة ضخمة ومتغيّرة',
    note: 'أكبر من السياق، وتتجدّد باستمرار',
    steps: [
        { mini: { kind: 'chunk-db' }, title: 'التقطيع والتضمين', desc: 'تُقسَّم المستندات إلى مقاطع' },
        { mini: { kind: 'icon', name: 'robot' }, title: 'استرجاع الأقرب', desc: 'يُطابَق السؤال مع أقرب المقاطع' },
        { mini: { kind: 'augment', label: 'LLM' }, title: 'الدمج والتوليد', desc: 'تُضاف أفضل المقاطع إلى الموجِّه' },
    ],
});
const SPEC: InfographicSpec = {
    dir: 'rtl',
    title: ['RAG', 'CAG', 'KAG'],
    subtitle: { text: 'كيف يصل الذكاء الاصطناعي إلى المعرفة الخارجية', accent: 'المعرفة الخارجية' },
    columns: [column('RAG'), column('CAG'), column('KAG')],
};
const CAPTION = 'ثلاث طرق ليصل النموذج إلى معرفتك.\n\nRAG يسترجع…\n\ncag يحمّل كل شيء مسبقًا…\n\nKAG يبني رسمًا للمعرفة…\n\nأيها تستخدم؟\n\n#RAG #AI';

let restoreSink: (() => void) | undefined;
before(() => {
    const previous = setLogSink(() => {});
    restoreSink = () => setLogSink(previous);
});
after(() => restoreSink?.());

const isStudioError = (status: number) => (err: unknown) => err instanceof StudioError && err.status === status;

// ─── The spec ───────────────────────────────────────────────────────────────────────────

describe('specProblems', () => {
    it('passes a spec the page can draw', () => {
        assert.deepEqual(specProblems(SPEC), []);
        assert.deepEqual(specProblems({ ...SPEC, title: ['RAG', 'CAG'], columns: SPEC.columns.slice(0, 2) }), []);
    });

    it('needs 2 or 3 columns, each with exactly three steps', () => {
        assert.match(specProblems({ ...SPEC, columns: [column('A')] }).join(), /2 or 3 columns/);
        assert.match(specProblems({ ...SPEC, columns: ['A', 'B', 'C', 'D'].map(column) }).join(), /2 or 3 columns/);
        const short = { ...column('CAG'), steps: column('CAG').steps.slice(0, 2) };
        assert.match(specProblems({ ...SPEC, columns: [column('RAG'), short, column('KAG')] }).join(), /Column 2 needs exactly 3 steps/);
    });

    it('knows the diagrams the template draws, and an icon needs a name from its set', () => {
        const odd = { ...column('RAG'), hero: { kind: 'pie-chart' } };
        assert.match(specProblems({ ...SPEC, columns: [odd, column('CAG'), column('KAG')] } as unknown as InfographicSpec).join(), /Column 1's main diagram must be one of the diagrams/);
        const icon = column('RAG');
        icon.steps[1]!.mini = { kind: 'icon', name: 'woman' };
        assert.match(specProblems({ ...SPEC, columns: [icon, column('CAG'), column('KAG')] }).join(), /step 2's diagram is an icon/);
    });

    it('holds each line to what fits, with a little slack', () => {
        const long = column('RAG');
        long.steps[0]!.desc = 'ك'.repeat(BUDGETS.stepDesc[3] + 6);
        assert.deepEqual(specProblems({ ...SPEC, columns: [long, column('CAG'), column('KAG')] }), [], 'just over still fits');
        long.steps[0]!.desc = 'ك'.repeat(BUDGETS.stepDesc[3] + 7);
        assert.match(specProblems({ ...SPEC, columns: [long, column('CAG'), column('KAG')] }).join(), /Column 1, step 1's description is 55 characters; it fits 48/);
    });

    it('keeps the highlighted words inside the subtitle, the title equal to the names, and the names distinct', () => {
        assert.match(specProblems({ ...SPEC, subtitle: { text: 'x', accent: 'y' } }).join(), /highlighted words must be part of the subtitle/);
        assert.match(specProblems({ ...SPEC, title: ['RAG', 'KAG', 'CAG'] }).join(), /title must be the columns' names/);
        assert.match(specProblems({ ...SPEC, title: ['RAG', 'rag', 'KAG'], columns: [column('RAG'), column('rag'), column('KAG')] }).join(), /same name/);
    });
});

describe('specProblems — logos', () => {
    const GO = { title: 'Go', hex: '#00ADD8', path: 'M1.811 10.231c-.047 0-.058-.023-.035-.059l.246-.315z' };
    it('takes a logo the worker found, and refuses one whose path is anything but path data', () => {
        const withLogo = { ...SPEC, columns: [{ ...column('RAG'), logo: GO }, column('CAG'), column('KAG')] };
        assert.deepEqual(specProblems(withLogo), []);
        const evil = { ...SPEC, columns: [{ ...column('RAG'), logo: { ...GO, path: 'M0 0"/><script>alert(1)</script>' } }, column('CAG'), column('KAG')] };
        assert.match(specProblems(evil).join(), /Column 1's logo must be/);
        const badHex = { ...SPEC, columns: [{ ...column('RAG'), logo: { ...GO, hex: 'red' } }, column('CAG'), column('KAG')] };
        assert.match(specProblems(badHex).join(), /Column 1's logo must be/);
    });
});

describe('specProblems — real examples', () => {
    const PG = { title: 'PostgreSQL', hex: '#4169E1', path: 'M23.56 14.723a.527.527 0 0 0-.057-.12z' };
    const AWS = { title: 'AWS Backup', hex: null, path: null };
    const withExamples = (examples: unknown) => ({ ...SPEC, columns: [{ ...column('RAG'), examples }, column('CAG'), column('KAG')] });
    it('takes up to three, with a logo or as a name alone', () => {
        assert.deepEqual(specProblems(withExamples([PG, AWS])), []);
        assert.deepEqual(specProblems(withExamples([])), []);
    });
    it('refuses a fourth, an empty name, or a path that is anything but path data', () => {
        assert.match(specProblems(withExamples([PG, AWS, PG, AWS])).join(), /Column 1's examples must be up to 3/);
        assert.match(specProblems(withExamples([{ ...AWS, title: ' ' }])).join(), /Column 1's examples/);
        assert.match(specProblems(withExamples([{ ...PG, path: '<script>' }])).join(), /Column 1's examples/);
    });
    it('asks Claude for them on every column, true and well known', () => {
        const system = writeSystemPrompt('en', OWNER_CTX);
        assert.match(system, /Real examples, always: give every column 1–3 `examples`/);
        assert.match(system, /Only ones a practitioner would agree are true examples/);
        assert.ok((WRITE_SCHEMA.properties.columns.items.required as readonly string[]).includes('examples'));
    });
});

describe('captionProblems — the caption is about the GIF', () => {
    it('passes a caption that names every column, whatever the case', () => {
        assert.deepEqual(captionProblems(CAPTION, SPEC), []);
    });

    it('names the columns it misses', () => {
        const problems = captionProblems('RAG وحده', SPEC);
        assert.match(problems.join(), /doesn't mention «CAG», «KAG»: it must talk about what the infographic shows/);
    });

    it('matches Arabic names without their diacritics, hamza or taa marbuta forms', () => {
        const spec = { ...SPEC, title: ['الوكيل', 'المحادثة'], columns: [column('الوكيل'), column('المحادثة')] };
        assert.deepEqual(captionProblems('الفرق بين الوكيلُ والمحادثه', spec), []);
    });

    it('refuses an empty caption and one past Instagram’s limit', () => {
        assert.match(captionProblems('  ', SPEC).join(), /empty/);
        assert.match(captionProblems(`${CAPTION}${'x'.repeat(BUDGETS.caption)}`, SPEC).join(), /Instagram takes 2200/);
    });

    it('says which problem each one is, in the order it always listed them, and `captionProblems` is just their sentences', () => {
        const long = `RAG ${'x'.repeat(BUDGETS.caption)}`;
        for (const caption of ['', '  ', 'RAG وحده', long, CAPTION, 7, null]) {
            assert.deepEqual(captionProblems(caption, SPEC), captionIssues(caption, SPEC).map((issue) => issue.message), JSON.stringify(caption)?.slice(0, 20));
        }
        assert.deepEqual(captionIssues('', SPEC).map((i) => i.code), ['CAPTION_EMPTY']);
        assert.deepEqual(captionIssues(long, SPEC).map((i) => i.code), ['CAPTION_TOO_LONG', 'CAPTION_MISSING_COLUMNS']);
        assert.deepEqual(captionIssues('RAG وحده', SPEC), [{
            code: 'CAPTION_MISSING_COLUMNS', params: { columns: ['CAG', 'KAG'], list: '«CAG», «KAG»' },
            message: 'The caption doesn\'t mention «CAG», «KAG»: it must talk about what the infographic shows.',
        }]);
        assert.deepEqual(captionIssues(CAPTION, SPEC), []);
    });

    it('picks the owner’s rule (name every column) as the one code when several apply, and merges every issue’s params', () => {
        assert.equal(primaryCaptionIssue([]), null);
        const long = `RAG ${'x'.repeat(BUDGETS.caption)}`;
        const primary = primaryCaptionIssue(captionIssues(long, SPEC));
        assert.equal(primary?.code, 'CAPTION_MISSING_COLUMNS');
        assert.deepEqual(primary?.params, { length: long.length, max: BUDGETS.caption, columns: ['CAG', 'KAG'], list: '«CAG», «KAG»' });
        assert.equal(primaryCaptionIssue(captionIssues(' ', SPEC))?.code, 'CAPTION_EMPTY');
        // Too long alone, with every column named.
        const tooLong = `${CAPTION}${'x'.repeat(BUDGETS.caption)}`;
        assert.equal(primaryCaptionIssue(captionIssues(tooLong, SPEC))?.code, 'CAPTION_TOO_LONG');
    });

    it('makes the headline from the names and the subtitle', () => {
        assert.equal(headline(SPEC), 'RAG vs CAG vs KAG: كيف يصل الذكاء الاصطناعي إلى المعرفة الخارجية');
    });
});

describe('what Claude is asked', () => {
    it('in Arabic: فصحى, with the dialect words named, and English terms kept in Latin letters', () => {
        const system = writeSystemPrompt('ar', OWNER_CTX);
        assert.match(system, /Modern Standard Arabic \(العربية الفصحى\)/);
        assert.match(system, /Never use dialect: not يوصل، لين، يسوّي/);
        assert.match(system, /in Latin letters \(RAG, API, KV Cache, LLM\)/);
    });

    it('writes the caption from the same content: every column named, in the page’s order', () => {
        const system = writeSystemPrompt('en', OWNER_CTX);
        assert.match(system, /The caption is about THIS infographic/);
        assert.match(system, /Every column name must appear in the caption/);
        for (const kind of DIAGRAM_KINDS) assert.ok(system.includes(`- ${kind}: `), kind);
    });

    it('asks for one real example carried through every column, the specific feature, and a logo only for real products', () => {
        const system = writeSystemPrompt('en', OWNER_CTX);
        assert.match(system, /Pick ONE real example and carry it through every column/);
        assert.match(system, /Name the specific feature that makes the difference/);
        assert.match(system, /give its brand name in `logo`/);
        assert.match(system, /Never for an idea or a technique/);
        const logo = (WRITE_SCHEMA.properties.columns.items.properties as Record<string, { type: string }>).logo;
        assert.equal(logo?.type, 'string');
        assert.ok(!(WRITE_SCHEMA.properties.columns.items.required as readonly string[]).includes('logo'), 'optional');
    });

    it('gives Claude the topic, the creator’s notes and the words to avoid', () => {
        const user = writeUserPrompt({ topic: 'RAG vs CAG', notes: 'Mention cost', language: 'ar', avoid: ['n8n'] });
        assert.match(user, /^Topic: RAG vs CAG/);
        assert.match(user, /Notes from the creator \(follow them\):\nMention cost/);
        assert.match(user, /Never use these words or topics: n8n\./);
        assert.match(user, /Language: Arabic \(Modern Standard Arabic, الفصحى\)\.$/);
    });

    it('holds the answer to the page’s shape: 2–3 columns of exactly three steps, and a caption', () => {
        const columns = WRITE_SCHEMA.properties.columns;
        assert.equal(columns.minItems, 2);
        assert.equal(columns.maxItems, 3);
        assert.equal(columns.items.properties.steps.minItems, 3);
        assert.equal(columns.items.properties.steps.maxItems, 3);
        assert.ok((WRITE_SCHEMA.required as readonly string[]).includes('caption'));
    });
});

describe('the practitioner review', () => {
    it('asks Claude to read it as a senior engineer would: real setups, no absolutes, the cited trade-offs, then the likely comments', () => {
        const system = writeSystemPrompt('en', OWNER_CTX);
        assert.match(system, /Practitioner review, before you answer/);
        assert.match(system, /resize on upload, or on demand behind a cache/, 'the comment that started this, 2026-10-13');
        assert.match(system, /No absolutes/);
        assert.match(system, /If a fair objection is fixable on the page, fix the page/);
        assert.ok((WRITE_SCHEMA.required as readonly string[]).includes('review'));
        assert.equal(WRITE_SCHEMA.properties.review.properties.objections.maxItems, MAX_OBJECTIONS);
    });

    it('keeps up to three comment/reply pairs, trims them, and never fails a render over a bad one', () => {
        const pair = (n: number) => ({ comment: ` c${n} `, reply: ` r${n} ` });
        assert.deepEqual(parseReview({ objections: [pair(1), { comment: 'no reply' }, pair(2), pair(3), pair(4)] }),
            { objections: [{ comment: 'c1', reply: 'r1' }, { comment: 'c2', reply: 'r2' }, { comment: 'c3', reply: 'r3' }] });
        assert.equal(parseReview(null), null);
        assert.equal(parseReview({ objections: 'x' }), null);
        assert.equal(parseReview({ objections: [{ comment: ' ', reply: 'r' }] }), null);
        assert.equal(parseReview({ objections: [{ comment: 'c'.repeat(900), reply: 'r' }] })!.objections[0]!.comment.length, 700);
    });
});

describe('parseInfographicResult', () => {
    const RESULT = { mp4_url: up(1), gif_url: up(2), cover_url: up(3), gif_width: 720, gif_fps: 15 };

    it('takes our own upload URLs, and what was written', () => {
        const parsed = parseInfographicResult({ ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'claude-opus-5-5' } });
        assert.ok(parsed.ok);
        assert.equal(parsed.result.gif_url, up(2));
        assert.equal(parsed.result.written?.model, 'claude-opus-5-5');
    });

    it('refuses a URL that isn’t ours, and a written block without a spec', () => {
        const bad = parseInfographicResult({ ...RESULT, gif_url: 'https://evil.example/x.gif' });
        assert.ok(!bad.ok && bad.problems.join().includes('gif_url'));
        const written = parseInfographicResult({ ...RESULT, written: { caption: 'x' } });
        assert.ok(!written.ok && written.problems.join().includes('written'));
    });
});

describe('migration v31', () => {
    const sql = fs.readFileSync(new URL('../../config/migration_v31_infographics.sql', import.meta.url), 'utf8');

    it('re-creates the kind CHECK with exactly the kinds the queue knew then (v55 adds ads_think and v59 the explainer kinds, migrations.test.ts holds it to the full list)', () => {
        const list = sql.match(/ADD CONSTRAINT studio_jobs_kind_check CHECK \(kind IN \(([^)]*)\)\)/);
        assert.ok(list);
        assert.deepEqual(
            [...list![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort(),
            STUDIO_JOB_KINDS.filter((k) => k !== 'ads_think' && !k.startsWith('explainer_')).sort()
        );
        assert.ok(sql.indexOf('DROP CONSTRAINT IF EXISTS studio_jobs_kind_check') < sql.indexOf('ADD CONSTRAINT studio_jobs_kind_check'));
    });

    it('creates the table idempotently, with RLS and the settings column', () => {
        assert.match(sql, /CREATE TABLE IF NOT EXISTS infographics/);
        assert.match(sql, /status IN \('writing', 'rendering', 'ready', 'failed', 'scheduled'\)/);
        assert.match(sql, /ALTER TABLE infographics ENABLE ROW LEVEL SECURITY/);
        assert.match(sql, /ALTER TABLE studio_settings ADD COLUMN IF NOT EXISTS infographic JSONB/);
    });
});

// ─── The lifecycle ──────────────────────────────────────────────────────────────────────

const BRAND = {
    name: { ar: 'الأمير منصور', en: 'ElAmir Mansour' }, site: 'elamirmansour.dev', handle: '@elamir.mansour',
    socials: ['instagram', 'youtube'], primary: '#0E3B5C', accent: '#F2A33A', photo_url: up(9),
    theme: 'light', language: 'ar', platforms: ['instagram', 'facebook', 'youtube'],
};

let db: FakeDb;
let row: Record<string, unknown>;
let posts: { platform: string; scheduled_time: Date }[];
let infographicSettings: Record<string, unknown>;

beforeEach(() => {
    db = installFakeDb({ platformTenant: TENANT });
    infographicSettings = { ...BRAND };
    posts = [];
    row = {
        id: ID, creator_id: TENANT, topic: 'RAG vs CAG vs KAG', notes: null, language: 'ar', theme: 'dark', pair_theme: null, status: 'ready',
        spec: SPEC, caption: CAPTION, render: { job_id: JOB, mp4_url: up(1), gif_url: up(2), cover_url: up(3), gif_width: 720, gif_fps: 15, model: 'm' },
        schedule: null, job_id: JOB, error: null, created_at: new Date(), updated_at: new Date(),
    };
    db.routes.push(
        [/FROM studio_settings/, () => ({ rows: [{ ...ELAMIR_SETTINGS, infographic: infographicSettings }] })],
        [/^INSERT INTO infographics/, () => ({ rows: [{ id: ID }] })],
        [/^SELECT \* FROM infographics WHERE id = \$1 AND creator_id = \$2 FOR UPDATE/, () => ({ rows: [row] })],
        [/^SELECT i\.id, i\.topic/, () => ({ rows: [{ ...row, job_status: null, job_progress: null }] })],
        [/^INSERT INTO studio_jobs/, (p) => ({ rows: [{ id: 'job-new', kind: p[1], status: 'pending', payload: JSON.parse(p[2]) }] })],
        [/^SELECT p\.scheduled_time FROM scheduled_posts p/, () => ({ rows: posts.map((p) => ({ scheduled_time: p.scheduled_time })) })],
        [/^INSERT INTO scheduled_posts/, (p) => {
            posts.push({ platform: p[1], scheduled_time: p[4] });
            return { rows: [{ id: `row-${p[1]}`, platform: p[1] }] };
        }],
    );
});
afterEach(() => db.restore());

const jobPayload = () => JSON.parse(db.ran(/^INSERT INTO studio_jobs/)[0]!.params[2]);

describe('createInfographic', () => {
    it('queues one job that asks Claude (the latest Opus) to write it, then render it in the tenant’s brand', async () => {
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG', notes: 'Mention cost' });
        const insert = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.deepEqual(insert.params, [TENANT, 'RAG vs CAG vs KAG', 'Mention cost', 'ar', 'light', null, null], 'the settings’ language and theme by default, and no profile stamp for a tenant with no profile');
        const payload = jobPayload();
        assert.equal(db.ran(/^INSERT INTO studio_jobs/)[0]!.params[1], 'render_infographic');
        assert.equal(payload.infographicId, ID);
        assert.equal(payload.language, 'ar');
        assert.equal(payload.write.model, THINK_MODEL);
        assert.match(payload.write.system, /الفصحى/);
        assert.match(payload.write.user, /Mention cost/);
        assert.deepEqual(payload.brand, {
            name: BRAND.name, site: BRAND.site, handle: BRAND.handle, socials: BRAND.socials, primary: BRAND.primary, accent: BRAND.accent, photo: up(9),
        });
        assert.equal(payload.spec, undefined);
        const update = db.ran(/^UPDATE infographics SET status = \$3, theme = \$4, job_id = \$5/)[0]!;
        assert.deepEqual(update.params.slice(2), ['writing', 'light', 'job-new'], 'the job is the row’s latest');
    });

    it('takes a language and theme of its own, and refuses a topic that says nothing', async () => {
        await createInfographic(TENANT, { topic: 'Chatbot vs Agent', language: 'en', theme: 'dark' });
        assert.deepEqual(db.ran(/^INSERT INTO infographics/)[0]!.params.slice(3, 6), ['en', 'dark', null]);
        await assert.rejects(createInfographic(TENANT, { topic: 'x' }), isStudioError(400));
        await assert.rejects(createInfographic(TENANT, { topic: 'RAG', theme: 'blue' }), isStudioError(400));
    });
});

describe('createInfographic — both themes', () => {
    it('writes once in the settings’ theme and keeps the other to copy into', async () => {
        await createInfographic(TENANT, { topic: 'RAG vs CAG', theme: 'both' });
        assert.deepEqual(db.ran(/^INSERT INTO infographics/)[0]!.params.slice(4, 6), ['light', 'dark']);
        assert.ok(jobPayload().write, 'Claude is asked once');
    });
});

describe('updateInfographic, rerenderInfographic, copyInfographic', () => {
    it('an edited spec is made consistent with the row, then rendered again without Claude', async () => {
        const edited = { ...SPEC, dir: 'ltr', title: ['wrong'], columns: [column('RAG'), column('CAG')] };
        await updateInfographic(TENANT, ID, { spec: edited });
        const payload = jobPayload();
        assert.equal(payload.write, undefined);
        assert.equal(payload.spec.dir, 'rtl', 'from the row’s language');
        assert.deepEqual(payload.spec.title, ['RAG', 'CAG'], 'from the names');
        assert.equal(db.ran(/^UPDATE infographics SET status = \$3/)[0]!.params[2], 'rendering');
    });

    it('a caption alone is saved, and its problems worked out again: no render', async () => {
        await updateInfographic(TENANT, ID, { caption: 'RAG only' });
        assert.equal(db.ran(/^INSERT INTO studio_jobs/).length, 0);
        const save = db.ran(/^UPDATE infographics SET caption = \$3, error = \$4/)[0]!;
        assert.equal(save.params[2], 'RAG only');
        assert.match(save.params[3], /doesn't mention «CAG», «KAG»/);
    });

    it('refuses an edit while a job is open or once scheduled', async () => {
        for (const status of ['writing', 'rendering', 'scheduled']) {
            row.status = status;
            await assert.rejects(updateInfographic(TENANT, ID, { caption: CAPTION }), isStudioError(409), status);
        }
        await assert.rejects(updateInfographic(TENANT, 'nope', { caption: CAPTION }), isStudioError(404));
    });

    it('renders the same spec in another theme, or asks Claude again with rewrite', async () => {
        await rerenderInfographic(TENANT, ID, { theme: 'light' });
        assert.equal(jobPayload().theme, 'light');
        assert.deepEqual(jobPayload().spec, SPEC);
        db.statements.length = 0;
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.ok(jobPayload().write);
        assert.equal(db.ran(/^UPDATE infographics SET status = \$3/)[0]!.params[2], 'writing');
    });

    it('copies it into the other theme as a row of its own', async () => {
        row.review = { objections: [{ comment: 'c', reply: 'r' }] };
        await copyInfographic(TENANT, ID, {});
        const insert = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.equal(insert.params[4], 'light', 'dark → light');
        assert.equal(insert.params[6], CAPTION, 'the caption goes with it');
        assert.deepEqual(JSON.parse(insert.params[7]), row.review, 'and its review');
        assert.deepEqual(jobPayload().spec, SPEC);
    });
});

describe('scheduleInfographic', () => {
    it('posts the MP4 with its caption and cover: Instagram + Facebook as one row, YouTube beside it', async () => {
        const outcome = await scheduleInfographic(TENANT, ID, { scheduled_time: '2026-10-14T16:00:00Z' }, NOW);
        const [meta, youtube] = db.ran(/^INSERT INTO scheduled_posts/);
        assert.deepEqual(meta!.params.slice(0, 4), [TENANT, 'both', CAPTION, up(1)]);
        assert.equal(meta!.params[5], up(3), 'the cover');
        assert.deepEqual(youtube!.params.slice(0, 4), [TENANT, 'youtube', CAPTION, up(1)]);
        assert.equal(youtube!.params[6], meta!.params[6], 'one group');
        assert.deepEqual(JSON.parse(youtube!.params[7]), { title: headline(SPEC), language: 'ar' });
        assert.equal(outcome.scheduled_time, '2026-10-14T16:00:00.000Z');
        assert.ok(db.ran(/pg_advisory_xact_lock/).length, 'under the tenant’s publishing lock');
        const saved = JSON.parse(db.ran(/^UPDATE infographics SET status = 'scheduled'/)[0]!.params[2]);
        assert.deepEqual(saved.row_ids, ['row-both', 'row-youtube']);
    });

    it('takes the next free posting slot (the reels’ times) when no time is given, or now', async () => {
        await scheduleInfographic(TENANT, ID, {}, NOW);
        assert.equal((posts[0]!.scheduled_time as Date).toISOString(), '2026-10-13T16:00:00.000Z', '19:00 in Riyadh, the fixture’s post_at');
        posts = [];
        await scheduleInfographic(TENANT, ID, { now: true }, NOW);
        assert.equal((posts[0]!.scheduled_time as Date).getTime(), NOW);
    });

    it('refuses a caption that isn’t about the GIF, before writing anything', async () => {
        row.caption = 'RAG وحده';
        await assert.rejects(scheduleInfographic(TENANT, ID, {}, NOW), (err: unknown) => isStudioError(409)(err) && /«CAG»/.test(String((err as Error).message) + JSON.stringify((err as { problems?: unknown }).problems ?? '')));
        assert.equal(db.ran(/^INSERT INTO scheduled_posts/).length, 0);
    });

    it('only a ready one, and only where the brand settings post', async () => {
        row.status = 'rendering';
        await assert.rejects(scheduleInfographic(TENANT, ID, {}, NOW), isStudioError(409));
        row.status = 'ready';
        infographicSettings = { ...BRAND, platforms: ['instagram'] };
        await scheduleInfographic(TENANT, ID, {}, NOW);
        assert.deepEqual(posts.map((p) => p.platform), ['instagram']);
    });
});

describe('nextInfographicSlot: what the Schedule dialog says "the next free slot" is (UX US1, IG-01)', () => {
    it('is the instant Schedule would take with no time given, and the tenant’s zone, so the dialog can say time and city', async () => {
        const preview = await nextInfographicSlot(TENANT, NOW);
        assert.deepEqual(preview, { next_slot: '2026-10-13T16:00:00.000Z', timezone: 'Asia/Riyadh' }, '19:00 in Riyadh, the fixture’s post_at');
        await scheduleInfographic(TENANT, ID, {}, NOW);
        assert.equal((posts[0]!.scheduled_time as Date).toISOString(), preview.next_slot, 'the same slot the preview named');
    });

    it('skips a slot a pending post already holds, exactly as Schedule does', async () => {
        posts = [{ platform: 'both', scheduled_time: new Date('2026-10-13T16:00:00Z') }];
        const preview = await nextInfographicSlot(TENANT, NOW);
        assert.equal(preview.next_slot, '2026-10-14T16:00:00.000Z', 'today’s 19:00 is taken: tomorrow’s');
        await scheduleInfographic(TENANT, ID, {}, NOW);
        assert.equal((posts[1]!.scheduled_time as Date).toISOString(), preview.next_slot);
    });

    it('writes nothing: it is a read', async () => {
        await nextInfographicSlot(TENANT, NOW);
        assert.equal(db.statements.filter((s) => /^(INSERT|UPDATE|DELETE)/i.test(s.sql)).length, 0);
        assert.equal(db.ran(/pg_advisory_xact_lock/).length, 0, 'and takes no publishing lock');
    });
});

// ─── The Mac is the owner's (G1), and a tenant's infographic is written on the server (P32) ──────────

const NEW_TENANT = '44444444-4444-4444-8444-444444444444';

/** What the layer hands back for a call that worked: `json` is the answer, the rest is the bookkeeping `generate` returns. */
const layerResult = (json: unknown, over: Partial<AiGenerateResult> = {}): AiGenerateResult => ({
    json, usage: { in: 3000, out: 2500 }, billed: [{ model: 'claude-opus-5-5', in: 3000, out: 2500 }], model: 'claude-opus-5-5', provider: 'anthropic',
    stopReason: 'end_turn', elapsed_ms: 40_000, usd: 0.062, priced: true, costSource: 'table', effort: 'high', route: 'default', usageId: '901', ...over,
});

/** A column as the model writes it (WRITE_SCHEMA): the same words as `column()`, with its diagrams as `diagram` and `icon`/`label`. */
const answerColumn = (name: string) => ({
    name, logo: 'PostgreSQL', examples: ['PostgreSQL', 'postgresql', ' Veeam '],
    kind: 'معرفة ضخمة ومتغيّرة', note: 'أكبر من السياق، وتتجدّد باستمرار', hero: { kind: 'docs', label: '10K+ docs' },
    steps: [
        { title: 'التقطيع والتضمين', desc: 'تُقسَّم المستندات إلى مقاطع', diagram: { kind: 'chunk-db' } },
        { title: 'استرجاع الأقرب', desc: 'يُطابَق السؤال مع أقرب المقاطع', diagram: { kind: 'icon', icon: 'robot' } },
        { title: 'الدمج والتوليد', desc: 'تُضاف أفضل المقاطع إلى الموجِّه', diagram: { kind: 'augment', label: 'LLM' } },
    ],
});
const REVIEW = { objections: [{ comment: 'On demand, not on upload', reply: 'True.' }, { comment: 'It depends', reply: 'It does.' }] };
const ANSWER = {
    subtitle: SPEC.subtitle.text, accent: SPEC.subtitle.accent, columns: ['RAG', 'CAG', 'KAG'].map(answerColumn), caption: CAPTION, review: REVIEW,
};
/** What the worker's `specFromAnswer` makes of ANSWER, less the logos it finds in simple-icons: `SPEC` with each column's examples as names. */
const WRITTEN_SPEC = {
    ...SPEC,
    columns: SPEC.columns.map((c) => ({ ...c, examples: [{ title: 'PostgreSQL', hex: null, path: null }, { title: 'Veeam', hex: null, path: null }] })),
};

describe('the Mac is the owner’s: Claude writes an infographic on it only for him and the tenants added in studio.mac_brain_tenants', () => {
    let saved: string | null;
    let asked: AiGenerateArgs[];
    let restoreCaller: AiCaller;
    beforeEach(() => {
        saved = null;
        asked = [];
        db.routes.push([/^SELECT value, is_secret FROM app_settings WHERE key = \$1$/, (p) => ({
            rows: p[0] === 'studio.mac_brain_tenants' && saved !== null ? [{ value: saved, is_secret: false }] : [],
        })]);
        restoreCaller = setAiCaller(async (args) => { asked.push(args); return layerResult(ANSWER); });
    });
    afterEach(() => { setAiCaller(restoreCaller); });
    const wrote = () => db.statements.filter((s) => /^(INSERT INTO infographics|INSERT INTO studio_jobs|UPDATE infographics)/.test(s.sql));

    it('a render alone is no Claude work: it queues for a tenant that is not on the list, and the layer is not asked', async () => {
        await rerenderInfographic(NEW_TENANT, ID, { theme: 'dark' });
        assert.equal(jobPayload().write, undefined);
        assert.ok(jobPayload().spec);

        await updateInfographic(NEW_TENANT, ID, { spec: SPEC });
        await copyInfographic(NEW_TENANT, ID, { theme: 'light' });
        assert.equal(db.ran(/^INSERT INTO studio_jobs/).length, 3, 'a render, an edit and a copy');
        for (const insert of db.ran(/^INSERT INTO studio_jobs/)) assert.equal(JSON.parse(insert.params[2]).write, undefined);
        assert.equal(asked.length, 0);
    });

    it('the owner, with nothing configured, writes and rewrites on the Mac as before, and the layer is never asked', async () => {
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.ok(jobPayload().write);
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.equal(db.ran(/^INSERT INTO studio_jobs/).length, 2);
        assert.ok(JSON.parse(db.ran(/^INSERT INTO studio_jobs/)[1]!.params[2]).write);
        assert.equal(asked.length, 0, 'his work is never routed through the operator’s API key');
        assert.match(db.ran(/^INSERT INTO infographics/)[0]!.sql, /'writing'/, 'and his row is born `writing`, with no spec: the Mac writes it');
        assert.deepEqual(db.ran(/^UPDATE infographics SET status = \$3/).map((s) => s.params[2]), ['writing', 'writing']);
    });

    it('a saved list adds a tenant to the Mac, who goes to the API the moment it is taken off; the owner never does', async () => {
        saved = JSON.stringify([NEW_TENANT]);
        await createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' });
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.deepEqual(db.ran(/^INSERT INTO studio_jobs/).map((s) => Boolean(JSON.parse(s.params[2]).write)), [true, true], 'the listed tenant and the owner: the Mac writes both');
        assert.equal(asked.length, 0);

        saved = '[]';
        await createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.deepEqual(asked.map((a) => [a.purpose, a.creatorId]), [['tenant_infographic', NEW_TENANT]], 'off the list: the layer');
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.equal(asked.length, 1, 'the owner is still the Mac’s');
        assert.ok(JSON.parse(db.ran(/^INSERT INTO studio_jobs/)[3]!.params[2]).write);
        assert.equal(JSON.parse(db.ran(/^INSERT INTO studio_jobs/)[2]!.params[2]).write, undefined, 'and what the layer wrote goes to the worker to draw, not to write');
        assert.ok(wrote().length > 0);
    });

    it('a bad request is a 400, whoever asks: the layer is not asked about what is wrong', async () => {
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'x' }), isStudioError(400));
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG', theme: 'blue' }), isStudioError(400));
        assert.equal(asked.length, 0);
        assert.equal(wrote().length, 0);
    });
});

describe('a tenant’s infographic is written on the server, through the layer (P32, tenant_infographic)', () => {
    let asked: AiGenerateArgs[];
    let answer: (args: AiGenerateArgs) => Promise<AiGenerateResult>;
    let restoreCaller: AiCaller;
    let nextRow: number;
    beforeEach(() => {
        asked = [];
        nextRow = 1;
        answer = async () => layerResult(ANSWER);
        restoreCaller = setAiCaller(async (args) => { asked.push(args); return answer(args); });
        db.routes.unshift([/^INSERT INTO infographics/, () => ({ rows: [{ id: `row-${nextRow++}` }] })]);
    });
    afterEach(() => { setAiCaller(restoreCaller); });

    const jobs = () => db.ran(/^INSERT INTO studio_jobs/).map((s) => ({ kind: s.params[1], payload: JSON.parse(s.params[2]) }));
    const refusal = (status: number, code: string) => (err: unknown) => err instanceof StudioError && err.status === status && err.code === code;
    const wrote = () => db.statements.filter((s) => /^(INSERT INTO infographics|INSERT INTO studio_jobs|UPDATE infographics)/.test(s.sql));

    it('asks the layer for the tenant, with the prompts and the schema the Mac would be given, and nothing else', async () => {
        await createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG', notes: 'Mention cost' });
        assert.equal(asked.length, 1);
        const [call] = asked;
        assert.equal(call!.purpose, 'tenant_infographic');
        assert.equal(call!.creatorId, NEW_TENANT);
        // The Mac's `write`, for the same request: the owner's payload builder, with the same context.
        const mac = renderPayload('x', { topic: 'RAG vs CAG vs KAG', notes: 'Mention cost', language: 'ar' }, 'light', ELAMIR_SETTINGS, NO_BRAND, null, OWNER_CTX).write!;
        assert.equal(call!.system, mac.system, 'the same system prompt');
        assert.equal(call!.user, mac.user, 'the same user prompt');
        assert.ok('json' in call!.schema, 'WRITE_SCHEMA as plain JSON Schema');
        const sent = JSON.stringify((call!.schema as { json: unknown }).json);
        assert.ok(!/minItems|maxItems/.test(sent), 'no array bounds: structured output refuses them, and the answer is checked here');
        assert.deepEqual(Object.keys((call!.schema as { json: { properties: object } }).json.properties), Object.keys(WRITE_SCHEMA.properties), 'the same fields');
        assert.ok(call!.maxTokens > 0 && call!.timeoutMs > 0 && call!.timeoutMs <= 150_000);
    });

    it('the row is born rendering with its spec, caption and review; the job is render-only: a spec, no write, in the tenant’s brand', async () => {
        const view = await createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.ok(view);
        const insert = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.match(insert.sql, /'rendering'/, 'never `writing`: nothing is left to write');
        assert.deepEqual(insert.params.slice(0, 5), [NEW_TENANT, 'RAG vs CAG vs KAG', null, 'ar', 'light']);
        assert.deepEqual(JSON.parse(insert.params[5]), WRITTEN_SPEC);
        assert.equal(insert.params[6], CAPTION);
        assert.deepEqual(JSON.parse(insert.params[7]), REVIEW);
        assert.equal(insert.params[8], null, 'no profile stamp for a tenant with no profile');

        const [job] = jobs();
        assert.equal(jobs().length, 1);
        assert.equal(job!.kind, 'render_infographic');
        assert.equal(job!.payload.write, undefined, 'the worker is not asked to think');
        assert.deepEqual(job!.payload.spec, WRITTEN_SPEC);
        assert.deepEqual(Object.keys(job!.payload).sort(), ['brand', 'infographicId', 'language', 'spec', 'theme']);
        assert.equal(job!.payload.infographicId, 'row-1');
        assert.deepEqual([job!.payload.theme, job!.payload.language], ['light', 'ar']);
        assert.equal(job!.payload.brand.site, BRAND.site);
        assert.deepEqual(db.ran(/^UPDATE infographics SET status = \$3, theme = \$4, job_id = \$5/)[0]!.params.slice(2), ['rendering', 'light', 'job-new']);
        assert.equal(db.ran(/^INSERT INTO studio_jobs/).filter((s) => s.params[1] === 'monteur_think').length, 0, 'nothing for the Mac');
    });

    it('turns the answer into the template’s spec as the worker does: dir, title, diagrams, examples as names (the logos are the worker’s), the accent only when it is in the subtitle', () => {
        const written = answerToWritten(ANSWER, 'ar');
        assert.deepEqual(written.spec, WRITTEN_SPEC);
        assert.equal(written.caption, CAPTION);
        assert.deepEqual(written.review, REVIEW);
        assert.equal(written.spec.columns[0]!.logo, undefined, 'a logo is found in simple-icons, which the server does not load');
        assert.deepEqual(specProblems(written.spec), [], 'and it passes the same checks as a spec the worker returned');
        assert.deepEqual(captionProblems(written.caption, written.spec), []);
        assert.deepEqual(answerToWritten({ ...ANSWER, accent: 'not in it' }, 'en').spec.subtitle, { text: SPEC.subtitle.text });
        assert.equal(answerToWritten(ANSWER, 'en').spec.dir, 'ltr');
        const odd = answerToWritten({ ...ANSWER, columns: [answerColumn('A'), { ...answerColumn('B'), hero: { kind: 'icon' }, examples: 'x' }], review: 'x' }, 'ar');
        assert.deepEqual(odd.spec.columns[1]!.hero, { kind: 'icon', name: 'sparkles' }, 'an icon with no name');
        assert.equal(odd.spec.columns[1]!.examples, undefined);
        assert.equal(odd.review, null);
    });

    it('refuses what the worker refuses: not 2 or 3 columns, not three steps, no name, no caption', () => {
        const bad = (answer: unknown) => () => answerToWritten(answer, 'ar');
        assert.throws(bad('x'), /not an object/);
        assert.throws(bad({ ...ANSWER, columns: [answerColumn('A')] }), /2 or 3 columns/);
        assert.throws(bad({ ...ANSWER, columns: ['A', 'B', 'C', 'D'].map(answerColumn) }), /2 or 3 columns/);
        assert.throws(bad({ ...ANSWER, columns: [answerColumn('A'), { ...answerColumn('B'), steps: answerColumn('B').steps.slice(0, 2) }] }), /column 2 has 2 steps, not 3/);
        assert.throws(bad({ ...ANSWER, columns: [answerColumn('A'), answerColumn(' ')] }), /column 2 has no name/);
        assert.throws(bad({ ...ANSWER, caption: ' ' }), /no caption/);
    });

    it('the schema it sends is closed and has no array bounds, for every provider that will take it', () => {
        const { json } = layerWriteSchema() as { json: Record<string, any> };
        const objects: Record<string, any>[] = [];
        (function walk(node: unknown): void {
            if (Array.isArray(node)) return node.forEach(walk);
            if (!node || typeof node !== 'object') return;
            if ((node as Record<string, unknown>).type === 'object') objects.push(node as Record<string, any>);
            Object.values(node).forEach(walk);
        })(json);
        assert.ok(objects.length >= 6);
        for (const o of objects) assert.equal(o.additionalProperties, false);
        assert.ok(!/minItems|maxItems/.test(JSON.stringify(json)));
        assert.ok((json.required as string[]).includes('caption'));
        assert.ok('minItems' in WRITE_SCHEMA.properties.columns, 'and WRITE_SCHEMA itself, the Mac’s, is not changed');
    });

    it('both themes: written once, two rows born rendering, two render-only jobs', async () => {
        await createInfographic(NEW_TENANT, { topic: 'RAG vs CAG', theme: 'both' });
        assert.equal(asked.length, 1, 'the model is asked once');
        const inserts = db.ran(/^INSERT INTO infographics/);
        assert.deepEqual(inserts.map((s) => s.params[4]), ['light', 'dark'], 'the settings’ theme, then the other');
        assert.deepEqual(inserts.map((s) => s.params[6]), [CAPTION, CAPTION]);
        assert.deepEqual(jobs().map((j) => [j.payload.infographicId, j.payload.theme, Boolean(j.payload.write)]), [['row-1', 'light', false], ['row-2', 'dark', false]]);
        assert.deepEqual(jobs().map((j) => j.payload.spec), [WRITTEN_SPEC, WRITTEN_SPEC]);
    });

    it('no provider: 409 NEEDS_AI_PROVIDER, saying where to fix it and that the Mac was not tried; no transaction, no row, no job', async () => {
        answer = async () => { throw new AiError({ kind: 'no_provider', provider: '', model: '', message: 'No AI provider is ready: save an API key for one in Operations → AI providers.' }); };
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' }), (err: unknown) => refusal(409, 'NEEDS_AI_PROVIDER')(err)
            && /Operations → AI providers/.test((err as Error).message) && /Nothing was sent to the Mac/.test((err as Error).message));
        assert.equal(asked.length, 1);
        assert.equal(wrote().length, 0);
        assert.equal(db.ran(/^BEGIN$/).length, 0, 'it never got as far as a transaction');
        assert.equal(jobs().length, 0);
    });

    it('a spent budget is 429 AI_BUDGET_SPENT with its own words; the provider being down is a 503 that may pass; a bad key a 503 that will not', async () => {
        answer = async () => { throw new BudgetRefused('tenant_day', 2, 2, 'anthropic', 'claude-opus-5-5'); };
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' }), (err: unknown) => refusal(429, 'AI_BUDGET_SPENT')(err) && /daily AI budget is spent/.test((err as Error).message));
        answer = async () => { throw new AiError({ kind: 'server', provider: 'anthropic', model: 'm', status: 529, message: 'overloaded' }); };
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' }), refusal(503, 'AI_UNAVAILABLE'));
        answer = async () => { throw new AiError({ kind: 'auth', provider: 'anthropic', model: 'm', status: 401, message: 'invalid x-api-key' }); };
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' }), refusal(503, 'AI_PROVIDER_REJECTED'));
        assert.equal(wrote().length, 0);
    });

    it('an answer that is no infographic is a 502 and writes nothing', async () => {
        answer = async () => layerResult({ ...ANSWER, columns: [answerColumn('A')] });
        await assert.rejects(createInfographic(NEW_TENANT, { topic: 'RAG vs CAG vs KAG' }), (err: unknown) => refusal(502, 'AI_ANSWER_UNUSABLE')(err) && /2 or 3 columns/.test((err as Error).message));
        assert.equal(wrote().length, 0);
    });

    it('the layer itself refuses the Mac’s tenants (the owner): a 409 MAC_BRAIN_TENANT, never a write', async () => {
        answer = async (args) => { throw new MacBrainTenantRefused(args.purpose, args.creatorId!); };
        // Reached only by a caller that routed the owner here: the create path sends him to the Mac, so call the writer as that caller would.
        await assert.rejects(writeInfographicOnServer({ creatorId: TENANT, topic: 'RAG', notes: null, language: 'ar', avoid: [], ctx: OWNER_CTX }), refusal(409, 'MAC_BRAIN_TENANT'));
    });

    it('writes it again on the server, for a rewrite: the row’s topic, a new spec, caption, review and stamp, and a render-only job', async () => {
        row.notes = 'Mention cost';
        await rerenderInfographic(NEW_TENANT, ID, { rewrite: true, theme: 'light' });
        assert.deepEqual(asked.map((a) => [a.purpose, a.creatorId]), [['tenant_infographic', NEW_TENANT]]);
        assert.match(asked[0]!.user as string, /^Topic: RAG vs CAG vs KAG[\s\S]*Mention cost/);
        const update = db.ran(/^UPDATE infographics SET spec = \$3::jsonb, caption = \$4, review = \$5::jsonb, profile_version = \$6/)[0]!;
        assert.deepEqual(JSON.parse(update.params[2]), WRITTEN_SPEC);
        assert.equal(update.params[3], CAPTION);
        assert.deepEqual(JSON.parse(update.params[4]), REVIEW);
        const [job] = jobs();
        assert.equal(job!.payload.write, undefined);
        assert.deepEqual(job!.payload.spec, WRITTEN_SPEC);
        assert.equal(job!.payload.theme, 'light');
        assert.equal(db.ran(/^UPDATE infographics SET status = \$3/)[0]!.params[2], 'rendering');
    });

    it('a rewrite that would be refused costs nothing: a row that is busy, or a theme that is wrong, never reaches the model', async () => {
        row.status = 'rendering';
        await assert.rejects(rerenderInfographic(NEW_TENANT, ID, { rewrite: true }), isStudioError(409));
        row.status = 'ready';
        await assert.rejects(rerenderInfographic(NEW_TENANT, ID, { rewrite: true, theme: 'blue' }), isStudioError(400));
        assert.equal(asked.length, 0);
        assert.equal(wrote().length, 0);
    });

    it('a row with no spec asked to render is a rewrite: the server’s for a tenant, never a write job for the Mac', async () => {
        row.spec = null;
        row.status = 'failed';
        await rerenderInfographic(NEW_TENANT, ID, {});
        assert.equal(asked.length, 1);
        assert.deepEqual(jobs().map((j) => Boolean(j.payload.write)), [false]);
    });

    it('a rewrite with no provider is the same 409, and the row does not go writing', async () => {
        answer = async () => { throw new AiError({ kind: 'no_provider', provider: '', model: '', message: 'x' }); };
        await assert.rejects(rerenderInfographic(NEW_TENANT, ID, { rewrite: true }), refusal(409, 'NEEDS_AI_PROVIDER'));
        assert.equal(wrote().length, 0);
        assert.equal(db.ran(/^BEGIN$/).length, 0);
    });

    it('the render-only job it queued is applied as any render is: the row’s own spec and caption stay, and the problems are worked out', async () => {
        // The worker returns `written: null` for a render-only job; the row already holds what the server wrote.
        db.routes.unshift(
            [/^SELECT id, creator_id, kind, status, payload FROM studio_jobs/, () => ({ rows: [{ id: JOB, creator_id: NEW_TENANT, kind: 'render_infographic', status: 'claimed', payload: { infographicId: ID } }] })],
            [/^SELECT job_id, spec, caption, topic, notes, language, pair_theme, profile_version FROM infographics/, () => ({ rows: [{ ...row, job_id: JOB, spec: WRITTEN_SPEC, caption: 'RAG and CAG' }] })],
        );
        const RESULT = { mp4_url: up(4), gif_url: up(5), cover_url: up(6), gif_width: 720, gif_fps: 15 };
        assert.equal(await completeJob(NEW_TENANT, JOB, RESULT), 'applied');
        const u = db.ran(/^UPDATE infographics SET status = 'ready'/)[0]!;
        assert.deepEqual(JSON.parse(u.params[2]), WRITTEN_SPEC);
        assert.equal(u.params[3], 'RAG and CAG');
        assert.match(u.params[5], /doesn't mention «KAG»/, 'what the model missed is kept for the operator to fix, as for the owner');
        assert.equal(u.params[6], false, 'and the review the row has stays');
    });
});

describe('deleteInfographic', () => {
    it('deletes the row and fails its job if the worker hasn’t taken it yet', async () => {
        db.routes.unshift([/^DELETE FROM infographics/, () => ({ rows: [{ job_id: JOB }] })]);
        await deleteInfographic(TENANT, ID);
        const fail = db.ran(/^UPDATE studio_jobs SET status = 'failed', error = 'The infographic was deleted\.'/)[0]!;
        assert.deepEqual(fail.params, [JOB, TENANT]);
        assert.match(fail.sql, /status = 'pending'/, 'a running render finishes; its result is dropped');
    });

    it('is a 404 for one that isn’t there', async () => {
        await assert.rejects(deleteInfographic(TENANT, ID), isStudioError(404));
    });
});

describe('the job: completeJob and failJob', () => {
    const RESULT = { mp4_url: up(4), gif_url: up(5), cover_url: up(6), gif_width: 720, gif_fps: 15 };
    beforeEach(() => {
        db.routes.unshift([/^SELECT id, creator_id, kind, status, payload FROM studio_jobs/, () => ({
            rows: [{ id: JOB, creator_id: TENANT, kind: 'render_infographic', status: 'claimed', payload: { infographicId: ID } }],
        })]);
        db.routes.unshift([/^SELECT job_id, spec, caption, topic, notes, language, pair_theme, profile_version FROM infographics/, () => ({ rows: [row] })]);
    });
    const applied = () => db.ran(/^UPDATE infographics SET status = 'ready'/)[0]!;

    it('stores the review Claude wrote with it; a re-render keeps the one it had', async () => {
        const review = { objections: [{ comment: 'On demand, not on upload', reply: 'True; every cache miss is the same CPU work.' }] };
        await completeJob(TENANT, JOB, { ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'm', review } });
        let u = applied();
        assert.match(u.sql, /review = CASE WHEN \$7::boolean THEN \$8::jsonb ELSE review END/);
        assert.equal(u.params[6], true);
        assert.deepEqual(JSON.parse(u.params[7]), review);
        db.statements.length = 0;
        await completeJob(TENANT, JOB, RESULT);
        u = applied();
        assert.equal(u.params[6], false, 'no write: the stored review stays');
    });

    it('stores what Claude wrote and the worker rendered, with its files', async () => {
        assert.equal(await completeJob(TENANT, JOB, { ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'claude-opus-5-5' } }), 'applied');
        const u = applied();
        assert.deepEqual(JSON.parse(u.params[2]), SPEC);
        assert.equal(u.params[3], CAPTION);
        assert.equal(JSON.parse(u.params[4]).gif_url, up(5));
        assert.equal(JSON.parse(u.params[4]).model, 'claude-opus-5-5');
        assert.equal(u.params[5], null, 'nothing to fix');
    });

    it('keeps what to fix on a ready one: here, a caption that misses a column', async () => {
        await completeJob(TENANT, JOB, { ...RESULT, written: { spec: SPEC, caption: 'RAG and CAG', model: 'm' } });
        assert.match(applied().params[5], /doesn't mention «KAG»/);
    });

    it('both themes: once Claude’s answer lands, the copy in the other theme is queued with the same brand, and Claude isn’t asked again', async () => {
        row.pair_theme = 'light';
        db.routes.unshift([/^SELECT id, creator_id, kind, status, payload FROM studio_jobs/, () => ({
            rows: [{ id: JOB, creator_id: TENANT, kind: 'render_infographic', status: 'claimed', payload: {
                infographicId: ID, theme: 'dark', language: 'ar', brand: { site: 'elamirmansour.dev' }, write: { system: 's' },
            } }],
        })]);
        db.routes.unshift([/^INSERT INTO infographics/, () => ({ rows: [{ id: 'copy-1' }] })]);
        await completeJob(TENANT, JOB, { ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'm' } });
        const copy = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.deepEqual(copy.params.slice(3, 5), ['ar', 'light']);
        assert.deepEqual(JSON.parse(copy.params[5]), SPEC);
        assert.equal(copy.params[6], CAPTION);
        const payload = jobPayload();
        assert.equal(payload.infographicId, 'copy-1');
        assert.equal(payload.theme, 'light');
        assert.deepEqual(payload.spec, SPEC);
        assert.equal(payload.write, undefined);
        assert.deepEqual(payload.brand, { site: 'elamirmansour.dev' });
        assert.ok(db.ran(/^UPDATE infographics SET pair_theme = NULL WHERE id = \$1/).length, 'asked once, done once');
    });

    it('a render without a pair makes no copy', async () => {
        await completeJob(TENANT, JOB, { ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'm' } });
        assert.equal(db.ran(/^INSERT INTO infographics/).length, 0);
    });

    it('drops the result of a render that is no longer the latest', async () => {
        row.job_id = 'another-job';
        assert.equal(await completeJob(TENANT, JOB, RESULT), 'dropped');
        assert.equal(db.ran(/^UPDATE infographics/).length, 0);
    });

    it('a failure marks it failed only while this job is its latest and still open', async () => {
        await failJob(TENANT, JOB, 'Claude didn’t answer');
        const fail = db.ran(/^UPDATE infographics SET status = 'failed'/)[0]!;
        assert.deepEqual(fail.params, [ID, TENANT, 'Claude didn’t answer', JOB]);
        assert.match(fail.sql, /job_id = \$4 AND status IN \('writing', 'rendering'\)/);
    });
});

describe('normaliseSpec', () => {
    it('refuses what the page can’t draw with a 400', () => {
        assert.throws(() => normaliseSpec({ columns: [column('A')] }, 'ar'), isStudioError(400));
        assert.throws(() => normaliseSpec('x', 'ar'), isStudioError(400));
    });
});

// ─── The profile stamp (P7) ─────────────────────────────────────────────────────────────

describe('profile_version — createInfographic', () => {
    const NOBODY = '99999999-9999-4999-8999-999999999999';
    /** `profile_version` is the INSERT's last column and parameter. */
    const stamped = () => {
        const [insert] = db.ran(/^INSERT INTO infographics/);
        assert.ok(insert, 'an infographic row was inserted');
        assert.match(insert!.sql, /\(creator_id, topic, notes, language, theme, pair_theme, status, profile_version\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, 'writing', \$7\)/);
        return insert!.params[6];
    };

    it('carries the version of the tenant’s stored profile', async () => {
        db.routes.push(profileReads({ [TENANT]: 7 }).route);
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.equal(stamped(), 7);
    });

    it('carries null for a tenant with no stored profile', async () => {
        db.routes.push(profileReads({ [NOBODY]: 7 }).route);
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.equal(stamped(), null);
    });

    it('still creates the row and queues Claude, with null, when the context\'s read fails (the owner\'s tenant falls back)', async () => {
        const { reads, route } = profileReads({ [TENANT]: 7 });
        reads.failFrom = 3; // the connection drops after getStudioSettings' own read and the Brand Kit's: what the context reads next is what fails
        db.routes.push(route);
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.ok(reads.creators.length >= 3, 'the context did ask');
        assert.equal(stamped(), null, 'unknown is not the version it was');
        assert.ok(jobPayload().write, 'and Claude was asked to write it');
    });

    it('takes the stamp from the context its prompt is built from: the settings\' read, the Brand Kit\'s and that one, and no read of its own', async () => {
        const { reads, route } = profileReads({ [TENANT]: 7 });
        db.routes.push(route);
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' });
        assert.deepEqual(reads.creators, [TENANT, TENANT, TENANT]);
        assert.equal(stamped(), 7);
    });

    it('reads before the transaction opens, and a "both themes" request stamps its one write once', async () => {
        const { reads, route } = profileReads({ [TENANT]: 7 });
        db.routes.push(route);
        await createInfographic(TENANT, { topic: 'RAG vs CAG', theme: 'both' });
        const order = db.statements.map((s) => s.sql);
        const lastRead = order.map((s, i) => (/FROM creator_profiles/.test(s) ? i : -1)).filter((i) => i >= 0).at(-1)!;
        assert.ok(lastRead < order.indexOf('BEGIN'), 'no profile read inside the transaction: it takes no part in its lock order');
        assert.equal(db.ran(/^INSERT INTO infographics/).length, 1, 'the other theme is a copy made later, from this row');
        assert.equal(stamped(), 7);
        assert.ok(reads.creators.length >= 2);
    });

    it('costs no query beyond the settings’ own when a request scope is open', async () => {
        const { reads, route } = profileReads({ [TENANT]: 7 });
        db.routes.push(route);
        await withProfileCache(() => createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG' }));
        assert.equal(reads.creators.length, 1);
        assert.equal(stamped(), 7);
    });
});

describe('profile_version — a copy takes its source’s stamp, a rewrite restamps', () => {
    const restamps = () => db.ran(/^UPDATE infographics SET profile_version = \$3 WHERE id = \$1 AND creator_id = \$2/);

    it('copyInfographic carries the source’s version, not the profile’s version now', async () => {
        row.profile_version = 4;
        const { reads, route } = profileReads({ [TENANT]: 9 });
        db.routes.push(route);
        await copyInfographic(TENANT, ID, {});
        const insert = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.match(insert.sql, /\(creator_id, topic, notes, language, theme, status, spec, caption, review, profile_version\) VALUES \(.*, \$9\)/);
        assert.equal(insert.params[8], 4);
        assert.equal(reads.creators.length, 2, 'only the settings’ own read and the Brand Kit’s (no request cache here): a copy asks nothing of the profile for a context');
    });

    it('copyInfographic of a row with no stamp is unstamped, though the tenant has a profile now', async () => {
        row.profile_version = null;
        db.routes.push(profileReads({ [TENANT]: 9 }).route);
        await copyInfographic(TENANT, ID, {});
        assert.equal(db.ran(/^INSERT INTO infographics/)[0]!.params[8], null);
        delete row.profile_version; // a row the fake database never gave the column at all reads the same
        db.statements.length = 0;
        await copyInfographic(TENANT, ID, {});
        assert.equal(db.ran(/^INSERT INTO infographics/)[0]!.params[8], null);
    });

    it('rerenderInfographic with rewrite restamps with the version now, in the transaction that queues Claude, after the queue accepted it', async () => {
        row.profile_version = 4;
        db.routes.push(profileReads({ [TENANT]: 9 }).route);
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.deepEqual(restamps().map((s) => s.params), [[ID, TENANT, 9]]);
        const order = db.statements.map((s) => s.sql);
        const at = (re: RegExp) => order.findIndex((s) => re.test(s));
        assert.ok(at(/^BEGIN$/) < at(/^INSERT INTO studio_jobs/) && at(/^INSERT INTO studio_jobs/) < at(/^UPDATE infographics SET profile_version/), 'queued first: a refused rewrite writes nothing');
        assert.ok(at(/^UPDATE infographics SET profile_version/) < at(/^COMMIT$/), 'and committed with it');
        assert.ok(jobPayload().write, 'Claude wrote it again');
    });

    it('a row with no spec is written again too, so it restamps', async () => {
        row.spec = null;
        db.routes.push(profileReads({ [TENANT]: 9 }).route);
        await rerenderInfographic(TENANT, ID, {});
        assert.deepEqual(restamps().map((s) => s.params), [[ID, TENANT, 9]]);
    });

    it('rerenderInfographic of the same spec, and an edit, leave the stamp alone: nothing was generated', async () => {
        row.profile_version = 4;
        db.routes.push(profileReads({ [TENANT]: 9 }).route);
        await rerenderInfographic(TENANT, ID, { theme: 'light' });
        await updateInfographic(TENANT, ID, { spec: SPEC });
        await updateInfographic(TENANT, ID, { caption: 'RAG only' });
        assert.equal(restamps().length, 0);
        assert.equal(db.ran(/profile_version/).length, 0, 'no statement of theirs names the column');
    });

    it('a rewrite whose context read fails is stamped null: unknown is not the old version (the owner\'s tenant falls back)', async () => {
        row.profile_version = 4;
        const { reads, route } = profileReads({ [TENANT]: 9 });
        reads.failFrom = 3; // the connection drops after getStudioSettings' own read and the Brand Kit's
        db.routes.push(route);
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.ok(reads.creators.length >= 3, 'the context did ask');
        assert.deepEqual(restamps().map((s) => s.params), [[ID, TENANT, null]]);
        assert.ok(jobPayload().write, 'and Claude is still asked');
    });

    it('a rewrite reads the context once, after the settings\' read and the Brand Kit\'s, and restamps with its version', async () => {
        const { reads, route } = profileReads({ [TENANT]: 9 });
        db.routes.push(route);
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.deepEqual(reads.creators, [TENANT, TENANT, TENANT]);
        assert.deepEqual(restamps().map((s) => s.params), [[ID, TENANT, 9]]);
        assert.equal(db.ran(/^BEGIN$/).length, 1);
    });

    it('a plain re-render, an edit and a copy read no context: only the settings\' own profile read and the Brand Kit\'s', async () => {
        const { reads, route } = profileReads({ [TENANT]: 9 });
        db.routes.push(route);
        await rerenderInfographic(TENANT, ID, { theme: 'light' });
        assert.equal(reads.creators.length, 2, 'a re-render of the same spec: the settings\' read and the Brand Kit\'s');
        await copyInfographic(TENANT, ID, {});
        assert.equal(reads.creators.length, 4, 'and a copy adds those two, nothing more');
        await updateInfographic(TENANT, ID, { spec: SPEC });
        assert.equal(reads.creators.length, 6);
        assert.ok(!jobPayload().write);
    });

    it('a row with no spec is a rewrite found out in the lock: its first attempt writes nothing, the context is read, the second writes and restamps', async () => {
        row.spec = null;
        const { reads, route } = profileReads({ [TENANT]: 9 });
        db.routes.push(route);
        await rerenderInfographic(TENANT, ID, {});
        assert.deepEqual(reads.creators, [TENANT, TENANT, TENANT], 'the settings\' read and the Brand Kit\'s, then the context\'s once the row was known to need it');
        assert.equal(db.ran(/^BEGIN$/).length, 2);
        assert.equal(db.ran(/^ROLLBACK$/).length, 1, 'the attempt that found out');
        assert.equal(db.ran(/^COMMIT$/).length, 1);
        assert.equal(db.ran(/^INSERT INTO studio_jobs/).length, 1, 'one job: the first attempt queued nothing');
        assert.deepEqual(restamps().map((s) => s.params), [[ID, TENANT, 9]]);
        assert.ok(jobPayload().write);
    });
});

describe('profile_version — the "both themes" copy, made when Claude’s answer lands', () => {
    const RESULT = { mp4_url: up(4), gif_url: up(5), cover_url: up(6), gif_width: 720, gif_fps: 15 };
    const WRITTEN = { ...RESULT, written: { spec: SPEC, caption: CAPTION, model: 'm' } };
    let reads: ReturnType<typeof profileReads>['reads'];

    beforeEach(() => {
        row.pair_theme = 'light';
        const pair = profileReads({ [TENANT]: 9 });
        reads = pair.reads;
        db.routes.unshift(
            [/^SELECT id, creator_id, kind, status, payload FROM studio_jobs/, () => ({
                rows: [{ id: JOB, creator_id: TENANT, kind: 'render_infographic', status: 'claimed', payload: {
                    infographicId: ID, theme: 'dark', language: 'ar', brand: { site: 'elamirmansour.dev' }, write: { system: 's' },
                } }],
            })],
            [/^SELECT job_id, spec, caption, topic, notes, language, pair_theme, profile_version FROM infographics/, () => ({ rows: [row] })],
            [/^INSERT INTO infographics/, () => ({ rows: [{ id: 'copy-1' }] })],
            pair.route,
        );
    });

    it('carries the written row’s stamp, which is the version it was queued under, not the profile’s version now', async () => {
        row.profile_version = 4;
        await completeJob(TENANT, JOB, WRITTEN);
        const copy = db.ran(/^INSERT INTO infographics/)[0]!;
        assert.match(copy.sql, /\(creator_id, topic, notes, language, theme, status, spec, caption, review, profile_version\) VALUES \(.*, \$9\)/);
        assert.equal(copy.params[8], 4, 'the profile moved on to 9 while Claude wrote; these words were written under 4');
    });

    it('is unstamped when the written row is', async () => {
        row.profile_version = null;
        await completeJob(TENANT, JOB, WRITTEN);
        assert.equal(db.ran(/^INSERT INTO infographics/)[0]!.params[8], null);
    });

    it('reads nothing of the profile: completing a job is not a generation', async () => {
        row.profile_version = 4;
        await completeJob(TENANT, JOB, WRITTEN);
        assert.equal(reads.creators.length, 0);
    });
});

describe('renderPayload and the Brand Kit (docs: contract §4)', () => {
    const LOGO = { url: 'https://msg-response-auto.vercel.app/api/uploads/6f1c2a90-3b7e-4d21-9a55-0c8e7d4b1f23', width: 1200, height: 400, alpha: true, tone: 'dark' as const, colour: '#0E3B5C' };
    const row = { topic: 'RAG vs CAG vs KAG', notes: null, language: 'ar' as const };
    const spec = { columns: [] };

    it('NO_BRAND is today\'s brand, key for key: no logo key at all', () => {
        const out = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, NO_BRAND, spec);
        assert.deepEqual(Object.keys(out.brand), ['name', 'site', 'handle', 'socials', 'primary', 'accent', 'photo']);
        assert.equal(JSON.stringify(out).includes('"logo"'), false);
        assert.equal(JSON.stringify(out), JSON.stringify(renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: null, colours: null }, spec)));
        assert.equal(JSON.stringify(payloadBrand(ELAMIR_SETTINGS.infographic)), JSON.stringify(out.brand), 'payloadBrand with no logo is the one-argument call');
    });

    it('a logo: only brand.logo is added, last, in the six-key order', () => {
        const plain = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, NO_BRAND, spec);
        const out = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: LOGO, colours: null }, spec);
        assert.deepEqual(Object.keys(out.brand), ['name', 'site', 'handle', 'socials', 'primary', 'accent', 'photo', 'logo']);
        assert.equal(JSON.stringify(out.brand.logo), JSON.stringify(LOGO));
        const { logo: _logo, ...rest } = out.brand;
        assert.equal(JSON.stringify({ ...out, brand: rest }), JSON.stringify(plain));
    });

    it('the switch moves nothing in an infographic: logo + switch on is the same payload as logo + switch off', () => {
        const off = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: LOGO, colours: null }, spec);
        const on = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: LOGO, colours: brandColours('#0E3B5C', '#F2A33A') }, spec);
        assert.equal(JSON.stringify(on), JSON.stringify(off));
        const noLogo = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: null, colours: brandColours('#0E3B5C', '#F2A33A') }, spec);
        assert.equal(JSON.stringify(noLogo), JSON.stringify(renderPayload('x', row, 'dark', ELAMIR_SETTINGS, NO_BRAND, spec)));
    });

    it('write mode carries the logo in the same brand, so a pair copied from the written job keeps it', () => {
        const out = renderPayload('x', row, 'dark', ELAMIR_SETTINGS, { logo: LOGO, colours: null }, null, OWNER_CTX);
        assert.deepEqual(out.brand.logo, LOGO);
        assert.ok(out.write);
    });
});

describe('every queue site carries the tenant\'s stored logo (docs: contract §4)', () => {
    const LOGO = { url: 'https://msg-response-auto.vercel.app/api/uploads/6f1c2a90-3b7e-4d21-9a55-0c8e7d4b1f23', width: 1200, height: 400, alpha: true, tone: 'dark', colour: '#0E3B5C' };
    const store = (): void => {
        const profile = defaultProfile();
        profile.brand.logo_url = LOGO.url;
        profile.brand.logos = { main: { ...(LOGO as { tone: 'dark' } & typeof LOGO), added_at: '2026-12-01T09:30:00.000Z' } };
        db.routes.unshift([/FROM creator_profiles/, () => ({ rows: [{ profile: JSON.parse(JSON.stringify(profile)), version: 2, activated_at: null }] })]);
    };
    const lastBrand = () => JSON.parse(db.ran(/^INSERT INTO studio_jobs/).at(-1)!.params[2]).brand;

    it('create (Mac), rewrite, a plain re-render, an edit and a copy', async () => {
        store();
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG', language: 'ar' });
        assert.deepEqual(lastBrand().logo, LOGO);
        assert.equal(Object.keys(lastBrand()).at(-1), 'logo');
        await rerenderInfographic(TENANT, ID, { theme: 'light' });
        assert.deepEqual(lastBrand().logo, LOGO);
        await updateInfographic(TENANT, ID, { spec: SPEC });
        assert.deepEqual(lastBrand().logo, LOGO);
        await copyInfographic(TENANT, ID, {});
        assert.deepEqual(lastBrand().logo, LOGO);
        await rerenderInfographic(TENANT, ID, { rewrite: true });
        assert.deepEqual(lastBrand().logo, LOGO);
    });

    it('with no stored profile no job has a logo key', async () => {
        await createInfographic(TENANT, { topic: 'RAG vs CAG vs KAG', language: 'ar' });
        await copyInfographic(TENANT, ID, {});
        for (const job of db.ran(/^INSERT INTO studio_jobs/)) assert.equal(JSON.stringify(JSON.parse(job.params[2]).brand).includes('logo'), false);
    });
});

describe('the list says which files are gone (INFOGRAPHICS-L2), with one query', () => {
    const idOf = (n: number): string => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
    const present = (...ns: number[]) => db.routes.push([/FROM media_uploads WHERE id = ANY/, () => ({ rows: ns.map((n) => ({ id: idOf(n) })) })]);

    it('marks a gone MP4 and a gone cover, and asks the database once for the whole list', async () => {
        db.routes.unshift([/^SELECT i\.id, i\.topic/, () => ({ rows: [
            { ...row, job_status: null, job_progress: null },
            { ...row, id: 'b', render: { ...(row.render as object), mp4_url: up(4), cover_url: up(5), gif_url: up(6) }, job_status: null, job_progress: null },
            { ...row, id: 'c', status: 'writing', render: null, job_status: 'running', job_progress: null },
        ] })]);
        present(2, 4, 6); // row 1: GIF only (mp4 1 and cover 3 are gone); row 2: mp4 4 there, cover 5 gone
        const list = await listInfographics(TENANT);
        assert.equal(db.ran(/FROM media_uploads/).length, 1, 'one query for every file of every card');
        assert.deepEqual([list[0]!.mp4_missing, list[0]!.cover_missing], [true, true]);
        assert.deepEqual([list[1]!.mp4_missing, list[1]!.cover_missing], [false, true]);
        assert.equal(list[2]!.mp4_missing, undefined, 'a card with no render has nothing to mark');
    });

    it('still lists the cards when the check itself fails', async () => {
        db.routes.push([/FROM media_uploads WHERE id = ANY/, () => { throw new Error('db down'); }]);
        const list = await listInfographics(TENANT);
        assert.equal(list.length, 1);
        assert.equal(list[0]!.mp4_missing, undefined);
    });
});
