import JSZip from 'jszip'
import { HttpError } from './http'

export interface PptxSlide {
  page: number
  text: string
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

function extractParagraphs(xml: string): string[] {
  const paragraphs: string[] = []
  const pRegex = /<a:p[^>]*>([\s\S]*?)<\/a:p>/g
  let pMatch
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const pContent = pMatch[1]
    const pRuns: string[] = []
    const tRegex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g
    let tMatch
    while ((tMatch = tRegex.exec(pContent)) !== null) {
      pRuns.push(decodeXmlEntities(tMatch[1]))
    }
    const paragraphText = pRuns.join('')
    if (paragraphText.trim().length > 0) {
      paragraphs.push(paragraphText)
    }
  }
  return paragraphs
}

function extractTextFromSlideXml(xml: string): string {
  return extractParagraphs(xml).join('\n')
}

function extractTextFromNotesXml(xml: string): string {
  return extractParagraphs(xml).join('\n')
}

/**
 * Extracts text from a PowerPoint (.pptx) file.
 * Returns one entry per slide that has text, including speaker notes.
 * Throws if the whole presentation has no selectable text.
 */
// Decompression ceilings so a small ZIP cannot expand into gigabytes in memory.
const MAX_PPTX_UNCOMPRESSED_FILE = 5 * 1024 * 1024
const MAX_PPTX_UNCOMPRESSED_TOTAL = 25 * 1024 * 1024

export async function extractPptxSlides(buffer: Buffer): Promise<PptxSlide[]> {
  const zip = await JSZip.loadAsync(buffer)

  let uncompressedTotal = 0
  for (const [, file] of Object.entries(zip.files)) {
    if (file.dir) continue
    const size = (file as { uncompressedSize?: number }).uncompressedSize ?? 0
    uncompressedTotal += size
    if (size > MAX_PPTX_UNCOMPRESSED_FILE) {
      throw new HttpError(400, 'Presentation is too large to process safely.')
    }
  }
  if (uncompressedTotal > MAX_PPTX_UNCOMPRESSED_TOTAL) {
    throw new HttpError(400, 'Presentation is too large to process safely.')
  }

  // Collect notes slides by number
  const notesMap = new Map<number, string>()
  for (const [path, file] of Object.entries(zip.files)) {
    const match = path.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/)
    if (match && file) {
      const slideNum = parseInt(match[1], 10)
      const content = await file.async('string')
      notesMap.set(slideNum, content)
    }
  }

  // Find slide files sorted numerically by slide number
  const slidePaths: { path: string; num: number }[] = []
  for (const path of Object.keys(zip.files)) {
    const match = path.match(/^ppt\/slides\/slide(\d+)\.xml$/)
    if (match) {
      slidePaths.push({ path, num: parseInt(match[1], 10) })
    }
  }
  slidePaths.sort((a, b) => a.num - b.num)

  const slides: PptxSlide[] = []
  for (const { path, num } of slidePaths) {
    const file = zip.files[path]
    const content = file ? (await file.async('string')) : ''
    const slideText = extractTextFromSlideXml(content)

    const notesContent = notesMap.get(num)
    const notesText = notesContent ? extractTextFromNotesXml(notesContent) : ''

    let combinedText = slideText
    if (notesText) {
      combinedText = combinedText
        ? `${combinedText}\n\nSpeaker notes:\n${notesText}`
        : notesText
    }

    if (combinedText.trim().length > 0) {
      slides.push({ page: num, text: combinedText.trim() })
    }
  }

  if (slides.length === 0) {
    throw new Error('This presentation has no selectable text (images only).')
  }

  return slides
}

/**
 * Detects the document type from the first bytes of the buffer.
 * Returns 'pdf', 'pptx', 'ppt', or null.
 */
export function detectDocumentType(buffer: Buffer): 'pdf' | 'pptx' | 'ppt' | null {
  if (buffer.length < 4) return null

  const b0 = buffer[0]
  const b1 = buffer[1]
  const b2 = buffer[2]
  const b3 = buffer[3]

  // %PDF
  if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) {
    return 'pdf'
  }

  // Old OLE compound file: D0 CF 11 E0 (.ppt, .doc, .xls)
  if (b0 === 0xd0 && b1 === 0xcf && b2 === 0x11 && b3 === 0xe0) {
    return 'ppt'
  }

  // ZIP header: PK\x03\x04
  if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
    return 'pptx' // Will be confirmed by checking for ppt/slides/ inside the zip
  }

  return null
}

/**
 * Confirms a ZIP buffer is actually a PPTX by checking for ppt/slides/.
 */
export async function isPptxZip(buffer: Buffer): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(buffer)
    for (const path of Object.keys(zip.files)) {
      if (/^ppt\/slides\/slide\d+\.xml$/.test(path)) {
        return true
      }
    }
  } catch {
    // Not a valid zip
  }
  return false
}
