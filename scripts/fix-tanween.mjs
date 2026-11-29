#!/usr/bin/env node
// One tanween form in the dashboard's Arabic: «ـًا» (the fathatan on the letter before the alif: «شكرًا», «أولًا»),
// never «ـاً» (CROSS-L2, decision 15; the glossary's form). Re-runnable and idempotent.
//
//   node scripts/fix-tanween.mjs            rewrite the dictionary, Help and the tests that assert them
//   node scripts/fix-tanween.mjs --check    change nothing; exit 1 if any «اً» is left (what CI's guard also does)
//
// It rewrites letter + (shadda) + ا + ً  into  letter + ً + (shadda) + ا, prints the count per file and asserts
// that no «اً» is left in the copy files. Server-side Arabic (DM prompts, emails, src/services) is never touched.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FATHATAN = 'ً'
const SHADDA = 'ّ'
const ALIF = 'ا'
const BAD = new RegExp(`([\\u0621-\\u063A\\u0641-\\u064A])(${SHADDA}?)${ALIF}${FATHATAN}`, 'g')

export const COPY_FILES = [
  'dashboard/js/i18n.ar.js', 'dashboard/js/help-content.js',
  'dashboard/js/pages/analytics.js', 'dashboard/js/pages/growth.js', 'dashboard/js/pages/settings.js', 'dashboard/eid.html',
  ...readdirSync(join(ROOT, 'public')).filter((f) => f.endsWith('.html')).sort().map((f) => `public/${f}`),
]

export function fixTanween(text) {
  let n = 0
  const out = text.replace(BAD, (_m, letter, shadda) => { n++; return `${letter}${FATHATAN}${shadda}${ALIF}` })
  return { out, n }
}

function testFiles() {
  const dirs = ['src/dashboard', 'scripts']
  const found = []
  for (const d of dirs) {
    for (const f of readdirSync(join(ROOT, d))) {
      if (/\.test\.(ts|mjs)$/.test(f)) found.push(`${d}/${f}`)
    }
  }
  return found
}

function main() {
  const check = process.argv.includes('--check')
  let left = 0
  for (const rel of COPY_FILES) {
    const path = join(ROOT, rel)
    const text = readFileSync(path, 'utf8')
    const { out, n } = fixTanween(text)
    if (check) { left += n; console.log(`${rel}: ${n} left`); continue }
    if (n) writeFileSync(path, out)
    console.log(`${rel}: ${n} rewritten`)
    if (out.includes(`${ALIF}${FATHATAN}`)) { console.error(`${rel}: «اً» still present`); process.exit(1) }
    const again = fixTanween(out)
    if (again.n !== 0) { console.error(`${rel}: not idempotent`); process.exit(1) }
  }
  // Tests: only those that assert dashboard copy (they read the dictionary or Help, or load the dashboard harness).
  for (const rel of testFiles()) {
    const path = join(ROOT, rel)
    const text = readFileSync(path, 'utf8')
    if (!/_harness|i18n\.ar|help-content/.test(text)) continue
    const { out, n } = fixTanween(text)
    if (!n) continue
    if (check) { left += n; console.log(`${rel}: ${n} left`); continue }
    writeFileSync(path, out)
    console.log(`${rel}: ${n} rewritten`)
  }
  if (check && left) process.exit(1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
