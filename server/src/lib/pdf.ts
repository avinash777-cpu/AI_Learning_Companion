import pdfParse from 'pdf-parse'

export interface PdfPage {
  page: number
  text: string
}

export interface TextChunk {
  content: string
  page_start: number
  page_end: number
}

/**
 * Extracts per-page text so chunks can keep accurate page references.
 * Falls back to the concatenated text if the page renderer is unavailable.
 */
export async function extractPdfPages(buffer: Buffer): Promise<PdfPage[]> {
  const pages: PdfPage[] = []
  // Always work on a fresh copy so pdfjs never detaches a shared ArrayBuffer.
  const safeBuffer = Buffer.from(buffer)

  const data = await pdfParse(safeBuffer, {
    pagerender: async (pageData) => {
      const pageIndex =
        typeof pageData.pageIndex === 'number' ? pageData.pageIndex : pages.length
      const content = await pageData.getTextContent({
        normalizeWhitespace: true,
        disableCombineTextItems: false,
      })
      const text = content.items
        .map((item) => (typeof item.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      pages.push({ page: pageIndex + 1, text })
      return text
    },
  })

  if (pages.length === 0 && data.text?.trim()) {
    pages.push({ page: 1, text: data.text.replace(/\s+/g, ' ').trim() })
  }

  return pages.sort((a, b) => a.page - b.page)
}

/**
 * Splits pages into chunks sized for the 512-token embedding limit.
 * Tokens are approximated with whitespace-delimited words (target 380,
 * overlap 60) so every chunk is embedded in full without truncation.
 */
export function chunkPages(
  pages: PdfPage[],
  targetWords = 380,
  overlapWords = 60,
  maxChunks = 400,
): TextChunk[] {
  const words: { word: string; page: number }[] = []
  for (const page of pages) {
    for (const word of page.text.split(/\s+/)) {
      if (word) words.push({ word, page: page.page })
    }
  }

  if (words.length === 0) return []

  const chunks: TextChunk[] = []
  let start = 0

  while (start < words.length && chunks.length < maxChunks) {
    const end = Math.min(start + targetWords, words.length)
    const slice = words.slice(start, end)
    const content = slice.map((item) => item.word).join(' ').trim()

    if (content.length > 0) {
      chunks.push({
        content,
        page_start: slice[0].page,
        page_end: slice[slice.length - 1].page,
      })
    }

    if (end >= words.length) break

    const nextStart = end - overlapWords
    start = nextStart > start ? nextStart : start + 1
  }

  return chunks
}
