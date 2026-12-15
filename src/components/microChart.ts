import { join } from 'node:path'
import { Canvas, CanvasRenderingContext2D as Context, Image } from 'skia-canvas'
import { assetsRootPath } from '@/config'
import { loadImageFromPath } from '@/image/utils'
import { drawCrispImage } from '@/image/resample'
import { setFontStyle } from '@/image/text'
import type { HitPage, RegularRow, TimingRow } from '@/teamBuilder/timingTypes'
import { chartClock, type ChartEvent } from '@/teamBuilder/regularChart'

const skins = ['Single', 'Skill', 'Long', 'Tick', 'Flick', 'FlickTop', 'LeftArrow', 'LeftArrowEnd', 'RightArrow', 'RightArrowEnd'] as const
type Sprites = Record<typeof skins[number], Image>
let sprites: Promise<Sprites>
function loadSprites() {
    return sprites ??= Promise.all(skins.map(async name => [
        name, await loadImageFromPath(join(assetsRootPath, 'SongChart', 'note', name + '.png')),
    ])).then(entries => Object.fromEntries(entries) as Sprites).catch(error => {
        sprites = undefined
        throw error
    })
}

const skillColors = ['#ff646c', '#3fd9ff', '#ffd14c', '#b28cff', '#3be6ad', '#ff9855']
type Point = { lane: number, time: number }
type Box = { x: number, y: number, w: number, h: number, important?: boolean }

// Hidden slide bends aren't scored. Keep their fractional lanes for the ribbon
// only, so visual bends never affect the replay's key indices or coverage.
function geometry(data: HitPage, chart: ChartEvent[], duration: number) {
    const { tempos, at } = chartClock(chart)
    const beats: number[] = []
    const paths: Point[][] = []
    if (tempos[0]?.beat === 0) {
        for (let i = 0; i < tempos.length; i++) {
            const { time, bpm } = tempos[i]
            const end = Math.min(tempos[i + 1]?.time ?? duration, duration)
            const step = Math.max(60 / bpm, 0.05)
            for (let t = time; t < end; t += step) beats.push(t)
        }
        for (const event of chart) {
            if (event.connections?.length > 1) {
                paths.push(event.connections.map(p => ({ time: at(p.beat), lane: p.lane + 1 })))
            }
        }
    }
    if (!paths.length) {
        for (const edge of data.connections) paths.push([data.allRows[edge.before - 1], data.allRows[edge.after - 1]])
    }
    return { beats, paths }
}

function drawNote(ctx: Context, images: Sprites, row: TimingRow | RegularRow, x: number, y: number, lane: number) {
    const draw = (image: Image, cx: number, cy: number, width = lane) => {
        const height = Math.max(lane * 0.13, width * image.height / image.width)
        drawCrispImage(ctx, image, cx - width / 2, cy - height / 2, width, height)
    }
    if (row.direction) {
        const left = row.direction === 'Left'
        const dx = left ? -lane : lane
        const count = row.width ?? 1
        for (let i = 0; i < count; i++) draw(left ? images.LeftArrow : images.RightArrow, x + i * dx, y)
        draw(left ? images.LeftArrowEnd : images.RightArrowEnd, x + dx * (count - 0.3), y, lane * 0.4)
    } else if (row.visualType === 'flick') {
        draw(images.Flick, x, y)
        draw(images.FlickTop, x, y - lane * 0.31, lane * 0.56)
    } else {
        draw(row.trigger ? images.Skill : row.visualType === 'hold' ? images.Long :
            row.visualType === 'slide-middle' ? images.Tick : images.Single, x, y)
    }
}

// Every marked note gets a label. Prefer the gap on its own row. For chords,
// try nearby gaps and draw a leader when the label has moved off the row.
function annotations(ctx: Context, height: number, left: number, right: number, blocked: Box[]) {
    return (text: string, color: string, size: number, anchorX: number, anchorY: number,
        mode: 'band' | 'trigger' | 'time' | 'offset', radius = 0) => {
        setFontStyle(ctx, size, 'old')
        const space = right - left - 4
        const w = Math.min(space, Math.ceil(ctx.measureText(text).width) + 6)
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
export async function drawMicroChart(data: HitPage, skillLabels: string[], width: number, rawChart: ChartEvent[] = []): Promise<Canvas> {
    const images = await loadSprites()
    const duration = Math.ceil(data.allRows[data.allRows.length - 1].time + 0.25)
    const columns = Math.max(3, Math.min(16, Math.round(Math.sqrt(duration * 1.08))))
    const span = duration / columns
    const colWidth = width / columns
    const lane = colWidth / 8.7
    const size = Math.min(width / 150, lane * 0.7)
    const margin = Math.max(size, lane * 0.66)
    const height = Math.ceil(Math.max(0.48, Math.min(2, span * 0.071)) * width + 2 * margin)
    const canvas = new Canvas(width, height)
    canvas.gpu = false
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    const { beats, paths } = geometry(data, rawChart, duration)
    const bands = data.skills.map(s => ({
        ...s, color: skillColors[s.index - 1], label: '#' + s.index + ' ' + (skillLabels[s.index - 1] ?? '') +
            ' 覆盖' + data.allRows.filter(r => r.skill === s.index).length,
    }))

    for (let c = 0; c < columns; c++) {
        const start = c * span, end = (c + 1) * span
        const left = colWidth * c + lane * 0.45, right = left + 7 * lane
        const x = (l: number) => left + (l - 0.5) * lane
        const y = (t: number) => height - margin - (t - start) * (height - 2 * margin) / span
        const here = (t: number) => start <= t && t < end
        const rows = data.allRows.filter(row => here(row.time))
        const line = (t: number, color: string, thickness: number) => {
            ctx.fillStyle = color
            ctx.fillRect(left, y(t) - thickness / 2, right - left, thickness)
        }
        for (const band of bands) {
            if (band.start >= end || band.end < start) continue
            const top = band.end >= end ? 0 : y(band.end)
            const bottom = band.start < start ? height : y(band.start)
            ctx.fillStyle = band.color + '50'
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

        // A single closed path per ribbon keeps adjacent hidden sections
        // seamless. Extend the exact lane at each cut through the margin.
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, 0, right - left, height)
        ctx.clip()
        ctx.fillStyle = '#25c13176'
        for (const path of paths) {
            if (path[0].time >= end || path[path.length - 1].time < start) continue
            const half = lane * 0.39
            const points: { x: number, y: number }[] = []
            for (let i = 0; i < path.length; i++) {
                const a = path[i - 1], b = path[i]
                if (b.time < start) continue
                const cross = (t: number) => x(a.lane + (b.lane - a.lane) * (t - a.time) / (b.time - a.time))
                if (a && a.time < start) points.push({ x: cross(start), y: height })
                if (b.time >= end) {
                    points.push({ x: cross(end), y: 0 })
                    break
                }
                points.push({ x: x(b.lane), y: y(b.time) })
            }
            ctx.beginPath()
            for (const p of points) ctx.lineTo(p.x - half, p.y)
            for (let i = points.length - 1; i >= 0; i--) ctx.lineTo(points[i].x + half, points[i].y)
            ctx.closePath()
            ctx.fill()
        }
        ctx.restore()

        const blocked: Box[] = []
        for (const row of rows) {
            const cx = x(row.lane), cy = y(row.time)
            drawNote(ctx, images, row, cx, cy, lane)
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
