# AI Assistant — Security Audit

## Scope

React + Vite frontend (`src/`) and Node/TypeScript Express API (`server/`). Auth, database and storage via Supabase. LLM via NVIDIA NIM (OpenAI-compatible). Audited commit: working tree of `main` at the start of the security review. Client build output `dist/` and server build output `server/dist/` inspected for bundled secrets.

## Summary

- No API keys, DB credentials or tokens were found committed to git history or tracked files. Live values exist only in untracked `.env` / `server/.env` (both gitignored).
- The browser bundle contains only the Supabase URL and anon key (safe, client-facing values). The service-role key, Supabase URL (server copy) and `nvapi-` LLM key are server-only and are not bundled into the client.
- RLS is enabled on all tables with `auth.uid() = user_id` policies; storage bucket `documents` is private with per-user folder scoping.
- Real findings: answer leakage in review endpoints, a CORS wildcard fallback, non-configurable rate limits, coarse 500 error messages, and a PPTX decompression-bomb gap.

## Secrets (Phase 1)

| Item | Location | Status |
| --- | --- | --- |
| Supabase anon key (`sb_publishable_...`) | `.env` (untracked, gitignored) | Client-safe; shipped to browser by design |
| Supabase service-role key (`sb_secret_...`) | `server/.env` (untracked, gitignored) | Server-only |
| NVIDIA NIM key (`nvapi-...`) | `server/.env` (untracked, gitignored) | Server-only |
| Secret values in git history | None found (`git log -p --all` grepped for `nvapi-`, `sb_secret_`, `sb_publishable_`, `service_role`, `eyJ`) | n/a |
| Secrets in production bundle | None (`grep dist` for `nvapi-`, `service_role`, `SUPABASE_SERVICE` empty for client `dist/`) | n/a |
| `.env*` tracking | `git ls-files | grep -i env` returns only `.env.example` and `server/.env.example` (placeholders) | OK |

No secret was ever committed, so nothing needs rotation because of this audit. The live untracked `.env` / `server/.env` files must never be added to git; if they are accidentally committed, rotate every value in them immediately.

## Findings

### High — Correct answers leak to the client before submit (review items)

**Files:** `server/src/routes/reviews.ts`
- `/api/reviews/due` (lines ~99-155) returns `correctIndex`, `referenceAnswer`, `explanation`, `options` for question-kind review items before the learner answers.
- `/api/reviews/new` (lines ~299-331) returns `options`, `correctIndex`, `referenceAnswer`, `explanation` for unreviewed flashcard/question items.
- `/api/reviews/quiz` (lines ~599-650) returns `correctIndex`, `referenceAnswer`, `explanation` for every revision-question before the attempt.

**Scenario:** A learner (or anyone with the session) inspects the network response and sees the correct answer before answering, defeating quiz/review integrity.

**Fix:** Strip `correctIndex`, `referenceAnswer`, `explanation` from pre-submit review payloads (`due`, `new`, `quiz`). Answers/explanations are returned only after submit/diagnose/reveal endpoints, as already done for quizzes and exams.

### Medium — CORS wildcard fallback when no origins are configured

**File:** `server/src/index.ts`, line 34
`origin: allowedOrigins.length > 0 ? allowedOrigins : true` — if `CLIENT_ORIGIN` is unset, the API accepts requests from any origin.

**Scenario:** In a deployment where `CLIENT_ORIGIN` is not set, a malicious site can make authenticated cross-origin requests (CORS with the browser sending the `Authorization` bearer header).

**Fix:** Fail closed — allow only configured origins; no `true` fallback. Dev default `http://localhost:5173` comes from `server/.env.example`; production must set `CLIENT_ORIGIN` to the exact frontend origin.

### Medium — Rate limits are hardcoded and not documented

**File:** `server/src/lib/rate-limit.ts`; mounts in `server/src/index.ts`
Limits (10/20/30 per minute) are hardcoded literals, keyed by the bearer token (per-user in practice, but not by `req.userId`). No env configuration, no documented defaults, health route is exempt by placement but not by design.

**Fix:** Make every limit env-configurable (`RATE_LIMIT_*_PER_MIN`), key by `req.userId` falling back to IP, keep `Retry-After` + 429 JSON, exempt `/api/health`, document defaults.

### Medium — 500 responses can leak internal error details

**File:** `server/src/index.ts`, lines 94-96
The catch-all handler returns `error.message` verbatim (`res.status(500).json({ error: message })`), which may include provider messages, PostgreSQL details or stack-adjacent text.

**Fix:** In production, return a generic `Unexpected server error.` for non-`HttpError`/non-`ZodError` failures; log the full error server-side only.

### Low — PPTX decompression bomb (zip bomb) not capped

**File:** `server/src/lib/pptx.ts`
`extractPptxSlides` and `isPptxZip` decompress ZIP entries with JSZip and no uncompressed-size ceiling. A malicious `.pptx` can be a small zip that expands to gigabytes in memory. The 50 MB cap applies to the compressed upload, not the decompressed content.

**Fix:** Cap per-file and total uncompressed bytes during PPTX extraction (recommend ≤ 5 MB per slide/XML part and ≤ 25 MB total), rejecting larger archives before parsing.

### Low — Defense-in-depth gaps

- `server/src/routes/reviews.ts` `/quiz` selects questions by ID without re-asserting `.eq('user_id', userId)` (IDs are already user-scoped upstream; add the filter anyway).
- `supabase/migrations/001_init.sql` `match_chunks` RPC contains `(auth.uid() is null or c.user_id = auth.uid())`: when invoked through the service-role client `auth.uid()` is null, so the RPC does not filter by user. The server checks document ownership before calling it, so exposure is limited; tightening the RPC or adding a user filter is optional hardening.

## Verified controls (not findings)

| Control | Evidence |
| --- | --- |
| Every `/api` route except `/api/health` requires a verified Supabase JWT | `server/src/middleware/auth.ts` (`requireAuth`, `supabaseAdmin.auth.getUser`) |
| No route trusts a client-sent user id | `req.userId` set only from the verified token; all queries add `.eq('user_id', userId)` |
| Every id-based route scopes by user and returns 404 for other users' data | documents, chats, quizzes, attempts, exams, reviews, roadmap, topics, misconceptions all filter by `user_id` |
| RLS on all tables | Migrations enable RLS and `auth.uid() = user_id` policies on all 18 tables |
| Storage bucket private, per-user folder | `documents` bucket `public: false`; policies on `(storage.foldername(name))[1] = auth.uid()::text` |
| Correct answers stripped from quiz/exam pre-submit payloads | `quizzes.ts` and `exams.ts` build `clientQuestions` without `correct_index`/`reference_answer`/`explanation` |
| Exam deadline and scoring enforced server-side | `exams.ts` `deadline_at` + `GRACE_MS`; score computed server-side; client-sent scores ignored |
| Upload allowlisted by extension + magic bytes; 50 MB cap; random names; per-user folder | `UploadCard.tsx` client checks; `documents.ts` `/process` verifies magic bytes + size; client path `${userId}/${id}${ext}` |
| LLM output validated with zod; instructions separated from document content | `llm.ts` `completeJson` with zod schemas; system + user message separation in all prompts |
| No `dangerouslySetInnerHTML`, no unsanitized model HTML | Grep clean across `src/` and `server/src/` |
| No secrets in client bundle; no source maps | Client `dist/` grep clean; no `.map` files |
| helmet + `x-powered-by` disabled | `server/src/index.ts` |

## Threat model

- **Student user:** authenticated via Supabase Auth; may only read/write their own rows. Enforced by JWT verification + RLS.
- **Malicious client:** may inspect/modify any request; server never trusts client-sent ids, scores, levels, or due dates.
- **Other students:** cannot access another user's documents, quizzes, exams or reviews (404).
- **Uploaded documents:** treated as untrusted content in LLM prompts (prompt injection) and parsed defensively (zip bombs, scanned files).
- **Provider:** NVIDIA NIM key and service-role key must never reach the browser.

## Assumptions

- Single-instance deployment (in-memory rate-limit buckets; not shared across replicas).
- API and frontend are same-origin in production, or `CLIENT_ORIGIN` is set to the exact frontend origin.
- Supabase migrations are applied in file-name order before first run.

## Known risks / mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Review answer leakage | High | Strip answer fields pre-submit (see fix) |
| CORS wildcard fallback | Medium | Fail closed on configured origins |
| Hardcoded, undocumented rate limits | Medium | Env-configurable limits with documented defaults |
| 500 error detail leakage | Medium | Generic production error messages |
| PPTX zip bomb | Low | Decompression size caps |
| `match_chunks` service-role auth bypass | Low | Server-side ownership check; optional RPC tightening |
| LLM provider rate limits/cost | Medium | Per-user route rate limits + 30-call-per-document pre-generation cap |
| Session in localStorage (Supabase default) | Low | Acceptable; short-lived sessions, sign-out clears |

## Production requirements

1. Set `CLIENT_ORIGIN` to the exact production frontend origin (CORS allowlist; no wildcard).
2. Set `SUPABASE_SERVICE_ROLE_KEY` and `LLM_API_KEY` on the server host only.
3. Apply all Supabase migrations in `supabase/migrations/` in file-name order; verify RLS is enabled on every table in the target project.
4. Confirm the `documents` storage bucket is private (`public: false`) with per-user folder policies.
5. Run `npm run build` (web + server) and confirm `grep -rE "nvapi-|service_role|SUPABASE_SERVICE" dist` is empty for the client bundle.
6. Keep `NODE_ENV=production` in production; debug/dev code is gated off.
7. Rotate any key that ever touches git or a public artifact.
