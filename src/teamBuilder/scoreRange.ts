import { Server } from '@/types/Server'
import { CalculationError, type OptimizerResult } from './client'
import { checkedItems, lineupCards, selectedAreaItemBonuses, verify, verifyLineup, type preparePayload } from './dataPrepare'
import { missionSupport } from './ptMaximize'
import type { SongSelection } from './types'

interface RangeRequest {
    currentPt: number
    targetTotalPt: number
    autoBaseMultiplier?: number
    missionSupportPtBonus?: number
}
export interface ScoreRangeResult {
    eventType: string
    targetDeltaPt: number
    teamCardIds: number[]
    items: OptimizerResult['items']
    totalStat: number
    pointBonusBasisPoints: number
    playCount: number
    totalFireCost: number
    plays: (SongSelection & { score: number, pt: number, count: number, fireMultiplier: number })[]
}

const fireCosts = new Map([[1, 0], [5, 1], [10, 2], [15, 3]])
const nonnegative = (value: number) => Number.isSafeInteger(value) && value >= 0

export function defaultAutoBaseMultiplier(server: Server | string): 0.5 | 0.75 {
    return server === Server.jp || server === 'jp' ? 0.75 : 0.5
}

export function scoreRangeRequest(
    eventType: string,
    server: Server,
    input: Record<string, unknown> = {},
    supportBand?: number,
) {
    const currentPt = input.currentPt as number
    const targetTotalPt = input.targetTotalPt as number
    if (!nonnegative(currentPt) || !nonnegative(targetTotalPt)) {
        throw new CalculationError('当前 PT 和目标总 PT 应为非负整数。')
    }
    if (targetTotalPt <= currentPt) {
        throw new CalculationError('目标总 PT 应高于当前 PT。')
    }
    const autoBaseMultiplier = input.autoBaseMultiplier as number | undefined
    if (autoBaseMultiplier !== undefined && autoBaseMultiplier !== 0.5 && autoBaseMultiplier !== 0.75) {
        throw new CalculationError('Auto 倍率仅支持 0.5 或 0.75。')
    }
    const maxResults = input.maxResults as number | undefined
    if (maxResults !== undefined && (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 50)) {
        throw new CalculationError('返回方案数量应为 1 至 50 之间的整数。')
    }
    const missionSupportPtBonus = missionSupport(eventType, supportBand, input.missionSupportPtBonus as number | undefined)
    return {
        kernel: {
            eventType,
            currentPt,
            targetTotalPt,
            ...(autoBaseMultiplier !== undefined && { autoBaseMultiplier }),
            ...(missionSupportPtBonus !== undefined && { missionSupportPtBonus }),
            ...(maxResults !== undefined && { maxResults }),
        },
        display: {
            currentPt,
            targetTotalPt,
            autoBaseMultiplier: autoBaseMultiplier ?? defaultAutoBaseMultiplier(server),
            missionSupportPtBonus,
        },
    }
}

export function adaptScoreRange(payload: Awaited<ReturnType<typeof preparePayload>>, request: RangeRequest,
    results: ScoreRangeResult[], supportBand?: number) {
    const { player, eventId, server, event } = payload
    const { currentPt, targetTotalPt, missionSupportPtBonus } = request
    const delta = targetTotalPt - currentPt
    verify(Array.isArray(results) && nonnegative(currentPt) && nonnegative(targetTotalPt) && delta >= 0)
    // Each plan is an alternative, not another team that must use different cards.
    const plans = results.slice(0, 3).map(plan => {
        verify(plan?.eventType === event.eventType && plan.targetDeltaPt === delta && nonnegative(plan.totalStat) &&
            nonnegative(plan.pointBonusBasisPoints) && Array.isArray(plan.plays) && plan.plays.length > 0)
        const ids = plan.teamCardIds
        verifyLineup(payload, ids)
        let count = 0, fire = 0, points = 0
        const plays = plan.plays.map(play => {
            const cost = fireCosts.get(play?.fireMultiplier)
            verify(cost != null && (payload.songs as Record<number, { difficulty?: Record<number, unknown> }>)[play.songId]?.difficulty?.[play.difficulty] != null &&
                nonnegative(play.score) && nonnegative(play.pt) && Number.isSafeInteger(play.count) && play.count > 0)
            count += play.count
            fire += cost * play.count
            points += play.pt * play.count
            return { ...play, cost }
        })
        verify(count === plan.playCount && fire === plan.totalFireCost && points === delta)
        return {
            team: lineupCards(player.cardList, ids), item: checkedItems(plan.items),
            itemBonuses: selectedAreaItemBonuses(payload, plan.items),
            totalStat: plan.totalStat, bonus: plan.pointBonusBasisPoints / 100, count, fire, plays,
        }
    })
    return {
        eventId, eventType: event.eventType, server, currentPt, targetTotalPt, delta, plans, missionSupportPtBonus,
        autoBaseMultiplier: request.autoBaseMultiplier ?? defaultAutoBaseMultiplier(server),
        customSongs: payload.charts.length > 0,
        supportBand: event.eventType === 'mission_live' ? supportBand : undefined,
    }
}

export type ScoreRangeDisplay = ReturnType<typeof adaptScoreRange>
