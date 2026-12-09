import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler, requireUserId } from '../lib/http'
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
      })),
      5,
    )
    res.json({ recommendations })
  }),
)
