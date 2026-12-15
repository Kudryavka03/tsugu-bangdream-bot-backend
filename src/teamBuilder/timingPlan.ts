import { CalculationError, requestCalculation, type OptimizerResult } from './client'
import type { preparePayload } from './dataPrepare'
import type { FramePair, TimingPage, TimingRequest, TimingRow } from './timingTypes'

type Input = Awaited<ReturnType<typeof preparePayload>>
type Range = { noteIndex: number, firstOffset: number, lastOffset: number }
type HistoryEntry = { song: number, ranges: Range[], note?: number }
type SkillEvent = { index: number, kind: string, firstInputFrame?: number, lastInputFrame?: number }
type Witness = {
    songId: number
    difficulty: number
    input: {
        initialCombo: number
        notes: unknown[]
        skills: { score: { high?: number, percent?: number } }[]
        constraints: Array<{ before: number, after: number }>
        nativeTimeRouting?: { targets: unknown[] }
    }
    result: { skillEvents: SkillEvent[], trace: { combo: number }[] }
}
type TimingResult = OptimizerResult & {
    hitTiming: {
        songs: Witness[]
        rangeRestrictions?: { songs: { ranges: Range[] }[] }
    }
}
export interface TimingPlan {
    payload: Input
    result: TimingResult
    history: HistoryEntry[]
    future: HistoryEntry[]
}

type SourceRow = Pick<TimingRow, 'number' | 'lane' | 'kind' | 'visualType' | 'time' | 'direction' | 'width' | 'trigger'> & {
    chartFrame: number
    frame: number
    defaultRange: Omit<Range, 'noteIndex'>
    hit: { activeSkill?: number, judgement: string, raw: string, score: number, combo: number }
}
interface Draft {
    setRanges(ranges: Range[], options: { record: boolean }): boolean
}
interface WebTiming {
    isCompleteTimingResult(result: OptimizerResult): result is TimingResult
    timingChartNoteTypes(song: Witness, raw: unknown): unknown[]
    planNoteRows(song: Witness, result: Witness['result'], types: unknown[]): SourceRow[]
    rawJudgementOffsets(note: unknown, target: unknown, reference: number): TimingPage['windows']
    TimingPlanDraft: new(result: TimingResult, index: number, options: { includeReference: true }) => Draft
    recomputeGlobalTimingPlans(drafts: Draft[], calculate: (ranges: unknown) => Promise<OptimizerResult>): Promise<TimingResult>
}

async function webTiming(): Promise<WebTiming> {
    try {
        return await require('./timingWeb.cjs')()
    } catch {
        throw new CalculationError('后端缺少击打方案模块，请初始化内核子模块并重新构建。', 500)
    }
}

const fps = 120
const pageSize = 16
const difficultyNames = ['EASY', 'NORMAL', 'HARD', 'EXPERT', 'SPECIAL']

export async function createTimingPlan(payload: Input, result: OptimizerResult): Promise<TimingPlan> {
    const web = await webTiming()
    if (!payload.options.hitTiming || !web.isCompleteTimingResult(result) ||
        result.eventId !== payload.eventId || result.eventType !== payload.event.eventType ||
        result.hitTiming.songs.length !== payload.charts.length ||
        result.hitTiming.songs.some((s, i) => s.songId !== payload.charts[i].songId || s.difficulty !== payload.charts[i].difficulty)) {
        throw new CalculationError('击打记录不完整或内核版本不一致，请更新计算服务后重新计算。', 502)
    }
    return { payload, result, history: [], future: [] }
}

function songAt(plan: TimingPlan, position: number) {
    const songs = plan.result.hitTiming.songs
    if (!Number.isSafeInteger(position) || position < 1 || position > songs.length) {
        throw new CalculationError(`曲位应为 1 至 ${songs.length}，单曲请填 1。`)
    }
    return songs[position - 1]
}

function keyAt<T>(rows: T[], number: number) {
    if (!Number.isSafeInteger(number) || number < 1 || number > rows.length) {
        throw new CalculationError(`请填写本曲的按键编号，范围为 1 至 ${rows.length}。`)
    }
    return rows[number - 1]
}

function restrictions(plan: TimingPlan, song: number) {
    return plan.result.hitTiming.rangeRestrictions?.songs[song - 1].ranges ?? []
}

function units(request: TimingRequest) {
    const value = request.fps ?? fps
    if (value !== 60 && value !== 120) throw new CalculationError('帧率请填写 60 或 120。')
    return value
}

function skillIntervals(song: Witness, rows: TimingRow[]) {
    const events = song.result.skillEvents
    return events.filter(e => e.kind === 'start').map(start => {
        const end = events.find(e => e.index === start.index && e.kind === 'end')
        const index = start.index + 1
        const note = rows.find(row => row.trigger === index)?.number
        if (!note || !Number.isInteger(start.firstInputFrame) || !Number.isInteger(end?.lastInputFrame)) {
            throw new CalculationError('技能区间记录不完整，请重新计算。', 502)
        }
        return { index, note, start: start.firstInputFrame / fps, end: end.lastInputFrame / fps }
    })
}

export async function timingPage(plan: TimingPlan, request: TimingRequest, songName = '', previousScore?: number): Promise<TimingPage> {
    const web = await webTiming()
    const position = request.song ?? 1
    const song = songAt(plan, position)
    const display = units(request)
    const scale = display / fps
    const pair = (r: Omit<Range, 'noteIndex'>): FramePair => [r.firstOffset * scale, r.lastOffset * scale]
    const limits = new Map(restrictions(plan, position).map(r => [r.noteIndex, r]))
    // Like the web editor, only overlay chart-specific gestures on a verified
    // match. The replay still carries the routing, times and judgement windows.
    let types: unknown[] = []
    try {
        types = web.timingChartNoteTypes(song, plan.payload.charts[position - 1].data)
    } catch { /* older charts may have no gesture metadata */ }
    const source = web.planNoteRows(song, song.result, types)
    const allRows = source.map((row, i): TimingRow => ({
        number: row.number, lane: row.lane, kind: row.kind, visualType: row.visualType,
        direction: row.direction, width: row.width, time: row.time,
        referenceTime: row.chartFrame / fps, hitTime: row.frame / fps, offset: (row.frame - row.chartFrame) * scale,
        defaultRange: pair(row.defaultRange), range: limits.has(i) ? pair(limits.get(i)) : undefined,
        judgement: row.hit.judgement, raw: row.hit.raw, score: row.hit.score, combo: row.hit.combo,
        trigger: row.trigger == null ? undefined : row.trigger + 1,
        skill: row.hit.activeSkill == null ? undefined : row.hit.activeSkill + 1,
    }))
    const filter = request.note !== undefined ? 'all' : request.filter ?? 'changed'
    if (!['all', 'limits', 'changed'].includes(filter)) throw new CalculationError('请选择全部、偏移或已限制按键。')
    const selected = request.note === undefined ? undefined : keyAt(allRows, request.note)
    const visible = filter === 'all' ? allRows : allRows.filter(row => filter === 'limits' ? !!row.range : row.offset !== 0)
    const pages = Math.max(1, Math.ceil(visible.length / pageSize))
    const page = selected ? Math.ceil(selected.number / pageSize) : request.page ?? 1
    if (!Number.isSafeInteger(page) || page < 1 || page > pages) throw new CalculationError(`本列表共 ${pages} 页，请输入有效页码。`)
    const rows = visible.slice((page - 1) * pageSize, page * pageSize)
    const focus = selected ?? rows[0]
    const i = focus?.number - 1
    const windows = focus ? web.rawJudgementOffsets(song.input.notes[i],
        song.input.nativeTimeRouting?.targets?.[i], source[i].chartFrame).map(({ grade, ranges }) => ({
        grade, ranges: ranges.map(([a, b]): FramePair => [a * scale, b * scale]),
    })) : []
    // Each verified song score already accounts for its starting combo. Only
    // the score increments are additive. Trace order can differ from chart order.
    const scoreBefore = plan.result.songs.slice(0, position - 1).reduce((sum, s) => sum + s.score, 0)
    const score = plan.result.songs[position - 1].score
    const { trace } = song.result
    return {
        eventId: plan.result.eventId, song: position, songCount: plan.result.songs.length,
        songId: song.songId, difficulty: difficultyNames[song.difficulty], songName: songName || `歌曲 ${song.songId}`,
        initialCombo: song.input.initialCombo, endCombo: trace[trace.length - 1].combo,
        scoreBefore, score, scoreAfter: scoreBefore + score, totalScore: plan.result.totalScore, previousScore,
        fps: display, filter, page, pages, early: allRows.filter(r => r.offset < 0).length,
        late: allRows.filter(r => r.offset > 0).length, limitCount: limits.size,
        hasUndo: !!plan.history.length, hasRedo: !!plan.future.length,
        skills: skillIntervals(song, allRows), rows, allRows,
        connections: song.input.constraints.map(({ before, after }) => ({ before: before + 1, after: after + 1 })),
        focus, windows,
    }
}

function editSong(plan: TimingPlan, request: TimingRequest, web: WebTiming) {
    const history = plan.history.slice()
    const future = plan.future.slice()
    const { action } = request
    if (action === 'undo' || action === 'redo') {
        const previous = (action === 'undo' ? history : future).pop()
        if (!previous) throw new CalculationError(action === 'undo' ? '暂无可撤销的修改。' : '暂无可重做的修改。')
        const current = { ...previous, ranges: restrictions(plan, previous.song) }
        if (action === 'undo') future.push(current)
        else history.push(current)
        return { ...previous, history, future }
    }
    if (!['set', 'remove', 'clear'].includes(action)) throw new CalculationError('未知的击打方案操作。')
    const song = request.song ?? 1
    const witness = songAt(plan, song)
    const existing = restrictions(plan, song)
    const ranges = new Map(existing.map(r => [r.noteIndex, r]))
    let note: number
    if (action === 'clear') {
        if (!ranges.size) throw new CalculationError('本曲尚未设置限制。')
        ranges.clear()
    } else {
        const changes = request.changes === undefined ? [request] : request.changes
        if (!Array.isArray(changes) || !changes.length || changes.length > 100 ||
            (request.changes !== undefined && (request.note !== undefined ||
                request.firstOffset !== undefined || request.lastOffset !== undefined))) {
            throw new CalculationError('一次可修改同曲的 1 至 100 个键，请勿混用单键和批量参数。')
        }
        const source = web.planNoteRows(witness, witness.result, [])
        const seen = new Set<number>()
        const display = units(request)
        const factor = fps / display
        for (const change of changes) {
            const row = keyAt(source, change?.note)
            const noteIndex = row.number - 1
            if (seen.has(noteIndex)) throw new CalculationError(`按键 #${row.number} 重复，请只填写一次。`)
            seen.add(noteIndex)
            if (action === 'remove') {
                if (!ranges.delete(noteIndex)) throw new CalculationError(`按键 #${row.number} 尚未设置限制。`)
                continue
            }
            const firstOffset = change.firstOffset * factor
            const lastOffset = change.lastOffset * factor
            if (!Number.isFinite(change.firstOffset) || !Number.isFinite(change.lastOffset) ||
                !Number.isSafeInteger(firstOffset) || !Number.isSafeInteger(lastOffset)) {
                throw new CalculationError(display === 60 ? '60 FPS 下请填写 0.5 帧的整数倍。' : '120 FPS 下请填写整数帧。')
            }
            const { firstOffset: min, lastOffset: max } = row.defaultRange
            if (firstOffset > 0 || lastOffset < 0 || firstOffset < min || lastOffset > max) {
                throw new CalculationError(`按键 #${row.number} 的范围必须包含 0，最早 ${min / factor} 帧，最晚 ${max / factor} 帧。`)
            }
            ranges.set(noteIndex, { noteIndex, firstOffset, lastOffset })
        }
        note = changes[0].note
    }
    const next = [...ranges.values()].sort((a, b) => a.noteIndex - b.noteIndex)
    if (existing.length === next.length && next.every((r, i) => r.noteIndex === existing[i].noteIndex &&
        r.firstOffset === existing[i].firstOffset && r.lastOffset === existing[i].lastOffset)) {
        throw new CalculationError('偏移范围未改变，无需重算。')
    }
    history.push({ song, ranges: existing, note })
    return { song, note, ranges: next, history: history.slice(-30), future: [] }
}

// Only a verified, complete result can replace the active snapshot. The web
// adapter anchors every edit to the original chart and checks the echoed
// restrictions, note identities and hit frames for every song after solving.
export async function editTimingPlan(plan: TimingPlan, request: TimingRequest) {
    const web = await webTiming()
    const display = units(request)
    const { song, note, ranges, history, future } = editSong(plan, request, web)
    try {
        const drafts = plan.result.hitTiming.songs.map((_, index) => {
            const draft = new web.TimingPlanDraft(plan.result, index, { includeReference: true })
            draft.setRanges(index + 1 === song ? ranges : restrictions(plan, index + 1), { record: false })
            return draft
        })
        const result = await web.recomputeGlobalTimingPlans(drafts, hitTimingRanges => requestCalculation({
            ...plan.payload, options: { ...plan.payload.options, hitTiming: true, hitTimingRanges },
        }))
        if (!result) throw new CalculationError('击打方案已变更，请重新查看。', 409)
        const view: TimingRequest = { action: 'view', fps: display, song, note }
        return { next: { payload: plan.payload, result, history, future }, view }
    } catch (error) {
        if (error instanceof CalculationError) throw error
        throw new CalculationError('重算结果与当前谱面或限制不一致，已保留原方案。请重新开始计算。', 502)
    }
}
