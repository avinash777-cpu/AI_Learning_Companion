import OpenAI from 'openai'
import { env } from '../env'
import { HttpError } from './http'

function translateLlmError(error: unknown): never {
  const status = (error as { status?: number } | null)?.status
  if (status === 429) {
    throw new HttpError(429, 'The AI service is rate limited. Wait a moment and try again.')
  }
  if (status === 401 || status === 403) {
    throw new HttpError(502, 'The AI service rejected our credentials. Check LLM_API_KEY.')
  }
  if (status === 404) {
    throw new HttpError(502, 'The configured AI model was not found. Check LLM_MODEL and EMBED_MODEL.')
  }
  throw error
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
}

export async function complete(
  messages: ChatMessage[],
  options: CompletionOptions = {},
): Promise<string> {
  try {
    const completion = await llm.chat.completions.create({
      model: env.LLM_MODEL,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 1800,
    })
    return completion.choices[0]?.message?.content ?? ''
  } catch (error) {
    translateLlmError(error)
  }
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
 * Batched embeddings against an OpenAI-compatible provider.
 * NVIDIA NIM requires input_type "passage" for stored chunks and
 * "query" for search queries.
 */
export async function embed(
  texts: string[],
  inputType: 'passage' | 'query',
): Promise<number[][]> {
  const results: number[][] = []
  const createEmbeddings = llm.embeddings.create as unknown as (body: {
    model: string
    input: string[]
    input_type: 'passage' | 'query'
    truncate: 'END'
  }) => Promise<EmbeddingResponse>

  for (const batch of chunkArray(texts, 16)) {
    let response: EmbeddingResponse
    try {
      response = await createEmbeddings({
        model: env.EMBED_MODEL,
        input: batch,
        input_type: inputType,
        truncate: 'END',
      })
    } catch (error) {
      translateLlmError(error)
    }

    const ordered = [...response.data].sort((a, b) => a.index - b.index)
    for (const item of ordered) {
      if (item.embedding.length !== env.EMBED_DIM) {
        throw new Error(
          `Embedding dimension ${item.embedding.length} does not match EMBED_DIM ${env.EMBED_DIM}. ` +
            'Keep the vector(...) column size and env in sync.',
        )
      }
      results.push(item.embedding)
    }
  }

  return results
}

/**
 * Extracts the first JSON object or array from a model response,
 * tolerating markdown fences and leading prose.
 */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```json/gi, '```').trim()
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

export function vectorLiteral(embedding: number[]): string {
  return JSON.stringify(embedding)
}
