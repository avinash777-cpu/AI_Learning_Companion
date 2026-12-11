import path from 'path'
import compression from 'compression'
import cors from 'cors'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import helmet from 'helmet'
import { ZodError } from 'zod'
import { env } from './env'
import { HttpError } from './lib/http'
import { requireAuth } from './middleware/auth'
import { rateLimit } from './lib/rate-limit'
import { chatRouter } from './routes/chat'
import { documentsRouter } from './routes/documents'
import { attemptsRouter, misconceptionsRouter } from './routes/misconceptions'
import { quizzesRouter } from './routes/quizzes'
import { recommendationsRouter } from './routes/recommendations'
import { reviewsRouter } from './routes/reviews'
import { roadmapRouter } from './routes/roadmap'
import { topicsRouter } from './routes/topics'
import { examsRouter } from './routes/exams'

const app = express()

app.disable('x-powered-by')
app.use(helmet({ crossOriginResourcePolicy: false }))
app.use(compression())

const allowedOrigins = env.CLIENT_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

app.use(
  cors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
    credentials: false,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  }),
)
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'ai-assistant' })
})

app.get('/favicon.ico', (_req, res) => {
  res.status(204).end()
})

if (process.env.NODE_ENV === 'production') {
  app.use(
    '/frames',
    express.static(path.resolve(__dirname, '../../public/frames'), {
      immutable: true,
      maxAge: '1y',
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      },
    }),
  )
}

app.use('/api/documents', rateLimit(10, 60_000), requireAuth, documentsRouter)
app.use('/api/chat', rateLimit(30, 60_000), requireAuth, chatRouter)
app.use('/api/quizzes', rateLimit(20, 60_000), requireAuth, quizzesRouter)
app.use('/api/attempts', requireAuth, attemptsRouter)
app.use('/api/misconceptions', requireAuth, misconceptionsRouter)
app.use('/api/exams', rateLimit(10, 60_000), requireAuth, examsRouter)
app.use('/api/roadmap', requireAuth, roadmapRouter)
app.use('/api/topics', rateLimit(20, 60_000), requireAuth, topicsRouter)
app.use('/api/reviews', requireAuth, reviewsRouter)
app.use('/api/recommendations', requireAuth, recommendationsRouter)

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' })
})

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) {
    res.end()
    return
  }

  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid request.' })
    return
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message })
    return
  }

  const message = error instanceof Error ? error.message : 'Unexpected server error.'
  console.error('[server]', error)
  res.status(500).json({ error: message })
})

const server = app.listen(env.PORT, () => {
  console.log(`[server] AI Assistant API listening on http://localhost:${env.PORT}`)
})

server.keepAliveTimeout = 65_000
server.headersTimeout = 66_000
