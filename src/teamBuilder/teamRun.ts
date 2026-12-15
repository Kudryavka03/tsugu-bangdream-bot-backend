import { CalculationError, hasStandardBaseline, teamDeadline, requestCalculation, type OptimizerResult } from './client'
import { adaptResult } from './dataPrepare'
import { createTimingPlan, type TimingPlan } from './timingPlan'

type Payload = TimingPlan['payload']
export interface TeamRun {
    payload: Payload
    result: OptimizerResult
    fps: 60 | 120
}

// Store only the cards that were actually selected. Their growth, character
// bonuses, equipment inventory and all three charts belong to the same run.
export function selectedPayload(payload: Payload, result: OptimizerResult): Payload {
    const ids = result.songs.flatMap(s => s.teamCardIds)
    return {
        ...payload,
        // A timeout can turn a requested timing run into a regular replay.
        ...(result.timedOut && { options: { ...payload.options, hitTiming: !!result.hitTiming } }),
        cards: Object.fromEntries(ids.map(id => [id, payload.cards[id]])),
        player: {
            ...payload.player,
            cardList: Object.fromEntries(ids.map(id => [id, payload.player.cardList[id]])),
        },
    }
}

// A team belongs to a chart slot. Only its internal order may change.
// Old fixed-layout or zero-offset-baseline replays are migrated once on demand.
export function matchesSelection(selection: OptimizerResult, replay: OptimizerResult) {
    const { items } = selection
    return replay.placementRevision === 'canonical-v1' && hasStandardBaseline(replay) &&
        replay.solver === 'timingSelectedTeams' && !replay.mainDeck &&
        replay.eventId === selection.eventId && replay.eventType === selection.eventType &&
        replay.items?.band === items.band && replay.items.attribute === items.attribute &&
        replay.items.magazine === items.magazine && replay.songs?.length === selection.songs.length &&
        selection.songs.every((s, i) => {
            const next = replay.songs[i]
            const layout = next?.teamOrder?.recommendedTeamCardIds
            return layout?.length === 5 && next.songId === s.songId && next.difficulty === s.difficulty &&
                next.captainCardId === layout[2] && s.teamCardIds.every(id => layout.includes(id))
        })
}

export async function timeSelectedTeams(source: Payload, selection: OptimizerResult, deadline?: number) {
    const teams = selection.songs.map(s => s.teamOrder?.recommendedTeamCardIds)
    if (teams.some(team => team?.length !== 5)) {
        throw new CalculationError('原方案缺少站位信息，请重新「开始计算」。', 502)
    }
    const timingTeams = { teams, items: selection.items }
    // The mode belongs solely to team selection. The replay solver receives
    // the same five cards per chart, even when a song occurs more than once.
    const payload = { ...selectedPayload(source, selection), options: { hitTiming: true, solverPreference: 'auto' as const } }
    const result = await requestCalculation({ ...payload, timingTeams }, 'maximize', deadline)
    if (!matchesSelection(selection, result)) {
        throw new CalculationError('击打优化的队伍、道具或站位算法与本次计算不符，请检查计算服务版本。', 502)
    }
    const composition = adaptResult(payload, result)
    const plan = await createTimingPlan(payload, result)
    return { composition, result, plan }
}

export async function calculateTeamRun(payload: Payload, budgetSeconds?: number) {
    // Keep one monotonic deadline for both stages, including single-song teams.
    const deadline = teamDeadline(budgetSeconds)
    const regular = { ...payload, options: { ...payload.options, hitTiming: false } }
    const selection = await requestCalculation(regular, 'maximize', deadline)
    const composition = adaptResult(regular, selection)
    if (!payload.options.hitTiming || selection.timedOut) return { composition, result: selection, plan: undefined }

    // --timing requests a new team and its replay in the same response.
    // /detail instead starts with the selection stored under the run ID.
    let timed: Awaited<ReturnType<typeof timeSelectedTeams>>
    try {
        timed = await timeSelectedTeams(regular, selection, deadline)
    } catch (error) {
        if (!(error instanceof CalculationError) || error.status !== 504) throw error
        const result: OptimizerResult = { ...selection, timedOut: true, timeoutStage: 'timing' }
        return { composition: adaptResult(regular, result), result, plan: undefined }
    }
    timed.composition.approximate = composition.approximate
    if (composition.approximate) {
        timed.result.metrics = { ...timed.result.metrics, medley: { solverQuality: 'approximate' } }
    }
    return timed
}

// The client formats the skill intervals in text mode. Note traces, raw
// input frames and the card pool never need to leave the calculation service.
export function teamTextResult(result: OptimizerResult, plan?: TimingPlan) {
    if (!plan) return result
    const { complete, songs } = plan.result.hitTiming
    return {
        ...result,
        hitTiming: {
            complete, fps: 120,
            songs: songs.map(({ result: { skillEvents } }) => ({ result: { skillEvents } })),
        },
    }
}
