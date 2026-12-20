import { CalculationError, requestCalculation, type OptimizerResult } from './client'
import { checkedItems, lineupCards, selectedAreaItemBonuses, verify, verifyLineup, type preparePayload } from './dataPrepare'
import { ptLiveVariants, type SkillQueueNotice, type SongSelection } from './types'

type Payload = Awaited<ReturnType<typeof preparePayload>>
type Teammate = { expectedStat: number, leaderScoreUp: number, leaderSkillDuration: number }
interface PtOptions {
    liveVariant?: string
    minimumPersonalStat?: number
    missionSupportPtBonus?: number
    cooperative?: {
        teammates?: Teammate | Teammate[]
        leaderSelection?: { mode: 'max_stat' | 'random' | 'specified', playerIndex?: number }
    }
    versus?: { teamRank: number }
    festival?: { teamRank: number, won: boolean }
}

const variantNames = new Map([
    ['solo', '自由'], ['cooperative', '协力'], ['challenge_cp', 'CP'],
    ['versus', '对邦'], ['festival', '5v5'], ['medley', '组曲'],
])

// The editor accepts PT, whereas the game displays an integer support-band power.
// Keep the actual input for the report: e.g. 282999 cannot be recovered from +94 PT.
export function missionSupport(eventType: string, supportBand?: number, bonus?: number) {
    if (eventType !== 'mission_live') return undefined
    if (supportBand !== undefined) {
        if (!Number.isSafeInteger(supportBand) || supportBand < 0 || supportBand > 10000000) {
            throw new CalculationError('支援乐队综合力应为 0 至 10000000 之间的整数。')
        }
        const pt = Math.floor(supportBand / 3000)
        if (bonus !== undefined && bonus !== pt) throw new CalculationError('支援乐队综合力与支援 PT 加成不一致。')
        return pt
    }
    if (!Number.isSafeInteger(bonus) || bonus < 0) {
        throw new CalculationError('任务 LIVE 需要活动支援乐队综合力。请在原指令后加「--support 282999」或「支援282999」，数字换成游戏内的实际值。')
    }
    return bonus
}

// The web editor has example values. Never substitute them for an actual party.
export function requireTeammates(input: PtOptions['cooperative']) {
    const mates = input?.teammates
    const valid = (m: Teammate) => Number.isInteger(m?.expectedStat) && m.expectedStat >= 0 && m.expectedStat <= 2147483647 &&
        Number.isFinite(m.leaderScoreUp) && m.leaderScoreUp >= 0 && Number.isFinite(m.leaderSkillDuration) && m.leaderSkillDuration >= 0
    if (Array.isArray(mates) ? mates.length !== 4 || !mates.every(valid) : !valid(mates)) {
        throw new CalculationError('协力演出必须提供队友参数。请选择四人统一填写，或分别填写四位队友的综合力、队长加分和技能时长。')
    }
    return mates
}

// Match createDefaultPtMaximizeConfig / readPtMaximizeRequest in the web editor.
// Only the saved or temporary selections may supply eventType and songs.
export function ptMaximizeRequest(
    eventType: string,
    songs: SongSelection[],
    options: PtOptions = {},
    supportBand?: number,
    defaults?: { liveVariant?: string, minimumPersonalStat?: number },
) {
    const variants = ptLiveVariants.get(eventType)
    if (!variants) throw new CalculationError('该活动不支持 PT 最大化。')
    const liveVariant = options.liveVariant ?? defaults?.liveVariant ?? variants[0]
    if (!variants.includes(liveVariant)) {
        throw new CalculationError(`本活动的演出模式仅支持：${variants.map(v => variantNames.get(v)).join('、')}。`)
    }
    if (liveVariant !== 'cooperative' && (options.minimumPersonalStat != null || options.cooperative != null)) {
        throw new CalculationError('最低综合力、队友和队长选择仅适用于协力演出。')
    }
    if ((options.versus && liveVariant !== 'versus') || (options.festival && liveVariant !== 'festival')) {
        throw new CalculationError('名次或胜负参数与演出模式不符。')
    }
    const request = { eventType, liveVariant, songs, missionSupportPtBonus: missionSupport(eventType, supportBand, options.missionSupportPtBonus) }
    switch (liveVariant) {
        case 'cooperative': {
            const minimumPersonalStat = options.minimumPersonalStat ??
                (defaults && 'minimumPersonalStat' in defaults ? defaults.minimumPersonalStat : 290000)
            return {
                ...request,
                ...(minimumPersonalStat !== undefined && { minimumPersonalStat }),
                cooperative: {
                    teammates: requireTeammates(options.cooperative),
                    leaderSelection: options.cooperative?.leaderSelection ?? { mode: 'max_stat' },
                },
            }
        }
        case 'versus': return { ...request, versus: { teamRank: options.versus?.teamRank ?? 0 } }
        case 'festival': return { ...request, festival: { teamRank: options.festival?.teamRank ?? 0, won: options.festival?.won ?? true } }
        default: return request
    }
}

type Average = { ptSum: number, sampleCount: number }
type PtSummary = { averagePt: Average, minPt: number, maxPt: number }
type Distribution = {
    recommendedTeamCardIds?: number[]
    scoreDistribution: { minScore: number, maxScore: number, scoreSum: number, sampleCount: number }
}
type PtTeam = { teamCardIds: number[], captainCardId: number, totalStat: number, items: OptimizerResult['items'] }
type ScoreMode = { mode: 'manual' } | { mode: 'auto', baseMultiplier: number }
type SpecifiedTeams = {
    teams: { cardIds: number[], captainCardId: number }[]
    items: PtTeam['items']
    scoreMode?: ScoreMode
}
// Both PT methods return the same distributions. Only evaluation has a fixed layout and score mode.
export interface PtResult {
    eventId: number
    eventType: string
    liveVariant: string
    songs: SongSelection[]
    scenario: PtOptions & { includesFever: boolean }
    scoreMode?: ScoreMode
    team?: PtTeam & {
        pointBonusBasisPoints: number
        evaluation: PtSummary & Distribution & { averageCpGain?: Average, challengeCpCost?: number }
    }
    medley?: PtSummary & { teams: (PtTeam & Distribution)[], totalStat?: number, totalScoreSum: number, sampleCount: number }
    skillQueueNotices?: SkillQueueNotice[]
}

function average(value: Average, multiplier = 1) {
    verify(Number.isSafeInteger(value?.ptSum) && value.ptSum >= 0 && Number.isSafeInteger(value.sampleCount) && value.sampleCount > 0)
    return value.ptSum * multiplier / value.sampleCount
}

// The kernel returns base PT. Scale the unrounded expectation only for display;
// medley uses the joint distribution and the fire cost here is per song.
function ptRewards(variant: string, base: Average, cpGain?: Average) {
    const costs = variant === 'challenge_cp' ? [[200, 1], [400, 2], [800, 4], [1600, 8]]
        : variant === 'medley' ? [[0, 3], [1, 15], [2, 30], [3, 45]]
        : [[0, 1], [1, 5], [2, 10], [3, 15], [10, 40]]
    return costs.map(([cost, multiplier]) => ({
        label: variant === 'challenge_cp' ? `${cost} CP` : `${variant === 'medley' ? '每曲 ' : ''}${cost} 火`,
        pt: Math.round(average(base, multiplier)),
        ...(cpGain && { cp: Number(average(cpGain, multiplier).toFixed(4)) }),
    }))
}

export function adaptPtResult(payload: Payload, liveVariant: string, result: PtResult, supportBand?: number, specified?: SpecifiedTeams) {
    const { eventId, player } = payload
    const songList = player.eventSongs[eventId]
    verify(result?.eventId === eventId && result.eventType === payload.event.eventType && result.liveVariant === liveVariant &&
        result.scenario && typeof result.scenario.includesFever === 'boolean' &&
        Array.isArray(result.songs) && result.songs.length === songList.length &&
        !!result.medley === (liveVariant === 'medley') && !!result.team !== !!result.medley)
    const { medley, team: single } = result
    if (result.eventType === 'mission_live') {
        const bonus = result.scenario.missionSupportPtBonus
        verify(Number.isSafeInteger(bonus) && bonus >= 0 && (supportBand === undefined || Math.floor(supportBand / 3000) === bonus))
    }
    const teams = medley ? medley.teams : [single]
    const summary = medley ?? single.evaluation
    verify(Array.isArray(teams) && teams.length === songList.length && summary)
    const averagePt = average(summary.averagePt)
    verify(Number.isSafeInteger(summary.minPt) && summary.minPt >= 0 && summary.minPt <= averagePt &&
        Number.isSafeInteger(summary.maxPt) && averagePt <= summary.maxPt)
    const items = teams[0]?.items
    const item = checkedItems(items)
    const itemBonuses = selectedAreaItemBonuses(payload, items)
    const scoreMode = specified && result.scoreMode
    if (specified) {
        verify(Array.isArray(specified.teams) && specified.teams.length === teams.length &&
            specified.items?.band === items.band && specified.items.attribute === items.attribute && specified.items.magazine === items.magazine &&
            scoreMode?.mode === (specified.scoreMode?.mode ?? 'manual'))
        if (scoreMode.mode === 'auto') verify(specified.scoreMode?.mode === 'auto' && scoreMode.baseMultiplier === specified.scoreMode.baseMultiplier)
    }
    const used = new Set<number>()
    const distributions = teams.map((t, i) => {
        const s = result.songs[i]
        verify(s?.songId === songList[i].songId && s.difficulty === songList[i].difficulty &&
            t?.items?.band === items.band && t.items.attribute === items.attribute && t.items.magazine === items.magazine &&
            Number.isSafeInteger(t.totalStat) && t.totalStat >= 0)
        verifyLineup(payload, t.teamCardIds, used)
        verify(t.teamCardIds.includes(t.captainCardId))
        const { recommendedTeamCardIds, scoreDistribution: dist } = medley ? medley.teams[i] : single.evaluation
        verify(Number.isSafeInteger(dist?.sampleCount) && dist.sampleCount > 0 && Number.isSafeInteger(dist.scoreSum) &&
            Number.isSafeInteger(dist.minScore) && Number.isSafeInteger(dist.maxScore) &&
            dist.minScore >= 0 && dist.minScore * dist.sampleCount <= dist.scoreSum && dist.scoreSum <= dist.maxScore * dist.sampleCount)
        let positions = recommendedTeamCardIds
        if (specified) {
            const input = specified.teams[i]
            verify(input?.captainCardId === t.captainCardId && input.cardIds?.length === 5 &&
                t.teamCardIds.every((id, j) => id === input.cardIds[j]))
            positions = t.teamCardIds
        } else if (!positions && liveVariant === 'cooperative') {
            positions = t.teamCardIds.filter(id => id !== t.captainCardId)
            positions.splice(2, 0, t.captainCardId)
        }
        verify(Array.isArray(positions) && positions.length === 5 && positions[2] === t.captainCardId &&
            t.teamCardIds.every(id => positions.includes(id)))
        return { positions, minScore: dist.minScore, maxScore: dist.maxScore, averageScore: Math.round(dist.scoreSum / dist.sampleCount) }
    })
    const team = distributions.map(d => lineupCards(player.cardList, d.positions))
    const totalStat = medley ? medley.totalStat : single.totalStat
    if (totalStat != null) verify(Number.isSafeInteger(totalStat) && totalStat >= 0)
    if (single) verify(Number.isSafeInteger(single.pointBonusBasisPoints) && single.pointBonusBasisPoints >= 0)
    if (medley) verify(Number.isSafeInteger(medley.sampleCount) && medley.sampleCount > 0 && Number.isFinite(medley.totalScoreSum))
    const averageScore = medley ? Math.round(medley.totalScoreSum / medley.sampleCount) : distributions[0].averageScore
    verify(Number.isSafeInteger(averageScore) && averageScore >= 0)
    const notices = result.skillQueueNotices ?? []
    verify(Array.isArray(notices) && notices.every(n => songList.some(s => s.songId === n?.songId && s.difficulty === n.difficulty)))
    return {
        eventId, server: payload.server, songList, team, capital: team.map(cards => cards[2]), item, itemBonuses,
        stat: teams.map(t => t.totalStat), totalStat,
        skillQueueNotices: notices, distributions, averageScore, averagePt, minPt: summary.minPt, maxPt: summary.maxPt,
        bonus: single ? single.pointBonusBasisPoints / 100 : undefined,
        variant: variantNames.get(liveVariant), scenario: result.scenario, scoreMode,
        supportBand: result.eventType === 'mission_live' ? supportBand : undefined,
        rewards: ptRewards(liveVariant, summary.averagePt, single?.evaluation.averageCpGain),
    }
}

export type PtDisplay = ReturnType<typeof adaptPtResult>

export async function calculatePtTeam(payload: Payload, request: PtOptions & { liveVariant: string, eventType: string, songs: SongSelection[] },
    { deadline, supportBand }: { deadline?: number, supportBand?: number }) {
    try {
        const result = await requestCalculation({ ...payload, request }, 'pt-maximize', deadline)
        return { result, display: adaptPtResult(payload, request.liveVariant, result, supportBand) }
    } catch (error) {
        if (error instanceof CalculationError && /no valid PT-maximizing team/i.test(error.message)) {
            throw new CalculationError(request.minimumPersonalStat > 0
                ? `未找到综合力达到 ${request.minimumPersonalStat} 的队伍。请降低 --min-stat，或用 --min-stat 0 取消限制。`
                : '没有找到可用的 PT 队伍，请检查卡池和区域道具。')
        }
        throw error
    }
}
