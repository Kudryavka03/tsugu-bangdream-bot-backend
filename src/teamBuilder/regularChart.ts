import { CalculationError } from './client'
import type { TeamRun } from './teamRun'
import type { RegularPage, RegularRow } from './timingTypes'

interface Node {
    beat: number
    lane: number
    hidden?: boolean
    skill?: boolean
    charge?: boolean
    flick?: boolean
    direction?: 'Left' | 'Right'
    width?: number
}

export interface ChartEvent extends Partial<Node> {
    type: string
    bpm?: number
    data?: string
    connections?: Node[]
    curveControls?: { beat: number, lane: number, position?: 'Front' | 'Back' }[]
}

// The note positions, hidden slide bends and beat grid share one tempo map.
export function chartClock(chart: ChartEvent[]) {
    const tempos = chart.filter(e => e.type === 'BPM' && e.bpm > 0 && Number.isFinite(e.beat))
        .map(e => ({ beat: e.beat, bpm: e.bpm, time: 0 })).sort((a, b) => a.beat - b.beat)
    for (let i = 1; i < tempos.length; i++) {
        const a = tempos[i - 1], b = tempos[i]
        b.time = a.time + (b.beat - a.beat) * (60 / a.bpm)
    }
    const at = (beat: number) => {
        let lo = 0, hi = tempos.length
        while (lo + 1 < hi) {
            const i = (lo + hi) >> 1
            if (tempos[i].beat <= beat) lo = i
            else hi = i
        }
        const p = tempos[lo]
        return p.time + 60 / p.bpm * (beat - p.beat)
    }
    return { tempos, at }
}

function visibleNotes(chart: ChartEvent[]) {
    const points: Array<{ node: Partial<Node>, visualType: string }> = []
    for (const event of chart) {
        if (event.type === 'Long' || event.type === 'Slide') {
            const nodes = event.connections ?? []
            nodes.forEach((node, i) => {
                if (!node.hidden) points.push({ node, visualType: i === 0 || i === nodes.length - 1 ? 'hold' : 'slide-middle' })
            })
        } else if (event.type === 'Single' || event.type === 'Directional') {
            points.push({ node: event, visualType: 'tap' })
        }
    }
    return points
}

// Mirror the core's STANDARD Ideal60SkillScheduler for visual coverage only.
// Never derive regular scores or probabilities from an optimized replay.
function skillBands(rows: RegularRow[], durations: number[]) {
    const bands: RegularPage['skills'] = []
    if (durations.some(d => !Number.isFinite(d) || d <= 0)) return bands
    let lastEnd = -Infinity
    for (const row of rows) {
        if (!row.trigger) continue
        const trigger = Math.ceil(row.time * 60 - 1e-9)
        const queued = trigger <= lastEnd + 46
        const first = queued ? lastEnd + 48 : trigger + 1
        lastEnd = first + Math.round(durations[row.trigger - 1] * 60)
        const start = queued ? (first - 1) / 60 : row.time
        const end = lastEnd / 60
        bands.push({ index: row.trigger, start, end, note: row.number })
        // The trigger scores before activation. Other simultaneous notes
        // can benefit immediately. A queued window opens strictly after start.
        for (let i = row.number; i < rows.length && rows[i].time <= end; i++) {
            if (!queued || rows[i].time > start) rows[i].skill = row.trigger
        }
    }
    return bands
}

export function regularPage(run: Pick<TeamRun, 'payload' | 'result'>, position: number, songName: string, calculationId?: string): RegularPage {
    const { payload, result } = run
    const index = position - 1
    const song = result.songs[index]
    const chart = payload.charts[index]
    if (result.hitTiming || !song?.teamOrder || !chart || chart.songId !== song.songId ||
        chart.difficulty !== song.difficulty || !Array.isArray(chart.data)) {
        throw new CalculationError('正常击打方案缺少谱面或站位信息，请重新计算。', 502)
    }
    const { tempos, at } = chartClock(chart.data)
    const points = visibleNotes(chart.data)
    if (!tempos.length || !points.length) throw new CalculationError('缺少谱面速度或按键数据。', 502)
    const initialCombo = payload.charts.slice(0, index).reduce((sum, c) => sum + visibleNotes(c.data).length, 0)
    // Normal scoring orders skill notes first within the native 1 ms tolerance.
    const ordered = points.map(p => ({ ...p, time: at(p.node.beat) })).sort((a, b) =>
        Math.abs(a.time - b.time) > 0.001 ? a.time - b.time : Number(!!b.node.skill) - Number(!!a.node.skill))
    let trigger = 0
    const allRows = ordered.map(({ node, visualType, time }, i): RegularRow => ({
        number: i + 1, combo: initialCombo + i + 1, time, lane: node.lane + 1,
        visualType: node.direction ? 'directional' : node.flick ? 'flick' : visualType,
        kind: node.direction ? '定向滑键' : node.flick ? '滑键' : visualType === 'tap' ? '单键' : '长键',
        direction: node.direction, width: node.width, trigger: node.skill ? ++trigger : undefined,
    }))
    const durations = [...song.teamOrder.skillOrderCardIds, song.captainCardId].map(id => {
        const skill = payload.skills[payload.cards[id].skillId]
        return skill?.duration?.[(payload.player.cardList[id].skillLevel ?? 1) - 1]
    })
    const scoreBefore = result.songs.slice(0, index).reduce((sum, previous) => sum + previous.score, 0)
    return {
        normal: true, calculationId, eventId: result.eventId, song: position, songCount: result.songs.length,
        songId: song.songId, songName, difficulty: ['EASY', 'NORMAL', 'HARD', 'EXPERT', 'SPECIAL'][song.difficulty],
        initialCombo, endCombo: initialCombo + allRows.length, scoreBefore, score: song.score,
        scoreAfter: scoreBefore + song.score, totalScore: result.totalScore,
        allRows, connections: [], skills: trigger === durations.length ? skillBands(allRows, durations) : [],
    }
}
