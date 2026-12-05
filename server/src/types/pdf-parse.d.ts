declare module 'pdf-parse' {
  interface PDFPageData {
    pageIndex?: number
    getTextContent: (options?: Record<string, unknown>) => Promise<{
      items: { str?: string; [key: string]: unknown }[]
    }>
  }

  interface PDFOptions {
    pagerender?: (pageData: PDFPageData) => Promise<string> | string
    max?: number
    [key: string]: unknown
  }

  interface PDFData {
    numpages: number
    numrender: number
    info?: Record<string, unknown>
    metadata?: unknown
    text: string
    version?: string
  }

  function pdfParse(data: Buffer, options?: PDFOptions): Promise<PDFData>
  export default pdfParse
}
