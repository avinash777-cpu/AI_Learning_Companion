import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

/**
 * Regression tests for slow/hanging AI providers. A mock OpenAI-compatible
 * server stands in for NVIDIA NIM so we can prove an upload can no longer
 * hang or stack retries when the provider stalls.
 */

type Mode = 'ok' | 'hang' | 'rate_limit_once' | 'bad_json' | 'long_topics'

let mode: Mode = 'ok'
let embeddingRequests = 0
let chatRequests = 0
let server: http.Server
let lastEmbeddingBody: any = null
let llmModule: typeof import('./llm')
let httpModule: typeof import('./http')

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => resolve(raw ? JSON.parse(raw) : {}))
  })
}

before(async () => {
  server = http.createServer(async (req, res) => {
    const body = await readBody(req)
    if (req.url?.endsWith('/embeddings')) {
      embeddingRequests += 1
      lastEmbeddingBody = body
      if (mode === 'hang') return // never respond
      if (mode === 'rate_limit_once' && embeddingRequests === 1) {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: '429 rate limit' } }))
        return
      }
      const inputs: string[] = body.input ?? []
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          data: inputs.map((_, index) => ({ index, embedding: new Array(8).fill(0.1) })),
        }),
      )
      return
    }
    if (req.url?.endsWith('/chat/completions')) {
      chatRequests += 1
      if (mode === 'hang') return
      const longTopics = JSON.stringify({
        topics: Array.from({ length: 20 }, (_, i) => ({
          name: `Topic ${i}`,
          summary: 'x'.repeat(400),
        })),
      })
      const content =
        mode === 'bad_json' ? 'not json at all' : mode === 'long_topics' ? longTopics : '{"ok":true}'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  process.env.SUPABASE_URL ??= 'http://127.0.0.1:1'
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test'
  process.env.LLM_API_KEY = 'test'
  process.env.LLM_BASE_URL = `http://127.0.0.1:${port}`
  process.env.EMBED_DIMENSIONS = '8'
  process.env.EMBED_TIMEOUT_MS = '400'
  llmModule = await import('./llm')
  httpModule = await import('./http')
})

after(() => {
  server.closeAllConnections?.()
  server.close()
})

function reset(next: Mode) {
  mode = next
  embeddingRequests = 0
  chatRequests = 0
}

describe('embedding timeouts', () => {
  it('embeds normally against a healthy provider', async () => {
    reset('ok')
    const result = await llmModule.embed(['a', 'b', 'c'], 'passage')
    assert.equal(result.length, 3)
    assert.equal(result[0].length, 8)
  })

  it('retries a 429 and then succeeds', async () => {
    reset('rate_limit_once')
    const result = await llmModule.embed(['a'], 'passage')
    assert.equal(result.length, 1)
    assert.equal(embeddingRequests, 2)
  })

  it('fails fast with a 504 when the provider hangs instead of stalling the upload', async () => {
    reset('hang')
    const started = Date.now()
    await assert.rejects(
      () => llmModule.embed(['a'], 'passage'),
      (error: unknown) => error instanceof httpModule.HttpError && (error as any).status === 504,
    )
    const elapsed = Date.now() - started
    // 2 attempts x 400ms timeout + one backoff; must be far below the old 10-minute SDK default.
    assert.ok(elapsed < 5000, `expected to fail fast, took ${elapsed}ms`)
    assert.equal(embeddingRequests, 2, 'a timeout is retried once, not four times')
  })
})

describe('completion timeouts', () => {
  const schema = (zodSchema: any) => zodSchema

  it('does not retry a timed-out completion (no stacked waits)', async () => {
    reset('hang')
    const { z } = await import('zod')
    const started = Date.now()
    await assert.rejects(
      () =>
        llmModule.completeJson([{ role: 'user', content: 'hi' }], schema(z.object({ ok: z.boolean() })), {
          timeoutMs: 400,
        }),
      (error: unknown) => error instanceof httpModule.HttpError && (error as any).status === 504,
    )
    const elapsed = Date.now() - started
    assert.ok(elapsed < 3000, `expected a single bounded wait, took ${elapsed}ms`)
    assert.equal(chatRequests, 1, 'must not re-ask the model after a timeout')
  })

  it('still retries once when the model returns malformed JSON', async () => {
    reset('bad_json')
    const { z } = await import('zod')
    await assert.rejects(() =>
      llmModule.completeJson([{ role: 'user', content: 'hi' }], z.object({ ok: z.boolean() })),
    )
    assert.equal(chatRequests, 2)
  })

  it('returns parsed JSON from a healthy provider', async () => {
    reset('ok')
    const { z } = await import('zod')
    const data = await llmModule.completeJson(
      [{ role: 'user', content: 'hi' }],
      z.object({ ok: z.boolean() }),
    )
    assert.deepEqual(data, { ok: true })
    assert.equal(chatRequests, 1)
  })
})

describe('embedding request body per provider', () => {
  it('sends NVIDIA-only fields only to NVIDIA', () => {
    const nvidia = llmModule.buildEmbeddingBody('https://integrate.api.nvidia.com/v1', 'm', ['x'], 'passage', 1024)
    assert.equal(nvidia.input_type, 'passage')
    assert.equal(nvidia.truncate, 'END')
    const other = llmModule.buildEmbeddingBody('https://api.openai.com/v1', 'm', ['x'], 'passage', 1024)
    assert.equal('input_type' in other, false)
    assert.equal('truncate' in other, false)
    assert.equal(other.dimensions, 1024)
  })

  it('a non-NVIDIA endpoint receives a clean OpenAI-style body', async () => {
    reset('ok')
    await llmModule.embed(['hello'], 'query')
    assert.equal(lastEmbeddingBody.input_type, undefined)
    assert.equal(lastEmbeddingBody.dimensions, 8)
    assert.equal(lastEmbeddingBody.encoding_format, 'float')
  })
})

describe('topic extraction tolerates imperfect model output', () => {
  it('trims long summaries and caps the topic count instead of failing', async () => {
    reset('long_topics')
    const { extractTopics } = await import('./topics')
    const topics = await extractTopics('some document text '.repeat(50))
    assert.ok(topics.length >= 1 && topics.length <= 15)
    assert.ok(topics.every((t) => t.summary.length <= 260))
  })
})
