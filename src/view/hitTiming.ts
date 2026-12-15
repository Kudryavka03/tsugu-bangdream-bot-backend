import { Canvas } from 'skia-canvas'
import { drawDatablockContent } from '@/components/dataBlock'
import { drawMicroChart } from '@/components/microChart'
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

// Match eventCalendar's 1.25× render scale, including the chart itself.
export const microOutputWidth = Math.round(microDesignWidth * 1.25)

function frameChart(chart: Canvas, framePadding: number) {
    return drawDatablockContent({
        width: chart.width,
        height: chart.height,
        contentPadding: { horizontal: framePadding, vertical: framePadding },
        opacity: 1,
        drawContent(ctx) {
            // Paint the rounded bezel outside the chart. Never clip the
            // endpoint notes, frame offsets or combo numbers at its edges.
            titleMatchedRoundedRectPath(ctx, -8, -8, chart.width + 16, chart.height + 16, 12)
            ctx.fillStyle = '#000'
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
        const gutter = Math.round(50 * width / microDesignWidth)
        const framePadding = Math.round(30 * width / microDesignWidth)
        const chartWidth = width - 2 * (gutter + framePadding)
        const display = page.calculationId && page.difficulty === 'SPECIAL'
            ? await savedDisplayChart(page.songId, chartData) : chartData
        const hasCharge = display.some(e => e.charge || e.connections?.some(p => p.charge && !p.hidden))
        const [summary, chart, image] = await Promise.all([
            drawMicroSummary(data, hasCharge),
            drawMicroChart(page, labels, chartWidth, display, data.mirror),
            data.useEasyBG ? undefined : new Event(page.eventId).getEventBGImage(),
        ])
        const framed = await frameChart(chart, framePadding)
        const canvas = await CreateBG({ width, height: summary.height + framed.height + gutter, image })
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
