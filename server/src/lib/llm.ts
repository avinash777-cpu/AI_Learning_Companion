import OpenAI from 'openai'
import { z } from 'zod'
import { env } from '../env'
import { HttpError } from './http'

function translateLlmError(error: unknown): never {
  const status = (error as { status?: number } | null)?.status
  if (status === 429) {
    throw new HttpError(502, 'Rate limited, try again shortly.')
  }
  if (status === 401 || status === 403) {
    throw new HttpError(502, 'The AI key is invalid.')
  }
  if (status === 410 || status === 404) {
    throw new HttpError(502, 'The AI model is unavailable, check LLM_MODEL.')
  }
  throw error
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The AI took too long')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
  role: ChatRole
  content: string
}

// The SDK defaults (10 minute timeout, 2 automatic retries) let one stalled
// provider call hang an upload for many minutes. Keep every request bounded.
export const llm = new OpenAI({
  baseURL: env.LLM_BASE_URL,
  apiKey: env.LLM_API_KEY,
  timeout: 60_000,
  maxRetries: 1,
})

// Embeddings may use their own provider. Falls back to the chat provider.
const embedBaseUrl = env.EMBED_BASE_URL ?? env.LLM_BASE_URL
const embedClient =
  env.EMBED_BASE_URL || env.EMBED_API_KEY
    ? new OpenAI({
        baseURL: embedBaseUrl,
        apiKey: env.EMBED_API_KEY ?? env.LLM_API_KEY,
        timeout: 60_000,
        maxRetries: 1,
      })
    : llm

interface CompletionOptions {
  temperature?: number
  maxTokens?: number
  responseFormat?: 'json_object'
  timeoutMs?: number
  // Override the model for this call (e.g. a faster/smaller model).
  model?: string | null
  // Use the fast model for this call.
  preferFast?: boolean
}

/**
 * Resolves the effective model: explicit override > LLM_MODEL_STRONG >
 * LLM_MODEL_FAST > LLM_MODEL.
 */
function resolveModel(options: CompletionOptions): string {
  if (options.model) return options.model
  if (options.preferFast && env.LLM_MODEL_FAST) return env.LLM_MODEL_FAST
  if (env.LLM_MODEL_STRONG) return env.LLM_MODEL_STRONG
  if (env.LLM_MODEL_FAST) return env.LLM_MODEL_FAST
  return env.LLM_MODEL
}

/**
 * Extra request fields for the chat call. Reasoning models such as NVIDIA's
 * nemotron spend the whole token budget "thinking" and return no answer, so
 * thinking is switched off for them unless LLM_EXTRA_BODY says otherwise.
 */
export function extraBodyFor(model: string): Record<string, unknown> {
  if (env.LLM_EXTRA_BODY) return env.LLM_EXTRA_BODY
  if (/nvidia\.com/i.test(env.LLM_BASE_URL) && /nemotron/i.test(model)) {
    return { chat_template_kwargs: { enable_thinking: false } }
  }
  return {}
}

export async function complete(
  messages: ChatMessage[],
  options: CompletionOptions = {},
): Promise<string> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const model = resolveModel(options)
      const createBody: any = {
        ...extraBodyFor(model),
        model,
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 1800,
      }
      if (options.responseFormat === 'json_object') {
        createBody.response_format = { type: 'json_object' }
      }
      const completion = await withTimeout(
        llm.chat.completions.create(createBody),
        options.timeoutMs ?? 60_000,
      )
      const choice = completion.choices[0]
      const message = choice?.message as
        | { content: string | null; reasoning_content?: string | null }
        | undefined
      // The model's thinking text is not an answer; fail clearly instead of
      // feeding it to the JSON parser.
      if (!message?.content && choice?.finish_reason === 'length') {
        console.error('[llm] model ran out of tokens before answering (finish_reason=length)')
        throw new HttpError(502, 'The AI ran out of tokens before answering.')
      }
      const content = message?.content || message?.reasoning_content || ''
      if (!content) {
        throw new Error('The AI returned an empty response. Please try again.')
      }
      return content
    } catch (error) {
      lastError = error
      // If the endpoint rejected response_format, retry without it
      if (options.responseFormat === 'json_object' && attempt === 0) {
        const msg = (error as Error)?.message ?? ''
        if (msg.includes('response_format') || msg.includes('400')) {
          continue
        }
      }
      if ((error as Error)?.message === 'The AI took too long') {
        throw new HttpError(504, 'The AI took too long')
      }
      translateLlmError(error)
    }
  }
  throw lastError
}

export async function streamCompletion(
  messages: ChatMessage[],
  onToken: (token: string) => void,
  options: CompletionOptions = {},
): Promise<string> {
  try {
    const streamModel = resolveModel(options)
    const stream = await llm.chat.completions.create({
      ...extraBodyFor(streamModel),
      model: streamModel,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 900,
      stream: true,
    })

    let answer = ''
    for await (const chunk of stream) {
      const token = chunk.choices[0]?.delta?.content
      if (token) {
        answer += token
        onToken(token)
      }
    }
    return answer
  } catch (error) {
    translateLlmError(error)
  }
}

interface EmbeddingResponse {
  data: { embedding: number[]; index: number }[]
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const batches: T[][] = []
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size))
  return batches
}

/**
 * Normalizes text before embedding. Some providers run content-safety
 * screening that rejects innocuous markup (e.g. the literal "<html>"
 * tags in a web-design course), so angle brackets and control
 * characters are neutralised. The stored chunk text is left untouched.
 */
function sanitizeForEmbedding(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Builds the embeddings request body. NVIDIA NIM needs input_type/truncate;
 * other OpenAI-compatible providers (OpenAI, Gemini) reject unknown fields.
 */
export function buildEmbeddingBody(
  baseUrl: string,
  model: string,
  input: string[],
  inputType: 'passage' | 'query',
  dimensions: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    input,
    dimensions,
    encoding_format: 'float',
  }
  if (/nvidia\.com/i.test(baseUrl)) {
    body.input_type = inputType
    body.truncate = 'END'
  }
  return body
}

/**
 * Batched embeddings against an OpenAI-compatible provider.
 * Batches are processed with concurrency (EMBED_CONCURRENCY) and 429 backoff
 * so large documents embed faster without hammering the endpoint.
 * NVIDIA NIM requires input_type "passage" for stored chunks and
 * "query" for search queries.
 */
export async function embed(
  texts: string[],
  inputType: 'passage' | 'query',
): Promise<number[][]> {
  const batches = chunkArray(texts, env.EMBED_BATCH)
  const results: number[][][] = new Array(batches.length)

  const concurrency = Math.max(1, env.EMBED_CONCURRENCY)
  let index = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = index++
      if (i >= batches.length) return
      const batch = batches[i]
      const safeBatch = batch.map((text) => sanitizeForEmbedding(text) || ' ')
      let response: EmbeddingResponse | null = null
      let delayMs = 500
      let timeouts = 0
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          response = await (embedClient.embeddings.create as unknown as (
            body: Record<string, unknown>,
            options: { timeout: number; maxRetries: number },
          ) => Promise<EmbeddingResponse>)(
            buildEmbeddingBody(embedBaseUrl, env.EMBED_MODEL, safeBatch, inputType, env.EMBED_DIMENSIONS),
            // Without a timeout a hung embedding call stalls the whole upload.
            { timeout: env.EMBED_TIMEOUT_MS, maxRetries: 0 },
          )
          break
        } catch (error) {
          const status = (error as { status?: number } | null)?.status
          const msg = (error as Error)?.message ?? ''
          const isTimeout = /timed out|timeout|aborted/i.test(msg)
          if (isTimeout) timeouts += 1
          // A timeout is retried once at most; a hung endpoint won't recover by waiting.
          const retryable =
            status === 429 || (status !== undefined && status >= 500) || (isTimeout && timeouts < 2)
          if (retryable && attempt < 3) {
            await new Promise((r) => setTimeout(r, delayMs))
            delayMs *= 2
            continue
          }
          if (isTimeout) throw new HttpError(504, 'The AI took too long')
          translateLlmError(error)
        }
      }
      if (!response) throw new Error('Embedding failed after retries')
      const ordered = [...response.data].sort((a, b) => a.index - b.index)
      const embeddings: number[][] = []
      for (const item of ordered) {
        if (item.embedding.length !== env.EMBED_DIMENSIONS) {
          throw new Error(
            `Embedding model returned ${item.embedding.length} dimensions, expected ${env.EMBED_DIMENSIONS}.`,
          )
        }
        embeddings.push(item.embedding)
      }
      results[i] = embeddings
    }
  }

  const workers: Promise<void>[] = []
  for (let w = 0; w < concurrency; w += 1) workers.push(worker())
  await Promise.all(workers)

  const flat: number[][] = []
  for (const batchEmbeddings of results) {
    for (const emb of batchEmbeddings) flat.push(emb)
  }
  return flat
}

/**
 * Extracts the first JSON object or array from a model response,
 * tolerating markdown fences and <think>…</think> blocks.
 */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json/gi, '```')
    .trim()
  const fenced = cleaned.match(/```([\s\S]*?)```/)
  const candidate = (fenced ? fenced[1] : cleaned).trim()

  const start = candidate.search(/[[{]/)
  if (start === -1) throw new Error('The model did not return JSON.')

  const lastArray = candidate.lastIndexOf(']')
  const lastObject = candidate.lastIndexOf('}')
  const end = Math.max(lastArray, lastObject)
  if (end <= start) throw new Error('The model returned incomplete JSON.')

  return JSON.parse(candidate.slice(start, end + 1))
}

/**
 * Tolerant JSON repair: tries to parse, and on failure strips fences,
 * trailing commas, and other common model sloppiness before retrying.
 * Returns null when the content cannot be salvaged.
 */
export function repairJson(text: string): unknown {
  const candidates: string[] = []
  const cleaned = text
    .replace(/```json/gi, '```')
    .replace(/```/g, '')
    .trim()
  const start = cleaned.search(/[[{]/)
  if (start === -1) return null
  const lastArray = cleaned.lastIndexOf(']')
  const lastObject = cleaned.lastIndexOf('}')
  const end = Math.max(lastArray, lastObject)
  if (end <= start) return null
  candidates.push(cleaned.slice(start, end + 1))

  // Aggressive pass: remove trailing commas inside objects/arrays.
  const fixed = cleaned
    .slice(start, end + 1)
    .replace(/,\s*([}\]])/g, '$1')
  candidates.push(fixed)

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // try next
    }
  }
  return null
}

/**
 * Completes a chat turn and validates the result as JSON against a zod schema.
 * On invalid JSON it first attempts tolerant repair before retrying the model
 * once. Used for JSON tasks (topics, quizzes, roadmap).
 */
/** True when any string in the parsed JSON is just a template placeholder such as "..." or "…". */
export function hasPlaceholderText(value: unknown): boolean {
  if (typeof value === 'string') return /^[\s.\u2026]*$/.test(value) && /[.\u2026]/.test(value)
  if (Array.isArray(value)) return value.some(hasPlaceholderText)
  if (value && typeof value === 'object') return Object.values(value).some(hasPlaceholderText)
  return false
}

export async function completeJson<T extends z.ZodTypeAny>(
  messages: ChatMessage[],
  schema: T,
  options: CompletionOptions = {},
): Promise<z.infer<T>> {
  const temperature = options.temperature ?? 0.2
  const maxTokens = Math.max(options.maxTokens ?? 2000, 2000)
  let lastError: unknown = null
  let activeMessages = messages

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const content = await complete(activeMessages, {
        temperature,
        maxTokens,
        responseFormat: 'json_object',
        timeoutMs: options.timeoutMs,
        model: options.model,
        preferFast: options.preferFast,
      })
      let data: unknown
      try {
        data = extractJson(content)
      } catch {
        data = repairJson(content)
      }
      if (data === undefined || data === null) {
        throw new Error('The model did not return JSON.')
      }
      if (hasPlaceholderText(data)) {
        activeMessages = [
          ...messages,
          {
            role: 'user',
            content:
              'Your previous answer contained placeholder text ("..."). Replace every "..." with real content written from the source text. Return ONLY the JSON.',
          },
        ]
        throw new Error('The model returned placeholder text instead of content.')
      }
      const parsed = schema.safeParse(data)
      if (parsed.success) return parsed.data as z.infer<T>
      lastError = parsed.error
    } catch (error) {
      lastError = error
      // A timeout or provider failure will not be fixed by asking again, and
      // retrying doubles the wait. Only retry malformed/invalid JSON.
      if (error instanceof HttpError) throw error
    }
  }

  console.error(
    '[llm] completeJson failed:',
    lastError instanceof Error ? lastError.message.slice(0, 400) : String(lastError).slice(0, 400),
  )
  throw lastError ?? new Error('The model returned invalid JSON.')
}

export function vectorLiteral(embedding: number[]): string {
  return JSON.stringify(embedding)
}
