import type { NextFunction, Request, Response } from 'express'
import { supabaseAdmin } from '../lib/supabase'

/**
 * Verifies the Supabase access token on every protected request.
 * The token is validated against Supabase Auth; we never trust a
 * user id supplied by the client.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing authorization token.' })
    return
  }

  const token = header.slice('Bearer '.length).trim()
  if (!token) {
    res.status(401).json({ error: 'Missing authorization token.' })
    return
  }

  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token)
    if (error || !data.user) {
      res.status(401).json({ error: 'Your session has expired. Please sign in again.' })
      return
    }
    req.userId = data.user.id
    next()
  } catch {
    res.status(401).json({ error: 'Could not verify your session.' })
  }
}
