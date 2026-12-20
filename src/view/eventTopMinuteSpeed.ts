import { Canvas } from 'skia-canvas'
import { drawTitle } from '@/components/title'
import { serverNameFullList } from '@/config'
import { checkCutoffEventIfNeedFallbackToUpperServer } from '@/types/Cutoff'
import { CutoffEventTop } from '@/types/CutoffEventTop'
import { Event } from '@/types/Event'
import { Server } from '@/types/Server'
import { drawEventDatablock } from '@/components/dataBlock/event'
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking'
import { MonthlyRanking } from '@/types/MonthlyRanking'
import { getMonthlyRankingDisplayName, getMonthlyRankingTimeRange, isMonthlyRankingServer } from '@/types/monthlyRankingPeriod'
import { TrackerTop10 } from '@/types/TrackerTop'
import { drawDatablock } from '@/components/dataBlock'
import { outputFinalBuffer } from '@/image/output'
import { drawDottedLine } from '@/image/dottedLine'
import { logger } from '@/logger'
import { drawText, drawTextMeasureText, setFontStyle, wrapText } from '@/image/text'
import { inheritSurfaceDecorations } from '@/image/surfaceShadow'
import { getDateByServerTimezone, getServerUtcOffset, normalizeTimestamp } from '@/components/list/time'
import { GUIDE_THEME } from '@/image/theme'
import { labelEventTopRooms } from '@/view/cutoffEventTop'
import { runWithRenderScope } from '@/image/renderScope'
import type { TopRateTimeWindow } from '@/types/topRateSpeedWindow'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const TEXT_SIZE = 28
const LINE_HEIGHT = 36
const MUTED_DELTA = '#B4B4B4'
const ROOM_COLORS = [
    '#D1001F',
    '#0047E0',
    '#087A12',
    '#E85D04',
    '#6B21A8',
    '#0F6E8C',
    '#B4236A',
    '#3F6212',
]

interface MinutePoint {
    time: number
    uid: number
    value: number
}

export interface MinuteSpeedColumn {
    uid: number
    score: number
    cells: string[]
}

export interface MinuteSpeedTable {
    minutes: number[]
    players: MinuteSpeedColumn[]
    changeGroups: number[][]
}

export function resolveMinuteSpeedRange(
    eventStart: number,
    eventEnd: number,
    status: 'not_start' | 'in_progress' | 'ended',
    range?: TopRateTimeWindow,
    now = Date.now(),
): { from: number; to: number } | string {
    const start = normalizeTimestamp(eventStart)
    const end = normalizeTimestamp(eventEnd)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return '错误: 活动时间无效'
    const from = range?.from
    const to = range?.to
    if ((from != null && !Number.isFinite(from)) || (to != null && !Number.isFinite(to))) return '错误: 统计时间无效'
    if (from != null && to != null && from >= to) return '错误: 开始时间须早于结束时间'
    if (from != null && to != null && to - from > HOUR_MS) return '错误: 统计时段最长为 1 小时'

    const endCap = status === 'ended' ? end : Math.min(end, now)
    let windowFrom: number
    let windowTo: number
    if (from == null && to == null) {
        windowTo = endCap
        windowFrom = windowTo - HOUR_MS
    } else if (from == null) {
        windowTo = Math.min(to, endCap)
        windowFrom = windowTo - HOUR_MS
    } else if (to == null) {
        windowFrom = Math.max(from, start)
        windowTo = Math.min(windowFrom + HOUR_MS, endCap)
    } else {
        windowFrom = from
        windowTo = to
    }
    windowFrom = Math.max(windowFrom, start)
    windowTo = Math.min(windowTo, endCap)
    if (windowTo <= start || windowFrom >= end) return '错误: 所选时段不在活动时间内'
    if (!(windowFrom < windowTo)) return '错误: 所选时段还没有前十记录'
    return { from: windowFrom, to: windowTo }
}

function minuteStart(time: number, offsetMs: number): number {
    return Math.floor((time + offsetMs) / MINUTE_MS) * MINUTE_MS - offsetMs
}

export function buildMinuteSpeedTable(points: MinutePoint[], offsetMs: number, from: number, to: number): MinuteSpeedTable | string {
    const latestTime = new Map<string, number>()
    const scores = new Map<number, Map<number, number>>()
    for (const point of points) {
        const time = normalizeTimestamp(point.time)
        if (!Number.isFinite(time) || time < from - 2 * MINUTE_MS || time > to) continue
        if (!Number.isFinite(point.uid) || !Number.isFinite(point.value) || point.value < 0) continue
        const minute = minuteStart(time, offsetMs)
        const key = `${minute}:${point.uid}`
        const previousTime = latestTime.get(key)
        if (previousTime != null && previousTime > time) continue
        latestTime.set(key, time)
        let minuteScores = scores.get(minute)
        if (!minuteScores) {
            minuteScores = new Map()
            scores.set(minute, minuteScores)
        }
        minuteScores.set(point.uid, point.value)
    }

    const minutes = [...scores.keys()].sort((a, b) => a - b)
    const minuteIndex = new Map(minutes.map((minute, index) => [minute, index]))
    const firstMinute = Math.ceil((from + offsetMs) / MINUTE_MS) * MINUTE_MS - offsetMs
    const endMinute = minutes.filter(minute => minute >= firstMinute && minute < to).pop()
    if (endMinute == null) return '错误: 所选时段内没有前十记录'

    const shown: number[] = []
    for (let minute = firstMinute; minute < to; minute += MINUTE_MS) shown.push(minute)
    const endScores = scores.get(endMinute)
    const players = [...endScores.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, 10)
        .map(([uid, score]) => ({ uid, score, cells: [] as string[] }))
    if (players.length === 0) return '错误: 所选时段内没有前十记录'

    const changeGroups: number[][] = []
    for (const minute of shown) {
        const index = minuteIndex.get(minute)
        const previousMinute = index > 0 ? minutes[index - 1] : undefined
        const currentScores = scores.get(minute)
        const previousScores = previousMinute == null ? undefined : scores.get(previousMinute)
        const gap = previousMinute == null || minute - previousMinute > MINUTE_MS
        const changed: number[] = []
        for (const player of players) {
            const current = currentScores?.get(player.uid)
            const previous = previousScores?.get(player.uid)
            if (current == null || previous == null) {
                player.cells.push('---')
                continue
            }
            const diff = current - previous
            if (previousScores && current !== previous) changed.push(player.uid)
            player.cells.push(gap ? (diff >= 0 ? `(+${diff})` : `(${diff})`) : String(diff))
        }
        if (changed.length > 0 && changed.length < 11) changeGroups.push(changed)
    }

    return { minutes: shown, players, changeGroups }
}

function formatServerParts(time: number, server: Server) {
    const date = getDateByServerTimezone(time, server)
    return {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour: String(date.getUTCHours()).padStart(2, '0'),
        minute: String(date.getUTCMinutes()).padStart(2, '0'),
    }
}

function formatServerDate(time: number, server: Server): string {
    const parts = formatServerParts(time, server)
    return `${parts.year}/${parts.month}/${parts.day}`
}

function formatServerDateTime(time: number, server: Server): string {
    const parts = formatServerParts(time, server)
    return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`
}

function formatRowTime(time: number, endTime: number, server: Server): string {
    const parts = formatServerParts(time, server)
    const clock = `${parts.hour}:${parts.minute}`
    return formatServerDate(time, server) === formatServerDate(endTime, server) ? clock : `${parts.month}/${parts.day} ${clock}`
}

function measureSingleLine(text: string): number {
    return Math.max(1, drawTextMeasureText(text, TEXT_SIZE, 'old'))
}

function isQuietDelta(text: string): boolean {
    return text === '---' || text === '0' || text === '(+0)' || text === '(0)'
}

function colorForRoom(room: string): string {
    const match = /^房间([A-Z])$/.exec(room)
    if (!match) return GUIDE_THEME.text
    return ROOM_COLORS[(match[1].charCodeAt(0) - 65) % ROOM_COLORS.length]
}

interface CellSpec {
    lines: string[]
    width: number
    height: number
    color: string
}

export function composeMinuteSpeedList(
    server: Server,
    table: MinuteSpeedTable,
    names: string[],
    rooms: string[],
): { list: Canvas[]; width: number } {
    const endMinute = table.minutes[table.minutes.length - 1]
    const labelColor = GUIDE_THEME.muted
    const textColor = GUIDE_THEME.text
    const columnColors = rooms.map(colorForRoom)

    const makeSingleCell = (text: string, color: string): CellSpec => ({
        lines: [text],
        width: measureSingleLine(text),
        height: LINE_HEIGHT,
        color,
    })

    const roomCells: CellSpec[] = [makeSingleCell('房间', labelColor), ...rooms.map((room, index) => makeSingleCell(room, columnColors[index]))]
    const uidCells: CellSpec[] = [makeSingleCell('UID', labelColor), ...table.players.map((player, index) => makeSingleCell(String(player.uid), columnColors[index]))]
    const scoreCells: CellSpec[] = [makeSingleCell(formatServerDate(endMinute, server), labelColor), ...table.players.map((player, index) => makeSingleCell(String(player.score), columnColors[index]))]
    const timeRowCells: CellSpec[][] = [...table.minutes].reverse().map((minute, rowIndex) => {
        const sourceIndex = table.minutes.length - 1 - rowIndex
        return [
            makeSingleCell(formatRowTime(minute, endMinute, server), textColor),
            ...table.players.map((player, index) => {
                const text = player.cells[sourceIndex]
                return makeSingleCell(text, isQuietDelta(text) ? MUTED_DELTA : columnColors[index])
            }),
        ]
    })

    const singleLineWidths = roomCells.map((cell, index) => {
        let maxW = Math.max(cell.width, uidCells[index].width, scoreCells[index].width)
        for (let r = 0; r < timeRowCells.length; r++) {
            const w = timeRowCells[r][index].width
            if (w > maxW) maxW = w
        }
        return maxW
    })
    const nameFloor = measureSingleLine('六个汉字宽度')
    const nameMaxWidth = Math.max(nameFloor, ...singleLineWidths.slice(1))
    const nameCells: CellSpec[] = [
        makeSingleCell('昵称', labelColor),
        ...names.map((name, index): CellSpec => {
            const wrapped = wrapText({
                text: name,
                textSize: TEXT_SIZE,
                maxWidth: nameMaxWidth,
                lineHeight: LINE_HEIGHT,
                font: 'old',
            })
            const width =
                wrapped.numberOfLines === 0
                    ? 1
                    : wrapped.numberOfLines === 1
                    ? Math.max(1, drawTextMeasureText(wrapped.wrappedText[0], TEXT_SIZE, 'old'))
                    : Math.max(1, nameMaxWidth)
            return {
                lines: wrapped.wrappedText,
                width,
                height: Math.max(1, wrapped.numberOfLines) * LINE_HEIGHT,
                color: columnColors[index],
            }
        }),
    ]

    const widths = singleLineWidths.map((width, index) => Math.ceil(Math.max(width, nameCells[index].width)) + 24)
    const playerWidth = Math.max(...widths.slice(1))
    const columnWidths = [widths[0], ...table.players.map(() => playerWidth)]
    const width = columnWidths.reduce((sum, column) => sum + column, 0)

    const singleRowHeight = LINE_HEIGHT + 8
    const nameRowHeight = nameCells.reduce((max, cell) => Math.max(max, cell.height), 0) + 8
    const hLineHeight = 22
    const hLineCount = 5 + timeRowCells.length
    const totalHeight = 3 * singleRowHeight + nameRowHeight + timeRowCells.length * singleRowHeight + hLineCount * hLineHeight

    const hLine = drawDottedLine({
        width,
        height: hLineHeight,
        startX: 8,
        startY: 11,
        endX: width - 8,
        endY: 11,
        radius: 2,
        gap: 10,
        color: GUIDE_THEME.divider,
    })
    const vLineSingle = drawDottedLine({
        width: 10,
        height: singleRowHeight,
        startX: 5,
        startY: 5,
        endX: 5,
        endY: singleRowHeight - 5,
        radius: 2,
        gap: 10,
        color: GUIDE_THEME.divider,
    })
    const vLineName = nameRowHeight === singleRowHeight
        ? vLineSingle
        : drawDottedLine({
            width: 10,
            height: nameRowHeight,
            startX: 5,
            startY: 5,
            endX: 5,
            endY: nameRowHeight - 5,
            radius: 2,
            gap: 10,
            color: GUIDE_THEME.divider,
        })

    const tableCanvas = new Canvas(width, totalHeight)
    const ctx = tableCanvas.getContext('2d')
    ctx.textBaseline = 'alphabetic'
    setFontStyle(ctx, TEXT_SIZE, 'old')
    const baselineOffset = LINE_HEIGHT / 2 + TEXT_SIZE / 3

    const drawRowCells = (cells: CellSpec[], rowY: number, rowH: number, vLine: Canvas) => {
        let colX = 0
        for (let colIdx = 0; colIdx < cells.length; colIdx++) {
            if (colIdx > 0) {
                ctx.drawImage(vLine, colX - 5, rowY)
            }
            const cell = cells[colIdx]
            const colW = columnWidths[colIdx]
            const textX = colX + Math.round((colW - cell.width) / 2)
            const textYTop = rowY + Math.round((rowH - cell.height) / 2)
            ctx.fillStyle = cell.color
            let lineY = textYTop + baselineOffset
            for (let l = 0; l < cell.lines.length; l++) {
                ctx.fillText(cell.lines[l], textX, lineY)
                lineY += LINE_HEIGHT
            }
            colX += colW
        }
    }

    let y = 0
    drawRowCells(roomCells, y, singleRowHeight, vLineSingle)
    y += singleRowHeight
    ctx.drawImage(hLine, 0, y)
    y += hLineHeight

    drawRowCells(uidCells, y, singleRowHeight, vLineSingle)
    y += singleRowHeight
    ctx.drawImage(hLine, 0, y)
    y += hLineHeight

    drawRowCells(nameCells, y, nameRowHeight, vLineName)
    y += nameRowHeight
    ctx.drawImage(hLine, 0, y)
    y += hLineHeight

    drawRowCells(scoreCells, y, singleRowHeight, vLineSingle)
    y += singleRowHeight
    ctx.drawImage(hLine, 0, y)
    y += hLineHeight
    ctx.drawImage(hLine, 0, y)
    y += hLineHeight

    for (let r = 0; r < timeRowCells.length; r++) {
        drawRowCells(timeRowCells[r], y, singleRowHeight, vLineSingle)
        y += singleRowHeight
        ctx.drawImage(hLine, 0, y)
        y += hLineHeight
    }

    return { list: [tableCanvas], width }
}

export async function drawEventTopMinuteSpeed(
    eventId: number,
    mainServer: Server,
    compress: boolean,
    range?: TopRateTimeWindow,
    sourceKind: 'event' | 'monthly' = 'event',
): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
        const isMonthly = sourceKind === 'monthly'
        let displayName = `活动 ${eventId}`
        let cutoff: CutoffEventTop | TrackerTop10
        let monthlyRanking: MonthlyRanking | undefined
        if (isMonthly) {
            if (!isMonthlyRankingServer(mainServer)) {
                return [`错误：${serverNameFullList[mainServer]} 暂不支持月榜分速表查询`]
            }
            monthlyRanking = new MonthlyRanking(eventId)
            if (!monthlyRanking.isExist) {
                return [`错误：${serverNameFullList[mainServer]} 月榜 ${eventId} 不存在`]
            }
            const periodRange = getMonthlyRankingTimeRange(mainServer, eventId)
            const startAt = periodRange?.startAt ?? monthlyRanking.startAt[mainServer] ?? undefined
            const endAt = periodRange?.endAt ?? monthlyRanking.endAt[mainServer] ?? undefined
            if (startAt == null || endAt == null) {
                return [`错误：${serverNameFullList[mainServer]} 月榜 ${eventId} 时间无效`]
            }
            displayName = getMonthlyRankingDisplayName(mainServer, eventId)
            cutoff = new TrackerTop10({ eventId, server: mainServer, type: 'monthly', startAt, endAt })
        } else {
            mainServer = checkCutoffEventIfNeedFallbackToUpperServer(eventId, mainServer)
            cutoff = new CutoffEventTop(eventId, mainServer)
        }
        const serverName = serverNameFullList[mainServer]
        if (!cutoff.isExist || cutoff.status === 'not_start' || !Number.isFinite(cutoff.startAt) || !Number.isFinite(cutoff.endAt)) {
            return [`错误：${serverName} ${displayName} 不存在或尚未开始`]
        }
        const window = resolveMinuteSpeedRange(cutoff.startAt, cutoff.endAt, cutoff.status, range)
        if (typeof window === 'string') return [window]

        await cutoff.initFull(0)
        if (!cutoff.isExist || !cutoff.points?.length) return [`该${isMonthly ? '月榜' : '活动'}的前十榜单数据不足`]

        const table = buildMinuteSpeedTable(
            cutoff.points,
            getServerUtcOffset(mainServer) * HOUR_MS,
            window.from,
            window.to,
        )
        if (typeof table === 'string') return [table]

        const names = table.players.map(player => {
            const name = cutoff.getUserNameById(player.uid)
            return name && name.trim() ? name : String(player.uid)
        })
        const rooms = labelEventTopRooms(table.changeGroups, table.players.map(player => player.uid))
        const { list, width } = composeMinuteSpeedList(mainServer, table, names, rooms)
        const firstMinute = table.minutes[0]
        const lastMinute = table.minutes[table.minutes.length - 1]
        const tipLines = [
            { text: `统计时段：${formatServerDateTime(firstMinute, mainServer)} 至 ${formatServerDateTime(lastMinute, mainServer)}（服务器时间）` },
            { text: '每格是这一分钟的分数减去上一分钟的分数。0 表示没有变化，--- 表示没有这条前十记录。', singleLine: true },
            { text: '括号表示中间少了采样，括号里是距上一条记录的分数差。' },
            { text: '同一颜色是同一个房间，颜色按出分节奏估计。玩家中途换房时，房间可能估不准。' },
        ]
        const eventInfo = isMonthly && monthlyRanking
            ? drawMonthlyRankingDatablock(monthlyRanking, [mainServer]).catch(error => {
                logger('drawMonthlyRankingDatablock error:', error)
                return null
            })
            : drawEventDatablock(new Event(eventId), [mainServer]).catch(error => {
                logger('drawEventDatablock error:', error)
                return null
            })
        const [title, block, event] = await Promise.all([
            drawTitle(isMonthly ? '月榜分速表' : '分速表', `${serverName} ${displayName}`),
            drawDatablock({ list }),
            eventInfo,
        ])
        const tipsWidth = event ? Math.max(360, block.width - event.width - 56) : Math.max(width, 900)
        const tips = drawMinuteSpeedTips(tipLines, tipsWidth)
        const footer = event ? placeTipsBesideEvent(event, tips) : tips
        return [await outputFinalBuffer({ imageList: [title, block, footer], useEasyBG: true, compress })]
    })
}

function drawMinuteSpeedTips(lines: Array<{ text: string, singleLine?: boolean }>, maxWidth: number): Canvas {
    const textSize = 30
    const images = lines.map(line => {
        if (!line.singleLine) {
            return drawText({ text: line.text, maxWidth, textSize, lineHeight: textSize * 1.45, color: GUIDE_THEME.muted })
        }
        let size = textSize
        while (size > 12 && drawTextMeasureText(line.text, size, 'old') > maxWidth) size -= 1
        return drawText({
            text: line.text,
            textSize: size,
            maxWidth: 1,
            lineHeight: Math.round(size * 1.45),
            color: GUIDE_THEME.muted,
            forceSingleLine: true,
        })
    })
    const gap = 6
    const textHeight = images.reduce((sum, image) => sum + image.height, 0) + gap * Math.max(0, images.length - 1)
    const canvas = new Canvas(maxWidth, textHeight + 18)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = GUIDE_THEME.divider
    ctx.fillRect(0, 0, maxWidth, 2)
    ctx.fillStyle = GUIDE_THEME.primary
    ctx.fillRect(0, 0, Math.min(86, maxWidth), 3)
    let y = 12
    for (const image of images) {
        ctx.drawImage(image, 0, y)
        y += image.height + gap
    }
    return canvas
}

function placeTipsBesideEvent(event: Canvas, tips: Canvas): Canvas {
    // The event card ends 50px before the canvas edge, so pull the tips into that margin.
    const cardRightInset = 50
    const visualGap = 56
    const tipsX = event.width - cardRightInset + visualGap
    const tipsY = 12
    const width = Math.max(event.width, tipsX + tips.width)
    const height = Math.max(event.height, tipsY + tips.height)
    const canvas = new Canvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(event, 0, 0)
    inheritSurfaceDecorations(canvas, event, 0, 0)
    ctx.drawImage(tips, tipsX, tipsY)
    return canvas
}
