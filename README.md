# LearnLens

**LearnLens: your AI study companion.** Upload your notes (PDF or PowerPoint), ask questions with cited sources, take adaptive quizzes, review spaced-repetition flashcards, detect misconceptions, and practice with a full exam simulator — all tracked on a personal dashboard and roadmap.

[Live demo](https://learnlens-steel.vercel.app) · [Docs](./docs/README.md) · [Security](./docs/SECURITY.md)

> The live API runs on Render's free tier, so the first request after a period of inactivity can take about a minute to wake up. Subsequent requests are fast.

## Screenshots

Home (signed in, document processed) · Quiz · Flashcard review · Dashboard · Exam report

| | |
|---|---|
|<img src="docs/images/01-home.png" alt="LearnLens home" width="500"/>|<img src="docs/images/02-quiz.png" alt="LearnLens quiz" width="500"/>|
|<img src="docs/images/03-review.png" alt="LearnLens flashcard review" width="500"/>|<img src="docs/images/04-dashboard.png" alt="LearnLens dashboard" width="500"/>|
|<img src="docs/images/05-exam.png" alt="LearnLens exam report" width="500"/>| |

## Features

**Document upload and parsing** — Upload a PDF or PowerPoint (.pptx); text is extracted, chunked, embedded, and turned into per-topic notes with page/slide source chips.

**Grounded chat with page citations** — RAG chat (streaming SSE) that answers from your document and cites the source page/slide for each claim; says "I don't have enough information" when the text doesn't cover the question.

**Adaptive quizzes and levels** — Generate MCQ/short-answer quizzes per topic. Server-side grading (correct answers never sent before submit). Topic level badges (Foundation → Core → Challenge) move as you answer.

**Misconception detection** — Wrong answers are classified (conceptual / careless / unclear) with a simpler explanation and a follow-up question to confirm resolution.

**Spaced-repetition flashcards** — Cards derived from your notes, no extra LLM call. Review scheduling (Forgot → 1 day, Good → 1–3 days, Easy → 3+ days), undo last rating, due/new/next-due views, and retention stats.

**Exam simulator** — Plan a timed mock exam across your topics, start it, answer all questions, submit, and get a score report with per-topic accuracy, weak sections, and a question-by-question review.

**Dashboard and roadmap** — Score trends, topic accuracy heatmap, activity heatmap, 14-day review forecast, recent exams, and a generated personalized study roadmap.

**Student-initiated only** — Nothing auto-starts. Every action (upload, chat, quiz, exam, review) is triggered by you.

## How it works

```
Browser (React + Vite, :5173)
        │ proxy /api
        ▼
Express API (Node, :8787)  ───┐
        │                     │
        ▼                     │
Supabase (Postgres + Auth + Storage + Realtime + pgvector) ───► NVIDIA NIM (LLM + embeddings)
```

- `server/src/index.ts` — Express app, auth middleware, route mounting, rate limiting, CSP/security headers.
- `server/src/routes/*` — documents (upload/process/topics/backfill), chat (streaming RAG), quizzes, attempts, misconceptions, exams (plan/start/submit/report), roadmap, topics (notes/levels), reviews (due/new/summary/rate/undo).
- `server/src/lib/*` — flashcard derivation, spaced-repetition scheduler, notes generation, LLM completion/embedding, PDF/PPTX extraction, rate limiting.
- `src/features/*` — panels: Review, Learn, Quiz, Dashboard, Gaps, Roadmap, Exam, Chat, Upload, Topics.
- `src/components/BackgroundVideo.tsx` — cursor-following avatar frame sequence driven by `pointermove` + `requestAnimationFrame` with eased interpolation (lerp), no layout thrash, no network dependence after load.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite, TypeScript, Tailwind CSS, Recharts |
| Backend | Node, Express, TypeScript |
| Data / Auth / Storage | Supabase (Auth, Postgres, Storage, Realtime) + pgvector |
| LLM / embeddings | NVIDIA NIM (OpenAI-compatible): `minimaxai/minimax-m3.1-flash`, `nvidia/nemotron-3.5-bolt-e4b`, `nvidia/nemotron-3.5-embed-1b` (1024 dims) |
| QA / verification | Playwright (browser automation) |
| Hosting | Vercel (web), Render (API) |

## Getting started

**Prerequisites:** Node.js (v20+), npm, a Supabase project, and an NVIDIA NIM API key.

1. **Clone**
   ```sh
   git clone https://github.com/avinash777-cpu/AI_Learning_Companion.git
   cd AI_Learning_Companion
   ```

2. **Configure environment** (copy the examples; neither `.env` is tracked)
   ```sh
   cp .env.example .env
   cp server/.env.example server/.env
   ```
   Fill in your values:
   - `.env` (root, client-safe): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL`, `VITE_MAX_UPLOAD_MB`
   - `server/.env` (server-only secrets): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `LLM_API_KEY`, plus `LLM_BASE_URL`, `CLIENT_ORIGIN`, `PORT`, `MAX_UPLOAD_MB`, rate-limit and embedding overrides

3. **Run the Supabase migrations** in `supabase/migrations/`, in file-name (timestamp) order, in the Supabase SQL Editor (or `supabase db push`):
   1. `001_init.sql` — vector + pgcrypto extensions, documents/topics tables
   2. `20261208120000_topic_notes.sql` — per-topic study notes
   3. `20261209002041_misconceptions.sql` — misconception detector
   4. `20261209010000_adaptive_levels.sql` — adaptive per-topic difficulty levels
   5. `20261210000000_spaced_repetition.sql` — flashcards + review scheduling
   6. `20261211000000_exam_simulator.sql` — exam simulator

4. **Install dependencies**
   ```sh
   npm install          # root
   npm install          # in server/
   ```

5. **Start development**
   ```sh
   npm run dev          # Vite on :5173 + Express API on :8787 (concurrently)
   ```
   Open `http://localhost:5173/`. Sign up, upload a PDF/PPTX, and begin.

   Optional demo data: `scripts/seed.sql` seeds a demo user with documents, topics, notes, flashcards, and review items. Create a demo user first, then run the script against your Supabase database (replace the placeholder user id).

### Environment variable table

| Variable | Purpose | Required | Used in |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL (client-safe) | yes | root `.env` / frontend |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key (client-safe) | yes | root `.env` / frontend |
| `VITE_API_URL` | Deployed API origin (empty = Vite `/api` proxy in dev) | no | root `.env` / frontend |
| `VITE_MAX_UPLOAD_MB` | Max upload size, MB | no | root `.env` / frontend |
| `SUPABASE_URL` | Supabase project URL | yes | server `.env` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key (server-only) | yes | server `.env` |
| `LLM_API_KEY` | NVIDIA NIM API key | yes | server `.env` |
| `LLM_BASE_URL` | OpenAI-compatible endpoint | no | server `.env` |
| `LLM_MODEL` / `LLM_MODEL_FAST` / `LLM_MODEL_STRONG` | NIM model names | no | server `.env` |
| `EMBED_MODEL` / `EMBED_DIMENSIONS` / `EMBED_CONCURRENCY` / `EMBED_BATCH` | Embedding settings | no | server `.env` |
| `CLIENT_ORIGIN` | Allowed browser origin(s), comma-separated | yes (prod) | server `.env` / CORS |
| `PORT` | API port | no | server `.env` |
| `MAX_UPLOAD_MB` | Max upload size, MB | no | server `.env` |

No secret values are stored in this document or committed to git.

### Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start Vite (:5173) and the Express API (:8787) concurrently |
| `npm run dev:web` | Vite dev server only |
| `npm run dev:api` | API dev server only (`tsx watch`) |
| `npm run build` | Type-check + Vite production build |
| `npm run build:web` | Web build only |
| `npm run build:server` | Server TypeScript build only |
| `npm run preview` | Preview the production web build locally |
| `npm start` | Start the built server (`node dist/index.js`) |
| `npm --prefix server run test` | Run the server test suite |

### Testing

- Server tests: `npm --prefix server run test` (covers security headers, auth/IDOR, rate limits, answer-leak prevention, upload validation, and more).
- Production build: `npm run build` (web `tsc --noEmit && vite build`, server `tsc`).

## Security summary

- Every `/api` route except `/api/health` requires a verified Supabase JWT; client-sent user ids are never trusted.
- Every id-based route scopes data by the authenticated user; other users get `404`.
- Correct answers are never sent to the client before submit (quizzes, exams, review panels strip them).
- RLS is enabled on all database tables with `auth.uid() = user_id` policies; the documents storage bucket is private with per-user folder scoping.
- LLM-heavy routes are rate limited per user (429 with `Retry-After`), env-configurable.
- CORS is fail-closed: only origins in `CLIENT_ORIGIN` are allowed.
- CSP without `unsafe-eval`, `frame-ancestors 'none'`, `nosniff`, referrer policy, HSTS in production.
- No secrets bundled into the client (NVIDIA NIM key and Supabase service-role key are server-only).
- Upload validation: file-type magic-byte checks and size caps.

See `docs/SECURITY.md` for the full security design, fixed vulnerabilities, and verified controls.

## Deployment

**Web (Vercel):** the root `vite` build is deployed to Vercel at https://learnlens-steel.vercel.app. `vercel.json` configures the Vite output directory, SPA rewrite to `index.html`, and long-cache immutable headers for `/frames`, `/hero.mp4`, and `/assets`.

**API (Render):** the Express server is deployed to Render as `learnlens-api` (see `render.yaml`), root directory `server/`, build `npm ci && npm run build`, start `npm start`. Set all `server/.env` variables in the Render dashboard, including `CLIENT_ORIGIN` (your exact Vercel frontend origin) and `NODE_ENV=production`.

**Supabase:** add your Vercel frontend origin to the Supabase project's Site URL / allowed redirect URLs so auth callbacks work in production.

## Project structure

```
.
├── index.html                      # entry HTML (title: LearnLens, OG tags)
├── package.json / package-lock.json
├── tsconfig.json / vite.config.ts / tailwind.config.js / postcss.config.js
├── vercel.json                     # Vercel build + cache headers
├── render.yaml                     # Render API service definition
├── LICENSE                         # MIT, Marumudi Avinash
├── README.md                       # this file
├── docs/
│   ├── README.md                   # docs index
│   ├── SECURITY.md                 # security design & controls
│   ├── QA_REPORT.md                # end-to-end QA report
│   ├── DEMO_SCRIPT.md              # 5-minute demo flow
│   └── images/                     # README screenshots (01-home … 05-exam)
├── scripts/
│   ├── secret-check.sh             # pre-commit secret scan
│   └── seed.sql                    # demo data seed script
├── public/                         # static assets (hero.mp4, frames/f_*.jpg, manifest.json)
├── src/                            # React/Vite frontend
└── server/                         # Express/TypeScript API
    ├── src/index.ts                # app entry, middleware, routes
    ├── src/routes/*                # API routes
    ├── src/lib/*                   # business logic
    └── src/middleware/auth.ts      # JWT auth
```

## Known limitations

- **Free-tier cold start:** the live Render API can take ~60 seconds to wake after inactivity; the first load may show a brief delay before actions succeed.
- **Provider rate limits:** NVIDIA NIM generation (notes, quizzes, chat, exams) may be rate limited; the app surfaces a clear error with a Retry button rather than an endless spinner.
- Quiz text answers are graded by an LLM; MCQs are graded exactly.
- One document set per user; multi-user isolation is by Supabase auth. No real-time collaboration.

## Author

**Marumudi Avinash** — GitHub: [avinash777-cpu](https://github.com/avinash777-cpu)

## License

MIT. See [`LICENSE`](LICENSE).
