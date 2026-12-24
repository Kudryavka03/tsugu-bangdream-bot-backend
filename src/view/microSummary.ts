import { Canvas, Image } from 'skia-canvas'
import { drawCardIcon } from '@/components/card'
import { drawDatablock } from '@/components/dataBlock'
import { drawListMerge } from '@/components/list'
import { drawDifficulity } from '@/components/list/difficulty'
import { statConfig } from '@/components/list/stat'
import { drawTitle } from '@/components/title'
import { resizeImage, stackImage } from '@/components/utils'
import { drawDottedLine } from '@/image/dottedLine'
import { drawRoundedRect, drawRoundedRectWithText } from '@/image/drawRect'
import { runWithRenderScope } from '@/image/renderScope'
import { drawDecoratedImage, drawRoundedImage, registerSurfaceDecorations } from '@/image/surfaceShadow'
import { drawText, drawTextMeasureText, setFontStyle } from '@/image/text'
import { GUIDE_THEME } from '@/image/theme'
import type { MicroSummary } from '@/teamBuilder/microTypes'
import { maxScoreProbability, normalHitNotice, skillChordHint } from '@/teamBuilder/timingText'
import type { cardInfo } from '@/teamBuilder/types'
import { AreaItemType } from '@/types/AreaItem'
import { Attribute } from '@/types/Attribute'
import { Band, getBandIcon } from '@/types/Band'
import { Character } from '@/types/Character'
import { Event } from '@/types/Event'
import { Song } from '@/types/Song'
import { mirrorBadgeColor } from '@/types/songDifficulty'

export const microDesignWidth = 3200
const gutter = 50
const contentWidth = microDesignWidth - 4 * gutter
const cellGap = 20
const sectionGap = 34
const eventNames = { versus: '对邦', challenge: '挑战', medley: '组曲' }
const axes = ['performance', 'technique', 'visual'] as const

// All measurements below are local to one component. Only the row/column
// combinators place children, using the dimensions of the finished canvases.
function line(text: string, textSize: number, color: string = GUIDE_THEME.text) {
    return drawText({ text, textSize, color, maxWidth: contentWidth, forceSingleLine: true })
}

// Skia supplies word and character boundaries for mixed-language titles.
// Draw each measured line as a normal text component at the same font size.
function paragraph(text: string, size: number, maxWidth: number, color: string = GUIDE_THEME.text) {
    if (drawTextMeasureText(text, size) <= maxWidth) return line(text, size, color)
    const ctx = new Canvas(1, 1).getContext('2d')
    setFontStyle(ctx, size, 'old')
    ctx.textWrap = true
    return stackImage(ctx.measureText(text, maxWidth).lines.map(({ startIndex, endIndex }) =>
        line(text.slice(startIndex, endIndex).trim(), size, color)))
}

function align(child: Canvas, width: number, side: 'center' | 'right' = 'center', padding = 0) {
    const boxWidth = Math.max(1, Math.round(width))
    const boxHeight = Math.max(1, Math.round(child.height))
    const scale = Math.min(1, (boxWidth - 2 * padding) / child.width)
    const box = new Canvas(boxWidth, boxHeight)
    const ctx = box.getContext('2d')
    const spare = boxWidth - child.width * scale
    const tx = side === 'right' ? spare : spare / 2
    const ty = (boxHeight - child.height * scale) / 2
    ctx.translate(scale === 1 ? Math.round(tx) : tx, scale === 1 ? Math.round(ty) : ty)
    if (scale !== 1) ctx.scale(scale, scale)
    ctx.drawCanvas(child, 0, 0)
    return box
}

function column(children: Canvas[], gap: number, centered = false) {
    const width = Math.max(...children.map(c => c.width))
    const rows = children.map(child => centered ? align(child, width) : child)
    return stackImage(rows.flatMap((row, i) => i ? [new Canvas(1, gap), row] : [row]))
}

function row(children: Canvas[], gap = 0) {
    const widths = children.map((child, i) => child.width + (i === children.length - 1 ? 0 : gap))
    return drawListMerge(children, widths.reduce((a, b) => a + b, 0), false, 'center', widths)
}

// Both rows use twelve tracks. Captions and values share the exact same
// spans, so a tall logo or a second line of text cannot move just one label.
const track = contentWidth / 12
const songTracks = 3
const bonusTracks = 3
type Field = { key: string, value: Canvas, span?: number }

function fields(items: Field[], width = contentWidth) {
    const spans = items.map(item => item.span ?? 1)
    const unit = width / spans.reduce((sum, span) => sum + span, 0)
    const widths = spans.map(span => unit * span)
    const cells = (images: Canvas[]) => drawListMerge(
        images.map((img, i) => align(img, widths[i], 'center', cellGap / 2)),
        width, false, 'center', widths,
    )
    return column([
        cells(items.map(({ key }) => drawRoundedRectWithText({ text: key, textSize: 32 }))),
        cells(items.map(({ value }) => value)),
    ], 14)
}

// The bundled font uses proportional digits. Give each skill slot the same
// advance so the middle separator stays on the caption's centre line.
function skillOrder(slots: number[], size: number) {
    const ctx = new Canvas(1, 1).getContext('2d')
    setFontStyle(ctx, size, 'old')
    const width = Math.ceil(Math.max(...slots.map(slot => ctx.measureText(String(slot)).width)))
    function glyph(text: string, advance: number) {
        const image = line(text, size)
        // Centre the ink, rather than including the font's uneven side bearings.
        const ink = ctx.measureText(text).lines[0]
        const cellW = Math.max(1, Math.ceil(advance))
        const cell = new Canvas(cellW, image.height)
        cell.getContext('2d').drawCanvas(image, Math.round((cellW - ink.width) / 2 - ink.x), 0)
        return cell
    }
    const separator = glyph('>', ctx.measureText('>').width)
    return row(slots.flatMap((slot, i) => {
        const cell = glyph(String(slot), width)
        return i ? [separator, cell] : [cell]
    }))
}

function stats({ page, team, baseline }: MicroSummary) {
    const i = page.song - 1
    const order = team.orders[i]
    const skills = [...order.skillOrderCardIds, team.capital[i].card.cardId]
    const slots = skills.map(id => order.recommendedTeamCardIds.indexOf(id) + 1)
    const event = new Event(page.eventId)
    const activity = eventNames[event.eventType] ?? event.getTypeName()
    const size = 41
    const stat = (key: string, text: string, span = 1) => ({ key, value: line(text, size), span })
    const values = [stat('活动', `${page.eventId} ${activity}`)]
    const power = stat('综合力', String(team.stat[i]))
    if (page.normal === true) {
        values.push(stat(page.songCount > 1 ? '本曲得分' : '正常击打得分', String(page.score)), power)
    } else {
        const delta = baseline == null ? null : page.score - baseline
        values.push(
            stat('基线分', baseline == null ? '—' : String(baseline)),
            stat(page.songCount > 1 ? '本曲得分' : '最高分', String(page.score)),
            stat('提升', delta == null ? '—' : (delta > 0 ? '+' : '') + delta),
            power,
            stat('优化键数', String(page.early + page.late)),
        )
    }
    return fields([
        ...values,
        stat('最高分概率', maxScoreProbability(order), 1.5),
        { key: '技能发动次序', value: skillOrder(slots, size), span: 1.5 },
    ], contentWidth - songTracks * track)
}

function medleyProgress({ page }: MicroSummary) {
    return fields([
        { key: '连击', value: line(`${page.initialCombo}→${page.endCombo}`, 41) },
        { key: '入场分', value: line(String(page.scoreBefore), 41) },
        { key: '累计分', value: line(String(page.scoreAfter), 41) },
        { key: '组曲总分', value: line(String(page.totalScore), 41) },
    ])
}

async function songHeader({ page, team, mainServer }: MicroSummary) {
    const song = new Song(page.songId)
    const difficulty = team.songList[page.song - 1].difficulty
    const band = new Band(song.bandId)
    const [cover, badge] = await Promise.all([
        song.getSongJacketImage(), drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 74),
    ])
    const jacket = new Canvas(116, 116)
    drawRoundedImage(jacket.getContext('2d'), cover, 0, 0, jacket.width, jacket.height, { radius: 14 })
    const artist = band.bandName?.[mainServer] || band.bandName?.[0]
    const details = [artist, page.difficulty, page.songCount > 1 ? `第 ${page.song} 首` : ''].filter(Boolean)
    const maxWidth = songTracks * track - jacket.width - badge.width - 3 * cellGap
    const name = column([
        paragraph(page.songName, 35, maxWidth),
        paragraph(details.join(' · '), 26, maxWidth, GUIDE_THEME.muted),
    ], 4)
    return row([jacket, badge, name], cellGap)
}

function icons(images: Image[], size: number) {
    const gap = 6
    const perLine = Math.max(1, Math.floor((track - cellGap + gap) / (size + gap)))
    const columns = Math.ceil(images.length / Math.ceil(images.length / perLine))
    const lines: Canvas[] = []
    for (let i = 0; i < images.length; i += columns) {
        lines.push(row(images.slice(i, i + columns).map(image => resizeImage({ image, widthMax: size })), gap))
    }
    return column(lines, gap, true)
}

async function teamBand(members: cardInfo[], server: number, outputScale: number) {
    const ids = [...new Set(members.map(m => m.card.bandId))]
    const size = ids.length === 1 ? 86 : 48
    const symbols = await Promise.all(ids.map(id => getBandIcon(id, Math.round(size * outputScale))))
    const names = ids.length === 1 ? new Band(ids[0]).bandName : undefined
    const label = names ? names[server] || names[0] : '混合乐队'
    return column([icons(symbols, size), paragraph(label, 30, track - cellGap)], 10, true)
}

async function equipment({ team }: MicroSummary, outputScale: number): Promise<Field[]> {
    const band = team.item[AreaItemType.band]
    const ids = band ? band.split(',').map(Number) : []
    const attribute = team.item[AreaItemType.attribute]
    const svgSize = Math.round(52 * outputScale)
    const [logo, bands, attributes] = await Promise.all([
        ids.length === 1 && band !== '1000' ? new Band(ids[0]).getLogo() : undefined,
        ids.length > 1 ? Promise.all(ids.map(id => getBandIcon(id, svgSize))) : [],
        !attribute || attribute === '~all' ? [] : Promise.all(attribute.split(',').map(a => new Attribute(a).getIcon(svgSize))),
    ])
    const bandItem = logo ? resizeImage({ image: logo, widthMax: Math.min(track - cellGap, 110 * logo.width / logo.height) })
        : bands.length ? icons(bands, 52) : line(band ? '全部乐队' : '未装备', 38)
    return [
        { key: '乐队道具', value: bandItem },
        { key: '颜色道具', value: attributes.length ? icons(attributes, 52) : line(attribute ? '全部颜色' : '未装备', 38) },
        { key: '杂志道具', value: line(statConfig[team.item[AreaItemType.magazine]]?.name ?? '未装备', 38) },
    ]
}

async function memberPanel(member: cardInfo, data: MicroSummary) {
    const { card } = member
    const [icon, avatar] = await Promise.all([
        drawCardIcon({
            card, trainingStatus: member.training ?? true, illustTrainingStatus: member.illustTrainingStatus,
            skillLevel: member.skillLevel, limitBreakRank: member.limitBreakRank, server: data.mainServer,
            cardIdVisible: true, skillTypeVisible: true, cardTypeVisible: false,
        }, 180),
        new Character(card.characterId).getIcon(),
    ])
    const bonus = data.player.characterBouns[card.characterId]
    const percent = (n: number) => `${((n ?? 0) * 100).toFixed(1)}%`
    const values = axes.map(axis => `${percent(bonus?.potential?.[axis])}  ${percent(bonus?.characterTask?.[axis])}`)
    return { icon, avatar, values }
}

function memberBonuses(panels: Awaited<ReturnType<typeof memberPanel>>[]) {
    const textSize = 21
    const width = Math.ceil(Math.max(...panels.flatMap(p => p.values.map(s => drawTextMeasureText(s, textSize))))) + cellGap
    return row(panels.map(({ avatar, values }) => column([
        resizeImage({ image: avatar, widthMax: 64 }),
        ...values.map((text, i) => drawRoundedRectWithText({
            text, textSize, width, height: 32, color: statConfig[axes[i]].color,
        })),
    ], 6, true)), 12)
}

function mirrorBadge() {
    const radius = 14
    const badge = drawRoundedRectWithText({
        text: 'MIRROR · 镜像谱面', textSize: 34, height: 66, radius,
        color: mirrorBadgeColor, textColor: '#ffffff',
    })
    // The composed header paints the shadow outside the badge bounds.
    return registerSurfaceDecorations(badge, [{
        x: 0, y: 0, width: badge.width, height: badge.height, radius, shadow: true, border: false,
    }])
}

function summaryHeading(title: Canvas, data: MicroSummary, width: number) {
    const heading = data.mirror ? row([title, mirrorBadge()], cellGap) : title
    const hint = skillChordHint(data.page)
    if (!hint) return heading

    const label = drawRoundedRectWithText({
        text: hint.label, textSize: 32, height: 54,
        color: GUIDE_THEME.surfaceTint, textColor: '#bf2050',
    })
    const content = row([label, line(hint.instruction, 34)], 16)
    const radius = 18
    const badge = drawRoundedRect({ width: content.width + 44, height: content.height + 26, radius, opacity: 0.97 })
    badge.getContext('2d').drawCanvas(content, 14, 13)
    registerSurfaceDecorations(badge, [{
        x: 0, y: 0, width: badge.width, height: badge.height, radius, shadow: true, border: false,
    }])
    // The result card's outer canvas includes a transparent gutter on either side.
    return drawListMerge([heading, badge], width, false, 'center', [width - gutter - badge.width, badge.width + gutter])
}

export async function drawMicroSummary(data: MicroSummary, hasCharge = false, hasFever = false): Promise<Canvas> {
    const outputScale = Math.max(1, data.width / microDesignWidth)
    return runWithRenderScope(async () => {
        const i = data.page.song - 1
        const members = data.team.orders[i].recommendedTeamCardIds.map(id => data.team.team[i].find(m => m.card.cardId === id))
        const [title, song, band, items, panels] = await Promise.all([
            drawTitle(data.page.normal ? '正常击打' : '击打优化', data.page.calculationId ? '详情' : '计算'),
            songHeader(data), teamBand(members, data.mainServer, outputScale), equipment(data, outputScale),
            Promise.all(members.map(member => memberPanel(member, data))),
        ])
        const overview = drawListMerge([song, stats(data)], contentWidth, false, 'center',
            [songTracks * track, contentWidth - songTracks * track])
        const lineup = fields([
            { key: '队伍', value: band },
            { key: data.page.normal ? '最佳站位（从左到右）' : '推荐站位（从左到右）', value: row(panels.map(p => p.icon), cellGap), span: panels.length },
            ...items,
            { key: '角色加成（潜能 / 任务）', value: memberBonuses(panels), span: bonusTracks },
        ])
        const divider = drawDottedLine({
            width: contentWidth, height: sectionGap * 2, startX: 0, endX: contentWidth,
            startY: sectionGap, endY: sectionGap, radius: 2, gap: 10, color: GUIDE_THEME.divider,
        })
        const legend = data.page.normal === true
            ? drawRoundedRectWithText({ text: normalHitNotice, textSize: 32, height: 52, color: '#dc1830', textColor: GUIDE_THEME.surface })
            : line(`+1f 代表延后 1 帧按，-1f 代表提前 1 帧按（${data.page.fps} 帧/秒）`, 26, GUIDE_THEME.muted)
        const notes: Canvas[] = []
        if (data.placementAdvice) notes.push(drawRoundedRectWithText({
            text: data.placementAdvice, textSize: 32, height: 52,
            color: '#dc1830', textColor: GUIDE_THEME.surface,
        }))
        if (data.page.calculationId) notes.push(line(`计算 ID ${data.page.calculationId}`, 28, GUIDE_THEME.muted))
        if (hasCharge) notes.push(line('青色细圈表示 FEVER 积累音符', 26, GUIDE_THEME.muted))
        if (hasFever) notes.push(line('金色轨道边线表示谱面 FEVER 段', 26, GUIDE_THEME.muted))
        const footer = notes.length
            ? drawListMerge([row(notes, cellGap), legend], contentWidth, false, 'center', [contentWidth - legend.width, legend.width])
            : align(legend, contentWidth, 'right')
        const list = [overview]
        if (data.page.songCount > 1) list.push(divider, medleyProgress(data))
        list.push(divider, lineup, new Canvas(1, cellGap), footer)
        const block = await drawDatablock({
            list,
            contentPadding: { horizontal: gutter, vertical: sectionGap },
        })
        const heading = summaryHeading(title, data, block.width)
        const group = column([heading, block], sectionGap)
        const scale = data.width / group.width
        const canvas = new Canvas(data.width, Math.ceil((gutter + group.height + sectionGap) * scale))
        const ctx = canvas.getContext('2d')
        ctx.scale(scale, scale)
        drawDecoratedImage(ctx, group, 0, gutter)
        return canvas
    }, { outputScale })
}
