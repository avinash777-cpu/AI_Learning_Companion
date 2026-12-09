/**
 * Resolves a multiple-choice answer to an option index. Accepts the
 * 0-based index the client sends, a letter (A-D), or the exact option
 * text, so a correct answer is never marked wrong because of format.
 */
export function resolveMcqSelection(answer: string, options: string[] | null): number | null {
  const trimmed = answer.trim()
  if (trimmed === '') return null

  if (/^[0-3]$/.test(trimmed)) return Number(trimmed)
  if (/^[a-dA-D]$/.test(trimmed)) return trimmed.toUpperCase().charCodeAt(0) - 65

  if (options) {
    const target = normalizeText(trimmed)
    const found = options.findIndex((option) => normalizeText(option) === target)
    if (found >= 0) return found
  }

  return null
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}
