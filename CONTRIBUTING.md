# Contributing to AutoReply Pro

Thank you for helping. AutoReply Pro is a small project with one maintainer, so this page tries to save time on both sides:
how to run it, the rules every change has to keep, and how to propose one.

Bug reports, fixes, tests, docs and better Arabic or English wording are all welcome. Issues labelled
[good first issue](https://github.com/ElAmir-Mansour/instagram-dm-automation/labels/good%20first%20issue) are a good place
to start. A security problem never goes in a public issue: see [`SECURITY.md`](SECURITY.md).

## Run it

Follow [README → Setup](README.md#setup), steps 1 to 4, then [README → Development](README.md#development). A local copy
needs Node 24 and a Postgres, and nothing else: no Meta app, no Vercel account and no Supabase. A plain local PostgreSQL
works: `DATABASE_URL` points at it, and made-up values will do for the other five required variables (the dashboard
password cannot be `admin`). Step 4 shows how to create a first workspace without a Meta token.

## Run the checks

CI (`.github/workflows/ci.yml`) runs two jobs on every pull request, and both must pass:

- `check`: the production dependency audit, `npm run typecheck`, `npm test`, a syntax check of the dashboard's JavaScript,
  and the `check:*` guards listed in README → Development.
- `secrets`: gitleaks over the commits your pull request adds.

`npm test` needs no database and no secrets: the `check` job has neither. It runs about 21,000 tests in a few minutes. To
run what the `check` job runs:

```bash
npm run typecheck && npm test
find dashboard -name '*.js' -print0 | xargs -0 -n1 node --check
for c in assets icons icon-subset hero3d font og brand-icons contrast i18n voice register glossary docs; do
  npm run -s check:$c || break
done
BASE_REF=origin/main npm run check:assets
npm audit --omit=dev --audit-level=high
```

With `BASE_REF` set, `check:assets` also fails when a dashboard file changed and the version did not, as it does in a pull
request.

CI runs Node 24. If a test passes on your machine and fails in CI, run it again under Node 24.

A few tests run real SQL and are skipped unless you point them at a throwaway local Postgres, each through its own
variable: `KB_TEST_DATABASE_URL`, `DM_FUNNEL_TEST_DATABASE_URL` and `STUDIO_JOBS_TEST_DATABASE_URL`. The top of each test
file that reads one says how (`git grep -l _TEST_DATABASE_URL -- src`). Never point them at a database you care about.

Some files are generated, and a guard fails when one differs from what its builder writes: `dashboard/js/icons.js`
(`scripts/build-icons.mjs`), and the landing bundle, display font, share cards and brand icons under `public/brand/`
(`npm run build:hero3d`, `build:font`, `build:og` and `build:brand-icons`). Change the builder or its input and rebuild;
never edit the output by hand.

## House rules

Each of these has cost real time once. Most are checked in CI.

### Every dashboard string in both languages

The dashboard is Arabic first. Every string goes in both dictionaries, `dashboard/js/i18n.en.js` and
`dashboard/js/i18n.ar.js`, under the same key. `check:i18n` fails on an English string with no Arabic one, which would
otherwise show English inside a right-to-left page.

- The Arabic is standard Arabic (فصحى), never dialect (`check:register`). Tanween is written «شكرًا», not «شكراً».
- One name for each thing, in both languages (`check:glossary`): a workspace is «مساحة العمل» (never tenant or client), a
  keyword reply is «ردّ تلقائي» (a campaign is an ad campaign), the DM assistant is «المساعد» (never agent), and Instagram
  is «إنستجرام».
- A **bold** label in a Help article must equal the label on the screen (`src/dashboard/help-labels.test.ts`).
- Some words the product never says, in either language: instant, guaranteed, AI-powered, bot, magic, viral, unlimited and
  a few more (`check:voice`, `scripts/check-voice.mjs`).

If you do not write Arabic, open your pull request as a draft and say so: `check:i18n` stays red until the Arabic is in,
and the maintainer can add it.

### Every user-facing feature ships its Help and its docs

In the same pull request:

- a Help article in `dashboard/js/help-content.js`, in Arabic and English (`src/dashboard/help.test.ts` checks its
  `[[slug#section]]` links);
- the docs it changes: [`FLOWS.md`](FLOWS.md) for a new or changed flow, the operator guide under `docs/` that covers the
  feature, and README for setup steps or environment variables.

If the change stores something new, or sends data somewhere new (a new AI provider, say), say so in the pull request: the
public privacy page (`public/privacy.html`) has to say it before the change ships.

### Bump the dashboard asset version on every dashboard change

The dashboard has no build step. Every `?v=` in `dashboard/index.html` and `ASSET_VERSION` in `dashboard/js/app.js` tell a
returning browser to fetch the new files, so they move together, from `13.54` to `13.55` for example. The public pages that
share the dashboard's files carry the same number. `npm run check:assets` fails when they disagree, and, in a pull request,
when a dashboard file changed but the number did not. Without the bump, a returning browser runs new files against old
cached ones, and a page can go blank.

When your branch conflicts with `main` in exactly those lines, keep `main`'s number and bump it by one. Never keep your
branch's number: it is older than what browsers already have cached.

### A test that spells out an instant pins the clock

Code that works a time out from `Date.now()` (the next midnight, what a budget can still spend this month) passes on the day
the test is written and fails weeks later. Pin the clock with `mock.timers.enable({ apis: ['Date'], now })` from
`node:test` and reset it after each test, as `src/routes/adsObjects.test.ts` does, or pass `now` in.

### Neutral sample names in fixtures

Tests, docs and examples use made-up names: "Example Academy", "Palm Store" («متجر النخلة»), `@example.com` addresses,
`.example` hosts such as `staging.other-app.example`, and the ad account `act_100200300400500`. Never a real company,
person, handle or live host.

### No secrets

Never commit a real key, token, password or connection string: not in code, tests, docs or commit messages. The `secrets`
job runs gitleaks (`.gitleaks.toml`) on every pull request. A fake value must look fake, like `test-key` or
`test-cron-secret`: a random 32-character string looks real to the scanner and to the next reader. `.env` is ignored by
git, and `.env.example` holds placeholders only.

### Docs cite code as path + function name

Write "`src/services/matching.ts`, `matchCampaign()`", not a line number: lines move. `npm run check:docs` fails when a
tracked doc names a file that is not in the repository, cites a line past the end of a file, or links a file that is not
here. Older docs still carry `path:line` anchors; when code moves, `npm run docs:reanchor` moves them.

### Database changes

A schema change is a new file, `src/config/migration_vN_<name>.sql`, with the next free number. It must be safe to run
twice (`IF NOT EXISTS`), be added to `EXPECTED_MIGRATIONS` in `src/config/migrations.ts`, and switch on row level security
for every table it creates, in the same file. `src/config/migrations.test.ts` checks the list and the row level security.
Every merge to `main` deploys production, so the maintainer applies a migration to production before merging the code that
needs it.

## Propose a change

1. **Something big? Open an issue first.** A new feature, a new provider, a schema change, a new dependency or a redesign:
   agree on the shape before you write the code. A small fix (a typo, a broken link, a bug with a test that shows it) can
   go straight to a pull request.
2. **Branch from `main` and keep it focused.** One change per pull request. A bug fix comes with a test that fails without
   it, and new behaviour comes with tests for it.
3. **Fill in the pull request template** and run the checks above. Commit messages follow the history, for example
   `fix(dashboard): …`, `feat(posts): …` or `docs: …`.
4. **Review.** The maintainer reviews, may ask for changes, and merges once CI is green. A merge deploys production, so it
   can take a few days.

A new production dependency needs an issue first: the server keeps very few, and the `check` job fails on any with a
high-severity advisory.

## What is not in this repository

- **The Studio worker.** It renders the Studio's carousels, Monteur reels, infographics and explainers on the maintainer's
  Mac. It and its templates live in a separate private repository, `aicourse-studio`. This repository holds the server
  side: the `/api/studio` routes and the job contract in [`STUDIO.md`](STUDIO.md). Paths the docs name under
  `scripts/studio/`, `src/monteur/` and the like are in that repository (`WORKER_PREFIXES` in
  `scripts/check-doc-refs.mjs`). For a rendering change, open an issue.
- **The maintainer's notes and specs.** They are kept outside this public repository.

## License

By contributing, you agree that your contribution is licensed under the MIT License, like the rest of the server
([`LICENSE`](LICENSE)).
