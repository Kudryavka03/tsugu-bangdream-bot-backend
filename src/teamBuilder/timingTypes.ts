export type TimingFilter = 'changed' | 'all' | 'limits'
export type TimingAction = 'view' | 'set' | 'remove' | 'clear' | 'undo' | 'redo'
export type TimingEdit = { note: number, firstOffset?: number, lastOffset?: number }
export interface TimingRequest extends Partial<TimingEdit> {
    action: TimingAction
    song?: number
    changes?: TimingEdit[]
    filter?: TimingFilter
    fps?: 60 | 120
    page?: number
    version?: string
    text?: boolean
}

// The page uses one-based song, key, lane and skill numbers. Times are in
// seconds. All offsets (including raw windows) are in the selected display FPS.
export type FramePair = [number, number]
interface ChartRow {
    number: number
    // Unlike number, this follows the replay's hit order and includes earlier songs.
    combo: number
    lane: number
    kind: string
    visualType: string
    direction?: 'Left' | 'Right'
    width?: number
    time: number
    trigger?: number
    skill?: number
}

export interface TimingRow extends ChartRow {
    referenceTime: number
    hitTime: number
    offset: number
    defaultRange: FramePair
    range?: FramePair
    judgement: string
    raw: string
    score: number
}

export interface RegularRow extends ChartRow {
    offset?: never
    judgement?: never
}

interface ChartPage {
    eventId: number
    calculationId?: string
    song: number
    songCount: number
    songId: number
    songName: string
    difficulty: string
    initialCombo: number
    endCombo: number
    scoreBefore: number
    score: number
    scoreAfter: number
    totalScore: number
    skills: { index: number, start: number, end: number, note: number }[]
    connections: { before: number, after: number }[]
}

export interface RegularPage extends ChartPage {
    normal: true
    allRows: RegularRow[]
}

export type HitPage = TimingPage | RegularPage

export interface TimingPage extends ChartPage {
    normal?: false
    previousScore?: number
    fps: 60 | 120
    filter: TimingFilter
    page: number
    pages: number
    early: number
    late: number
    limitCount: number
    hasUndo: boolean
    hasRedo: boolean
    rows: TimingRow[]
    allRows: TimingRow[]
    focus?: TimingRow
    windows: { grade: string, ranges: FramePair[] }[]
}
