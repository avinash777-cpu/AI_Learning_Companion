import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { ToastViewport } from '../components/Toasts'
import { api } from '../lib/api'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import type {
  DashboardData,
  DifficultyLevel,
  DocumentRow,
  Misconception,
  Recommendation,
  Roadmap,
  StudyDay,
  Topic,
  TopicLevel,
  TopicStat,
} from '../lib/types'

export type PanelKey = 'ask' | 'quiz' | 'gaps' | 'roadmap' | 'dashboard' | 'learn' | 'review' | 'exam' | null

export interface ToastItem {
  id: string
  type: 'success' | 'error' | 'info'
  message: string
}

interface AppContextValue {
  configured: boolean
  session: Session | null
  userId: string | null
  authLoading: boolean
  documents: DocumentRow[]
  activeDocId: string | null
  activeDocument: DocumentRow | null
  topics: Topic[]
  topicStats: TopicStat[]
  topicLevels: TopicLevel[]
  recommendations: Recommendation[]
  misconceptions: Misconception[]
  roadmap: Roadmap | null
  dashboard: DashboardData | null
  dashboardLoading: boolean
  panel: PanelKey
  quizTopicId: string | null
  quizLevel: DifficultyLevel | null
  learnTopicId: string | null
  reviewFilterTopicId: string | null
  noteReads: Record<string, string | null>
  openPanel: (
    panel: Exclude<PanelKey, null>,
    options?: { topicId?: string | null; level?: DifficultyLevel },
  ) => void
  closePanel: () => void
  setActiveDoc: (id: string) => void
  signOut: () => Promise<void>
  addToast: (type: ToastItem['type'], message: string) => void
  dismissToast: (id: string) => void
  refreshDocuments: () => Promise<DocumentRow[]>
  refreshTopics: (docId?: string | null) => Promise<void>
  refreshNotesMeta: (docId?: string | null) => Promise<void>
  refreshStats: () => Promise<void>
  refreshRoadmap: (docId?: string | null) => Promise<void>
  refreshDashboard: (force?: boolean) => Promise<void>
  refreshAll: () => Promise<void>
  refreshLevels: (docId?: string | null) => Promise<void>
  refreshRecommendations: (docId?: string | null) => Promise<void>
  refreshMisconceptions: () => Promise<void>
  dismissMisconception: (id: string) => Promise<void>
  deleteDocument: (id: string) => Promise<void>
}

const AppContext = createContext<AppContextValue | null>(null)

function localISODate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function computeStreak(activity: StudyDay[]): number {
  const active = new Set(activity.filter((day) => day.events > 0).map((day) => day.date))
  if (active.size === 0) return 0

  const cursor = new Date()
  cursor.setHours(12, 0, 0, 0)
  if (!active.has(localISODate(cursor))) {
    cursor.setDate(cursor.getDate() - 1)
    if (!active.has(localISODate(cursor))) return 0
  }

  let streak = 0
  while (active.has(localISODate(cursor))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

let dashboardCache: { userId: string; at: number; data: DashboardData } | null = null

export function AppProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [documents, setDocuments] = useState<DocumentRow[]>([])
  const [activeDocId, setActiveDocId] = useState<string | null>(null)
  const [topics, setTopics] = useState<Topic[]>([])
  const [topicStats, setTopicStats] = useState<TopicStat[]>([])
  const [topicLevels, setTopicLevels] = useState<TopicLevel[]>([])
  const [recommendations, setRecommendations] = useState<Recommendation[]>([])
  const [misconceptions, setMisconceptions] = useState<Misconception[]>([])
  const [roadmap, setRoadmap] = useState<Roadmap | null>(null)
  const [dashboard, setDashboard] = useState<DashboardData | null>(null)
  const [dashboardLoading, setDashboardLoading] = useState(false)
  const [panel, setPanel] = useState<PanelKey>(null)
  const [quizTopicId, setQuizTopicId] = useState<string | null>(null)
  const [quizLevel, setQuizLevel] = useState<DifficultyLevel | null>(null)
  const [learnTopicId, setLearnTopicId] = useState<string | null>(null)
  const [reviewFilterTopicId, setReviewFilterTopicId] = useState<string | null>(null)
  const [noteReads, setNoteReads] = useState<Record<string, string | null>>({})
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const toastTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  // Documents for which flashcards have been backfilled this session (silent,
  // one-off; never surfaces a toast).
  const backfilledDocs = useRef(new Set<string>())

  const userId = session?.user.id ?? null

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
    const timer = toastTimers.current[id]
    if (timer) {
      clearTimeout(timer)
      delete toastTimers.current[id]
    }
  }, [])

  const addToast = useCallback(
    (type: ToastItem['type'], message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      setToasts((current) => [...current.slice(-3), { id, type, message }])
      toastTimers.current[id] = setTimeout(() => dismissToast(id), type === 'error' ? 7000 : 4200)
    },
    [dismissToast],
  )

  useEffect(() => {
    return () => {
      Object.values(toastTimers.current).forEach(clearTimeout)
    }
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthLoading(false)
      return
    }

    let active = true
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return
        setSession(data.session)
        setAuthLoading(false)
      })
      .catch(() => {
        if (active) setAuthLoading(false)
      })

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setAuthLoading(false)
    })

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [])

  const refreshDocuments = useCallback(async (): Promise<DocumentRow[]> => {
    if (!userId) return []
    const { data, error } = await supabase
      .from('documents')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
    if (error) {
      addToast('error', error.message)
      return []
    }
    const rows = (data ?? []) as DocumentRow[]
    setDocuments(rows)
    setActiveDocId((current) => {
      if (current && rows.some((row) => row.id === current)) return current
      const ready = rows.find((row) => row.status === 'ready') ?? rows[0]
      return ready?.id ?? null
    })
    return rows
  }, [userId, addToast])

  const refreshTopics = useCallback(
    async (docId?: string | null) => {
      if (!userId) return
      const target = docId === undefined ? activeDocId : docId
      if (!target) {
        setTopics([])
        return
      }
      const { data, error } = await supabase
        .from('topics')
        .select('*')
        .eq('user_id', userId)
        .eq('document_id', target)
        .order('created_at', { ascending: true })
      if (error) {
        addToast('error', error.message)
        return
      }
      setTopics((data ?? []) as Topic[])
    },
    [userId, activeDocId, addToast],
  )

  const refreshNotesMeta = useCallback(
    async (docId?: string | null) => {
      if (!userId) {
        setNoteReads({})
        return
      }
      const target = docId === undefined ? activeDocId : docId
      let query = supabase
        .from('topic_notes')
        .select('topic_id, read_at')
        .eq('user_id', userId)
      if (target) query = query.eq('document_id', target)
      const { data, error } = await query
      if (error) {
        addToast('error', error.message)
        return
      }
      const next: Record<string, string | null> = {}
      for (const row of (data ?? []) as { topic_id: string; read_at: string | null }[]) {
        next[row.topic_id] = row.read_at
      }
      setNoteReads(next)
    },
    [userId, activeDocId, addToast],
  )

  const refreshStats = useCallback(async () => {
    if (!userId) return
    const { data, error } = await supabase
      .from('topic_stats')
      .select('*')
      .eq('user_id', userId)
    if (error) {
      addToast('error', error.message)
      return
    }
    setTopicStats(
      ((data ?? []) as TopicStat[]).map((stat) => ({
        ...stat,
        questions_answered: Number(stat.questions_answered),
        correct_count: Number(stat.correct_count),
        accuracy: Number(stat.accuracy),
      })),
    )
  }, [userId, addToast])

  const refreshLevels = useCallback(
    async (docId?: string | null) => {
      if (!userId) {
        setTopicLevels([])
        return
      }
      const target = docId === undefined ? activeDocId : docId
      try {
        const { levels } = await api.getTopicLevels(target)
        setTopicLevels(levels)
      } catch (error) {
        console.error('[levels]', error)
      }
    },
    [userId, activeDocId],
  )

  const refreshRecommendations = useCallback(
    async (docId?: string | null) => {
      if (!userId) {
        setRecommendations([])
        return
      }
      const target = docId === undefined ? activeDocId : docId
      try {
        const { recommendations: items } = await api.getRecommendations(target)
        setRecommendations(items)
      } catch (error) {
        console.error('[recommendations]', error)
      }
    },
    [userId, activeDocId],
  )

  const refreshMisconceptions = useCallback(async () => {
    if (!userId) {
      setMisconceptions([])
      return
    }
    try {
      const { misconceptions: rows } = await api.listMisconceptions()
      setMisconceptions(rows)
    } catch (error) {
      console.error('[misconceptions]', error)
    }
  }, [userId])

  const dismissMisconception = useCallback(
    async (id: string) => {
      try {
        await api.dismissMisconception(id)
        setMisconceptions((current) => current.filter((item) => item.id !== id))
        addToast('success', 'Misconception dismissed.')
      } catch (error) {
        addToast('error', (error as Error).message)
        throw error
      }
    },
    [addToast],
  )

  const refreshRoadmap = useCallback(
    async (docId?: string | null) => {
      if (!userId) return
      const target = docId === undefined ? activeDocId : docId
      if (!target) {
        setRoadmap(null)
        return
      }
      const { data, error } = await supabase
        .from('roadmaps')
        .select('*')
        .eq('user_id', userId)
        .eq('document_id', target)
        .order('created_at', { ascending: false })
        .limit(1)
      if (error) {
        addToast('error', error.message)
        return
      }
      setRoadmap(((data?.[0] as Roadmap | undefined) ?? null))
    },
    [userId, activeDocId, addToast],
  )

  const backfillDocument = useCallback(async (docId: string | null) => {
    if (!docId || !userId || backfilledDocs.current.has(docId)) return
    backfilledDocs.current.add(docId)
    // Silent, one-off backfill: creates flashcards and initial review items for
    // every topic that already has notes. Failures are logged server-side and
    // never surface a toast to the user.
    try {
      await api.backfillFlashcards(docId)
    } catch {
      // Best-effort; notes-driven creation covers newly generated notes.
    }
  }, [userId, api])

  const refreshDashboard = useCallback(
    async (force = false) => {
      if (!userId) return
      const cached =
        !force && dashboardCache?.userId === userId && Date.now() - dashboardCache.at < 30_000
          ? dashboardCache.data
          : null
    if (cached) setDashboard(cached)
    setDashboardLoading(!cached)
    try {
      const since = new Date()
      since.setDate(since.getDate() - 120)
      const [attemptsRes, statsRes, activityRes, topicsRes] = await Promise.all([
        supabase
          .from('attempts')
          .select('score, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }),
        supabase.from('topic_stats').select('*').eq('user_id', userId),
        supabase
          .from('study_activity')
          .select('date, minutes, events')
          .eq('user_id', userId)
          .gte('date', localISODate(since))
          .order('date', { ascending: true }),
        supabase.from('topics').select('*').eq('user_id', userId),
      ])

      const firstError =
        attemptsRes.error ?? statsRes.error ?? activityRes.error ?? topicsRes.error
      if (firstError) {
        addToast('error', firstError.message)
        return
      }

      const topicMap = new Map(((topicsRes.data ?? []) as Topic[]).map((topic) => [topic.id, topic]))
      const stats = ((statsRes.data ?? []) as TopicStat[]).map((stat) => ({
        ...stat,
        questions_answered: Number(stat.questions_answered),
        correct_count: Number(stat.correct_count),
        accuracy: Number(stat.accuracy),
        topic: topicMap.get(stat.topic_id) ?? null,
      }))
      const activity = ((activityRes.data ?? []) as StudyDay[]).map((day) => ({
        ...day,
        minutes: Number(day.minutes),
        events: Number(day.events),
      }))

      const next: DashboardData = {
        attempts: ((attemptsRes.data ?? []) as { score: number; created_at: string }[]).map(
          (attempt) => ({ ...attempt, score: Number(attempt.score) }),
        ),
        stats,
        activity,
        streak: computeStreak(activity),
      }
      dashboardCache = { userId, at: Date.now(), data: next }
      setDashboard(next)
    } finally {
      setDashboardLoading(false)
    }
  }, [userId, addToast])

  const refreshAll = useCallback(async () => {
    const statsPromise = refreshStats()
    const rows = await refreshDocuments()
    const target = activeDocId ?? rows.find((row) => row.status === 'ready')?.id ?? rows[0]?.id ?? null
    await Promise.all([
      refreshTopics(target),
      refreshRoadmap(),
      statsPromise,
      refreshNotesMeta(target),
      refreshLevels(target),
      refreshRecommendations(target),
    ])
  }, [
    refreshDocuments,
    refreshTopics,
    refreshStats,
    refreshRoadmap,
    refreshNotesMeta,
    refreshLevels,
    refreshRecommendations,
    activeDocId,
  ])

  const deleteDocument = useCallback(
    async (id: string) => {
      if (!userId) throw new Error('Please sign in first.')
      const target = documents.find((doc) => doc.id === id) ?? null
      const name = target?.name ?? 'document'
      const wasActive = activeDocId === id

      await api.deleteDocument(id)

      const remaining = documents.filter((doc) => doc.id !== id)
      setDocuments(remaining)

      let nextActive = activeDocId
      if (wasActive) {
        nextActive = remaining.find((doc) => doc.status === 'ready')?.id ?? null
        setActiveDocId(nextActive)
        if (panel === 'ask' || panel === 'quiz' || panel === 'learn') setPanel(null)
        setQuizTopicId(null)
        setLearnTopicId(null)
      }

      await Promise.all([
        refreshTopics(wasActive ? nextActive : activeDocId),
        refreshNotesMeta(wasActive ? nextActive : activeDocId),
        refreshStats(),
        refreshRoadmap(wasActive ? nextActive : activeDocId),
        refreshLevels(wasActive ? nextActive : activeDocId),
        refreshRecommendations(wasActive ? nextActive : activeDocId),
        refreshDashboard(true),
        refreshMisconceptions(),
      ])

      addToast('success', `Removed ${name}`)
    },
    [
      userId,
      documents,
      activeDocId,
      panel,
      refreshTopics,
      refreshNotesMeta,
      refreshStats,
      refreshRoadmap,
      refreshLevels,
      refreshRecommendations,
      refreshDashboard,
      refreshMisconceptions,
      addToast,
    ],
  )

  useEffect(() => {
    if (!userId) {
      setDocuments([])
      setTopics([])
      setTopicStats([])
      setTopicLevels([])
      setRecommendations([])
      setMisconceptions([])
      setRoadmap(null)
      setDashboard(null)
      setActiveDocId(null)
      setPanel(null)
      setQuizTopicId(null)
      setQuizLevel(null)
      setLearnTopicId(null)
      setNoteReads({})
      return
    }
    void refreshAll()
    void refreshMisconceptions()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  useEffect(() => {
    if (!userId) return
    // Switching or removing the active document clears any stale preselected quiz
    // topic/level so a topic from a previous document is never regenerated.
    setQuizTopicId(null)
    setQuizLevel(null)
    void refreshTopics(activeDocId)
    void refreshRoadmap()
    void refreshNotesMeta(activeDocId)
    void refreshLevels(activeDocId)
    void refreshRecommendations(activeDocId)
    // Silently backfill flashcards for the newly loaded document (once per doc).
    void backfillDocument(activeDocId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDocId, userId, backfillDocument])

  useEffect(() => {
    if (!userId) return
    const hasPending = documents.some(
      (doc) => doc.status === 'processing' || doc.status === 'uploading',
    )
    if (!hasPending) return
    const interval = setInterval(() => {
      void refreshDocuments().then((rows) => {
        const readyIds = new Set(rows.filter((row) => row.status === 'ready').map((row) => row.id))
        if (activeDocId && readyIds.has(activeDocId)) void refreshTopics(activeDocId)
      })
    }, 4000)
    return () => clearInterval(interval)
  }, [documents, userId, refreshDocuments, refreshTopics, activeDocId])

  const openPanel = useCallback(
    (
      nextPanel: Exclude<PanelKey, null>,
      options?: { topicId?: string | null; level?: DifficultyLevel },
    ) => {
      if (nextPanel === 'quiz') {
        setQuizTopicId(options?.topicId ?? null)
        setQuizLevel(options?.level ?? null)
        setLearnTopicId(null)
      } else if (nextPanel === 'learn') {
        setLearnTopicId(options?.topicId ?? null)
        setQuizTopicId(null)
        setQuizLevel(null)
      } else if (nextPanel === 'review') {
        setReviewFilterTopicId(options?.topicId ?? null)
        setQuizTopicId(null)
        setQuizLevel(null)
        setLearnTopicId(null)
      } else {
        setReviewFilterTopicId(null)
        setQuizTopicId(null)
        setQuizLevel(null)
        setLearnTopicId(null)
      }
      setPanel(nextPanel)
      if (nextPanel === 'dashboard') void refreshDashboard()
    },
    [refreshDashboard],
  )

  const closePanel = useCallback(() => setPanel(null), [])

  const setActiveDoc = useCallback((id: string) => setActiveDocId(id), [])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
  }, [])

  const activeDocument = useMemo(
    () => documents.find((doc) => doc.id === activeDocId) ?? null,
    [documents, activeDocId],
  )

  const value = useMemo<AppContextValue>(
    () => ({
      configured: isSupabaseConfigured,
      session,
      userId,
      authLoading,
      documents,
      activeDocId,
      activeDocument,
      topics,
      topicStats,
      topicLevels,
      recommendations,
      misconceptions,
      roadmap,
      dashboard,
      dashboardLoading,
      panel,
      quizTopicId,
      quizLevel,
      learnTopicId,
      reviewFilterTopicId,
      setReviewFilterTopicId,
      noteReads,
      openPanel,
      closePanel,
      setActiveDoc,
      signOut,
      addToast,
      dismissToast,
      refreshDocuments,
      refreshTopics,
      refreshNotesMeta,
      refreshStats,
      refreshRoadmap,
      refreshDashboard,
      refreshAll,
      refreshLevels,
      refreshRecommendations,
      refreshMisconceptions,
      dismissMisconception,
      backfillDocument,
      deleteDocument,
    }),
    [
      session,
      userId,
      authLoading,
      documents,
      activeDocId,
      activeDocument,
      topics,
      topicStats,
      topicLevels,
      recommendations,
      misconceptions,
      roadmap,
      dashboard,
      dashboardLoading,
      panel,
      quizTopicId,
      quizLevel,
      learnTopicId,
      reviewFilterTopicId,
      setReviewFilterTopicId,
      noteReads,
      openPanel,
      closePanel,
      setActiveDoc,
      signOut,
      addToast,
      dismissToast,
      refreshDocuments,
      refreshTopics,
      refreshNotesMeta,
      refreshStats,
      refreshRoadmap,
      refreshDashboard,
      refreshAll,
      refreshLevels,
      refreshRecommendations,
      refreshMisconceptions,
      dismissMisconception,
      backfillDocument,
      deleteDocument,
    ],
  )

  return (
    <AppContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </AppContext.Provider>
  )
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext)
  if (!context) throw new Error('useApp must be used within AppProvider')
  return context
}
