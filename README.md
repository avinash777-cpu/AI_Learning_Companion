# AI Assistant

AI study companion: an AI-powered personalized learning companion. Upload a PDF, then ask questions with cited sources, take quizzes, detect knowledge gaps, follow a generated roadmap, and track progress on a dashboard.

## Features

- PDF upload and document processing (Supabase Storage + pgvector)
- RAG chat with page-cited sources
- Quiz generation (MCQ and short answer) with grading
- Knowledge-gap detection and per-topic strength tracking
- Personalized study roadmap generation
- Dashboard with score trends, topic accuracy, and activity heatmap
- Liquid-glass UI tiles over a full-screen canvas frame-sequence background

## Tech stack

Frontend: React, Vite, TypeScript, Tailwind CSS, Recharts
Backend: Node, Express, TypeScript
Data/Auth: Supabase (Auth, Database, Storage) + pgvector
LLM: NVIDIA NIM (OpenAI-compatible)

## Setup

1. Clone the repo:
   `git clone https://github.com/avinash777-cpu/AI_Learning_Companion.git`
2. Copy the environment examples and fill in your keys:
   `cp .env.example .env` and `cp server/.env.example server/.env`
3. Run the Supabase migrations in `supabase/migrations/*.sql` in the Supabase SQL editor.
4. Install dependencies:
   `npm install` (root) and `npm install` (in `server/`)
5. Start development:
   `npm run dev`

Built by Marumudi Avinash
