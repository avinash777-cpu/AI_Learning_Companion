import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler, requireUserId, HttpError } from '../lib/http'
import { supabaseAdmin } from '../lib/supabase'
import { computeLevelSnapshots } from '../lib/levels-data'
import { buildRecommendations } from '../lib/recommendations'

export const recommendationsRouter = Router()

recommendationsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const userId = requireUserId(req)
    const documentId =
      typeof req.query.documentId === 'string'
        ? z.string().uuid().parse(req.query.documentId)
        : null
    const snapshots = await computeLevelSnapshots(userId, documentId)
    const now = new Date().toISOString()

    // Due review counts per topic so "Review now (N due)" can be surfaced.
    const { data: dueRows, error: dueError } = await supabaseAdmin
      .from('review_items')
      .select('topic_id')
      .eq('user_id', userId)
      .lte('due_at', now)
    if (dueError) throw new HttpError(500, dueError.message)
    const dueByTopic = new Map<string, number>()
    for (const row of (dueRows ?? []) as { topic_id: string }[]) {
      dueByTopic.set(row.topic_id, (dueByTopic.get(row.topic_id) ?? 0) + 1)
    }

    const recommendations = buildRecommendations(
      snapshots.map((snapshot) => ({
        topicId: snapshot.topicId,
        topicName: snapshot.topicName,
        documentId: snapshot.documentId,
        level: snapshot.level,
        trend: snapshot.trend,
        reason: snapshot.reason,
        statAccuracy: snapshot.statAccuracy,
        answered: snapshot.answered,
        read: snapshot.read,
        openMisconceptions: snapshot.openMisconceptions,
        dueCount: dueByTopic.get(snapshot.topicId) ?? 0,
      })),
      5,
    )
    res.json({ recommendations })
  }),
)
