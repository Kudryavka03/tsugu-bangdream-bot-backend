import { Canvas } from 'skia-canvas'
import { chartBackground } from '@/components/chartDrawing'
import { drawDatablockContent } from '@/components/dataBlock'
import { drawMicroChart } from '@/components/microChart'
import { getFeverBeats } from '@/components/previewChart'
import { skillScoreLabel } from '@/components/skill'
import { CreateBG } from '@/image/BG'
import { runWithRenderScope } from '@/image/renderScope'
import { drawDecoratedImage, titleMatchedRoundedRectPath } from '@/image/surfaceShadow'
import { GUIDE_THEME } from '@/image/theme'
import type { MicroSummary } from '@/teamBuilder/microTypes'
import type { ChartEvent } from '@/teamBuilder/regularChart'
import { savedDisplayChart } from '@/teamBuilder/microChartData'
import type { TimingPlan } from '@/teamBuilder/timingPlan'
import { Event } from '@/types/Event'
import { Skill } from '@/types/Skill'
import { drawMicroSummary, microDesignWidth } from './microSummary'

// Render at 1:1 design width (3200px) so drawCardIcon renders native 180×210 pixels without upscaling.
export const microOutputWidth = microDesignWidth
const framePadding = 30

function frameChart(chart: Canvas, scale: number) {
    return drawDatablockContent({
        width: chart.width / scale,
        height: chart.height / scale,
        contentPadding: { horizontal: framePadding, vertical: Math.round(framePadding * scale) / scale },
        opacity: 1,
        scale,
        drawContent(ctx) {
            // The chart is already drawn at output resolution.
            ctx.scale(1 / scale, 1 / scale)
            // Paint the rounded bezel outside the chart. Never clip the
            // endpoint notes, frame offsets or combo numbers at its edges.
            titleMatchedRoundedRectPath(ctx, -8, -8, chart.width + 16, chart.height + 16, 12)
            ctx.fillStyle = chartBackground.field
            ctx.fill()
            ctx.strokeStyle = GUIDE_THEME.primary
            ctx.lineWidth = 5
            ctx.stroke()
            ctx.drawCanvas(chart, 0, 0)
        },
    })
}

export async function drawHitTiming(data: MicroSummary, chartData: ChartEvent[], compress: boolean,
    skills?: TimingPlan['result']['hitTiming']['songs'][number]['input']['skills']): Promise<Buffer> {
    return runWithRenderScope(async () => {
        const { team, page, width } = data
        const i = page.song - 1
        // The five displayed cards follow their recommended positions.
        // The six labels belong to the activation sequence (captain last).
        const cards = [...team.team[i], team.capital[i]]
        const labels = cards.map(({ card }, index) => {
            if (!skills) return (team.orders[i].recommendedTeamCardIds.indexOf(card.cardId) + 1) + '号位'
            const score = skills[index].score
            return skillScoreLabel(new Skill(card.skillId), score.high ?? score.percent)
        })
        const scale = width / microDesignWidth
        const gutter = 50
        const chartWidth = Math.round((microDesignWidth - 2 * (gutter + framePadding)) * scale)
        const display = page.calculationId && page.difficulty === 'SPECIAL'
            ? await savedDisplayChart(page.songId, chartData) : chartData
        const hasCharge = display.some(e => e.charge || e.connections?.some(p => p.charge && !p.hidden))
        // A compatible replacement can enrich notes without changing the saved FEVER boundaries.
        const feverBeats = getFeverBeats(chartData) ?? (display !== chartData ? getFeverBeats(display) : undefined)
        const [summary, chart, image] = await Promise.all([
            drawMicroSummary(data, hasCharge, !!feverBeats),
            drawMicroChart(page, labels, chartWidth, display, data.mirror, feverBeats),
            data.useEasyBG ? undefined : new Event(page.eventId).getEventBGImage(),
        ])
        const framed = await frameChart(chart, scale)
        const canvas = await CreateBG({ width, height: summary.height + framed.height + Math.round(gutter * scale), image })
        canvas.gpu = false
        try {
            const ctx = canvas.getContext('2d')
            ctx.drawCanvas(summary, 0, 0)
            drawDecoratedImage(ctx, framed, (width - framed.width) / 2, summary.height)
            // Match the event calendar's full-resolution JPEG 4:4:4 / PNG output.
            return compress ? await canvas.toBuffer('jpeg', { quality: 0.95, downsample: false }) : await canvas.toBuffer('png')
        } finally {
            canvas.width = 1
            framed.width = 1
            chart.width = 1
            summary.width = 1
        }
    })
}
