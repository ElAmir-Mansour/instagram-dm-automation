/**
 * Ratchet (R1-X3, R4-F4): no toast, error strip or form error prints an error's own `.message`.
 *
 * `err.message` is the server's English (or Meta's), so on the Arabic screen it is a sentence nobody asked for. A failure shown to a
 * person goes through `UI.errorText(err).sentence` (a toast, a strip) or `UI.failure(err)` (a panel with room for Details), which
 * say it in the interface language and keep the raw text behind Details.
 *
 * The scan reads every `dashboard/js/**` file for a call of `UI.toast(`, `errorStrip(`, `cardError(` or `formError(` and fails when its
 * arguments read `.message` of an error variable (`err`, `e`, `error`, `ex`) or the `x && x.message` form. `err.message` that is only
 * logged, compared or handed to code is not a call of those four, so it is not looked at.
 *
 * `NOT_YET` lists the files not converted yet. It only shrinks: a file listed here that no longer has a match fails the test, so the
 * next person deletes the line.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..', 'dashboard', 'js');

const PART_B = 'part B (ux/w2-failures-b)';
const NOT_YET: Record<string, string> = {
    'pages/ads_results.js': PART_B,
    'pages/ai_providers.js': PART_B,
    'pages/meta_connect.js': PART_B,
    'pages/operations.js': PART_B,
    'pages/settings.js': PART_B,
    'pages/tenant_detail.js': PART_B,
    'pages/tenant_profile.js': PART_B,
    'pages/tenants.js': PART_B,
    'pages/users.js': PART_B,
};

const CALLS = /(?:\bUI\s*\.\s*toast|\berrorStrip|\bcardError|\bformError)\s*\(/g;
/** `err.message`, `e.message`, `error.message`, `ex.message` (not `this.error.message` or `refusal.message`), or `x && x.message`. */
const READS_MESSAGE = /(?<![\w$.])(?:err|e|error|ex)\s*\.\s*message\b|([A-Za-z_$][\w$.]*)\s*&&\s*\1\s*\.\s*message\b/;

function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return walk(full);
        return name.endsWith('.js') ? [full] : [];
    });
}

/** The text between the call's parentheses, strings and template literals skipped so a `)` inside a sentence does not end it. */
export function argumentsOf(source: string, open: number): string {
    let depth = 0;
    let quote = '';
    for (let i = open; i < source.length; i++) {
        const c = source[i]!;
        if (quote) {
            if (c === '\\') i++;
            else if (c === quote) quote = '';
            continue;
        }
        if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
        if (c === '(') depth++;
        else if (c === ')' && --depth === 0) return source.slice(open + 1, i);
    }
    return source.slice(open + 1);
}

/** Every call whose arguments read an error's `.message`, as `line: text`. Comments are skipped. */
export function rawErrorCalls(source: string): string[] {
    const clean = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, (m) => ' '.repeat(m.length));
    const found: string[] = [];
    for (const m of clean.matchAll(CALLS)) {
        const open = (m.index ?? 0) + m[0].length - 1;
        const args = argumentsOf(clean, open);
        // Strings inside the arguments are sentences, not reads: blank them before the test.
        const code = args.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "''");
        if (READS_MESSAGE.test(code)) found.push(`${clean.slice(0, m.index).split('\n').length}: ${args.replace(/\s+/g, ' ').trim().slice(0, 100)}`);
    }
    return found;
}

describe('no error text reaches a toast, a strip or a form error raw', () => {
    const files = walk(ROOT);
    const hits = new Map<string, string[]>();
    for (const file of files) {
        const found = rawErrorCalls(readFileSync(file, 'utf8'));
        if (found.length) hits.set(file.slice(ROOT.length + 1), found);
    }

    it('finds the dashboard files (the scan is not empty)', () => {
        assert.ok(files.length > 40, `only ${files.length} files scanned`);
    });

    it('every call that reads err.message belongs to a file on the list, and nothing else', () => {
        const stray = [...hits].filter(([file]) => !(file in NOT_YET)).map(([file, lines]) => `${file}\n    ${lines.join('\n    ')}`);
        assert.deepEqual(stray, [], `Show the failure with UI.errorText(err).sentence (toast, strip) or UI.failure(err) (panel), never err.message:\n${stray.join('\n')}`);
    });

    it('a file on the list still has a match (the list only shrinks)', () => {
        const stale = Object.keys(NOT_YET).filter((file) => !hits.has(file));
        assert.deepEqual(stale, [], `Remove these from NOT_YET, they are converted: ${stale.join(', ')}`);
    });

    it('every reason on the list is the one that names who finishes it', () => {
        for (const [file, reason] of Object.entries(NOT_YET)) assert.equal(reason, PART_B, file);
    });
});

describe('the scan itself', () => {
    it('catches the forms the dashboard has used', () => {
        assert.equal(rawErrorCalls("UI.toast((err && err.message) || t('x'), 'error');").length, 1);
        assert.equal(rawErrorCalls("UI.toast(err.message, 'error')").length, 1);
        assert.equal(rawErrorCalls("UI.toast(t('k', { message: e.message }), 'error')").length, 1);
        assert.equal(rawErrorCalls("UI.errorStrip(error.message, '', 'id')").length, 1);
        assert.equal(rawErrorCalls("UI.formError(box, (x.reason && x.reason.message) || '', {})").length, 1);
        assert.equal(rawErrorCalls("this.cardError('id', 'T', t('k', { message: (ctx.tokenError && ctx.tokenError.message) || '' }))").length, 1);
        assert.equal(rawErrorCalls("UI.toast(\n  (ex && ex.message)\n    || 'x', 'error')").length, 1);
    });

    it('leaves what is not a raw read', () => {
        assert.equal(rawErrorCalls("UI.toast(UI.errorText(err).sentence, 'error');").length, 0);
        assert.equal(rawErrorCalls("UI.failure(err)").length, 0);
        assert.equal(rawErrorCalls("UI.toast(check.message, 'error')").length, 0);
        assert.equal(rawErrorCalls("UI.errorStrip(this.error.message, this.error.hint, 'id')").length, 0);
        assert.equal(rawErrorCalls("UI.errorStrip(refusal.message, '', id)").length, 0);
        assert.equal(rawErrorCalls("console.error('x', err.message); UI.toast(t('a'))").length, 0);
        assert.equal(rawErrorCalls("UI.toast(t('say \"err.message\" (really)'), 'error')").length, 0);
        assert.equal(rawErrorCalls("// UI.toast(err.message)\nUI.toast(t('ok'))").length, 0);
    });
});
