import type { TeamMode } from '../api/teamBuilder'
import { deckTimingNotice, normalHitNotice, scoreTimingNotice, timingTimeoutNotice } from './teamTiming'

type Row = Record<string, unknown>

const difficulties = ['EZ', 'NM', 'HD', 'EX', 'SP']
const variants = new Map([
    ['solo', '自由演出'], ['versus', '对邦'], ['challenge_cp', '挑战演出'],
    ['cooperative', '协力'], ['festival', '5v5'], ['medley', '组曲'],
])
const fireCosts = new Map([[1, 0], [5, 1], [10, 2], [15, 3]])

function requireResult(valid: unknown): asserts valid {
    if (!valid) throw new Error('Invalid team result')
}

function row(value: unknown): Row {
    requireResult(value && typeof value === 'object' && !Array.isArray(value))
    return value as Row
}

function rows(value: unknown) {
    requireResult(Array.isArray(value) && value.length > 0)
    return value.map(row)
}

function integer(value: unknown, min = 0) {
    requireResult(typeof value === 'number' && Number.isSafeInteger(value) && value >= min)
    return value
}

function average(value: unknown) {
    const { ptSum, sampleCount } = row(value)
    return Number((integer(ptSum) / integer(sampleCount, 1)).toFixed(2))
}

function songLabel(song: Row) {
    const diff = difficulties[integer(song.difficulty)]
    requireResult(diff)
    return `#${integer(song.songId, 1)} ${diff}`
}

function cards(value: unknown) {
    requireResult(Array.isArray(value) && value.length === 5 && new Set(value).size === 5)
    return value.map(id => integer(id, 1))
}

function equipment(value: unknown, optional = false) {
    const { band, attribute, magazine } = row(value)
    requireResult((optional && band == null) || (typeof band === 'string' && /^\d+(,\d+)*$/.test(band)))
    requireResult((optional && attribute == null) || (typeof attribute === 'string' && (attribute === '~all' ||
        attribute.split(',').every(key => ['cool', 'pure', 'happy', 'powerful'].includes(key)))))
    requireResult((optional && magazine == null) || (typeof magazine === 'string' && ['visual', 'technique', 'performance'].includes(magazine)))
    return [band, attribute, magazine].map(item => item ?? '未装备').join('/')
}

function placement(team: Row, recommendation?: unknown) {
    const members = cards(team.teamCardIds)
    const captain = integer(team.captainCardId, 1)
    requireResult(members.includes(captain))
    if (recommendation != null) {
        const ids = cards(recommendation)
        requireResult(ids[2] === captain && ids.every(id => members.includes(id)))
        return ids
    }
    // In cooperative lives the other four slots are interchangeable.
    const ids = members.filter(id => id !== captain)
    ids.splice(2, 0, captain)
    return ids
}

function parameters(teams: number[][], items: unknown) {
    requireResult(new Set(teams.flat()).size === teams.length * 5)
    return `站位（从左到右）和道具（乐队/属性/杂志）\n--cards ${teams.map(ids => ids.join(',')).join('|')} --items ${equipment(items)}`
}

function scoreResult(result: Row, songs: Row[], uncertain: boolean) {
    const timed = !!result.hitTiming
    const timedOut = result.timedOut === true
    const selectionTimedOut = timedOut && result.timeoutStage !== 'timing'
    const fixedCards = timed && result.solver === 'fixedMainDeck'
    const original = fixedCards && result.mainDeck != null ? cards(row(result.mainDeck).cardIds) : undefined
    const metrics = result.metrics != null ? row(result.metrics).medley : null
    const selectedTeams = timed && result.solver === 'timingSelectedTeams'
    const approximate = uncertain || result.solver === 'seed' || String(result.solver).startsWith('randomBucket') ||
        (timed && row(result.hitTiming).complete === false) ||
        (metrics != null && row(metrics).solverQuality === 'approximate')
    const label = timed ? '击打优化 · ' : ''
    const lines = [
        `活动 ${integer(result.eventId)} · ${label}${selectedTeams || approximate || timedOut ? '方案总分' : '最高总分'} ${integer(result.totalScore)} · 综合力 ${integer(result.totalStat)}`,
    ]
    if (selectionTimedOut) {
        lines.push('组曲计算超时，已返回目前找到的最佳队伍。' + (uncertain ? '' : '未确认全局最优。'))
    }
    if (timed) lines.push(fixedCards ? deckTimingNotice : scoreTimingNotice)
    else lines.push(timedOut && result.timeoutStage === 'timing' ? timingTimeoutNotice : normalHitNotice)
    const timing = timed ? row(result.hitTiming) : undefined
    let cumulative = 0
    const teams = songs.map((song, i) => {
        const order = row(song.teamOrder)
        if (fixedCards) requireResult(order.recommendedTeamCardIds != null)
        const positions = placement(song, order.recommendedTeamCardIds)
        const slots = cards(order.skillOrderCardIds).map(id => positions.indexOf(id) + 1)
        requireResult(slots.every(Boolean))
        slots.push(3) // Sixth activation is always the captain.
        const paths = integer(order.maxScorePathCount, 1)
        const total = integer(order.totalPathCount, 1)
        requireResult(paths <= total)
        const chance = `${(100 * paths / total).toFixed(2)}%`
        const changed = original && positions.some((id, slot) => id !== original[slot])
        const probability = timed ? `${paths}/${total}（${chance}）` : chance
        const score = integer(song.score)
        cumulative += score
        const progress = songs.length === 3 ? ` · 累计 ${cumulative}` : ''
        lines.push(`${songLabel(song)} · ${score} 分${progress} · 队长 ${positions[2]}`,
            `技能位 ${slots.join(timed ? '>' : '→')} · 最高分概率 ${probability}`)
        if (fixedCards) {
            lines.push('推荐站位（从左到右） ' + positions.join('、'))
            if (changed && song.originalPlacement != null) {
                const prior = row(song.originalPlacement)
                const priorScore = integer(prior.score)
                const priorPaths = integer(prior.maxScorePathCount, 1)
                const priorTotal = integer(prior.totalPathCount, 1)
                requireResult(priorPaths <= priorTotal)
                // A deterministic tie-break alone is not an improvement.
                if (score > priorScore || (score === priorScore && paths * priorTotal > priorPaths * total)) {
                    lines.push('您资料卡中的站位非最优，建议按照上述卡牌顺序摆放。')
                }
            }
        }
        if (Array.isArray(timing?.songs) && timing.songs[i]) {
            const replay = row(row(timing.songs[i]).result)
            const fps = integer(timing.fps, 1)
            const starts = rows(replay.skillEvents).filter(event => event.kind === 'start')
            if (starts.length) lines.push(`技能生效（秒） ${starts.map(e => (integer(e.firstInputFrame) / fps).toFixed(2)).join(' / ')}`)
        }
        return positions
    })
    if (approximate && !uncertain && !selectionTimedOut) lines.push('本次未确认全局最优，可能存在更高分的队伍。')
    if (fixedCards) {
        // Every chart can have a different layout of the same five cards.
        // Old servers omit the original layout, so never infer a warning.
        const members = original ?? teams[0]
        requireResult(teams.every(ids => ids.every(id => members.includes(id))))
        lines.push('区域道具（乐队/属性/杂志） ' + equipment(result.items, true))
    } else {
        lines.push(parameters(teams, result.items))
    }
    return lines
}

function scenarioLabel(result: Row, supportBand?: number) {
    const scenario = row(result.scenario ?? {})
    if (scenario.versus != null) return ` · 第 ${integer(row(scenario.versus).teamRank) + 1} 名`
    if (scenario.festival != null) {
        const { teamRank, won } = row(scenario.festival)
        requireResult(typeof won === 'boolean')
        return ` · ${won ? '胜' : '负'} · 第 ${integer(teamRank) + 1} 名`
    }
    if (scenario.missionSupportPtBonus != null) {
        const bonus = integer(scenario.missionSupportPtBonus)
        if (supportBand === undefined) return ` · 支援 +${bonus} PT`
        requireResult(Math.floor(supportBand / 3000) === bonus)
        return ` · 支援乐队综合力 ${supportBand}（+${bonus} PT）`
    }
    return ''
}

function ptResult(result: Row, songs: Row[], evaluate: boolean, supportBand?: number) {
    const medley = result.medley != null
    const teams = medley ? rows(row(result.medley).teams) : [row(result.team)]
    requireResult(teams.length === songs.length)
    const summary = row(medley ? result.medley : teams[0].evaluation)
    const variant = variants.get(String(result.liveVariant)) ?? (medley ? '组曲' : '单曲')
    const auto = result.scoreMode != null && row(result.scoreMode).mode === 'auto'
    const lines = [
        `活动 ${integer(result.eventId)} · ${variant}${scenarioLabel(result, supportBand)} · ${evaluate ? '指定队伍' : '推荐队伍'}${auto ? ' · Auto' : ''}`,
        `基础 PT 期望 ${average(summary.averagePt)}（${integer(summary.minPt)}–${integer(summary.maxPt)}）`,
    ]
    if (result.rewards != null) {
        lines.push(rows(result.rewards).map(({ label, pt }) => {
            requireResult(typeof label === 'string' && /^(每曲 )?\d+ (火|CP)$/.test(label))
            return `${label} ${integer(pt)} PT`
        }).join(' · '))
    }
    const scenario = row(result.scenario ?? {})
    if (scenario.cooperative != null) {
        const { teammates, leaderSelection } = row(scenario.cooperative)
        const leader = row(leaderSelection ?? {})
        const name = leader.mode === 'specified' ? (leader.playerIndex ? `队友 ${integer(leader.playerIndex)}` : '自己')
            : leader.mode === 'random' ? '随机' : '最高综合力'
        const mates = (Array.isArray(teammates) ? rows(teammates) : [row(teammates)]).map(mate => {
            requireResult(typeof mate.leaderScoreUp === 'number' && typeof mate.leaderSkillDuration === 'number')
            return `${integer(mate.expectedStat)}/${Number((mate.leaderScoreUp * 100).toFixed(2))}%/${mate.leaderSkillDuration}秒`
        })
        lines.push(`最低综合力 ${integer(scenario.minimumPersonalStat ?? 0)} · 协力队长：${name} · 队友：${mates.join(' | ')}`)
    }
    if (summary.averageCpGain != null) lines.push(`平均获得 ${average(summary.averageCpGain)} CP`)
    if (summary.challengeCpCost != null) lines.push(`消耗 ${integer(summary.challengeCpCost)} CP`)
    if (medley && summary.totalStat != null) lines.push(`总综合力 ${integer(summary.totalStat)}`)
    if (medley && typeof summary.totalScoreSum === 'number') lines.push(`平均总分 ${Math.round(summary.totalScoreSum / integer(summary.sampleCount, 1))}`)
    const positions = teams.map((team, index) => {
        const recommendation = medley ? team.recommendedTeamCardIds : summary.recommendedTeamCardIds
        const ids = placement(team, evaluate ? undefined : recommendation)
        const dist = row(medley ? team.scoreDistribution : summary.scoreDistribution)
        const bonus = team.pointBonusBasisPoints ? ` · 加成 +${integer(team.pointBonusBasisPoints) / 100}%` : ''
        const mean = dist.scoreSum == null ? '' : ` · 平均分 ${Math.round(integer(dist.scoreSum) / integer(dist.sampleCount, 1))}`
        lines.push(`${songLabel(songs[index])} · 队长 ${ids[2]} · 综合力 ${integer(team.totalStat)}${bonus}`,
            `分数 ${integer(dist.minScore)}–${integer(dist.maxScore)}${mean}`)
        return ids
    })
    lines.push(parameters(positions, teams[0].items))
    return lines
}

function rangeResult(data: unknown, autoBaseMultiplier?: number) {
    requireResult(Array.isArray(data))
    if (!data.length) return '当前活动和卡池没有可用的控分方案，请检查卡池、Auto 倍率或目标 PT。'
    const lines = [`Auto 控分${autoBaseMultiplier ? `（×${autoBaseMultiplier}）` : ''} · 还需 ${integer(row(data[0]).targetDeltaPt)} PT，请按卡牌顺序从左到右摆放。`]
    for (const [i, value] of data.slice(0, 3).entries()) {
        const plan = row(value)
        const bonus = typeof plan.pointBonusBasisPoints === 'number' && Number.isSafeInteger(plan.pointBonusBasisPoints) && plan.pointBonusBasisPoints > 0
            ? ` · 活动 PT 加成 +${plan.pointBonusBasisPoints / 100}%` : ''
        lines.push(`方案 ${i + 1} · ${integer(plan.playCount, 1)} 局 · 共 ${integer(plan.totalFireCost)} 火 · 综合力 ${integer(plan.totalStat)}${bonus}`,
            `卡牌 ${cards(plan.teamCardIds).join(',')} · 道具 ${equipment(plan.items)}`)
        for (const play of rows(plan.plays)) {
            const cost = fireCosts.get(integer(play.fireMultiplier))
            requireResult(cost != null)
            lines.push(`${songLabel(play)} · 每局 ${cost} 火、${integer(play.pt)} PT × ${integer(play.count, 1)} 局`)
        }
    }
    return lines.join('\n')
}

export function formatTeamResult(mode: TeamMode, data: unknown, supportBand?: number, autoBaseMultiplier?: number): string {
    try {
        if (mode === 'score-range') return rangeResult(data, autoBaseMultiplier)
        const result = row(data)
        const songs = rows(result.songs)
        requireResult(songs.length === (result.eventType === 'medley' ? 3 : 1))
        const notices = result.skillQueueNotices
        const queued = Array.isArray(notices) && notices.length > 0
        const uncertain = queued && mode !== 'pt-evaluate' && notices.some(n => row(n).searchMayBeSuboptimal)
        const lines = mode === 'maximize' ? scoreResult(result, songs, uncertain) : ptResult(result, songs, mode === 'pt-evaluate', supportBand)
        if (queued) lines.unshift(uncertain ? '技能连锁排队可能影响搜索结果，未确认全局最优。' : '已计入技能排队导致的延后触发。')
        return lines.join('\n')
    } catch {
        return '组队计算结果不完整，请检查后端版本或稍后重试。'
    }
}
