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

const maxUploadMb = Number(process.env.MAX_UPLOAD_MB ?? 1024) || 1024

export const env = {
  PORT: Number(process.env.PORT ?? 8787),
  SUPABASE_URL: required('SUPABASE_URL'),
  SUPABASE_SERVICE_ROLE_KEY: required('SUPABASE_SERVICE_ROLE_KEY'),
  LLM_BASE_URL: process.env.LLM_BASE_URL ?? 'https://integrate.api.nvidia.com/v1',
  LLM_API_KEY: required('LLM_API_KEY'),
  LLM_MODEL: process.env.LLM_MODEL ?? 'meta/llama-3.1-70b-instruct',
  // Faster model for JSON-heavy tasks (topics, notes, quiz, chat). Falls back
  // to LLM_MODEL when unset.
  LLM_MODEL_FAST: process.env.LLM_MODEL_FAST ?? null,
  // Stronger model for short-answer grading and misconception diagnosis.
  // Falls back to LLM_MODEL_FAST then LLM_MODEL when unset.
  LLM_MODEL_STRONG: process.env.LLM_MODEL_STRONG ?? null,
  EMBED_MODEL: process.env.EMBED_MODEL ?? 'nvidia/nv-embedqa-e5-v5',
  EMBED_DIMENSIONS: Number(process.env.EMBED_DIMENSIONS ?? 1024),
  EMBED_CONCURRENCY: Number(process.env.EMBED_CONCURRENCY ?? 4),
  EMBED_BATCH: Number(process.env.EMBED_BATCH ?? 32),
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  MAX_UPLOAD_MB: maxUploadMb,
  MAX_PDF_BYTES: maxUploadMb * 1024 * 1024,
}
