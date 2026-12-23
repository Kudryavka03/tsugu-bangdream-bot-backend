import { Canvas, CanvasRenderingContext2D as Context } from 'skia-canvas'
import { assetsRootPath } from '@/config'
import { chartBackground, drawFeverRail, drawNote, drawRibbons, loadSprites } from './chartDrawing'
import { setFontStyle } from '@/image/text'
import type { HitPage, RegularRow, TimingRow } from '@/teamBuilder/timingTypes'
import { chartClock, type ChartEvent } from '@/teamBuilder/regularChart'
import { mirrorMicroPoint } from '@/teamBuilder/microChartData'
import { feverTimes, getFeverBeats, isDrawableChart, preparePreview, type FeverRange, type PreviewEvent } from './previewChart'

const skillColors = ['#ff646c', '#3fd9ff', '#ffd14c', '#b28cff', '#3be6ad', '#ff9855']
type Point = { lane: number, time: number }
type Box = { x: number, y: number, w: number, h: number, important?: boolean }
type DrawRow = (TimingRow | RegularRow) & { charge?: boolean, singleOff?: boolean }

// A timing replay can order simultaneous notes differently from the preview.
// Match by chart time and lane, never by combo, hit time or array position.
function displayRows(data: HitPage, preview: ReturnType<typeof preparePreview>): DrawRow[] {
    const notes = new Map<number, typeof preview.rows[number]['notes']>()
    for (const row of preview.rows) notes.set(Math.round(row.time * 1e6), row.notes)
    return data.allRows.map(row => {
        const note = notes.get(Math.round(row.time * 1e6))?.find(n => n.lane + 1 === row.lane)
        if (!note) return row
        return {
            ...row,
            direction: note.direction ?? row.direction,
            width: note.direction ? note.width ?? 1 : row.width,
            charge: note.charge,
            singleOff: note.type === 'SingleOff',
        }
    })
}

// Hidden slide bends aren't scored. Keep their fractional lanes for the ribbon
// only, so visual bends never affect the replay's key indices or coverage.
function geometry(data: HitPage, chart: ChartEvent[], duration: number, mirror: boolean, feverBeats?: FeverRange) {
    const source = chart as PreviewEvent[]
    const preview = isDrawableChart(source) ? preparePreview(source, feverBeats) : undefined
    const legacy = preview ? undefined : chartClock(chart)
    const tempos = preview?.tempos ?? legacy.tempos
    const fever = legacy && tempos.length ? feverTimes(feverBeats ?? getFeverBeats(chart), legacy.at) : preview?.fever
    const beats: number[] = []
    const paths: Point[][] = []
    if (tempos[0]?.beat === 0) {
        for (let i = 0; i < tempos.length; i++) {
            const { time, bpm } = tempos[i]
            const end = Math.min(tempos[i + 1]?.time ?? duration, duration)
            const step = Math.max(60 / bpm, 0.05)
            for (let t = time; t < end; t += step) beats.push(t)
        }
        if (preview) {
            for (const ribbon of preview.ribbons) {
                paths.push(ribbon.map(p => ({ time: p.time, lane: p.lane + 1 })))
            }
        } else {
            // Older saved runs can carry only a tempo map and partial connections.
            for (const event of chart) {
                if (event.connections?.length > 1) {
                    paths.push(event.connections.map(p => ({ time: legacy.at(p.beat), lane: p.lane + 1 })))
                }
            }
        }
    }
    if (!paths.length) {
        for (const edge of data.connections) paths.push([data.allRows[edge.before - 1], data.allRows[edge.after - 1]])
    }
    const rows: DrawRow[] = preview ? displayRows(data, preview) : data.allRows
    if (mirror) return { beats, paths: paths.map(path => path.map(mirrorMicroPoint)), rows: rows.map(mirrorMicroPoint), fever }
    return { beats, paths, rows, fever }
}

// Every marked note gets a label. Prefer the gap on its own row. For chords,
// try nearby gaps and draw a leader when the label has moved off the row.
function annotations(ctx: Context, height: number, left: number, right: number, blocked: Box[]) {
    return (text: string, color: string, size: number, anchorX: number, anchorY: number,
        mode: 'band' | 'trigger' | 'time' | 'offset', radius = 0) => {
        setFontStyle(ctx, size, 'old')
        const space = right - left - 4
        const rawW = typeof (ctx as any).measureTextWidth === 'function'
            ? (ctx as any).measureTextWidth(text)
            : ctx.measureText(text).width
        const w = Math.min(space, Math.ceil(rawW) + 6)
        const h = size + 4
        const side = [anchorX + radius + 2, anchorX - radius - 2 - w]
        if (anchorX < (left + right) / 2) side.reverse()
        let best: Box
        let penalty = Infinity
        for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
            if (mode === 'band' && step < 0) continue
            const shift = radius ? Math.max(0, radius + 3 - h / 2) * Math.sign(step) : 0
            const y = Math.max(2, Math.min(height - h - 2, anchorY + step * h + shift - h / 2))
            const candidates = mode === 'trigger' ? [anchorX - w / 2] : radius && !step ? side :
                [anchorX - w / 2, anchorX, anchorX - w, left + 2, right - w - 2, left + space / 4, left + space / 2]
            for (const start of candidates) {
                const x = Math.max(left + 2, Math.min(right - w - 2, start))
                let cost = Math.abs(step) + Math.abs(x - start) / size + Math.max(x - anchorX, anchorX - x - w, 0) / size
                if (mode === 'time') cost += 4 * Math.abs(step)
                for (const b of blocked) {
                    const dy = Math.min(y + h, b.y + b.h) - Math.max(y, b.y)
                    if (dy <= 0) continue
                    const dx = Math.min(x + w, b.x + b.w) - Math.max(x, b.x)
                    if (dx <= 0) continue
                    cost += b.important ? 100 : 0.5 + 7 * dx * dy / (b.w * b.h)
                }
                if (cost < penalty) {
                    best = { x, y, w, h, important: true }
                    penalty = cost
                }
            }
            if (penalty < 1 + Math.abs(step)) break
        }
        blocked.push(best)
        const { x, y } = best
        if (radius && Math.abs(y + h / 2 - anchorY) > h / 2) {
            const dx = Math.max(x + 3, Math.min(x + w - 3, anchorX)) - anchorX
            const dy = y + h / 2 - anchorY
            const scale = radius / Math.hypot(dx, dy)
            ctx.beginPath()
            ctx.moveTo(anchorX + dx * scale, anchorY + dy * scale)
            ctx.lineTo(anchorX + dx, anchorY + dy)
            ctx.lineWidth = 1.5
            ctx.strokeStyle = color
            ctx.stroke()
        }
        ctx.textAlign = 'left'
        ctx.strokeStyle = '#020408'
        ctx.lineWidth = size * 0.25
        ctx.strokeText(text, x + 3, y + h / 2, w - 6)
        ctx.fillStyle = color
        ctx.fillText(text, x + 3, y + h / 2, w - 6)
    }
}

/** Full chart in reading order: bottom to top, then left to right.
 * Positions and simultaneous hits belong to the source chart. The rings give
 * the offsets from its Perfect reference frames, in the chosen display FPS. */
export async function drawMicroChart(data: HitPage, skillLabels: string[], width: number, rawChart: ChartEvent[] = [],
    mirror = false, feverBeats?: FeverRange): Promise<Canvas> {
    const images = await loadSprites(assetsRootPath)
    const duration = Math.ceil(data.allRows[data.allRows.length - 1].time + 0.25)
    const columns = Math.max(3, Math.min(16, Math.round(Math.sqrt(duration * 1.08))))
    const span = duration / columns
    const colWidth = width / columns
    const lane = colWidth / 8.7
    const size = Math.min(width / 150, lane * 0.7)
    // Keep space for timing marks outside the chart's time axis. No lane,
    // skill band or ribbon is extended into this area.
    const margin = Math.ceil(Math.max(size, lane * 0.66))
    const trackHeight = Math.ceil(Math.max(0.48, Math.min(2, span * 0.071)) * width)
    const height = trackHeight + 2 * margin
    const canvas = new Canvas(width, height)
    canvas.gpu = false
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = chartBackground.field
    ctx.fillRect(0, 0, width, height)
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    const { beats, paths, rows: chartRows, fever } = geometry(data, rawChart, duration, mirror, feverBeats)
    const bands = data.skills.map(s => ({
        ...s, color: skillColors[s.index - 1], label: '#' + s.index + ' ' + (skillLabels[s.index - 1] ?? '') +
            ' 覆盖' + data.allRows.filter(r => r.skill === s.index).length,
    }))

    for (let c = 0; c < columns; c++) {
        const start = c * span, end = (c + 1) * span
        const left = colWidth * c + lane * 0.45, right = left + 7 * lane
        const x = (l: number) => left + (l - 0.5) * lane
        const y = (t: number) => height - margin - (t - start) * trackHeight / span
        const here = (t: number) => start <= t && t < end
        const rows = chartRows.filter(row => here(row.time))
        const line = (t: number, color: string, thickness: number) => {
            ctx.fillStyle = color
            ctx.fillRect(left, y(t) - thickness / 2, right - left, thickness)
        }
        ctx.save()
        ctx.beginPath()
        ctx.rect(left - 2, margin, right - left + 4, trackHeight)
        ctx.clip()
        ctx.fillStyle = chartBackground.lane
        ctx.fillRect(left, margin, right - left, trackHeight)
        ctx.fillStyle = chartBackground.centerLane
        ctx.fillRect(left + 3 * lane, margin, lane, trackHeight)
        for (const band of bands) {
            if (band.start >= end || band.end < start) continue
            const top = band.end >= end ? 0 : y(band.end)
            const bottom = band.start < start ? height : y(band.start)
            // Keep the notes prominent over the skill tint on the navy lanes.
            ctx.fillStyle = band.color + '32'
            ctx.fillRect(left, top, right - left, bottom - top)
            if (here(band.start)) line(band.start, band.color, 3)
            if (here(band.end)) line(band.end, band.color, 2)
        }
        for (let i = 0; i <= 7; i++) {
            const outer = i === 0 || i === 7
            ctx.fillStyle = outer ? '#284467' : '#56748a'
            const thickness = outer ? 4 : 1.5
            ctx.fillRect(left + i * lane - thickness / 2, 0, thickness, height)
        }
        drawFeverRail(ctx, fever, { start, end, left, y })
        for (const beat of beats) if (here(beat)) line(beat, '#2c797da8', 1.5)
        const chords = new Map<number, number[]>()
        for (const row of rows) {
            if (!chords.has(row.time)) chords.set(row.time, [])
            if (row.visualType !== 'slide-middle') chords.get(row.time).push(row.lane)
        }
        for (const [time, lanes] of chords) {
            line(time, '#c0becd40', 1)
            if (lanes.length > 1) {
                ctx.fillStyle = '#d0e7fcde'
                ctx.fillRect(x(Math.min(...lanes)), y(time) - 1, (Math.max(...lanes) - Math.min(...lanes)) * lane, 2)
            }
        }

        drawRibbons(ctx, paths, { start, end, left, right, lane, x, y })
        ctx.restore()
        const blocked: Box[] = []
        for (const row of rows) {
            const cx = x(row.lane), cy = y(row.time)
            const type = row.visualType === 'flick' ? 'Flick' : row.trigger ? 'Skill' :
                row.visualType === 'hold' ? 'Long' : row.visualType === 'slide-middle' ? 'Tick' :
                row.singleOff ? 'SingleOff' : 'Single'
            drawNote(ctx, images, { ...row, type }, cx, cy, lane)
            const dx = ((row.width ?? 1) - 1) * lane * (row.direction === 'Left' ? -1 : 1)
            const r = row.offset ? lane * 0.59 : lane * 0.25
            blocked.push({ x: cx + Math.min(0, dx) - lane / 2, y: cy - r, w: lane + Math.abs(dx), h: 2 * r, important: !!row.offset })
            if (row.combo % 25 === 0) {
                setFontStyle(ctx, size * 0.95, 'old')
                ctx.textAlign = 'center'
                ctx.fillStyle = '#f2f5ff'
                ctx.fillText(String(row.combo), right + lane * (c + 1 === columns ? 0.62 : 0.84), cy, (c + 1 === columns ? 1.12 : 1.5) * lane)
            }
        }
        const label = annotations(ctx, height, left, right, blocked)
        for (const row of rows) {
            if (row.trigger) label(String(row.trigger), skillColors[row.trigger - 1],
                size, x(row.lane), y(row.time) - (row.offset ? 1.05 : 0.72) * lane, 'trigger')
        }
        for (const row of rows) {
            if (!row.offset) continue
            const cx = x(row.lane), cy = y(row.time)
            const color = row.trigger ? '#ffcc32' : '#a3ff4f'
            const r = lane * 0.55
            ctx.beginPath()
            ctx.arc(cx, cy, r, 0, 2 * Math.PI)
            ctx.strokeStyle = '#040500'
            ctx.lineWidth = lane * 0.19
            ctx.stroke()
            ctx.strokeStyle = color
            ctx.lineWidth = lane * 0.1
            ctx.stroke()
            const offset = (row.offset > 0 ? '+' : '') + row.offset + 'f(' + row.judgement[0] + ')'
            label(offset, color, size * 1.15, cx, cy, 'offset', r)
        }
        for (const band of bands) {
            if (band.start >= end || band.end < start) continue
            const top = band.end >= end ? 0 : y(band.end)
            const bottom = band.start < start ? height : y(band.start)
            if (bottom - top >= 2 * size) label(band.label, band.color, size, left + 1, top + size * 0.78, 'band')
        }
        for (let second = Math.ceil(start / 2) * 2; second < end; second += 2) {
            const stamp = Math.floor(second / 60) + ':' + String(second % 60).padStart(2, '0')
            label(stamp, '#f0f3fa', size * 0.95, left + 1, y(second), 'time')
        }
    }
    return canvas
}
