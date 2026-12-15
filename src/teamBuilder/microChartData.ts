import { getSpecialChart } from '@/api/songChart'
import type { PreviewEvent } from '@/components/previewChart'
import type { ChartEvent } from './regularChart'

// Hit rows and sampled ribbon vertices use one-based lanes. Reflect them
// only after matching the original chart to the replay, preserving hit order.
export function mirrorMicroPoint<T extends { lane: number, direction?: 'Left' | 'Right', kind?: string }>(point: T): T {
    const reflected = { ...point, lane: 8 - point.lane }
    if (point.direction) {
        reflected.direction = point.direction === 'Left' ? 'Right' : 'Left'
        if (point.kind) reflected.kind = point.kind.replace(/[左右]滑/, reflected.direction === 'Left' ? '左滑' : '右滑')
    }
    return reflected
}

// The timing kernel is stricter than a static preview. Only visible nodes
// participate in judgment. Never send sampled curve vertices to the solver.
export function supportsTiming(chart: PreviewEvent[], expectedNotes?: number) {
    const tempos = new Set<number>()
    const onGrid = (beat: number) => Math.abs(beat * 48 - Math.round(beat * 48)) <= 48e-9
    let count = 0
    for (const event of chart) {
        if (event.type === 'BPM') {
            if (event.beat < 0 || !onGrid(event.beat) || tempos.has(event.beat)) return false
            tempos.add(event.beat)
            continue
        }
        if (event.type === 'System') {
            if (!Number.isFinite(event.beat) || event.beat < 0) return false
            continue
        }
        const connected = 'connections' in event
        const points = connected ? event.connections : [event]
        if (connected && (points.length < 2 || (event.type === 'Long' && points.length !== 2))) return false
        let previous = -Infinity
        for (const [i, point] of points.entries()) {
            const tail = i === points.length - 1
            if (point.hidden) {
                if (i === 0 || tail || point.skill) return false
                continue
            }
            if (!Number.isInteger(point.lane) || point.beat <= previous) return false
            if (event.type === 'Slide' && !onGrid(point.beat)) return false
            if (!tail && (point.direction || point.flick)) return false
            if (event.type === 'Long' && point.direction) return false
            previous = point.beat
            count++
        }
    }
    return tempos.has(0) && (expectedNotes == null || expectedNotes === count)
}

// An old result is tied to its original note order and judgment windows.
// Compare whole visible chains, allowing the two sources to order chords
// differently. A compatible replacement is for drawing only.
function noteKeys(chart: ChartEvent[]) {
    return chart.filter(e => e.type !== 'System').map(e => {
        if (e.type === 'BPM') return JSON.stringify([e.type, e.beat, e.bpm])
        const points = (e.connections ?? [e]).filter(p => !p.hidden)
        return JSON.stringify([e.type, ...points.map(p => [p.beat, p.lane, !!p.skill, !!p.flick,
            e.connections ? null : p.direction, e.connections ? null : p.width])])
    }).sort()
}

export async function savedDisplayChart(songId: number, original: ChartEvent[]): Promise<ChartEvent[]> {
    if (!original.some(e => e.type === 'Slide') ||
        original.some(e => e.curveControls?.length || e.connections?.some(p => p.direction))) return original
    const special = await getSpecialChart(songId)
    if (!special) return original
    const saved = noteKeys(original)
    const next = noteKeys(special)
    return saved.length === next.length && saved.every((key, i) => key === next[i]) ? special : original
}
