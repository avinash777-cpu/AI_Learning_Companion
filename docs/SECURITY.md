# AI Assistant — Security

## 1. Secrets status

No API keys, database credentials or tokens are committed to git or to tracked files. `git log -p --all` was grepped for key prefixes and JWT patterns: no secret values appear in git history.

| Item | Location | Status |
| --- | --- | --- |
| Supabase anon key | `.env` (untracked, gitignored) | Client-safe value; shipped to the browser by design |
| Supabase service-role key | `server/.env` (untracked, gitignored) | Server-only |
| NVIDIA NIM API key | `server/.env` (untracked, gitignored) | Server-only |

- `.gitignore` covers `.env*`, `reports/`, `node_modules`, `dist`, `.DS_Store`; `git ls-files | grep -i env` returns only the placeholder `.env.example` files.
- The client bundle (`dist/`) contains only the Supabase URL and anon key. `grep -rE "service_role|SUPABASE_SERVICE" dist` is empty for the client bundle, and no source maps are emitted.
- `server/dist` is the server-side bundle and is never served to the browser.
- If any secret is ever accidentally committed, rotate it immediately; do not rewrite history without explicit approval.

A pre-commit secret check is available at `scripts/secret-check.sh` (grep staged changes for key prefixes and private-key headers). Install it as `.git/hooks/pre-commit`:

```
ln -sf ../../scripts/secret-check.sh .git/hooks/pre-commit
```

## 2. Fixed vulnerabilities

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 1 | High | Review endpoints leaked correct answers and explanations to the client before the learner answered (`/api/reviews/due`, `/api/reviews/new`, `/api/reviews/quiz`). | `correctIndex`, `referenceAnswer` and `explanation` are stripped from pre-submit review payloads in `server/src/routes/reviews.ts`. Answers/explanations are returned only after submit/diagnose/reveal, as already done for quizzes and exams. `DueItem`/`ReviewQuizItem` fields were made optional in `src/lib/types.ts`. |
| 2 | High | CORS fell back to allowing all origins (`origin: true`) when `CLIENT_ORIGIN` was unset. | `server/src/index.ts` now fails closed: only origins listed in `CLIENT_ORIGIN` are allowed; in production an unconfigured origin rejects all cross-origin requests. Credentials remain disabled (auth travels in the `Authorization` header). |
| 3 | Medium | Rate limits were hardcoded literals, not documented or configurable. | `server/src/lib/rate-limit.ts` now exposes env-configurable presets (`RATE_LIMIT_DOCUMENTS_PER_MIN`, `RATE_LIMIT_CHAT_PER_MIN`, `RATE_LIMIT_QUIZ_PER_MIN`, `RATE_LIMIT_EXAMS_PER_MIN`, `RATE_LIMIT_TOPICS_PER_MIN`, defaults 10/30/20/10/20 per minute), keys limits by authenticated user id (IP fallback), returns 429 with `Retry-After`, and `/api/health` is exempt. Limits are applied after `requireAuth` so they are per-user. |
| 4 | Medium | 500 responses returned raw `error.message`, potentially leaking internal details. | `server/src/index.ts` returns a generic `Unexpected server error.` in production (`NODE_ENV=production`); full errors are logged server-side only. |
| 5 | Low | PPTX extraction had no decompression ceiling (zip bomb via `.pptx`). | `server/src/lib/pptx.ts` caps per-file (5 MB) and total (25 MB) uncompressed bytes and rejects oversized archives with 400. |
| 6 | Low | `/api/reviews/quiz` inserted quizzes with `document_id: null`, violating the NOT NULL constraint (500). | The quiz now inherits the document id from the selected review item. |

## 3. Verified controls

| Control | Location |
| --- | --- |
| Every `/api` route except `/api/health` requires a verified Supabase JWT (`supabaseAdmin.auth.getUser`); client-sent user ids are never trusted | `server/src/middleware/auth.ts` |
| Every id-based route scopes by the authenticated user and returns 404 for other users' data (documents, topics, notes, quizzes, attempts, exams, reviews, roadmap, chat, misconceptions) | route handlers + `.eq('user_id', userId)` |
| Exam deadline enforced server-side with grace window; scores/levels/intervals computed server-side, client input ignored | `server/src/routes/exams.ts` |
| Quiz/exam correct answers stripped from pre-submit payloads | `server/src/routes/quizzes.ts`, `server/src/routes/exams.ts` |
| Upload allowlisted by extension and magic bytes; 50 MB cap enforced server-side; random object names under per-user folder | `server/src/routes/documents.ts`, `server/src/lib/pptx.ts`, `src/lib/supabase.ts` |
| LLM output validated with zod; system instructions separated from untrusted document content in all prompts | `server/src/lib/llm.ts`, prompt builders |
| No `dangerouslySetInnerHTML`; no unsanitized model/document HTML rendered | grep-clean across `src/` and `server/src/` |
| CSP without `unsafe-eval`; `frame-ancestors 'none'`; `X-Content-Type-Options: nosniff`; HSTS in production | `server/src/index.ts` (helmet) |
| RLS enabled on all tables with `auth.uid() = user_id` policies; `documents` storage bucket private with per-user folder scoping | `supabase/migrations/` |

## 4. Threat model

- **Student user:** authenticated via Supabase Auth; can only read/write their own rows. Enforced by JWT verification at the API gateway plus RLS as defense in depth.
- **Malicious client:** may inspect and modify any request. The server never trusts client-sent ids, scores, levels, intervals, or due dates.
- **Other students:** cannot access another user's documents, quizzes, exams or reviews — every id-based lookup adds `.eq('user_id', userId)` and returns 404 on mismatch.
- **Uploaded documents:** treated as untrusted content — magic-byte + extension allowlists, size caps, decompression ceilings, and untrusted-content isolation in LLM prompts.
- **Provider:** NVIDIA NIM key and Supabase service-role key must never reach the browser.

## 5. Assumptions

- Single-instance deployment (in-memory rate-limit buckets are not shared across replicas).
- API and frontend are same-origin in production, or `CLIENT_ORIGIN` is set to the exact frontend origin.
- Supabase migrations are applied in file-name order before first run.
- Test tooling is kept in `/tmp/qa`; no committed test artifacts contain secrets.

## 6. Known risks and accepted tradeoffs

| Risk | Severity | Position |
| --- | --- | --- |
| zod < 4 is vulnerable to memory exhaustion via oversized constrained collections (GHSA-mrhx-c7xc-m3w5) | High (upstream) | Fix requires zod v4, a breaking ESM-only change for this CommonJS server. Mitigated: all schemas bound strings/arrays, and express bodies are capped at 1 MB. Accepted pending a v4 migration. |
| NVIDIA NIM provider rate limits / cost | Medium | Per-user route rate limits plus a 30-LLM-call per-document pre-generation cap; clear 502 "try again shortly" errors, no endless spinners. |
| Session persisted in browser localStorage (Supabase default) | Low | Accepted; sessions are short-lived and sign-out clears storage. |
| In-memory rate limits not shared across replicas | Medium | Single-instance assumption; use a shared store (Redis) before multi-replica deployment. |

## 7. Production requirements

1. Set `CLIENT_ORIGIN` to the exact production frontend origin (CORS allowlist; fail closed otherwise).
2. Set `SUPABASE_SERVICE_ROLE_KEY` and `LLM_API_KEY` on the server host only — never in the client env.
3. Apply all Supabase migrations in `supabase/migrations/` in file-name order; verify RLS is enabled on every table in the target project.
4. Confirm the `documents` storage bucket is private (`public: false`) with per-user folder policies.
5. Run `npm run build` (web + server) and confirm `grep -rE "service_role|SUPABASE_SERVICE" dist` is empty for the client bundle.
6. Keep `NODE_ENV=production` in production; debug/dev code is gated off.
7. Rotate any key that ever touches git or a public artifact.

## 8. Deployment checklist

- [ ] Supabase migrations applied in order; RLS enabled on all tables
- [ ] `documents` storage bucket private, per-user folder policies
- [ ] `CLIENT_ORIGIN` set to production frontend origin
- [ ] `SUPABASE_SERVICE_ROLE_KEY`, `LLM_API_KEY` set on server host only
- [ ] Client bundle secret grep empty; no source maps
- [ ] `npm run build`, server tests, `npm audit` all pass
