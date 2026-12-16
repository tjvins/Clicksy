# Clicksy - Plan Archive

Completed phases, moved here from [PLAN.md](PLAN.md)

---

## T1 - Foundation

**Goal:** a repo where every later phase can be built and checked by hand
**Depends on:** -

**Tasks**
- [x] Monorepo layout from ARCHITECTURE section 2; pnpm workspace for TS packages
- [x] `scripts/check.sh`: typecheck, lint, Vitest, Worker build, Xcode build, dependency audit, secrets scan
- [x] Worker skeleton (Hono) with `/health`, `/ready`, correlation id middleware, structured JSON logs with redaction, error shape
- [x] `staging` and `production` Worker environments; secrets set by hand; manual `deploy:staging` and `deploy:prod` scripts
- [x] `.gitignore` covers `.env*`, build output, Xcode user data

**Exit criteria**
- `scripts/check.sh` exits 0 on a clean checkout
- `GET /health` returns 200 and `GET /ready` returns 503 naming the Gemini key when unset (tests; staging deploy moved to S1)
- An unhandled error returns a generic 500 with the correlation id and is logged with secrets redacted (test)

**Result (2026-12-15):** DONE. pnpm workspace (`packages/studio-core`, `services/tools`), Hono Worker with `/health`, `/ready`, server-minted correlation id, redacted JSON logs and the error shape; `staging`/`production` environments with manual deploy scripts; `scripts/check.sh` exits 0 (typecheck, lint, 13 Vitest tests, Worker dry-run build, audit clean, gitleaks clean; Xcode step skipped until M1). Sentry dropped until Q99 and TypeScript pinned to 6.0 (ARCHITECTURE decisions log). Deferred to S1 (needs Cloudflare login): first staging deploy and the live `/health` check. /code-review: no findings; /security-review skill cannot run without a git remote, manual review found nothing open

---


## T2 - Auth

**Goal:** only verified Google users reach the service, each limited and traceable
**Depends on:** T1

**Tasks**
- [x] Middleware verifying Google ID token (signature, issuer, audience, expiry); studio id = `sub`
- [x] Rate limits per `sub` on `/v1/ask`, `/v1/live/token` (OAuth routes move to T7, where they are built)
- [x] Denylist of Google account ids in Worker config (suspend)
- [x] Tests: valid, expired, wrong audience, tampered, denylisted, rate limited

**Exit criteria**
- Requests with expired, wrong-audience or tampered tokens return 401; denylisted returns 403; over limit returns 429; each with correlation id
- No route accepts a studio or user id from the request body

**Result (2026-12-15):** DONE. `requireGoogleUser` middleware on `/v1/*` verifies Google ID tokens with jose against Google's JWKS (RS256 pinned; issuer, audience from `GOOGLE_CLIENT_IDS`, expiry); studio id = `sub`, set only from the token. `DENYLISTED_ACCOUNTS` returns 403 `ACCOUNT_SUSPENDED`; Workers Rate Limiting bindings per studio on `/v1/ask` (20/min) and `/v1/live/token` (5/min) return 429 `RATE_LIMITED`; `/ready` also names missing client ids. 16 auth tests (valid, both issuers, missing, expired, wrong audience, wrong issuer, tampered, unknown key, body studio id ignored, fail closed, denylisted, rate limited per route, unauthenticated not counted); `scripts/check.sh` exits 0 with 29 tests. Deferred: Google Cloud project and client ids moved to S1 (needs the user's Google account); OAuth route limits to T7. /code-review: two missing-variable findings, no change needed (every wrangler env defines both). /security-review skill cannot run without a git remote; manual review found nothing open. Follow-up review (same day): key-set fetch failures (non-200, malformed) were reported as 401 "sign in again"; now only token problems give 401 and Google key outages stay 500; Bearer scheme accepted in any case; tests added for key outage, key timeout, HS256 and alg none, lowercase bearer, console mocks restored (34 Worker tests pass). Accepted: no per-IP limit on failed sign-ins (jose refetches keys at most every 30 s); an IP limiter moves to Q99

---

