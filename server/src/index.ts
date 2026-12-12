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
import { rateLimitPresets } from './lib/rate-limit'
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
const isProduction = env.NODE_ENV === 'production'

app.disable('x-powered-by')
app.use(compression())

const supabaseUrl = new URL(env.SUPABASE_URL)
const supabaseOrigin = `${supabaseUrl.protocol}//${supabaseUrl.hostname}`

const allowedOrigins = env.CLIENT_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

// Fail closed: only configured origins are allowed. In development the
// default CLIENT_ORIGIN is http://localhost:5173; in production an origin
// must be configured, otherwise cross-browser requests are rejected.
const corsOrigin = allowedOrigins.length > 0 ? allowedOrigins : isProduction ? false : 'http://localhost:5173'

app.use(
  helmet({
    crossOriginResourcePolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'"],
        fontSrc: ["'self'", 'https://db.onlinewebfonts.com'],
        workerSrc: ["'self'", 'blob:'],
        connectSrc: [
          "'self'",
          supabaseOrigin,
          `${supabaseOrigin.replace('https:', 'wss:')}`,
        ],
        upgradeInsecureRequests: [],
      },
    },
    hsts: isProduction
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }),
)
app.use(express.json({ limit: '1mb' }))

app.use(
  cors({
    origin: corsOrigin,
    credentials: false,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  }),
)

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

app.use('/api/documents', requireAuth, rateLimitPresets.documents(), documentsRouter)
app.use('/api/chat', requireAuth, rateLimitPresets.chat(), chatRouter)
app.use('/api/quizzes', requireAuth, rateLimitPresets.quizzes(), quizzesRouter)
app.use('/api/attempts', requireAuth, attemptsRouter)
app.use('/api/misconceptions', requireAuth, misconceptionsRouter)
app.use('/api/exams', requireAuth, rateLimitPresets.exams(), examsRouter)
app.use('/api/roadmap', requireAuth, roadmapRouter)
app.use('/api/topics', requireAuth, rateLimitPresets.topics(), topicsRouter)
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

  console.error('[server]', error)
  res.status(500).json({
    error: isProduction
      ? 'Unexpected server error.'
      : error instanceof Error
        ? error.message
        : 'Unexpected server error.',
  })
})

const server = app.listen(env.PORT, () => {
  console.log(`[server] AI Assistant API listening on http://localhost:${env.PORT}`)
})
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[server] port ${env.PORT} is already in use`)
  } else {
    console.error('[server]', err)
  }
})

server.keepAliveTimeout = 65_000
server.headersTimeout = 66_000

export { app, server }
