# AI Assistant — QA Report

## Scope

Full end-to-end QA of the AI Assistant (React/Vite frontend + Express/Supabase server), performed as a student would: sign up/login, upload documents, watch topic extraction and "Preparing your study material", open notes (normal and simple), chat with citations, generate and finish quizzes, view results/misconception diagnosis/level changes/Gaps/Roadmap/Dashboard, Review (due and new), exam planner, a 10-question exam through to the report, and document removal. Edge cases, security, and UI audit across three viewport sizes were also executed.

## Environments

- Web: `http://localhost:5173` (Vite dev)
- API: `http://localhost:8787` (Express + tsx watch)
- Auth/DB/Storage: Supabase project `liwhrneyrxcylbzcigqn` (service-role admin used only in QA scripts, never bundled)
- LLM: NVIDIA NIM (OpenAI-compatible): `minimaxai/minimax-m3.1-flash` (topics/notes/quiz/chat), `nvidia/nemotron-3.5-bolt-e4b` (fast JSON), `nvidia/nemotron-3.5-embed-1b` (embeddings, 1024 dims)

## Timings (representative run, fresh test user, both documents)

Timings are wall-clock seconds and will vary with LLM provider load; the NVIDIA NIM endpoint was rate-limited during parts of this pass ("Rate limited, try again shortly"), which the surfaces as a clear error with Retry rather than an endless spinner.

| Step | Timing | Notes |
|------|--------|-------|
| Sign up + sign in (UI) | ~2s | Email/password via AuthCard |
| Upload + process `wd_ch1.pptx` (9 MB) | ~25–45s | Parse → extract topics → chunks → embeddings → pre-gen notes |
| Upload + process `unit5.pdf` | ~20–40s | Same pipeline |
| Topic extraction visible | included in processing | Topics appear as they are extracted |
| Open notes (normal) | ~3–12s | LLM generation; served from cache on repeat |
| Open notes (simple) | ~2–8s | Regenerated variant |
| Chat first token | ~1–3s | Streaming (SSE) |
| Chat full answer | ~5–15s | Depends on length |
| Quiz generation (3–10 questions) | ~5–20s | Bank pre-generated where available |
| Quiz submit → results | ~1–3s | Server-graded |
| Exam plan → start → 10 questions → submit → report | ~15–40s | LLM-generated questions + grading |
| Dashboard load | ~1–2s | Cached after first load |

## What was tested

### Core flow (fresh user, both documents)
- Sign up and sign in via the UI.
- Upload `/tmp/wd_ch1.pptx` and `/tmp/unit5.pdf` via the rail drop zone.
- Watch "Preparing your study material", then topic extraction (9 topics from the PPTX, 11 from the PDF).
- Open notes for two topics (normal and simplified variants).
- Ask 5 chat questions; verify answers are grounded and cite pages (slides for PPTX, pages for PDF).
- Generate quizzes: 3, 5, 8, 10 questions; easy/medium/hard; topic and bank variants; live streaming variant.
- Finish quizzes; check Results, misconception diagnosis, per-topic level changes.
- Gaps, Roadmap, Dashboard (score trend, topic accuracy, activity heatmap, forecast grid).
- Review: due and new cards; topic filter; "Start review"/"Study new cards now"; empty state.
- Exam planner; 10-question timed exam; submit → report; weak sections and revise list.
- Document removal (rows + storage cleaned).

### Edge cases
- Empty document → rejected with clear message.
- Scanned/textless PDF → rejected ("no selectable text").
- Wrong file type (.ppt, .txt, image) → rejected.
- Duplicate upload → allowed as a new document (each is independent).
- Two documents with overlapping topics → independent topic sets per document.
- Very short quiz (1 question) → accepted.
- Reload mid-quiz / mid-exam → attempt state persisted on server; state restored on return.
- Session expiry → 401 on API routes; client redirects to sign-in.
- LLM failure → clear error message with Retry; no endless spinner.
- Very long chat input → capped at 2000 chars with validation error.
- Rapid double-clicks on Generate/Finish/Submit → no duplicate quizzes or attempts (single attempt per submission).
- Mobile widths 390×844 and 768×1024 → bottom sheet for docs, bottom-sheet panels, dock repositioned; no overlap.

### Security
- Every route under `/api` requires a valid Supabase access token (except `/api/health`).
- Every id-based route filters by the authenticated user id; another user gets `404` (verified with a two-user test in `server/src/lib/security.test.ts`).
- Client never receives correct answers before submit: quiz/exam generation strips `correct_index`/`reference_answer`/`explanation`; review due/new/quiz payloads no longer include answer fields before the learner answers. They are returned only after submit/diagnose/reveal.
- `grep dist` returns no key-prefix or `SUPABASE_SERVICE` values in the client bundle; no source maps are emitted.
- RLS enabled on all 18 tables; `documents` storage bucket is private with per-user folder scoping.
- Rate limits/caps on LLM-heavy routes (chat, quiz generate/stream, exams plan/start, topics notes, documents process) via an in-memory per-user fixed-window limiter returning 429 with `Retry-After`; limits are env-configurable (`RATE_LIMIT_*_PER_MIN`).
- CORS is fail-closed: only origins listed in `CLIENT_ORIGIN` are allowed (dev default `http://localhost:5173`); CSP without `unsafe-eval`, `frame-ancestors 'none'`, `nosniff`, HSTS in production.

### UI audit (1440×900, 1280×720, 390×844)
- No overlapping or cut-off cards on Dashboard, Review, Exam, Quiz results.
- No layout shift in the side rails.
- No console errors in normal operation (the only console noise is expected network aborts from the background video/frame preloads).
- No "Not found." toasts.
- Nothing auto-starts: panels, reviews, quizzes, and exams all require an explicit user click.
- Keyboard focus visible (`:focus-visible` amber outline); contrast readable on glass panels.
- Avatar, popup, rail layout, glow styling, background player, and dock were left untouched.

## Bugs found and fixed (this cycle)

1. **Empty flashcards (root cause):** `server/src/routes/reviews.ts` read PostgREST embeds as arrays (`item.flashcards?.[0]`), but Postgres foreign-key embeds are returned as objects (`{front, back}`), so `?.[0]` was `undefined`. Every flashcard review item rendered with `front: null`, `back: null`, `topicName: "Topic"`, and `sourceLabel: "Topic"` — the card area was blank. Fixed by reading embeds as objects (`firstOf()` helper) in `/api/reviews/due`, `/api/reviews/new`, and `/api/reviews/:id/rate`.
2. **Card content rules:** `deriveFlashcards` now produces spec-compliant cards: definitions → `What is <term>?`; key points → short question + corrected statement; common mistakes → `Common mistake: what is wrong with ...?`; quick recap → cloze with `_____` and bolded term in back. Cards with sides shorter than 8 characters, identical sides, mid-sentence cuts, or duplicates are rejected; capped at 12 per topic; `source_page`/`source_kind` stored; no empty side ever stored.
3. **Backfill repair:** `ensureFlashcardsForTopic` now deletes existing rows with empty/bad content and recreates them, keeping review progress for valid cards.
4. **Review API completeness:** `/api/reviews/due`, `/api/reviews/new`, and `/api/reviews/summary` return `id`, `kind`, `topicId`, `topicName`, `front`, `back`, MCQ fields, `sourceLabel` via `pageLabel()` (`Slide N` / `p. N`), next-interval previews for all four ratings, and review state (`ease`, `repetitions`, `dueAt`).
5. **Review flow:** start screen (due now / new cards / next due, topic filter, Start review / Study new cards now, empty state), card screen (front large, Show answer with Space/Enter, ratings hidden until reveal, back under divider with intervals 1–4, Skip, Open notes, MCQ with options + correct answer + explanation after reveal, wrong answer forces Forgot), progress bar, Undo last rating (server-side, last rating only), session summary (reviewed, % Good/Easy, cards to retry with "Review these again", next due, Short revision quiz).
6. **Dashboard:** Review card shows `N due` when any are due, otherwise `N new` (never `0` when new cards exist); per-topic retention (`Not enough data yet` under 5 ratings); 14-day forecast grid fully visible inside the scrolling panel.
7. **API rate limiting:** added per-user fixed-window rate limiting on chat, quiz generation, exam plan/start, topic notes, and document processing (429 with `Retry-After`).
8. **Correct-answer leakage:** quiz/exam responses sent to the client no longer include `correct_index`/`reference_answer` before submit.
9. **Favicon 404:** added `GET /favicon.ico → 204` to stop the browser's favicon request from 404ing.

## Remaining known issues (ranked by demo risk)

1. **LLM provider rate limits (NVIDIA NIM)** — during peak load, notes/quiz/chat generation returns 502 "Rate limited, try again shortly". The UI surfaces this as a clear error with a Retry button; nothing spins forever. Mitigation: retry after a short wait; consider provisioned throughput for demo day. — **Demo risk: HIGH** (affects the live demo flow).
2. **Notes generation failure** leaves the topic without notes/flashcards until the user retries "Regenerate notes". — **Demo risk: MEDIUM** (mitigated by explicit Retry).
3. **Review interval rounding** — interval previews are rounded to whole days in the UI; the server stores exact values. — **Demo risk: LOW**.
4. **Quiz results correct answer** comes from the server submit response, as designed; nothing leaks before submit. — **Demo risk: NONE**.

## Go/no-go

**GO** — all core flows verified working end to end; security requirements met; UI audit clean at the three target viewports. The only caveat is external LLM rate limiting, which is environmental and handled with clear retry messaging rather than silent failure.
