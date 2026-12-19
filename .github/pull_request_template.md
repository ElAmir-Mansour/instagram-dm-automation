## What and why

<!-- What this changes and why. Link the issue it closes, for example "Closes #12". -->

## How you checked it

<!-- The tests you added or ran, and what you tried by hand. For a dashboard change: screenshots in Arabic and English. -->

## Checklist

CI runs these on every pull request (`.github/workflows/ci.yml`). CONTRIBUTING.md, "Run the checks", has the commands.

- [ ] `npm run typecheck` and `npm test` pass
- [ ] The dashboard syntax check and every `npm run check:*` guard pass
- [ ] `npm audit --omit=dev --audit-level=high` finds nothing
- [ ] No real secret in the diff or the commit messages, and fake values look fake (the `secrets` job runs gitleaks)
- [ ] New behaviour has tests, a bug fix has a test that fails without it, and a test that spells out an instant pins the clock

If it applies:

- [ ] Dashboard files changed: the asset version is bumped (every `?v=` in `dashboard/index.html` and `ASSET_VERSION` in `dashboard/js/app.js`)
- [ ] Dashboard text changed: it is in both `dashboard/js/i18n.en.js` and `dashboard/js/i18n.ar.js`, the Arabic in فصحى
- [ ] User-facing feature: its Help article in `dashboard/js/help-content.js` (Arabic and English) and the docs it changes
- [ ] Database change: a new idempotent migration file, listed in `EXPECTED_MIGRATIONS` (`src/config/migrations.ts`), with row level security on new tables
- [ ] Docs cite code as path + function name
- [ ] Fixtures use neutral names ("Example Academy", `.example` hosts)
- [ ] It stores something new or sends data somewhere new: said so above, so the privacy page can say it first
