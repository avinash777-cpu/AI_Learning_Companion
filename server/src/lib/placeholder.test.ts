import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('hasPlaceholderText', () => {
  it('flags template placeholders and accepts real content', async () => {
    process.env.SUPABASE_URL ??= 'http://127.0.0.1:1'
    process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test'
    process.env.LLM_API_KEY ??= 'test'
    const { hasPlaceholderText } = await import('./llm')
    assert.equal(hasPlaceholderText({ overview: '...', key_points: ['...'] }), true)
    assert.equal(hasPlaceholderText({ a: [{ b: '\u2026' }] }), true)
    assert.equal(hasPlaceholderText({ overview: 'HTML is the web markup language.', n: 1 }), false)
    assert.equal(hasPlaceholderText({ x: 'Wait... what?' }), false)
  })
})
