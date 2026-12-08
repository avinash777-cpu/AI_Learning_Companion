import { Router } from 'express'
import { z } from 'zod'
import { HttpError, asyncHandler, requireUserId } from '../lib/http'
import { embed, streamCompletion, vectorLiteral } from '../lib/llm'
import { supabaseAdmin } from '../lib/supabase'

export const chatRouter = Router()

interface MatchRow {
  id: string
  content: string
  page_start: number | null
  page_end: number | null
  topic_id: string | null
  similarity: number
}

const chatSchema = z.object({
  documentId: z.string().uuid(),
  question: z.string().min(1).max(2000),
})

chatRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const { documentId, question } = chatSchema.parse(req.body)

    const { data: document, error: documentError } = await supabaseAdmin
      .from('documents')
      .select('id, name, status')
      .eq('id', documentId)
      .eq('user_id', userId)
      .maybeSingle()

    if (documentError) throw new HttpError(500, documentError.message)
    if (!document) throw new HttpError(404, 'Document not found.')
    if (document.status !== 'ready') {
      throw new HttpError(409, 'This document is still processing. Try again in a moment.')
    }

    await supabaseAdmin.from('chat_messages').insert({
      user_id: userId,
      document_id: documentId,
      role: 'user',
      content: question,
    })

    const [queryEmbedding] = await embed([question], 'query')

    const { data: matches, error: matchError } = await supabaseAdmin.rpc('match_chunks', {
      query_embedding: vectorLiteral(queryEmbedding),
      doc_id: documentId,
      match_count: 6,
    })
    if (matchError) throw new HttpError(500, matchError.message)

    const rows = (matches ?? []) as MatchRow[]
    const sources = rows.map((row) => ({
      documentName: document.name as string,
      page: row.page_start ?? null,
      snippet: row.content.slice(0, 240),
    }))

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()

    let closed = false
    req.on('close', () => {
      closed = true
    })

    const send = (payload: unknown) => {
      if (!closed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
    }

    try {
      send({ type: 'sources', sources })

      if (rows.length === 0) {
        const answer =
          "I don't have enough information in this document to answer that. Try asking about something covered in the text."
        send({ type: 'token', token: answer })
        await supabaseAdmin.from('chat_messages').insert({
          user_id: userId,
          document_id: documentId,
          role: 'assistant',
          content: answer,
          sources,
        })
        send({ type: 'done' })
        if (!closed) res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      const context = rows
        .map((row, index) => {
          const pages =
            row.page_end && row.page_end !== row.page_start
              ? `s.${row.page_start}-${row.page_end}`
              : `s.${row.page_start}`
          return `[${index + 1}] (${pages}) ${row.content}`
        })
        .join('\n\n')

      const isPptxDoc = document.name.toLowerCase().endsWith('.pptx')
      const citationInstruction = isPptxDoc
        ? 'Cite slides inline like (Slide 4).'
        : 'Cite pages inline like (p. 4).'
      const messages = [
        {
          role: 'system' as const,
          content:
            'You are a study assistant for a single document. Answer the question using ONLY the ' +
            'context below. If the context does not contain the answer, reply exactly: ' +
            '"I don\'t have enough information in this document to answer that." ' +
            'Never use outside knowledge. ' +
            citationInstruction +
            ' Be concise and clear.',
        },
        {
          role: 'user' as const,
          content: `CONTEXT:\n${context}\n\nQUESTION: ${question}`,
        },
      ]

      const answer = await streamCompletion(
        messages,
        (token) => send({ type: 'token', token }),
        { temperature: 0.2, maxTokens: 900 },
      )

      await supabaseAdmin.from('chat_messages').insert({
        user_id: userId,
        document_id: documentId,
        role: 'assistant',
        content: answer,
        sources,
      })

      try {
        await supabaseAdmin.rpc('bump_study_activity', {
          p_user: userId,
          p_minutes: 1,
          p_events: 1,
        })
      } catch {
        // Activity tracking is best-effort; never fail the answer over it.
      }

      send({ type: 'done' })
      if (!closed) res.write('data: [DONE]\n\n')
      res.end()
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'The assistant could not answer right now.'
      send({ type: 'error', message })
      if (!res.writableEnded) res.end()
    }
  }),
)
