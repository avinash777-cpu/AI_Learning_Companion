import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabaseUrl = url ?? ''
export const supabaseAnonKey = anonKey ?? ''
export const isSupabaseConfigured = Boolean(url && anonKey)

/**
 * When env vars are missing we still construct a client with inert
 * placeholders so the UI can render a helpful configuration message
 * instead of crashing on import.
 */
export const supabase = createClient(
  url || 'https://placeholder.supabase.co',
  anonKey || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  },
)

/**
 * Uploads directly to Supabase Storage with real progress events.
 * storage-js does not expose upload progress, so we use XHR here.
 */
export function uploadWithProgress(
  path: string,
  file: File,
  accessToken: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const endpoint = `${supabaseUrl}/storage/v1/object/documents/${path}`
    const xhr = new XMLHttpRequest()
    xhr.open('POST', endpoint)
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`)
    xhr.setRequestHeader('apikey', supabaseAnonKey)
    xhr.setRequestHeader('x-upsert', 'true')
    xhr.setRequestHeader('Content-Type', file.type || 'application/pdf')

    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          xhr.abort()
          reject(new DOMException('Upload cancelled', 'AbortError'))
        },
        { once: true },
      )
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1)
        resolve()
      } else {
        reject(new Error(parseStorageError(xhr.responseText) || `Upload failed (${xhr.status})`))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'))
    xhr.send(file)
  })
}

function parseStorageError(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { message?: string; error?: string }
    return parsed.message ?? parsed.error ?? null
  } catch {
    return null
  }
}
