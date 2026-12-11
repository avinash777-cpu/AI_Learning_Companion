import { useState } from 'react'
import type { FormEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { isSupabaseConfigured, supabase } from '../lib/supabase'

export function AuthCard() {
  const { addToast } = useApp()
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!isSupabaseConfigured) {
      setError('Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.')
      return
    }
    setLoading(true)
    setError(null)

    try {
      if (mode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({ email, password })
        if (signUpError) throw signUpError
        if (data.session) {
          addToast('success', 'Account created. Welcome in.')
        } else {
          addToast('info', 'Check your email to confirm your account, then sign in.')
          setMode('signin')
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        })
        if (signInError) throw signInError
      }
    } catch (submitError) {
      setError((submitError as Error).message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="glass auth-card" aria-label="Account">
      <div className="sheet-handle md:hidden" aria-hidden="true" />
      <h2 className="text-base font-medium">{mode === 'signin' ? 'Sign in' : 'Create account'}</h2>
      <p className="muted mt-1 text-sm">Your personal learning companion.</p>

      <form className="mt-4 flex flex-col gap-3" onSubmit={handleSubmit}>
        <div>
          <label className="label" htmlFor="auth-email">
            Email
          </label>
          <input
            id="auth-email"
            className="field"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </div>

        <div>
          <label className="label" htmlFor="auth-password">
            Password
          </label>
          <input
            id="auth-password"
            className="field"
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            required
            minLength={6}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="At least 6 characters"
          />
        </div>

        {error && (
          <p className="text-sm" style={{ color: 'var(--weak)' }} role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="btn btn-primary mt-1 w-full" disabled={loading}>
          {loading && <Loader2 size={15} strokeWidth={1.5} className="spin" />}
          {mode === 'signin' ? 'Sign in' : 'Sign up'}
        </button>
      </form>

      <button
        type="button"
        className="mt-3 w-full text-center text-sm muted transition-colors hover:text-white"
        onClick={() => {
          setMode((current) => (current === 'signin' ? 'signup' : 'signin'))
          setError(null)
        }}
      >
        {mode === 'signin' ? 'Need an account? Sign up' : 'Have an account? Sign in'}
      </button>
    </section>
  )
}
