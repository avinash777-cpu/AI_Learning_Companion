import { z } from 'zod'
import { complete, extractJson } from './llm'
import { HttpError } from './http'
import type { TextChunk } from './pdf'

export interface TopicSpec {
  name: string
  summary: string
}

export interface StoredTopic {
  id: string
  name: string
  summary: string | null
}

const topicsSchema = z.object({
  topics: z
    .array(
      z.object({
        name: z.string().min(2).max(90),
        summary: z.string().min(1).max(260),
      }),
    )
    .min(1)
    .max(15),
})

function documentSample(text: string): string {
  if (text.length <= 14_000) return text
  const head = text.slice(0, 5000)
  const middleStart = Math.floor((text.length - 4000) / 2)
  const middle = text.slice(middleStart, middleStart + 4000)
  const tail = text.slice(-5000)
  return `${head}\n\n[...middle of document...]\n\n${middle}\n\n[...end of document...]\n\n${tail}`
}

export async function extractTopics(fullText: string): Promise<TopicSpec[]> {
  const sample = documentSample(fullText)
  const prompt = [
    'You are an expert study assistant analysing a document.',
    'Extract between 5 and 15 key topics that a learner should understand.',
    'Each topic needs a short name (2-6 words) and a one-line summary.',
    'Cover the whole document, not just the beginning.',
    'Return ONLY valid JSON in this shape:',
    '{"topics":[{"name":"...","summary":"..."}]}',
    '',
    'DOCUMENT:',
    sample,
  ].join('\n')

  const content = await complete(
    [
      { role: 'system', content: 'You output strict JSON only, with no prose or code fences.' },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.1, maxTokens: 1400 },
  )

  let raw: unknown
  try {
    raw = extractJson(content)
  } catch {
    throw new HttpError(502, 'The model returned malformed topics. Please retry processing.')
  }

  const parsed = topicsSchema.safeParse(raw)
  if (!parsed.success) {
    throw new HttpError(502, 'The model returned an invalid topic list. Please retry processing.')
  }

  const seen = new Set<string>()
  const topics: TopicSpec[] = []
  for (const topic of parsed.data.topics) {
    const key = topic.name.trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    topics.push({ name: topic.name.trim(), summary: topic.summary.trim() })
  }

  if (topics.length === 0) {
    throw new HttpError(502, 'No usable topics were extracted. Please retry processing.')
  }
  return topics
}

const assignmentSchema = z.object({
  assignments: z.array(
    z.object({
      index: z.number().int().min(0),
      topicIndex: z.number().int().min(-1),
    }),
  ),
})

function keywordTopicId(chunk: string, topics: StoredTopic[]): string | null {
  const chunkWords = new Set(
    (chunk.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 3),
  )
  let bestId: string | null = null
  let bestScore = 0

  topics.forEach((topic) => {
    const topicWords = (topic.name + ' ' + (topic.summary ?? ''))
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.filter((word) => word.length > 3)
    const score = (topicWords ?? []).reduce(
      (total, word) => total + (chunkWords.has(word) ? 1 : 0),
      0,
    )
    if (score > bestScore) {
      bestScore = score
      bestId = topic.id
    }
  })

  return bestId
}

/**
 * Assigns each chunk to its best-matching topic. The model handles the
 * first 80 chunks; the remainder falls back to keyword overlap.
 */
export async function assignChunks(
  chunks: TextChunk[],
  topics: StoredTopic[],
): Promise<(string | null)[]> {
  const result = chunks.map(() => null as string | null)
  if (topics.length === 0) return result

  const limited = chunks.slice(0, 80)
  const topicList = topics
    .map((topic, index) => `${index}: ${topic.name} — ${topic.summary ?? ''}`)
    .join('\n')
  const chunkList = limited
    .map(
      (chunk, index) =>
        `#${index} (p.${chunk.page_start}-${chunk.page_end}): ${chunk.content.slice(0, 320)}`,
    )
    .join('\n')

  const prompt = [
    'Assign every chunk below to the single best matching topic.',
    'Use topicIndex -1 when no topic fits.',
    'Return ONLY JSON: {"assignments":[{"index":0,"topicIndex":2}]}',
    'Include one entry for every chunk index.',
    '',
    'TOPICS:',
    topicList,
    '',
    'CHUNKS:',
    chunkList,
  ].join('\n')

  try {
    const content = await complete(
      [
        { role: 'system', content: 'You output strict JSON only, with no prose.' },
        { role: 'user', content: prompt },
      ],
      { temperature: 0, maxTokens: 2200 },
    )
    const parsed = assignmentSchema.safeParse(extractJson(content))
    if (parsed.success) {
      for (const assignment of parsed.data.assignments) {
        if (assignment.index < 0 || assignment.index >= limited.length) continue
        const topic = topics[assignment.topicIndex]
        if (topic) result[assignment.index] = topic.id
      }
    }
  } catch {
    // Fall through to keyword assignment below.
  }

  for (let index = 0; index < chunks.length; index += 1) {
    if (result[index] === null) {
      result[index] = keywordTopicId(chunks[index].content, topics)
    }
  }

  return result
}
