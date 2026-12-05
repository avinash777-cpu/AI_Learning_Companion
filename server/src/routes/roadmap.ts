import { randomUUID } from 'crypto'
import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { complete, extractJson } from '../lib/llm'
import { supabaseAdmin } from '../lib/supabase'

export const roadmapRouter = Router()

interface TopicRow {
  id: string
  name: string
}

interface StatRow {
  topic_id: string
  accuracy: number
  questions_answered: number
}

interface ChunkRow {
  topic_id: string | null
  content: string
  page_start: number | null
  page_end: number | null
}

interface Candidate {
  topic: TopicRow
  accuracy: number | null
  answered: number
  excerpts: { text: string; page: number | null }[]
}

const stepSchema = z.object({
  topicId: z.string().optional().nullable(),
  topic: z.string().min(2).max(120),
  why: z.string().min(1).max(500),
  review: z.string().min(1).max(600),
  pages: z.array(z.number().int().min(1).max(9999)).max(8).optional().default([]),
  quizSize: z.number().int().min(3).max(12).optional().default(5),
  estimatedMinutes: z.number().int().min(5).max(180).optional().default(20),
})

const roadmapSchema = z.object({
  steps: z.array(stepSchema).min(1).max(7),
})

interface RoadmapStep {
  id: string
  topicId: string | null
  topic: string
  why: string
  review: string
  pages: number[]
  quizSize: number
  estimatedMinutes: number
  done: boolean
}

function fallbackSteps(candidates: Candidate[]): RoadmapStep[] {
  return candidates.slice(0, 5).map((candidate) => {
    const pages = candidate.excerpts
      .map((excerpt) => excerpt.page)
      .filter((page): page is number => page != null)
    const weak = candidate.accuracy !== null && candidate.accuracy < 0.5
    return {
      id: randomUUID(),
      topicId: candidate.topic.id,
      topic: candidate.topic.name,
      why:
        candidate.accuracy === null
          ? 'Not assessed yet — build a baseline here.'
          : `Current accuracy is ${Math.round(candidate.accuracy * 100)}%, so this needs reinforcement.`,
      review: 'Review the sections covering this topic, then test yourself with a short quiz.',
      pages: Array.from(new Set(pages)).slice(0, 4),
      quizSize: weak ? 8 : 5,
      estimatedMinutes: weak ? 30 : 20,
      done: false,
    }
  })
}

roadmapRouter.post(
  '/generate',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId } = z.object({ documentId: z.string().uuid() }).parse(req.body)

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()
    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')

    const { data: topicRows, error: topicError } = await supabaseAdmin
      .from('topics')
      .select('id, name')
      .eq('document_id', documentId)
      .eq('user_id', userId)
    if (topicError) throw new HttpError(500, topicError.message)

    const topics = (topicRows ?? []) as TopicRow[]
    if (topics.length === 0) {
      throw new HttpError(422, 'Process a document to extract topics first.')
    }

    const { data: statRows } = await supabaseAdmin
      .from('topic_stats')
      .select('topic_id, accuracy, questions_answered')
      .eq('user_id', userId)
      .in(
        'topic_id',
        topics.map((topic) => topic.id),
      )
    const stats = (statRows ?? []) as StatRow[]
    const statMap = new Map(stats.map((stat) => [stat.topic_id, stat]))

    const scored = topics.map((topic) => {
      const stat = statMap.get(topic.id)
      return {
        topic,
        accuracy: stat ? Number(stat.accuracy) : null,
        answered: stat?.questions_answered ?? 0,
        excerpts: [] as Candidate['excerpts'],
      } satisfies Candidate
    })

    const needsWork = scored
      .filter((item) => item.answered >= 3 && item.accuracy !== null && item.accuracy < 0.75)
      .sort((a, b) => (a.accuracy ?? 0) - (b.accuracy ?? 0))
    const unassessed = scored
      .filter((item) => item.answered < 3)
      .sort((a, b) => a.answered - b.answered)

    let candidates = [...needsWork, ...unassessed].slice(0, 6)
    if (candidates.length === 0) {
      candidates = [...scored]
        .sort((a, b) => (a.accuracy ?? 1) - (b.accuracy ?? 1))
        .slice(0, 5)
    }

    const candidateIds = candidates.map((candidate) => candidate.topic.id)
    const { data: chunkRows } = await supabaseAdmin
      .from('chunks')
      .select('topic_id, content, page_start, page_end')
      .eq('user_id', userId)
      .in('topic_id', candidateIds)
      .order('chunk_index', { ascending: true })
      .limit(200)

    const chunksByTopic = new Map<string, ChunkRow[]>()
    for (const chunk of (chunkRows ?? []) as ChunkRow[]) {
      if (!chunk.topic_id) continue
      const list = chunksByTopic.get(chunk.topic_id) ?? []
      if (list.length < 2) list.push(chunk)
      chunksByTopic.set(chunk.topic_id, list)
    }
    for (const candidate of candidates) {
      candidate.excerpts = (chunksByTopic.get(candidate.topic.id) ?? []).map((chunk) => ({
        text: chunk.content.slice(0, 700),
        page: chunk.page_start,
      }))
    }

    const context = candidates
      .map((candidate) => {
        const accuracy =
          candidate.accuracy === null ? 'unassessed' : `${Math.round(candidate.accuracy * 100)}%`
        const excerpts = candidate.excerpts
          .map((excerpt) => `(p.${excerpt.page ?? '?'}) ${excerpt.text}`)
          .join('\n')
        return `TOPIC: ${candidate.topic.name} (id: ${candidate.topic.id}) — accuracy: ${accuracy}, answered: ${candidate.answered}\n${excerpts}`
      })
      .join('\n\n')

    const prompt = [
      'Create an ordered study roadmap for this learner, weakest topics first.',
      'Return between 3 and 7 steps. Each step needs:',
      '- topic: the topic name',
      '- why: why it matters for this learner (1-2 sentences)',
      '- review: what to review, referencing pages when available',
      '- pages: array of page numbers to review',
      '- quizSize: suggested practice questions (3-12)',
      '- estimatedMinutes: estimated study time',
      '- topicId: one of the provided topic ids, or null',
      'Return ONLY JSON: {"steps":[{"topic":"...","why":"...","review":"...","pages":[3,4],"quizSize":5,"estimatedMinutes":20,"topicId":"<uuid>"}]}',
      '',
      'LEARNER TOPICS:',
      context,
    ].join('\n')

    let steps: RoadmapStep[] = []

    try {
      const content = await complete(
        [
          {
            role: 'system',
            content: 'You are a study coach. Output strict JSON only, never prose or fences.',
          },
          { role: 'user', content: prompt },
        ],
        { temperature: 0.3, maxTokens: 2000 },
      )
      const parsed = roadmapSchema.safeParse(extractJson(content))
      if (parsed.success) {
        const validIds = new Set(candidateIds)
        steps = parsed.data.steps.map((step, index) => {
          const fallbackTopicId = candidates[index]?.topic.id ?? null
          const topicId =
            step.topicId && validIds.has(step.topicId) ? step.topicId : fallbackTopicId
          return {
            id: randomUUID(),
            topicId,
            topic: step.topic,
            why: step.why,
            review: step.review,
            pages: step.pages ?? [],
            quizSize: step.quizSize ?? 5,
            estimatedMinutes: step.estimatedMinutes ?? 20,
            done: false,
          }
        })
      }
    } catch {
      // Fall through to a deterministic roadmap.
    }

    if (steps.length < 3) steps = fallbackSteps(candidates)

    const { data: roadmap, error: insertError } = await supabaseAdmin
      .from('roadmaps')
      .insert({ user_id: userId, document_id: documentId, steps })
      .select('*')
      .single()
    if (insertError || !roadmap) {
      throw new HttpError(500, insertError?.message ?? 'Could not save roadmap.')
    }

    res.json({ id: roadmap.id as string })
  }),
)
