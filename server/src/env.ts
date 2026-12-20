import path from 'path'
import dotenv from 'dotenv'

dotenv.config({ path: path.resolve(__dirname, '../.env') })
dotenv.config()

function required(name: string): string {
  const value = process.env[name]
  if (!value || value.trim() === '') {
    console.error(
      `[server] Missing required environment variable: ${name}. ` +
        'Copy server/.env.example to server/.env and fill it in.',
    )
    process.exit(1)
  }
  return value
}

function parseExtraBody(raw: string | undefined): Record<string, unknown> | null {
  if (!raw || raw.trim() === '') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    console.error('[server] LLM_EXTRA_BODY is not valid JSON; ignoring it.')
    return null
  }
}

const maxUploadMb = Number(process.env.MAX_UPLOAD_MB ?? 1024) || 1024

// Per-minute fixed-window rate limits. Override with environment variables.
// Defaults keep normal student usage comfortable while throttling LLM-heavy routes.
export const RATE_LIMIT_DEFAULTS = {
  DOCUMENTS_PER_MIN: 10,
  CHAT_PER_MIN: 30,
  QUIZ_PER_MIN: 20,
  EXAMS_PER_MIN: 10,
  TOPICS_PER_MIN: 20,
} as const

function rateLimitEnv(name: keyof typeof RATE_LIMIT_DEFAULTS): number {
  return Number(process.env[`RATE_LIMIT_${name}`] ?? String(RATE_LIMIT_DEFAULTS[name])) || RATE_LIMIT_DEFAULTS[name]
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  PORT: Number(process.env.PORT ?? 8787),
  SUPABASE_URL: required('SUPABASE_URL'),
  SUPABASE_SERVICE_ROLE_KEY: required('SUPABASE_SERVICE_ROLE_KEY'),
  LLM_BASE_URL: process.env.LLM_BASE_URL ?? 'https://integrate.api.nvidia.com/v1',
  LLM_API_KEY: required('LLM_API_KEY'),
  LLM_MODEL: process.env.LLM_MODEL ?? 'meta/llama-3.1-70b-instruct',
  // Faster model for JSON-heavy tasks (topics, notes, quiz, chat). Falls back
  // to LLM_MODEL when unset.
  LLM_MODEL_FAST: process.env.LLM_MODEL_FAST ?? null,
  // Optional JSON merged into every chat request body, e.g. to switch off
  // "thinking" on reasoning models. null = use the built-in default.
  LLM_EXTRA_BODY: parseExtraBody(process.env.LLM_EXTRA_BODY),
  // Stronger model for short-answer grading and misconception diagnosis.
  // Falls back to LLM_MODEL_FAST then LLM_MODEL when unset.
  LLM_MODEL_STRONG: process.env.LLM_MODEL_STRONG ?? null,
  // Embeddings can come from a different OpenAI-compatible provider than chat
  // (e.g. OpenAI or Gemini) if NVIDIA's embedding service is down.
  EMBED_BASE_URL: process.env.EMBED_BASE_URL ?? null,
  EMBED_API_KEY: process.env.EMBED_API_KEY ?? null,
  EMBED_MODEL: process.env.EMBED_MODEL ?? 'nvidia/nv-embedqa-e5-v5',
  EMBED_DIMENSIONS: Number(process.env.EMBED_DIMENSIONS ?? 1024),
  EMBED_CONCURRENCY: Number(process.env.EMBED_CONCURRENCY ?? 4),
  EMBED_BATCH: Number(process.env.EMBED_BATCH ?? 32),
  EMBED_TIMEOUT_MS: Number(process.env.EMBED_TIMEOUT_MS ?? 30_000) || 30_000,
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  RATE_LIMIT_DOCUMENTS_PER_MIN: rateLimitEnv('DOCUMENTS_PER_MIN'),
  RATE_LIMIT_CHAT_PER_MIN: rateLimitEnv('CHAT_PER_MIN'),
  RATE_LIMIT_QUIZ_PER_MIN: rateLimitEnv('QUIZ_PER_MIN'),
  RATE_LIMIT_EXAMS_PER_MIN: rateLimitEnv('EXAMS_PER_MIN'),
  RATE_LIMIT_TOPICS_PER_MIN: rateLimitEnv('TOPICS_PER_MIN'),
  MAX_UPLOAD_MB: maxUploadMb,
  MAX_PDF_BYTES: maxUploadMb * 1024 * 1024,
}
