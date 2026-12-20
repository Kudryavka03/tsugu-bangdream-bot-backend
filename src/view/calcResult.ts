import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas'
import { drawCardIcon } from '@/components/card'
import { drawDatablock } from '@/components/dataBlock'
import { drawList } from '@/components/list'
import { drawDifficulity } from '@/components/list/difficulty'
import { statConfig } from '@/components/list/stat'
import { drawTitle } from '@/components/title'
import { resizeImage } from '@/components/utils'
import { drawDottedLine } from '@/image/dottedLine'
import { outputFinalBuffer } from '@/image/output'
import { drawChild } from '@/image/resample'
import { runWithRenderScope } from '@/image/renderScope'
import { GUIDE_THEME, drawGuideSingleLineText } from '@/image/theme'
import { drawRoundedImage, roundedRectPath } from '@/image/surfaceShadow'
import { setFontStyle } from '@/image/text'
import type { buildResult, cardInfo } from '@/teamBuilder/types'
import type { PtDisplay } from '@/teamBuilder/ptMaximize'
import type { ScoreRangeDisplay } from '@/teamBuilder/scoreRange'
import { maxScoreProbability, normalHitNotice } from '@/teamBuilder/timingText'
import { AreaItemType } from '@/types/AreaItem'
import { Attribute } from '@/types/Attribute'
import { Band, getBandIcon } from '@/types/Band'
import type { Stat } from '@/types/Card'
import { Event } from '@/types/Event'
import { Song, difficultyNameList } from '@/types/Song'
import { Server, getServerByName } from '@/types/Server'
import { microSongName } from '@/teamBuilder/microSongs'
import { globalDefaultServer } from '@/config'

const width = 1020
const gap = (height = 20) => new Canvas(1, height)
const divider = () => drawDottedLine({
    width, height: 36, startX: 0, startY: 18, endX: width, endY: 18, radius: 2, gap: 10, color: GUIDE_THEME.divider,
})
const formatNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format
const block = (topLeftText: string, list: Canvas[]) => drawDatablock({ topLeftText, list, contentPadding: { vertical: 32 } })
const scoreRangeDifficultyLabels = ['EZ', 'NM', 'HD', 'EX', 'SP']

export interface ScoreRangeSongSummary {
    songId: number
    difficulties: Set<number>
    planIndices: Set<number>
}

export function collectScoreRangeSongs(plans: ScoreRangeDisplay['plans']): ScoreRangeSongSummary[] {
    const songs = new Map<number, ScoreRangeSongSummary>()
    for (const [planIndex, plan] of plans.entries()) {
        for (const play of plan.plays) {
            let entry = songs.get(play.songId)
            if (!entry) {
                entry = {
                    songId: play.songId,
                    difficulties: new Set<number>(),
                    planIndices: new Set<number>(),
                }
                songs.set(play.songId, entry)
            }
            entry.difficulties.add(play.difficulty)
            entry.planIndices.add(planIndex + 1)
        }
    }
    return [...songs.values()]
}

function formatSongDuration(length?: number): string | null {
    if (!Number.isFinite(length) || length <= 0) return null
    const totalSeconds = Math.floor(length)
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return minutes > 0 ? `${minutes}分${seconds}秒` : `${seconds}秒`
}

function formatSongBpm(bpm?: Song['bpm']): string | null {
    const values = Object.values(bpm ?? {})
        .flatMap(segments => Array.isArray(segments) ? segments : [])
        .map(seg => seg?.bpm)
        .filter((value): value is number => Number.isFinite(value) && value > 0)
    if (!values.length) return null
    const min = Math.min(...values)
    const max = Math.max(...values)
    return min === max ? `BPM ${formatNumber(min)}` : `BPM ${formatNumber(min)}～${formatNumber(max)}`
}

type Metric = [label: string, value: string | number | (Image | Canvas)[]]

function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, maxWidth: number,
    size: number, color: string = GUIDE_THEME.text, align: 'left' | 'center' = 'center') {
    ctx.textAlign = align
    ctx.textBaseline = 'middle'
    ctx.fillStyle = color
    setFontStyle(ctx, size, 'old')
    drawGuideSingleLineText(ctx, value, x, y, maxWidth)
}

// Scores, conditions and equipment use the same columns, baselines and gutters.
function metrics(fields: Metric[], primary = false) {
    const canvas = new Canvas(width, primary ? 114 : 96)
    const ctx = canvas.getContext('2d')
    const cell = width / fields.length
    fields.forEach(([label, value], i) => {
        const center = cell * (i + 0.5)
        if (i) {
            ctx.fillStyle = GUIDE_THEME.divider
            ctx.fillRect(cell * i - 1, 12, 2, canvas.height - 24)
        }
        text(ctx, label, center, 20, cell - 24, 28, GUIDE_THEME.muted)
        if (Array.isArray(value)) {
            const len = value.reduce((sum, icon) => sum + icon.width + 4, -4)
            let x = Math.round(center - len / 2)
            for (const icon of value) {
                drawChild(ctx, icon, x, Math.round(68 - icon.height / 2))
                x += icon.width + 4
            }
        } else {
            const highlight = primary && !i
            text(ctx, typeof value === 'number' ? formatNumber(value) : value, center, primary ? 76 : 68, cell - 24,
                highlight ? 54 : primary ? 44 : 35, highlight ? GUIDE_THEME.primary : GUIDE_THEME.text)
        }
    })
    return canvas
}

function table(rows: string[][], firstColumn = width / rows[0].length) {
    const rowHeight = 56
    const canvas = new Canvas(width, rows.length * rowHeight)
    const ctx = canvas.getContext('2d')
    roundedRectPath(ctx, 0, 0, width, canvas.height, 14)
    ctx.clip()
    const cell = (width - firstColumn) / (rows[0].length - 1)
    rows.forEach((row, i) => {
        ctx.fillStyle = !i ? GUIDE_THEME.surfaceTint : i % 2 ? GUIDE_THEME.surface : '#faf7f8'
        ctx.fillRect(0, i * rowHeight, width, rowHeight)
        row.forEach((value, j) => text(ctx, value, j ? firstColumn + (j - 0.5) * cell : firstColumn / 2,
            (i + 0.5) * rowHeight, (j ? cell : firstColumn) - 12,
            i && j ? 32 : 28, !i ? GUIDE_THEME.primary : !j ? GUIDE_THEME.muted : GUIDE_THEME.text))
    })
    return canvas
}

const magazineNames: Record<string, string> = {
    performance: '电影杂志',
    technique: '音乐杂志',
    visual: '时尚杂志',
}

function isZeroStat(stat?: Stat): boolean {
    return !stat || (stat.performance === 0 && stat.technique === 0 && stat.visual === 0)
}

function formatAreaBonus(stat: Stat, magazine?: string | null): string {
    if (isZeroStat(stat)) {
        return `${magazine ? statConfig[magazine]?.name ?? '综合力' : '综合力'} +0%（未配置）`
    }
    if (stat.performance === stat.technique && stat.technique === stat.visual) {
        return `综合力 +${formatNumber(stat.performance)}%`
    }
    const parts = (['performance', 'technique', 'visual'] as const)
        .filter(axis => stat[axis] !== 0)
        .map(axis => `${statConfig[axis].name} +${formatNumber(stat[axis])}%`)
    return parts.join(' · ')
}

async function bandItem(target: string): Promise<Metric[1]> {
    if (!target) return '未装备'
    if (target === '1000') return '全部乐队'
    const ids = target.split(',').map(Number)
    if (ids.length === 1) {
        const image = await new Band(ids[0]).getLogo()
        return [resizeImage({ image, heightMax: Math.min(54, 300 * image.height / image.width) })]
    }
    // Some sets exclude newer bands. Keep all eligible icons visible.
    const size = Math.min(44, Math.floor(300 / ids.length) - 4)
    return Promise.all(ids.map(async id => {
        const icon = await getBandIcon(id, size)
        return icon.width === size ? icon : resizeImage({ image: icon, widthMax: size })
    }))
}

async function drawAreaItems(items: buildResult['item'], itemBonuses?: buildResult['itemBonuses']) {
    const attribute = items[AreaItemType.attribute]
    if (!itemBonuses) {
        const icons = !attribute ? '未装备' : attribute === '~all' ? '全部颜色'
            : await Promise.all(attribute.split(',').map(value => new Attribute(value).getIcon(42)))
        return metrics([
            ['乐队道具', await bandItem(items[AreaItemType.band])],
            ['颜色道具', icons],
            ['杂志道具', statConfig[items[AreaItemType.magazine]]?.name ?? '未装备'],
        ])
    }

    const band = items[AreaItemType.band]
    const magazine = items[AreaItemType.magazine]
    let bandVisual: string | (Image | Canvas)[]
    if (!band) {
        bandVisual = '未装备'
    } else if (band === '1000' || band.includes(',')) {
        bandVisual = '全部乐队'
    } else {
        const image = await new Band(Number(band)).getLogo()
        bandVisual = [resizeImage({ image, heightMax: Math.min(44, 280 * image.height / image.width) })]
    }

    const attributeVisual: string | (Image | Canvas)[] = !attribute
        ? '未装备'
        : attribute === '~all' || attribute.includes(',')
            ? '通用'
            : [await new Attribute(attribute).getIcon(42)]

    const magazineVisual = !magazine
        ? '未装备'
        : (magazineNames[magazine] ?? statConfig[magazine]?.name ?? '未装备')

    const columns: Array<{ label: string, key: string | null, visual: string | (Image | Canvas)[], stat: Stat, magKey?: string | null }> = [
        { label: '乐队道具', key: band, visual: bandVisual, stat: itemBonuses[AreaItemType.band] },
        { label: '颜色道具', key: attribute, visual: attributeVisual, stat: itemBonuses[AreaItemType.attribute] },
        { label: '杂志道具', key: magazine, visual: magazineVisual, stat: itemBonuses[AreaItemType.magazine], magKey: magazine },
    ]

    const canvas = new Canvas(width, 132)
    const ctx = canvas.getContext('2d')
    const cell = width / columns.length
    columns.forEach(({ label, key, visual, stat, magKey }, i) => {
        const center = cell * (i + 0.5)
        if (i) {
            ctx.fillStyle = GUIDE_THEME.divider
            ctx.fillRect(cell * i - 1, 12, 2, canvas.height - 24)
        }
        text(ctx, label, center, 22, cell - 24, 26, GUIDE_THEME.muted)
        if (Array.isArray(visual)) {
            const len = visual.reduce((sum, icon) => sum + icon.width + 4, -4)
            let x = Math.round(center - len / 2)
            for (const icon of visual) {
                drawChild(ctx, icon, x, Math.round(66 - icon.height / 2))
                x += icon.width + 4
            }
        } else {
            text(ctx, visual, center, 66, cell - 24, 34, GUIDE_THEME.text)
        }
        if (key != null) {
            text(ctx, formatAreaBonus(stat, magKey), center, 108, cell - 24, 24,
                isZeroStat(stat) ? GUIDE_THEME.primary : GUIDE_THEME.muted)
        }
    })
    return canvas
}

type Result = buildResult | PtDisplay

async function songStrip(data: Result, i: number) {
    const { songId, difficulty } = data.songList[i]
    const song = new Song(songId)
    const server = 'distributions' in data ? getServerByName(data.server) : globalDefaultServer[0]
    const canvas = new Canvas(width, 126)
    const ctx = canvas.getContext('2d')
    drawRoundedImage(ctx, await song.getSongJacketImage(), 0, 3, 120, 120, { radius: 12 })
    text(ctx, microSongName(song, server), 146, 32, 566, 38, GUIDE_THEME.text, 'left')
    const badge = await drawDifficulity(difficulty, song.difficulty[difficulty].playLevel, 46)
    drawChild(ctx, badge, 146, 70)
    text(ctx, `${difficultyNameList[difficulty].toUpperCase()}  ·  #${songId}`, 206, 93, 496, 28, GUIDE_THEME.muted, 'left')
    text(ctx, '队伍综合力', 870, 32, 280, 28, GUIDE_THEME.muted)
    text(ctx, formatNumber(data.stat[i]), 870, 88, 280, 42)
    return canvas
}

async function drawLineup(team: cardInfo[], captainId?: number, positions = team.map(info => info.card.cardId)) {
    const byId = new Map(team.map(info => [info.card.cardId, info]))
    const icons = await Promise.all(positions.map(id => {
        const info = byId.get(id)
        return drawCardIcon({
            card: info.card, trainingStatus: info.training ?? true, illustTrainingStatus: info.illustTrainingStatus,
            limitBreakRank: info.limitBreakRank, skillTypeVisible: true, cardTypeVisible: false,
            leader: id === captainId,
        })
    }))
    const showLevels = team.some(member => member.skillLevel != null)
    const lineup = new Canvas(width, showLevels ? 264 : 228)
    const ctx = lineup.getContext('2d')
    icons.forEach((icon, j) => {
        const x = j * (width - icon.width) / (icons.length - 1)
        drawChild(ctx, icon, x, 0)
        const center = x + icon.width / 2
        text(ctx, `ID ${positions[j]}`, center, 207, icon.width, 28,
            positions[j] === captainId ? GUIDE_THEME.primary : GUIDE_THEME.text)
        const level = byId.get(positions[j]).skillLevel
        if (level != null) text(ctx, `技能 Lv.${level}`, center, 242, icon.width, 24, GUIDE_THEME.muted)
    })
    return lineup
}

async function drawSongResult(data: Result, i: number) {
    const { songId, difficulty } = data.songList[i]
    const captainId = data.capital[i].card.cardId
    const team = data.team[i]
    const pt = 'distributions' in data
    const order = pt ? undefined : data.orders?.[i]
    const medley = data.songList.length > 1
    const positions = order?.recommendedTeamCardIds ?? team.map(info => info.card.cardId)
    const list = [await songStrip(data, i), gap(28), await drawLineup(team, captainId, positions)]
    if (pt) {
        const { averageScore, minScore, maxScore } = data.distributions[i]
        list.push(divider(), metrics([['最低分', minScore], ['平均分', averageScore], ['最高分', maxScore]]))
    } else {
        if (medley) list.push(divider(), metrics([
            ['本曲得分', data.score[i]], ['累计得分', data.score.slice(0, i + 1).reduce((sum, score) => sum + score, 0)],
        ]))
        if (order) {
            const slots = [...order.skillOrderCardIds, captainId].map(id => positions.indexOf(id) + 1)
            list.push(divider(), metrics([
                ['技能触发顺序（第 6 次为队长）', slots.join(' > ')], ['最高分概率', maxScoreProbability(order)],
            ]))
        }
    }
    const queue = data.skillQueueNotices?.find(n => n.songId === songId && n.difficulty === difficulty)
    if (queue) list.push(gap(), drawList({
        text: queue.searchMayBeSuboptimal
            ? `已计入技能延后。连锁排队可能导致搜索遗漏${pt ? '平均 PT 更高' : '更高分'}的队伍。`
            : '计算已计入技能排队导致的延后触发。',
        color: queue.searchMayBeSuboptimal ? GUIDE_THEME.primary : GUIDE_THEME.muted, textSize: 28, maxWidth: width,
    }))
    // Old saves have no layout: these five cards describe activations, not positions.
    const heading = pt && data.scoreMode ? '指定站位（从左到右，队长居中）'
        : pt || order ? '推荐站位（从左到右，队长居中）' : '技能触发顺序（第 6 次为队长）'
    return block((medley ? `第 ${i + 1} 首  ·  ` : '') + heading, list)
}

function ptConditions(data: PtDisplay): Metric[] {
    const { versus, festival, missionSupportPtBonus } = data.scenario
    const fields: Metric[] = []
    if (data.supportBand != null) fields.push(['支援乐队综合力', data.supportBand])
    if (missionSupportPtBonus != null) fields.push(['支援加成', `+${missionSupportPtBonus} PT`])
    if (data.bonus) fields.push(['活动 PT 加成', `+${data.bonus}%`])
    if (versus) fields.push(['预计名次', `第 ${versus.teamRank + 1} 名`])
    if (festival) fields.push(['队内名次', `第 ${festival.teamRank + 1} 名`], ['队伍结果', festival.won ? '获胜' : '未获胜'])
    if (data.songList.length === 3 && data.totalStat != null) fields.push(['三队总综合力', data.totalStat])
    return fields
}

async function cooperativeBlock({ cooperative, minimumPersonalStat }: PtDisplay['scenario']) {
    const { teammates, leaderSelection: leader } = cooperative
    const label = leader?.mode === 'specified' ? (leader.playerIndex ? `队友 ${leader.playerIndex}` : '自己')
        : leader?.mode === 'random' ? '随机' : '最高综合力'
    const rows = (Array.isArray(teammates) ? teammates : [teammates]).map((m, i) => [
        Array.isArray(teammates) ? `队友 ${i + 1}` : '四人相同', formatNumber(m.expectedStat),
        `+${formatNumber(m.leaderScoreUp * 100)}%`, `${m.leaderSkillDuration} 秒`,
    ])
    return block('协力演出条件', [
        metrics([['个人最低综合力', minimumPersonalStat || '不限制'], ['协力队长', label]]), gap(),
        table([['队友', '综合力', '队长加分', '技能时长'], ...rows]),
    ])
}

async function finishReport(event: Event, imageList: Canvas[], useEasyBG: boolean, compress: boolean) {
    const BGimage = useEasyBG ? undefined : await event.getEventBGImage()
    return [await outputFinalBuffer({ imageList, useEasyBG, BGimage, text: 'Event', compress })]
}

async function report(data: Result, event: Event, title: string, heading: string, summary: Canvas[], useEasyBG: boolean, compress: boolean) {
    summary.push(divider(), await drawAreaItems(data.item, data.itemBonuses))
    const imageList = [await drawTitle('组队计算', title), await block(heading, summary)]
    for (let i = 0; i < data.songList.length; i++) imageList.push(await drawSongResult(data, i))
    if ('distributions' in data && data.scenario.cooperative) imageList.push(await cooperativeBlock(data.scenario))
    return finishReport(event, imageList, useEasyBG, compress)
}

export async function drawPtResult(data: PtDisplay, useEasyBG: boolean, compress: boolean) {
    return runWithRenderScope(async () => {
        const medley = data.songList.length === 3
        const rewards = [
            ['演出消耗', ...data.rewards.map(r => r.label)],
            [medley ? '三曲总 PT' : '平均 PT', ...data.rewards.map(r => formatNumber(r.pt))],
        ]
        if (data.rewards[0].cp != null) rewards.push(['平均获 CP', ...data.rewards.map(r => formatNumber(r.cp))])
        const summary = [metrics([
            ['基础 PT 期望', Number(data.averagePt.toFixed(2))], ['基础 PT 范围', `${formatNumber(data.minPt)} – ${formatNumber(data.maxPt)}`],
            [medley ? '三曲平均总分' : '平均分数', data.averageScore],
        ], true), gap(), table(rewards)]
        const conditions = ptConditions(data)
        if (conditions.length) summary.push(gap(), metrics(conditions))
        const event = new Event(data.eventId)
        const mode = data.scoreMode?.mode === 'auto' ? `Auto ×${data.scoreMode.baseMultiplier}` : '手动'
        const heading = [`活动 ${data.eventId}`, event.getTypeName().split(' (')[0], ...(medley ? [] : [data.variant]),
            ...(data.scoreMode ? [mode] : []), data.scenario.includesFever ? '有 Fever' : '无 Fever'].join('  ·  ')
        return report(data, event, data.scoreMode ? '指定队伍 PT' : 'PT 最大化', heading, summary, useEasyBG, compress)
    })
}

async function drawScoreRangeSongRow(entry: ScoreRangeSongSummary, server: Server, totalPlans: number) {
    const song = new Song(entry.songId)
    const canvas = new Canvas(width, 136)
    const ctx = canvas.getContext('2d')

    let jacketLoaded = false
    if (song.isExist && song.jacketImage?.length) {
        try {
            const jacket = await song.getSongJacketImage([...new Set([server, Server.jp, Server.cn])])
            drawRoundedImage(ctx, jacket, 0, 8, 120, 120, { radius: 12 })
            jacketLoaded = true
        } catch {
            jacketLoaded = false
        }
    }
    if (!jacketLoaded) {
        ctx.save()
        roundedRectPath(ctx, 0, 8, 120, 120, 12)
        ctx.fillStyle = GUIDE_THEME.surfaceTint
        ctx.fill()
        ctx.restore()
        text(ctx, `#${entry.songId}`, 60, 68, 108, 28, GUIDE_THEME.muted)
    }

    const diffIds = Object.keys(song.difficulty ?? {})
        .map(Number)
        .filter(id => id >= 0 && id <= 4 && song.difficulty[id]?.playLevel != null)
        .sort((a, b) => a - b)

    const badgeSize = 46
    const badgeGap = 10
    const step = badgeSize + badgeGap
    const rightBlockWidth = diffIds.length ? diffIds.length * badgeSize + (diffIds.length - 1) * badgeGap : 0
    const rightStartX = width - rightBlockWidth

    for (const [idx, d] of diffIds.entries()) {
        const playLevel = song.difficulty[d].playLevel
        const x = rightStartX + idx * step
        const centerX = x + badgeSize / 2
        const isUsed = entry.difficulties.has(d)

        text(ctx, scoreRangeDifficultyLabels[d], centerX, 16, step - 2, 18, isUsed ? GUIDE_THEME.primary : GUIDE_THEME.muted)
        const badge = await drawDifficulity(d, playLevel, badgeSize, true)
        ctx.save()
        ctx.globalAlpha = isUsed ? 1 : 0.28
        drawChild(ctx, badge, x, 30)
        ctx.restore()

        const noteCount = song.notes?.[d]
        if (noteCount != null) {
            text(ctx, String(noteCount), centerX, 96, step - 2, 20, isUsed ? GUIDE_THEME.text : GUIDE_THEME.muted)
        }
        if (isUsed) {
            ctx.save()
            roundedRectPath(ctx, centerX - 9, 116, 18, 4, 2)
            ctx.fillStyle = GUIDE_THEME.primary
            ctx.fill()
            ctx.restore()
        }
    }

    const textMaxWidth = Math.max(240, rightStartX - 144 - 24)
    const band = song.bandId != null ? new Band(song.bandId) : null
    const bandName = band?.isExist ? (band.bandName?.[server] || band.bandName?.find(Boolean) || null) : null
    const tagName = song.isExist ? song.getTagName() : null
    const duration = song.isExist ? formatSongDuration(song.length) : null
    const bpm = song.isExist ? formatSongBpm(song.bpm) : null
    const planNums = [...entry.planIndices].sort((a, b) => a - b)

    text(ctx, microSongName(song, server), 144, 28, textMaxWidth, 34, GUIDE_THEME.text, 'left')
    const line2Parts = [`#${entry.songId}`, bandName, tagName].filter((v): v is string => Boolean(v))
    text(ctx, line2Parts.join('  ·  '), 144, 70, textMaxWidth, 26, GUIDE_THEME.muted, 'left')
    const line3Parts = [
        duration ? `时长 ${duration}` : null,
        bpm,
        totalPlans > 1 ? `方案 ${planNums.join(' / ')}` : null,
    ].filter((v): v is string => Boolean(v))
    if (line3Parts.length) {
        text(ctx, line3Parts.join('  ·  '), 144, 108, textMaxWidth, 25, GUIDE_THEME.muted, 'left')
    }

    return canvas
}

async function drawScoreRangeSongInfo(data: ScoreRangeDisplay, server: Server) {
    const entries = collectScoreRangeSongs(data.plans)
    if (!entries.length) return null
    const list: Canvas[] = []
    for (const [idx, entry] of entries.entries()) {
        if (idx > 0) list.push(divider())
        list.push(await drawScoreRangeSongRow(entry, server, data.plans.length))
    }
    list.push(gap(12), drawList({
        text: '高亮圆标为方案使用难度，下方数字为谱面物量。',
        textSize: 24,
        maxWidth: width,
        color: GUIDE_THEME.muted,
    }))
    return block('歌曲信息', list)
}

export async function drawScoreRange(data: ScoreRangeDisplay, useEasyBG: boolean, compress: boolean) {
    if (!data.plans.length) {
        return [data.customSongs
            ? '所选谱面和卡池没有可用的控分方案，请更换曲目、难度或目标 PT。'
            : '当前活动和卡池没有可用的控分方案，请检查卡池、Auto 倍率或目标 PT。']
    }
    return runWithRenderScope(async () => {
        const event = new Event(data.eventId)
        const server = getServerByName(data.server)
        // A single-number request only specifies a delta, not the player's current score.
        const summary = [metrics(data.currentPt ? [['待补 PT', data.delta], ['当前 PT', data.currentPt], ['目标 PT', data.targetTotalPt]]
            : [['待补 PT', data.delta], ['可选方案', data.plans.length]], true)]
        if (data.missionSupportPtBonus != null) {
            const fields: Metric[] = [['支援加成', `+${data.missionSupportPtBonus} PT`]]
            if (data.supportBand != null) fields.unshift(['支援乐队综合力', data.supportBand])
            summary.push(gap(), metrics(fields))
        }
        const pointBonusEventTypes = new Set(['challenge', 'live_try', 'mission_live', 'festival'])
        const eventType = data.eventType ?? event.eventType
        const instruction = eventType === 'medley'
            ? '巡回演出请在第一首 Auto 结束后退出。活动加成计入综合力。任选一个方案，按从左到右的顺序摆放卡牌。换位可能影响得分。'
            : eventType === 'versus'
                ? '请使用自由演出的 Auto。竞演活动加成计入得分，下方「队伍综合力」对应自由演出选队界面显示值。任选一个方案，按从左到右的顺序摆放卡牌。换位可能影响得分。'
                : '请使用自由演出的 Auto。本活动加成计入活动 PT。任选一个方案，按从左到右的顺序摆放卡牌。换位可能影响得分。'
        summary.push(gap(), drawList({ text: instruction, textSize: 30, maxWidth: width, color: GUIDE_THEME.muted }))
        const hasZeroFallback = data.plans.some(plan =>
            [AreaItemType.band, AreaItemType.attribute, AreaItemType.magazine].some(type =>
                plan.item[type] != null && plan.itemBonuses?.[type] && isZeroStat(plan.itemBonuses[type])))
        if (hasZeroFallback) {
            summary.push(drawList({
                text: '部分方案包含未配置（+0%）的道具；若游戏内对应道具已升级，请先「导入配置」或「一键升级」后再算。',
                textSize: 28, maxWidth: width, color: GUIDE_THEME.primary,
            }))
        }
        const imageList = [await drawTitle('组队计算', 'Auto 控分'),
            await block(`活动 ${data.eventId}  ·  ${event.getTypeName().split(' (')[0]}  ·  Auto ×${data.autoBaseMultiplier}`, summary)]
        for (const [i, plan] of data.plans.entries()) {
            const fields: Metric[] = [['演出局数', plan.count], ['总火耗', plan.fire], ['队伍综合力', plan.totalStat]]
            if (pointBonusEventTypes.has(eventType) || plan.bonus > 0) fields.push(['活动 PT 加成', `+${plan.bonus}%`])
            const rows = plan.plays.map(play => [
                microSongName(new Song(play.songId), server), `#${play.songId} ${['EZ', 'NM', 'HD', 'EX', 'SP'][play.difficulty]}`,
                formatNumber(play.score), `${play.cost} 火`, formatNumber(play.pt), `${play.count} 局`,
            ])
            imageList.push(await block(`方案 ${i + 1}`, [metrics(fields), gap(),
                table([['歌曲', '谱面', '每局分数', '每局消耗', '每局 PT', '次数'], ...rows], 270),
                divider(), await drawLineup(plan.team), divider(), await drawAreaItems(plan.item, plan.itemBonuses),
            ]))
        }
        const songInfo = await drawScoreRangeSongInfo(data, server)
        if (songInfo) imageList.push(songInfo)
        return finishReport(event, imageList, useEasyBG, compress)
    })
}

function timingNotice(data: buildResult) {
    if (data.timedOut && data.timeoutStage === 'timing') return '击打优化超时，已返回正常击打的组队结果。'
    if (!data.hitTiming) return normalHitNotice
    if (data.solver === 'timingSelectedTeams') return '本次已启用击打优化，详情可查看逐键谱面。'
    return '本次已启用击打优化，各技能顺序分别优化击打时机。'
}

export async function drawResult(data: buildResult, eventId: number, useEasyBG: boolean, compress: boolean, calculationId?: string) {
    return runWithRenderScope(async () => {
        const event = new Event(eventId)
        const fixedTeam = data.solver === 'timingSelectedTeams'
        const approximate = data.approximate || data.skillQueueNotices?.some(n => n.searchMayBeSuboptimal)
        const summary = [metrics([
            [fixedTeam ? '本队击打优化总分' : approximate || data.timedOut ? '方案总分' : '最高总分', data.totalScore],
            ['总综合力', data.totalStat],
        ], true)]
        if (calculationId) summary.push(divider(), metrics([
            ['计算 ID（24 小时内有效）', calculationId], ['查看本次方案', `击打详情 ${calculationId}`],
        ]))
        summary.push(gap(), drawList({ text: timingNotice(data), textSize: 30, maxWidth: width, color: GUIDE_THEME.muted }))
        if (data.timedOut && data.timeoutStage !== 'timing') {
            summary.push(drawList({ text: '组曲计算超时，已返回目前找到的最佳队伍。未确认全局最优。', textSize: 30, color: GUIDE_THEME.primary, maxWidth: width }))
        } else if (data.approximate) {
            summary.push(drawList({ text: '本次未确认全局最优，可能存在更高分的队伍。', textSize: 30, color: GUIDE_THEME.primary, maxWidth: width }))
        }
        if (data.description) summary.push(drawList({ text: `备注：${data.description}`, textSize: 30, maxWidth: width }))
        return report(data, event, data.hitTiming ? '击打优化' : '分数最大化', `活动 ${eventId}  ·  ${event.getTypeName()}`, summary, useEasyBG, compress)
    })
}
