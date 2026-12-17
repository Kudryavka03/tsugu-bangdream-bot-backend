import type { OptimizerResult } from './client'
import { checkedItems, lineupCards, verify, verifyLineup, type preparePayload } from './dataPrepare'
import type { SongSelection } from './types'

interface RangeRequest { currentPt: number, targetTotalPt: number, missionSupportPtBonus?: number }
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

export function adaptScoreRange(payload: Awaited<ReturnType<typeof preparePayload>>, request: RangeRequest,
    results: ScoreRangeResult[], supportBand?: number) {
    const { player, eventId, server, event } = payload
    const { currentPt, targetTotalPt, missionSupportPtBonus } = request
    const songs = player.eventSongs[eventId]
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
            verify(cost != null && songs.some(s => s.songId === play.songId && s.difficulty === play.difficulty) &&
                nonnegative(play.score) && nonnegative(play.pt) && Number.isSafeInteger(play.count) && play.count > 0)
            count += play.count
            fire += cost * play.count
            points += play.pt * play.count
            return { ...play, cost }
        })
        verify(count === plan.playCount && fire === plan.totalFireCost && points === delta)
        return {
            team: lineupCards(player.cardList, ids), item: checkedItems(plan.items),
            totalStat: plan.totalStat, bonus: plan.pointBonusBasisPoints / 100, count, fire, plays,
        }
    })
    return { eventId, server, currentPt, targetTotalPt, delta, plans, missionSupportPtBonus,
        supportBand: event.eventType === 'mission_live' ? supportBand : undefined }
}

export type ScoreRangeDisplay = ReturnType<typeof adaptScoreRange>
