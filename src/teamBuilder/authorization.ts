import { timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from 'express'

// Only the Koishi-facing API uses this secret. The native server has its own token.
export const authorizeTeamClient: RequestHandler = (req, res, next) => {
    const token = process.env.TEAM_BUILDER_TOKEN?.trim()
    if (!token) return next()
    const expected = Buffer.from(`Bearer ${token}`)
    const actual = Buffer.from(req.get('Authorization') ?? '')
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return next()
    res.status(401).json({ status: 'error', message: '组队接口鉴权失败' })
}
