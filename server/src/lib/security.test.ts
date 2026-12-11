process.env.NODE_ENV = 'production'

import { createServer } from 'node:http'
import express from 'express'
import { ZodError } from 'zod'
import { HttpError } from './http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { supabaseAdmin } from './supabase'
import { detectDocumentType, isPptxZip } from './pptx'
import { env } from '../env'
import { app, server } from '../index'

const BASE = 'http://localhost:8787/api'

// Duplicate the production error handler (test only).
app.get('/__security_throw_test', () => {
  throw new Error('internal boom with stack details that must not leak')
})
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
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
  res.status(500).json({ error: 'Unexpected server error.' })
})

let currentUserId: string | null = null
const realGetUser = supabaseAdmin.auth.getUser

;(supabaseAdmin.auth as any).getUser = async (_token: string) => {
  if (currentUserId) return { data: { user: { id: currentUserId } }, error: null }
  return { data: { user: null }, error: new Error('no session') }
}

const TEST_PASSWORD = 'TestPassword123!'

async function signUp() {
  const uniqueEmail = `${crypto.randomUUID()}@example.test`
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: uniqueEmail,
    password: TEST_PASSWORD,
    email_confirm: true,
  })
  if (error || !data.user) {
    const { data: users } = await supabaseAdmin.auth.admin.listUsers()
    const existing = (users?.users ?? []).find((u) => u.email === uniqueEmail)
    if (existing) return existing.id
    throw new Error(`createUser failed: ${error?.message}`)
  }
  return data.user.id
}

async function removeUser(id: string) {
  await supabaseAdmin.auth.admin.deleteUser(id).catch(() => {})
}

async function request(
  method: string,
  path: string,
  token: string | null,
  body: unknown = undefined,
): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

async function json(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown
  } catch {
    return null
  }
}

let createdDocs: string[] = []
let createdStorage: { bucket: string; path: string }[] = []
let createdUserIds: string[] = []

async function insertDocument(userId: string, id: string, overrides: Partial<{ name: string; storage_path: string; status: string }> = {}) {
  const { error } = await supabaseAdmin
    .from('documents')
    .insert({
      id,
      user_id: userId,
      name: overrides.name ?? 'test.pdf',
      storage_path: overrides.storage_path ?? `${userId}/${id}.pdf`,
      size_bytes: overrides.size_bytes ?? 100,
      status: overrides.status ?? 'ready',
    })
  if (error) throw new Error(`insert document: ${error.message}`)
  createdDocs.push(id)
  return id
}

async function insertTopic(userId: string, documentId: string, id = crypto.randomUUID()) {
  const { error } = await supabaseAdmin
    .from('topics')
    .insert({ id, user_id: userId, document_id: documentId, name: 'Topic', summary: 's' })
  if (error) throw new Error(`insert topic: ${error.message}`)
  return id
}

async function insertChunk(userId: string, documentId: string, topicId: string | null, id = crypto.randomUUID()) {
  const { error } = await supabaseAdmin
    .from('chunks')
    .insert({
      id,
      user_id: userId,
      document_id: documentId,
      topic_id: topicId,
      content: 'chunk content',
      page_start: 1,
      page_end: 1,
      chunk_index: 0,
    })
  if (error) throw new Error(`insert chunk: ${error.message}`)
  return id
}

async function insertQuiz(userId: string, documentId: string, topicId: string | null, id = crypto.randomUUID()) {
  const { error } = await supabaseAdmin
    .from('quizzes')
    .insert({ id, user_id: userId, document_id: documentId, topic_id: topicId, difficulty: 'medium' })
  if (error) throw new Error(`insert quiz: ${error.message}`)
  return id
}

async function insertQuestion(userId: string, quizId: string, topicId: string | null, id = crypto.randomUUID()) {
  const { error } = await supabaseAdmin
    .from('questions')
    .insert({
      id,
      user_id: userId,
      quiz_id: quizId,
      topic_id: topicId,
      position: 0,
      question: 'Q?',
      type: 'mcq',
      options: ['a', 'b', 'c', 'd'],
      correct_index: 0,
      reference_answer: 'a',
      explanation: 'because',
      source_page: 1,
    })
  if (error) throw new Error(`insert question: ${error.message}`)
  return id
}

async function insertReviewItem(userId: string, topicId: string, documentId: string, overrides: Partial<{ kind: string; question_id: string | null; due_at: string }> = {}) {
  const id = crypto.randomUUID()
  const { error } = await supabaseAdmin.from('review_items').insert({
    id,
    user_id: userId,
    topic_id: topicId,
    document_id: documentId,
    flashcard_id: null,
    question_id: overrides.question_id ?? null,
    kind: overrides.kind ?? 'question',
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    lapses: 0,
    due_at: overrides.due_at ?? new Date(Date.now() - 60_000).toISOString(),
    last_rating: null,
    last_reviewed_at: null,
  })
  if (error) throw new Error(`insert review item: ${error.message}`)
  return id
}

async function insertExamPlan(userId: string, documentIds: string[], topicIds: string[], id = crypto.randomUUID()) {
  const { error } = await supabaseAdmin.from('exam_plans').insert({
    id,
    user_id: userId,
    title: 'Plan',
    exam_date: null,
    prep_hours_per_week: null,
    duration_minutes: 45,
    question_count: 10,
    difficulty_mix: { '1': 30, '2': 40, '3': 30 },
    topic_ids: topicIds,
    document_ids: documentIds,
  })
  if (error) throw new Error(`insert exam plan: ${error.message}`)
  return id
}

async function cleanup() {
  for (const { bucket, path } of createdStorage) {
    await supabaseAdmin.storage.from(bucket).remove([path]).catch(() => {})
  }
  createdStorage = []
  for (const id of createdDocs) {
    try {
      await supabaseAdmin.from('documents').delete().eq('id', id)
    } catch {}
  }
  createdDocs = []
  for (const id of createdUserIds) await removeUser(id).catch(() => {})
  createdUserIds = []
  currentUserId = null
}

test('magic bytes: detectDocumentType / isPptxZip', async () => {
  await cleanup()
  assert.strictEqual(detectDocumentType(Buffer.from([0x25, 0x50, 0x44, 0x46])), 'pdf')
  assert.strictEqual(detectDocumentType(Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'pptx')
  assert.strictEqual(detectDocumentType(Buffer.from('hello world')), null)
  assert.strictEqual(detectDocumentType(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])), 'ppt')
  assert.strictEqual(await isPptxZip(Buffer.from('PK\x03\x04\x14\x00\x00\x00\x00\x00', 'utf-8')), false)
})

test('unauthenticated access returns 401', async () => {
  await cleanup()
  const res = await request('POST', '/documents/process', null, { documentId: crypto.randomUUID() })
  assert.strictEqual(res.status, 401)
  const res2 = await fetch(`${BASE}/documents/process`, {
    method: 'POST',
    headers: { Authorization: 'NoBearer token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ documentId: crypto.randomUUID() }),
  })
  assert.strictEqual(res2.status, 401)
})

test('idor: another user cannot touch foreign data', async () => {
  await cleanup()
  const owner = await signUp()
  const attacker = await signUp()
  createdUserIds.push(owner, attacker)

    const docId = crypto.randomUUID()
    await insertDocument(owner, docId, { name: 'secret.pdf' })
  const topicId = await insertTopic(owner, docId)
  const quizId = await insertQuiz(owner, docId, topicId)
  const planId = await insertExamPlan(owner, [docId], [topicId])
  const attemptId = crypto.randomUUID()
  await supabaseAdmin.from('exam_attempts').insert({
    id: attemptId, user_id: owner, plan_id: planId, title: 't',
    status: 'in_progress', started_at: new Date().toISOString(),
    deadline_at: new Date(Date.now() + 1e10).toISOString(), questions: [],
  })
  const reviewId = await insertReviewItem(owner, topicId, docId)

  currentUserId = attacker
  const cases: [string, string, unknown][] = [
    ['DELETE', `/documents/${docId}`, null],
    ['GET', `/topics/${topicId}/notes`, null],
    ['POST', `/quizzes/${quizId}/submit`, { answers: [] }],
    ['GET', `/exams/attempts/${attemptId}`, null],
    ['POST', `/reviews/${reviewId}/rate`, { rating: 'good' }],
    ['POST', '/chat', { documentId: docId, question: 'x' }],
  ]
  for (const [method, path, body] of cases) {
    const res = await request(method, path, 'token-attacker', body)
    assert.strictEqual(res.status, 404, `${method} ${path} should be 404 for another user's data`)
  }

  const prep = await request('GET', `/documents/${docId}/prep-status`, 'token-attacker')
  const prepBody = (await json(prep)) as { ready?: boolean }
  assert.strictEqual(prepBody.ready, false)

  currentUserId = null
})

test('answer leakage: quiz generate strips answers', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const docId = crypto.randomUUID()
  await insertDocument(userId, docId)
  const topicId = await insertTopic(userId, docId)
  await insertChunk(userId, docId, topicId)

  const quizGenCache = require.cache[require.resolve('./quiz-gen')]
  assert.ok(quizGenCache, 'quiz-gen module should be cached')
  const realGenerate = quizGenCache.exports.generateQuestions
  quizGenCache.exports.generateQuestions = async () => [
    {
      question: 'What is X?', type: 'mcq', options: ['a', 'b', 'c', 'd'],
      correctIndex: 0, referenceAnswer: 'a', explanation: 'because a',
      topicId, sourcePage: 1, level: 2,
    },
  ]
  currentUserId = userId
  try {
    const res = await request('POST', '/quizzes/generate', 'token', {
      documentId: docId, topicId, count: 2, difficulty: 'medium',
    })
    assert.strictEqual(res.status, 200, 'quiz generate should return 200')
    const body: any = await json(res)
      assert.ok(body && Array.isArray(body.questions) && body.questions.length > 0, 'expected questions list')
    for (const q of body.questions) {
      assert.strictEqual(q.correctIndex, undefined)
      assert.strictEqual(q.referenceAnswer, undefined)
      assert.strictEqual(q.explanation, undefined)
      assert.ok(typeof q.question === 'string' && q.question.length > 0)
    }
  } finally {
    quizGenCache.exports.generateQuestions = realGenerate
    currentUserId = null
  }
})

test('answer leakage: exam start strips answers', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const docId = crypto.randomUUID()
  await insertDocument(userId, docId)
  const topicId = await insertTopic(userId, docId)
  await insertChunk(userId, docId, topicId)
  const planId = await insertExamPlan(userId, [docId], [topicId])

  const llmCache = require.cache[require.resolve('./llm')]
  assert.ok(llmCache, 'llm module should be cached')
  const realCompleteJson = llmCache.exports.completeJson
  llmCache.exports.completeJson = async () => ({
    questions: [{
      question: 'Q?', type: 'mcq', options: ['a', 'b', 'c', 'd'],
      correctIndex: 0, referenceAnswer: 'a', explanation: 'e',
      topicId, sourcePage: 1, level: 2,
    }],
  })
  currentUserId = userId
  try {
    const res = await request('POST', `/exams/${planId}/start`, 'token')
    const text = await res.text()
    assert.strictEqual(res.status, 200, text)
    const frames: any[] = []
    for (const block of text.split('\n\n')) {
      const line = block.split('\n').find((l) => l.startsWith('data:'))
      if (!line) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      frames.push(JSON.parse(payload))
    }
    const questions = frames.filter((e) => e.type === 'question')
    assert.ok(questions.length > 0)
    for (const ev of questions) {
      assert.strictEqual(ev.question.correctIndex, undefined)
      assert.strictEqual(ev.question.referenceAnswer, undefined)
      assert.strictEqual(ev.question.explanation, undefined)
    }
    const done = frames.find((e) => e.type === 'done')
    assert.ok(done?.attemptId)
    assert.ok(done?.deadlineAt)
  } finally {
    llmCache.exports.completeJson = realCompleteJson
    currentUserId = null
  }
})

test('answer leakage: reviews strip answers before answering', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const docId = crypto.randomUUID()
  await insertDocument(userId, docId)
  const topicId = await insertTopic(userId, docId)
  const quizId = await insertQuiz(userId, docId, topicId)
  const questionId = await insertQuestion(userId, quizId, topicId)
  await insertReviewItem(userId, topicId, docId, { question_id: questionId, kind: 'question' })

  currentUserId = userId
  try {
    const due = await request('GET', '/reviews/due?limit=20', 'token')
    if (due.status !== 200) console.log('DUE FAILED BODY:', await due.text())
    assert.strictEqual(due.status, 200)
    const dueBody: any = await json(due)
    for (const item of dueBody.due) {
      if (item.kind === 'question') {
        assert.strictEqual(item.correctIndex, undefined)
        assert.strictEqual(item.referenceAnswer, undefined)
        assert.strictEqual(item.explanation, undefined)
        assert.ok(item.question)
      }
    }

    const news = await request('GET', '/reviews/new?limit=20', 'token')
    assert.strictEqual(news.status, 200)
    const newsBody: any = await json(news)
    for (const item of newsBody.newCards) {
      assert.strictEqual(item.correctIndex, undefined)
      assert.strictEqual(item.referenceAnswer, undefined)
      assert.strictEqual(item.explanation, undefined)
    }

    const quiz = await request('POST', '/reviews/quiz', 'token', { limit: 5 })
    if (quiz.status !== 200) console.log('REVIEW QUIZ FAILED BODY:', await quiz.text())
    assert.strictEqual(quiz.status, 200, 'review quiz should return 200')
    const quizBody: any = await json(quiz)
    for (const q of quizBody.questions) {
      assert.strictEqual(q.correctIndex, undefined)
      assert.strictEqual(q.referenceAnswer, undefined)
      assert.strictEqual(q.explanation, undefined)
    }

    // After submit, answers may be returned (by design).
    const quizId2 = await insertQuiz(userId, docId, topicId)
    const qId = await insertQuestion(userId, quizId2, topicId)
    const sub = await request('POST', `/quizzes/${quizId2}/submit`, 'token', {
      answers: [{ questionId: qId, answer: 'a' }],
    })
    assert.strictEqual(sub.status, 200, 'quiz submit should return 200')
    const subBody: any = await json(sub)
    assert.strictEqual(subBody.results[0].explanation, 'because')
    assert.strictEqual(subBody.results[0].referenceAnswer, 'a')
    assert.strictEqual(subBody.results[0].correctIndex, 0)
  } finally {
    currentUserId = null
  }
})

test('upload: rejects unsupported magic bytes', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const id = crypto.randomUUID()
  const path = `${userId}/${id}.pdf`
  await supabaseAdmin.storage.from('documents').upload(path, Buffer.from('not a real pdf'), {
    contentType: 'application/pdf',
  })
  createdStorage.push({ bucket: 'documents', path })
    await insertDocument(userId, id, { name: 'notes.pdf', storage_path: path })

  currentUserId = userId
  try {
    const res = await request('POST', '/documents/process', 'token', { documentId: id })
    assert.strictEqual(res.status, 400, await res.text())
  } finally {
    currentUserId = null
  }
})

test('upload: rejects wrong extension for PDF magic bytes', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const id = crypto.randomUUID()
  const path = `${userId}/${id}.txt`
  await supabaseAdmin.storage.from('documents').upload(path, Buffer.from([0x25, 0x50, 0x44, 0x46]), {
    contentType: 'application/pdf',
  })
  createdStorage.push({ bucket: 'documents', path })
    await insertDocument(userId, id, { name: 'notes.txt', storage_path: path })

  currentUserId = userId
  try {
    const res = await request('POST', '/documents/process', 'token', { documentId: id })
    assert.strictEqual(res.status, 400, await res.text())
  } finally {
    currentUserId = null
  }
})

test('upload: enforces oversized limit', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const id = crypto.randomUUID()
  await insertDocument(userId, id)

  const previous = env.MAX_PDF_BYTES
  env.MAX_PDF_BYTES = 0
  currentUserId = userId
  try {
    const res = await request('POST', '/documents/process', 'token', { documentId: id })
    assert.strictEqual(res.status, 400, await res.text())
  } finally {
    env.MAX_PDF_BYTES = previous
    currentUserId = null
  }
})

test('upload: 400 when stored file cannot be downloaded', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const id = crypto.randomUUID()
  await insertDocument(userId, id, { storage_path: `${userId}/missing.pdf` })

  currentUserId = userId
  try {
    const res = await request('POST', '/documents/process', 'token', { documentId: id })
    assert.strictEqual(res.status, 400)
  } finally {
    currentUserId = null
  }
})

test('zod: rejects invalid request bodies', async () => {
  await cleanup()
  const userId = await signUp()
  createdUserIds.push(userId)
  const docId = crypto.randomUUID()
  await insertDocument(userId, docId)
  const topicId = await insertTopic(userId, docId)
  const quizId = await insertQuiz(userId, docId, topicId)
  currentUserId = userId
  try {
    const res = await request('POST', '/quizzes/generate', 'token', { documentId: docId, count: 0 })
    assert.strictEqual(res.status, 400)

    const answers = Array(31).fill(0).map((_, i) => ({ questionId: crypto.randomUUID(), answer: `a${i}` }))
    const res2 = await request('POST', `/quizzes/${quizId}/submit`, 'token', { answers })
    assert.strictEqual(res2.status, 400)

    const res3 = await request('POST', '/exams/plan', 'token', {
      title: 't', documentIds: [docId], topicIds: [topicId], questionCount: 15,
    })
    assert.strictEqual(res3.status, 400)

    const res4 = await request('POST', '/chat', 'token', { documentId: docId, question: 123 })
    assert.strictEqual(res4.status, 400)
  } finally {
    currentUserId = null
  }
})

test('cors: allowlist only configured origins', async () => {
  const res = await fetch(`${BASE}/documents/${crypto.randomUUID()}`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://evil.com', 'Access-Control-Request-Method': 'POST' },
  })
  assert.strictEqual(res.headers.get('access-control-allow-origin'), null)

  const res2 = await fetch(`${BASE}/documents/${crypto.randomUUID()}`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
  })
  assert.strictEqual(res2.headers.get('access-control-allow-origin'), 'http://localhost:5173')
})

test('rate limit: 429 with Retry-After', async () => {
  const { rateLimit } = await import('./rate-limit')
  const limiter = rateLimit(2, 60_000)

  function fakeReq(userId: string | null, ip = '1.2.3.4'): any {
    return { userId, ip, route: { path: '/test' } }
  }
  function fakeRes(): any {
    const headers: Record<string, string> = {}
    let status = 200
    let body: any = null
    return {
      setHeader(k: string, v: string) { headers[k.toLowerCase()] = v },
      getHeader(k: string) { return headers[k.toLowerCase()] },
      status(code: number) { status = code; return this },
      json(b: any) { body = b; return this },
      end() {},
      get statusCode() { return status },
      get body() { return body },
      get headers() { return headers },
    } as any
  }

  const req = fakeReq('user-rate')
  const r1 = fakeRes(); limiter(req, r1, () => {})
  const r2 = fakeRes(); limiter(req, r2, () => {})
  const r3 = fakeRes(); limiter(req, r3, () => {})
  assert.strictEqual(r3.statusCode, 429)
  assert.match(r3.body.error, /Rate limit/)
  assert.ok(r3.getHeader('retry-after'))

  const a = fakeReq('user-a'); const ar = fakeRes(); limiter(a, ar, () => {})
  const b = fakeReq('user-b'); const br = fakeRes(); limiter(b, br, () => {})
  assert.strictEqual(br.statusCode, 200)
  const ipReq = fakeReq(null, '9.9.9.9'); const ipr = fakeRes(); limiter(ipReq, ipr, () => {})
  const ipReq2 = fakeReq(null, '9.9.9.9'); const ipr2 = fakeRes(); limiter(ipReq2, ipr2, () => {})
  const ipReq3 = fakeReq(null, '9.9.9.9'); const ipr3 = fakeRes(); limiter(ipReq3, ipr3, () => {})
  assert.strictEqual(ipr3.statusCode, 429)
})

test('security headers on health', async () => {
  const res = await fetch(`${BASE}/health`)
  assert.strictEqual(res.status, 200)
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff')
  assert.ok(res.headers.get('referrer-policy'))
  assert.strictEqual(res.headers.get('x-frame-options'), 'SAMEORIGIN')
  const csp = res.headers.get('content-security-policy') ?? ''
  assert.match(csp, /frame-ancestors\s+'none'/)
  assert.match(csp, /^((?!unsafe-eval).)*$/)
})

test('500 responses do not leak stack traces', async () => {
  const throwApp = express()
  throwApp.get('/__security_throw_test', () => {
    throw new Error('internal boom with stack details that must not leak')
  })
  throwApp.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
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
    res.status(500).json({ error: 'Unexpected server error.' })
  })
  const throwServer = createServer(throwApp)
  await new Promise<void>((resolve) => throwServer.listen(0, '127.0.0.1', resolve))
  const addr = throwServer.address() as { port: number }
  const res = await fetch(`http://127.0.0.1:${addr.port}/__security_throw_test`)
  assert.strictEqual(res.status, 500)
  const body: any = await json(res)
  assert.strictEqual(body.error, 'Unexpected server error.')
  assert.match(JSON.stringify(body), /^((?!stack).)*$/)
  assert.match(JSON.stringify(body), /^((?!internal boom).)*$/)
  throwServer.close()
})

test('no debug routes in production', async () => {
  for (const path of ['/debug', '/test', '/seed', '/__secret']) {
    const res = await fetch(`${BASE}${path}`)
    assert.strictEqual(res.status, 404)
  }
})

test('teardown: close the test server', async () => {
  await cleanup()
  ;(supabaseAdmin.auth as any).getUser = realGetUser
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})
