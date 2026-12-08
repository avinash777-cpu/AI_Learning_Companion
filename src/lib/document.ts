import { supabase } from './supabase'

/**
 * Opens a short-lived signed URL for the user's own stored document,
 * deep-linked to a page/slide when the browser's viewer supports it.
 */
export async function openDocumentPage(
  storagePath: string | null | undefined,
  page: number | null,
): Promise<void> {
  if (!storagePath) return
  const { data, error } = await supabase.storage
    .from('documents')
    .createSignedUrl(storagePath, 120)
  if (error || !data?.signedUrl) return
  const url = page ? `${data.signedUrl}#page=${page}` : data.signedUrl
  window.open(url, '_blank', 'noopener,noreferrer')
}
