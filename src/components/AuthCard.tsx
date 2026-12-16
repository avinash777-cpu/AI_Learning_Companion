import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { Eye, EyeOff, Loader2, Mail, Lock, LockKeyhole, LogIn, UserPlus } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { isSupabaseConfigured, supabase } from '../lib/supabase'

type Mode = 'signin' | 'signup'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function authErrorMessage(error: unknown): string {
  const message = (error as Error)?.message?.toLowerCase() ?? ''
  if (
    message.includes('invalid login') ||
    message.includes('wrong password') ||
    message.includes('invalid credentials') ||
    message.includes('email not confirmed') ||
    message.includes('incorrect password')
  ) {
    return 'Wrong email or password. Please try again.'
  }
  if (message.includes('user already registered') || message.includes('already exists')) {
    return 'An account with this email already exists. Sign in instead.'
  }
  if (message.includes('weak password') || message.includes('password should be at least')) {
    return 'Password is too weak. Use at least 8 characters.'
  }
  if (message.includes('too many requests') || message.includes('rate limit') || message.includes('429')) {
    return 'Too many attempts. Please wait a moment and try again.'
  }
  if (message.includes('failed to fetch') || message.includes('network') || message.includes('connection')) {
    return 'Network error. Check your connection and try again.'
  }
  return (error as Error)?.message ?? 'Something went wrong. Please try again.'
}

export function AuthCard() {
  const { addToast } = useApp()
  const [mode, setMode] = useState<Mode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showSignInPassword, setShowSignInPassword] = useState(false)
  const [showSignUpPassword, setShowSignUpPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault()
      if (!isSupabaseConfigured) {
        setError('Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.')
        return
      }
      setLoading(true)
      setError(null)

      try {
        if (mode === 'signup') {
          if (!EMAIL_REGEX.test(email)) {
            setError('Please enter a valid email address.')
            return
          }
          if (password.length < 8) {
            setError('Password must be at least 8 characters.')
            return
          }
          if (password !== confirmPassword) {
            setError('Passwords do not match.')
            return
          }

          const { data, error: signUpError } = await supabase.auth.signUp({ email, password })
          if (signUpError) throw signUpError
          if (data.session) {
            addToast('success', 'Account created. Welcome in.')
          } else {
            addToast('info', 'Check your email to confirm your account, then sign in.')
            setMode('signin')
          }
        } else {
          if (!EMAIL_REGEX.test(email)) {
            setError('Please enter a valid email address.')
            return
          }
          if (password.length === 0) {
            setError('Please enter your password.')
            return
          }

          const { error: signInError } = await supabase.auth.signInWithPassword({
            email,
            password,
          })
          if (signInError) throw signInError
        }
      } catch (submitError) {
        setError(authErrorMessage(submitError))
      } finally {
        setLoading(false)
      }
    },
    [mode, email, password, confirmPassword, addToast]
  )

  const togglePassword = (field: 'signin' | 'signup' | 'confirm') => {
    if (field === 'signin') setShowSignInPassword((current) => !current)
    else if (field === 'signup') setShowSignUpPassword((current) => !current)
    else setShowConfirmPassword((current) => !current)
  }

  const isSignUpValid = Boolean(
    email && EMAIL_REGEX.test(email) && password.length >= 8 && password === confirmPassword
  )
  const isSignInValid = Boolean(email && EMAIL_REGEX.test(email) && password.length > 0)

  return (
    <section className="glass auth-card" aria-label="Account">
      <div className="sheet-handle md:hidden" aria-hidden="true" />

      <div className="flex gap-1" role="tablist" aria-label="Account mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'signin'}
          aria-controls="auth-tab-signin"
          id="auth-tab-signup"
          className={`flex-1 btn btn-sm ${
            mode === 'signin' ? 'btn-primary' : 'btn-ghost'
          }`}
          onClick={() => {
            setMode('signin')
            setError(null)
          }}
        >
          <LogIn size={14} strokeWidth={1.5} className="mr-1.5" aria-hidden="true" />
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'signup'}
          aria-controls="auth-tab-signup"
          id="auth-tab-signup"
          className={`flex-1 btn btn-sm ${
            mode === 'signup' ? 'btn-primary' : 'btn-ghost'
          }`}
          onClick={() => {
            setMode('signup')
            setError(null)
          }}
        >
          <UserPlus size={14} strokeWidth={1.5} className="mr-1.5" aria-hidden="true" />
          Sign up
        </button>
      </div>

      <form className="mt-4 flex flex-col gap-3" onSubmit={handleSubmit}>
        <div>
          <label className="label" htmlFor="auth-email">
            Email
          </label>
          <div className="relative">
            <Mail size={14} strokeWidth={1.5} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-dim" aria-hidden="true" />
            <input
              id="auth-email"
              className="field pl-9"
              type="email"
              autoComplete={mode === 'signin' ? 'email' : 'username'}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </div>
        </div>

        <div>
          <label className="label" htmlFor="auth-password">
            Password
          </label>
          <div className="relative">
            <Lock size={14} strokeWidth={1.5} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-dim" aria-hidden="true" />
            <input
              id="auth-password"
              className="field pl-9 pr-9"
              type={mode === 'signin' ? (showSignInPassword ? 'text' : 'password') : showSignUpPassword ? 'text' : 'password'}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'signup' ? 8 : 1}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
            />
            <button
              type="button"
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:opacity-100 focus-visible:opacity-100"
              aria-label={mode === 'signin' ? showSignInPassword ? 'Hide password' : 'Show password' : showSignUpPassword ? 'Hide password' : 'Show password'}
              onClick={() => togglePassword(mode === 'signin' ? 'signin' : 'signup')}
              disabled={!password}
            >
              {mode === 'signin' ? (
                showSignInPassword ? <EyeOff size={14} strokeWidth={1.5} /> : <Eye size={14} strokeWidth={1.5} />
              ) : (
                showSignUpPassword ? <EyeOff size={14} strokeWidth={1.5} /> : <Eye size={14} strokeWidth={1.5} />
              )}
            </button>
          </div>
        </div>

        {mode === 'signup' && (
          <div>
            <label className="label" htmlFor="auth-confirm-password">
              Confirm password
            </label>
            <div className="relative">
              <LockKeyhole size={14} strokeWidth={1.5} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-dim" aria-hidden="true" />
              <input
                id="auth-confirm-password"
                className="field pl-9 pr-9"
                type={showConfirmPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Confirm your password"
              />
              <button
                type="button"
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:opacity-100 focus-visible:opacity-100"
                aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                onClick={() => togglePassword('confirm')}
                disabled={!confirmPassword}
              >
                {showConfirmPassword ? <EyeOff size={14} strokeWidth={1.5} /> : <Eye size={14} strokeWidth={1.5} />}
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="text-sm" style={{ color: 'var(--weak)' }} role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          className="btn btn-primary mt-1 w-full"
          disabled={loading || (mode === 'signup' ? !isSignUpValid : !isSignInValid)}
        >
          {loading && <Loader2 size={15} strokeWidth={1.5} className="spin" />}
          {mode === 'signin' ? 'Sign in' : 'Create account'}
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
