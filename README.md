# AI Assistant

AI study companion: an AI-powered personalized learning companion. Upload a PDF or PowerPoint, then ask questions with cited sources, take quizzes, detect knowledge gaps, follow a generated roadmap, and track progress on a dashboard.

## Features

- Document upload and processing (Supabase Storage + pgvector): PDF and PowerPoint (.pptx) upload, text extraction, topic extraction, chunking, and embeddings.
- RAG chat with page/slide-cited sources (streaming).
- Quiz generation (MCQ and short answer) with grading, misconception detection, and per-topic level changes.
- Spaced-repetition flashcards derived from notes (no extra LLM call) with review scheduling, intervals (Forgot → 1 day, Good → 1–3 days, Easy → 3+ days), undo last rating, and revision quizzes.
- Personalized study roadmap generation.
- Dashboard with score trends, topic accuracy, activity heatmap, 14-day review forecast, and per-topic retention.
- Liquid-glass UI panels over a full-screen canvas frame-sequence background.
- Everything is student-initiated: nothing auto-starts.

## Tech stack

Frontend: React, Vite, TypeScript, Tailwind CSS, Recharts
Backend: Node, Express, TypeScript
Data/Auth: Supabase (Auth, Database, Storage) + pgvector
LLM: NVIDIA NIM (OpenAI-compatible): minimaxai/minimax-m3.1-flash (topics, notes, quiz, chat), nvidia/nemotron-3.5-bolt-e4b (fast JSON), nvidia/nemotron-3.5-embed-1b (embeddings, 1024 dims)

## System architecture (text)

```
Browser (React/Vite)  <-->  Vite dev server (:5173)  <--proxy /api-->  Express API (:8787)
                                                          |
                                                          v
                                                    Supabase (Postgres + Auth + Storage + Realtime)
                                                          ^
                                                          v
                                                    NVIDIA NIM (LLM + embeddings)
```

- `server/src/index.ts`: Express app, auth middleware, route mounting, rate limiting.
- `server/src/routes/*`: documents (upload/process/topics/backfill), chat (streaming RAG), quizzes (generate/submit), attempts, misconceptions, exams (plan/start/submit/report), roadmap, topics (notes/levels), reviews (due/new/summary/rate/undo).
- `server/src/lib/*`: flashcard derivation + validation/backfill, spaced-repetition scheduler, notes generation, LLM completion/embedding, PDF/PPTX extraction, rate limiting.
- `src/features/*`: panels (Review, Learn, Quiz, Dashboard, Gaps, Roadmap, Exam, Chat, Upload, Topics).

## Setup

1. Clone the repo:
   `git clone https://github.com/avinash777-cpu/AI_Learning_Companion.git`
2. Copy the environment examples and fill in your keys:
   `cp .env.example .env` and `cp server/.env.example server/.env`
   You need a Supabase project (URL + anon key + service role key) and an NVIDIA NIM API key.
   - `.env` (root) holds client-safe values only: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL`, `VITE_MAX_UPLOAD_MB`.
   - `server/.env` holds server-only secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `LLM_API_KEY`, plus optional `CLIENT_ORIGIN`, `MAX_UPLOAD_MB`, `PORT`, rate-limit overrides (`RATE_LIMIT_*_PER_MIN`), and embedding settings.
   Neither `.env` is tracked by git; do not commit them.
3. Run the Supabase migrations in `supabase/migrations/*.sql` **in order** (file name order) in the Supabase SQL Editor.
4. Install dependencies: `npm install` (root) and `npm install` (in `server/`).
5. Start development: `npm run dev` (runs Vite on :5173 and the API on :8787 concurrently).
6. Optional demo data: `scripts/seed.sql` creates a demo user with sample documents, topics, notes, flashcards, and review items. Create a demo user first, then run the seed script against your Supabase database (replace the placeholder user id).

## Model choices

- Topics, notes, quiz questions, chat: `minimaxai/minimax-m3.1-flash` via NVIDIA NIM.
- Fast JSON tasks (quiz/review question bank): `nvidia/nemotron-3.5-bolt-e4b`.
- Stronger model (short-answer grading, misconception diagnosis): `nvidia/nemotron-3.5-bolt-e4b`.
- Embeddings: `nvidia/nemotron-3.5-embed-1b` (1024 dimensions).

## Known limits

- LLM generation (notes, quizzes, chat, exams) depends on the NVIDIA NIM endpoint; during provider rate limits the app shows a clear error with a Retry button rather than an endless spinner.
- Quiz text answers are graded by an LLM; MCQs are graded exactly.
- One document set per user; multi-user isolation is by Supabase auth (users can only see their own data).
- No real-time collaboration; single-user per session.

## Security

- Every API route (except `/api/health`) requires a valid Supabase access token, verified server-side; client-sent user ids are never trusted.
- Every id-based route filters by the authenticated user (`auth.uid()`); another user gets `404`.
- Correct answers are never sent to the client before submit (quizzes, exams, and review panels strip them); they are returned only after submit/diagnose/reveal.
- RLS is enabled on all 18 database tables with `auth.uid() = user_id` policies; the `documents` storage bucket is private with per-user folder scoping.
- LLM-heavy routes are rate limited per user (429 with `Retry-After`); limits are env-configurable via `RATE_LIMIT_*_PER_MIN`.
- CORS is fail-closed: only origins listed in `CLIENT_ORIGIN` are allowed (dev default `http://localhost:5173`; production must configure the exact frontend origin).
- Security headers: CSP without `unsafe-eval`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, referrer policy, HSTS in production.
- No secrets are bundled into the client (the `nvapi` key and `sb_secret` key are server-only).

Built by Marumudi Avinash
