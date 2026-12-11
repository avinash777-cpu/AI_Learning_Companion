import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveFlashcards } from './flashcards'
import type { NotesContent } from './notes-gen'

function content(overrides: Partial<NotesContent>): NotesContent {
  return {
    overview: 'An overview of the topic.',
    key_points: [
      'The first key point matters a lot.',
      'A second key point about the topic.',
    ],
    sections: [],
    definitions: [
      { term: 'HTML', meaning: 'HyperText Markup Language, the standard markup language for documents.' },
      { term: 'CSS', meaning: 'Cascading Style Sheets describe how HTML elements are displayed.' },
    ],
    examples: [],
    common_mistakes: ['Confusing HTML with CSS is a common mistake for beginners.'],
    quick_recap: ['HTML structures the page and CSS styles it.', 'Both are core web technologies.'],
    ...overrides,
  }
}

test('every generated card has a non-empty front and back', () => {
  const cards = deriveFlashcards(content({}))
  for (const card of cards) {
    assert.ok(card.front.length > 0, 'front must be non-empty')
    assert.ok(card.back.length > 0, 'back must be non-empty')
    assert.ok(card.front.length >= 8, 'front must be at least 8 characters')
    assert.ok(card.back.length >= 8, 'back must be at least 8 characters')
    assert.notStrictEqual(card.front.toLowerCase().trim(), card.back.toLowerCase().trim(), 'sides must not be identical')
  }
})

test('definition cards ask "What is <term>?"', () => {
  const cards = deriveFlashcards(content({}))
  const definitions = cards.filter((card) => card.sourceKind === 'definition')
  assert.ok(definitions.length > 0)
  for (const card of definitions) {
    assert.match(card.front, /^What is .+\?$/)
  }
})

test('cloze cards contain "_____"', () => {
  const cards = deriveFlashcards(content({}))
  const cloze = cards.filter((card) => card.sourceKind === 'quick_recap')
  assert.ok(cloze.length > 0)
  for (const card of cloze) {
    assert.ok(card.front.includes('_____'), 'cloze front must contain a blank')
    assert.ok(card.back.includes('**'), 'cloze back must highlight the term')
  }
})

test('no duplicate cards are produced', () => {
  const cards = deriveFlashcards(content({}))
  const fronts = cards.map((card) => card.front.toLowerCase().trim())
  assert.equal(new Set(fronts).size, fronts.length)
})

test('cap of 12 cards per topic is respected', () => {
  const many: NotesContent = content({})
  many.definitions = Array.from({ length: 25 }, (_, i) => ({
    term: `Term ${i}`,
    meaning: `Meaning for term number ${i} in the list.`,
  }))
  const cards = deriveFlashcards(many)
  assert.ok(cards.length <= 12)
})

test('cards shorter than 8 characters or cut mid-sentence are rejected', () => {
  const bad = content({
    definitions: [{ term: 'X', meaning: 'Short.' }],
    key_points: ['ok'],
    quick_recap: ['an unfinished sentence'],
  })
  const cards = deriveFlashcards(bad)
  const shorts = cards.filter((card) => card.front.length < 8 || card.back.length < 8)
  assert.equal(shorts.length, 0)
  const cut = cards.find((card) => !/[.!?]$/.test(card.front.trim()) || !/[.!?]$/.test(card.back.trim()))
  assert.equal(cut, undefined)
})
