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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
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

export const llm = new OpenAI({
  baseURL: env.LLM_BASE_URL,
  apiKey: env.LLM_API_KEY,
})

interface CompletionOptions {
  temperature?: number
  maxTokens?: number
  responseFormat?: 'json_object'
  timeoutMs?: number
}

export async function complete(
  messages: ChatMessage[],
  options: CompletionOptions = {},
): Promise<string> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const createBody: any = {
        model: env.LLM_MODEL,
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
      const message = completion.choices[0]?.message as
        | { content: string | null; reasoning_content?: string | null }
        | undefined
      const content = message?.content ?? message?.reasoning_content ?? ''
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
    const stream = await llm.chat.completions.create({
      model: env.LLM_MODEL,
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
 * Batched embeddings against an OpenAI-compatible provider.
 * NVIDIA NIM requires input_type "passage" for stored chunks and
 * "query" for search queries.
 */
export async function embed(
  texts: string[],
  inputType: 'passage' | 'query',
): Promise<number[][]> {
  const results: number[][] = []
  for (const batch of chunkArray(texts, 16)) {
    const safeBatch = batch.map((text) => sanitizeForEmbedding(text) || ' ')
    let response: EmbeddingResponse
    try {
      response = await (llm.embeddings.create as unknown as (body: {
        model: string
        input: string[]
        input_type: 'passage' | 'query'
        truncate: 'END'
        dimensions: number
        encoding_format: 'float'
      }) => Promise<EmbeddingResponse>)({
        model: env.EMBED_MODEL,
        input: safeBatch,
        input_type: inputType,
        truncate: 'END',
        dimensions: env.EMBED_DIMENSIONS,
        encoding_format: 'float',
      })
    } catch (error) {
      translateLlmError(error)
    }

    const ordered = [...response.data].sort((a, b) => a.index - b.index)
    for (const item of ordered) {
      if (item.embedding.length !== env.EMBED_DIMENSIONS) {
        throw new Error(
          `Embedding model returned ${item.embedding.length} dimensions, expected ${env.EMBED_DIMENSIONS}.`,
        )
      }
      results.push(item.embedding)
    }
  }

  return results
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
 * Completes a chat turn and validates the result as JSON against a zod schema,
 * retrying once on failure. Used for JSON tasks (topics, quizzes, roadmap).
 */
export async function completeJson<T extends z.ZodTypeAny>(
  messages: ChatMessage[],
  schema: T,
  options: CompletionOptions = {},
): Promise<z.infer<T>> {
  const temperature = options.temperature ?? 0.2
  const maxTokens = Math.max(options.maxTokens ?? 2000, 2000)
  let lastError: unknown = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const content = await complete(messages, {
        temperature,
        maxTokens,
        responseFormat: 'json_object',
        timeoutMs: options.timeoutMs,
      })
      const data = extractJson(content)
      const parsed = schema.safeParse(data)
      if (parsed.success) return parsed.data as z.infer<T>
      lastError = parsed.error
    } catch (error) {
      lastError = error
    }
  }

  throw lastError ?? new Error('The model returned invalid JSON.')
}

export function vectorLiteral(embedding: number[]): string {
  return JSON.stringify(embedding)
}
