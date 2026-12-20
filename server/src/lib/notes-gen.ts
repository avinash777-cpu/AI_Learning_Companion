import { z } from 'zod'
import { completeJson } from './llm'
import { HttpError } from './http'

export const notesSchema = z.object({
  overview: z.string().min(1),
  key_points: z.array(z.string()).default([]),
  sections: z
    .array(
      z.object({
        heading: z.string().min(1),
        body: z.string().min(1),
        source_page: z.coerce.number().int().min(1),
      }),
    )
    .default([]),
  definitions: z
    .array(z.object({ term: z.string().min(1), meaning: z.string().min(1), source_page: z.coerce.number().int().min(1).optional() }))
    .default([]),
  examples: z.array(z.string()).default([]),
  common_mistakes: z.array(z.string()).default([]),
  quick_recap: z.array(z.string()).default([]),
})

export type NotesContent = z.infer<typeof notesSchema>

export interface NotesChunk {
  content: string
  page_start: number | null
  page_end: number | null
}

const MAX_CONTEXT_WORDS = 2500

function buildContext(chunks: NotesChunk[], isPresentation: boolean): string {
  const parts: string[] = []
  let words = 0
  for (const chunk of chunks) {
    const count = chunk.content.trim().split(/\s+/).filter(Boolean).length
    if (words > 0 && words + count > MAX_CONTEXT_WORDS) break
    const page = chunk.page_start ?? 1
    const label = isPresentation ? `Slide ${page}` : `p. ${page}`
    parts.push(`=== ${label} ===\n${chunk.content.trim()}`)
    words += count
    if (words >= MAX_CONTEXT_WORDS) break
  }
  return parts.join('\n\n')
}

export async function generateNotes(input: {
  topicName: string
  documentName: string
  chunks: NotesChunk[]
  simple?: boolean
}): Promise<NotesContent> {
  const isPresentation = input.documentName.toLowerCase().endsWith('.pptx')
  const context = buildContext(input.chunks, isPresentation)

  if (!context.trim()) {
    throw new HttpError(422, 'No content is available for this topic yet.')
  }

  const simpleRules = input.simple
    ? [
        '- Write for a learner who needs the basics. Use short sentences.',
        '- Explain an analogy in every section body to make the idea concrete.',
        '- Do not use jargon unless you define it in the same sentence.',
        '- Keep it even simpler than normal notes, but stay grounded in the source text only.',
      ]
    : []

  const prompt = [
    input.simple
      ? 'You are an expert study assistant writing very simple study notes for one topic.'
      : 'You are an expert study assistant writing concise study notes for one topic.',
    `Topic: ${input.topicName}`,
    `Document: ${input.documentName}`,
    '',
    'Rules:',
    '- Use ONLY the provided source text. Do not invent facts, examples, or definitions.',
    '- If the text does not cover something, leave that list empty instead of guessing.',
    '- Keep every section short and student-friendly (2-4 sentences max).',
    ...simpleRules,
    isPresentation
      ? '- This document is a presentation, so sources are slides: cite "Slide N".'
      : '- This document is a PDF, so sources are pages: cite "p. N".',
    '- source_page must be the slide/page number from the marker next to the text.',
    '- Write the overview as a short plain-language summary.',
    '- key_points are the most important takeaways as short sentences.',
    '- sections break the topic into short ordered parts with a heading, body, and source_page.',
    '- definitions only include terms explicitly explained in the source text, with source_page set to the slide/page where the term is defined when clear from the source markers.',
    '- examples only include examples stated in the source text.',
    '- common_mistakes are misconceptions the source text warns about, if any.',
    '- quick_recap is a 3-5 bullet refresher of the whole topic.',
    '',
    'Return ONLY valid JSON in this exact shape:',
    '{"overview":"<2-3 sentence summary>","key_points":["<takeaway>"],"sections":[{"heading":"<short heading>","body":"<2-4 sentences>","source_page":1}],"definitions":[{"term":"<term>","meaning":"<meaning>"}],"examples":["<example from the text>"],"common_mistakes":["<mistake from the text>"],"quick_recap":["<recap bullet>"]}',
    'Replace every <...> with real text from the source. Never output "..." or the angle-bracket text itself.',
    '',
    'SOURCE TEXT:',
    context,
  ].join('\n')

  try {
    return await completeJson(
      [
        {
          role: 'system',
          content: 'You output strict JSON only, grounded only in the supplied source text.',
        },
        { role: 'user', content: prompt },
      ],
      notesSchema,
      { temperature: 0.2, maxTokens: 1200, timeoutMs: 45_000, preferFast: true },
    )
  } catch (error) {
    console.error('[notes] generation failed:', error instanceof Error ? error.message.slice(0, 400) : error)
    if (error instanceof HttpError) throw error
    throw new HttpError(
      502,
      'We could not generate notes for this topic right now. Please retry.',
    )
  }
}

export function sourcePagesOf(content: NotesContent, chunks: NotesChunk[]): number[] {
  const pages = new Set<number>()
  for (const section of content.sections) pages.add(section.source_page)
  for (const chunk of chunks) {
    if (chunk.page_start != null) pages.add(chunk.page_start)
    if (chunk.page_end != null) pages.add(chunk.page_end)
  }
  return [...pages].sort((a, b) => a - b)
}
