# Security policy

## Report a vulnerability privately

Please do not report a security problem in a public issue, pull request or comment.

Report it privately through GitHub instead: open the repository's **Security** tab and choose **Report a vulnerability**,
or go straight to <https://github.com/ElAmir-Mansour/instagram-dm-automation/security/advisories/new>. Only the maintainer
sees the report, and the two of you can work on the fix there.

Please include:

- what is affected: the endpoint, screen or file;
- the steps to reproduce it, or a proof of concept;
- what an attacker could do with it;
- a fix, if you have one in mind.

Test against your own copy ([README → Setup](README.md#setup)), never against the live deployment at
`msg-response-auto.vercel.app`: it serves real accounts and real people's messages. Do not read, change or delete data that
is not yours, and stop as soon as you have shown the problem.

## What to expect

This is a one-person project. The maintainer aims to answer within 7 days, to agree the details with you, and to fix a
confirmed problem as fast as its severity calls for. The advisory is published once the fix is deployed, with credit to
you unless you would rather stay anonymous.

Only the current `main` branch is supported: there are no releases. Every merge to `main` deploys, so a fix ships when it
is merged.

## Scope

These matter most:

- **Webhook signatures.** `POST /webhook` accepts an event only with a valid Meta HMAC signature (`verifyMetaSignature` in
  `src/utils/signature.ts`), and the provider callbacks under `/api/tiktok`, `/api/youtube` and `/api/meta` prove
  themselves with a single-use state or an HMAC. Anything that gets an unsigned or forged event processed.
- **Token encryption.** Meta and other provider tokens are encrypted at rest with AES-256-GCM (`src/config/crypto.ts`), and
  passwords are hashed with scrypt. Anything that exposes a token, a secret or a password hash: in an API answer, a log
  line, an export or an error message.
- **Authentication and sessions.** Signed session tokens (`createSession` and `verifySession` in
  `src/middleware/auth.ts`), the password login and its throttle, invite and reset links, and the roles: viewer, operator,
  owner and platform admin. Anything that signs someone in without the right password or link, keeps a session alive
  after it should end, or lets a role do more than it may.
- **Workspace isolation.** Every request acts as exactly one workspace (`resolveTenant` in `src/services/tenant.ts`).
  Anything that lets one workspace read or change another's conversations, posts, uploads, settings, ads or knowledge
  base.

Out of scope:

- Old credentials in this repository's git history. They are known and no longer valid.
- Findings that need the platform password, the server's environment variables or direct database access: those already
  give full control.
- Denial of service by volume, missing headers or best practices with no working exploit, and social engineering.
- Problems in Meta's, Vercel's, Supabase's, Cloudflare's or another provider's own service: report those to the provider.
- The Studio worker's private repository. A problem you find through this repository's `/api/studio` routes is in scope.
