import { Canvas } from 'skia-canvas'
import { drawCardIcon } from '@/components/card'
import { drawDatablock } from '@/components/dataBlock'
import { drawList, drawListMerge, drawListTextWithImages } from '@/components/list'
import { drawSongInListMid } from '@/components/list/song'
import { statConfig } from '@/components/list/stat'
import { drawTitle } from '@/components/title'
import { resizeImage, stackImage } from '@/components/utils'
import { drawDottedLine } from '@/image/dottedLine'
import { outputFinalBuffer } from '@/image/output'
import { runWithRenderScope } from '@/image/renderScope'
import { GUIDE_THEME } from '@/image/theme'
import type { buildResult } from '@/teamBuilder/types'
import { maxScoreProbability, normalHitNotice } from '@/teamBuilder/timingText'
import { AreaItemType } from '@/types/AreaItem'
import { Attribute } from '@/types/Attribute'
import { Band, getBandIcon } from '@/types/Band'
import { Event } from '@/types/Event'
import { Song } from '@/types/Song'

const width = 1020
const columnWidth = width / 3

async function drawBandItem(target: string) {
    const key = '乐队道具'
    if (!target) return drawList({ key, text: '未装备', maxWidth: columnWidth })
    if (target === '1000') return drawList({ key, text: '全部乐队', maxWidth: columnWidth })

    // Each group is a list of eligible bands. Some sets exclude newer bands.
    const ids = target.split(',').map(Number)
    if (ids.length === 1) {
        const image = await new Band(ids[0]).getLogo()
        const heightMax = Math.min(80, (columnWidth - 40) * image.height / image.width)
        return drawListTextWithImages({ key, content: [resizeImage({ image, heightMax })], maxWidth: columnWidth })
    }
    const size = Math.min(48, Math.floor((columnWidth - 40) / ids.length) - 4)
    const content = await Promise.all(ids.map(async id => {
        const icon = await getBandIcon(id, size)
        return icon.width === size ? icon : resizeImage({ image: icon, widthMax: size })
    }))
    return drawListTextWithImages({ key, content, spacing: 4, maxWidth: columnWidth })
}

async function drawAreaItems(items: buildResult['item']) {
    const attribute = items[AreaItemType.attribute]
    const attributeItem = !attribute || attribute === '~all'
        ? drawList({ key: '颜色道具', text: attribute ? '全部颜色' : '未装备', maxWidth: columnWidth })
        : drawListTextWithImages({
            key: '颜色道具',
            content: await Promise.all(attribute.split(',').map(value => new Attribute(value).getIcon(40))),
            maxWidth: columnWidth
        })
    const magazine = statConfig[items[AreaItemType.magazine]]
    return drawListMerge([
        await drawBandItem(items[AreaItemType.band]),
        attributeItem,
        drawList({ key: '杂志道具', text: magazine?.name ?? '未装备', maxWidth: columnWidth })
    ], width)
}

async function drawSongResult(data: buildResult, i: number) {
    const { songId, difficulty } = data.songList[i]
    const captainId = data.capital[i].card.cardId
    const team = data.team[i]
    const order = data.orders?.[i]
    const icons = await Promise.all(team.map(info => drawCardIcon({
        card: info.card,
        trainingStatus: info.training ?? true,
        illustTrainingStatus: info.illustTrainingStatus,
        limitBreakRank: info.limitBreakRank,
        cardIdVisible: true,
        skillTypeVisible: true,
        cardTypeVisible: false,
        skillLevel: info.skillLevel,
        leader: info.card.cardId === captainId
    })))
    const iconById = new Map(team.map((info, index) => [info.card.cardId, icons[index]]))
    const songImage = drawListTextWithImages({
        key: `第 ${i + 1} 首`,
        content: [await drawSongInListMid(new Song(songId), difficulty)],
        maxWidth: columnWidth
    })
    const captainImage = drawListTextWithImages({
        key: '队长',
        content: [iconById.get(captainId)],
        maxWidth: columnWidth
    })
    const medley = data.songList.length > 1
    const stat = (key: string, value: number) => drawList({ key, text: String(value), maxWidth: columnWidth })
    const stats = stackImage([
        stat(medley ? '本曲得分' : '分数', data.score[i]),
        medley ? stat('累计分', data.score.slice(0, i + 1).reduce((sum, score) => sum + score, 0)) : new Canvas(1, 40),
        stat('综合力', data.stat[i]),
    ])
    const list = [drawListMerge([songImage, captainImage, stats], width), new Canvas(1, 16)]

    // Older saved compositions only contain the first five skill activations.
    if (order) {
        const positions = order.recommendedTeamCardIds
        list.push(drawListTextWithImages({
            key: data.hitTiming ? '推荐站位（从左到右 1 至 5 号位）' : '最佳站位（从左到右 1 至 5 号位）',
            content: positions.map(id => iconById.get(id)),
            maxWidth: width,
            spacing: 20
        }))
        const slots = [...order.skillOrderCardIds, captainId].map(id => positions.indexOf(id) + 1)
        list.push(drawListMerge([
            drawList({ key: '技能触发顺序（第 6 次为队长）', text: slots.join('>'), textSize: 34, maxWidth: 580 }),
            drawList({
                key: '最高分概率',
                text: maxScoreProbability(order),
                textSize: 32,
                maxWidth: width - 580
            })
        ], width, false, 'top', [580, width - 580]))
    } else {
        list.push(drawListTextWithImages({
            key: '技能触发顺序（第 6 次由队长发动）',
            content: icons,
            maxWidth: width,
            spacing: 20
        }))
    }
    const queue = data.skillQueueNotices?.find(n => n.songId === songId && n.difficulty === difficulty)
    if (queue) {
        list.push(drawList({
            text: queue.searchMayBeSuboptimal
                ? '已计入技能延后。连锁排队可能导致搜索遗漏更高分的队伍。'
                : '计算已计入技能排队导致的延后触发。',
            color: queue.searchMayBeSuboptimal ? GUIDE_THEME.primary : GUIDE_THEME.muted,
            textSize: 30,
            maxWidth: width
        }))
    }
    return drawDatablock({ list })
}

function timingNotice(data: buildResult) {
    if (data.timedOut && data.timeoutStage === 'timing') return '击打优化超时，已返回正常击打的组队结果。'
    if (!data.hitTiming) return normalHitNotice
    if (data.solver === 'timingSelectedTeams') return '本次已启用击打优化，详情可查看逐键谱面。'
    return '本次已启用击打优化，各技能顺序分别优化击打时机。'
}

export async function drawResult(data: buildResult, eventId: number, useEasyBG: boolean, compress: boolean, calculationId?: string) {
    return runWithRenderScope(async () => {
        const fixedTeam = data.solver === 'timingSelectedTeams'
        const approximate = data.approximate || data.skillQueueNotices?.some(n => n.searchMayBeSuboptimal)
        const divider = drawDottedLine({
            width, height: 30, startX: 5, startY: 15, endX: width - 5, endY: 15, radius: 2, gap: 10, color: GUIDE_THEME.divider,
        })
        const summary = [
            drawListMerge([
                drawList({ key: fixedTeam ? '本队击打优化总分' : approximate || data.timedOut ? '方案总分' : '最高总分', text: String(data.totalScore), maxWidth: width / 2 }),
                drawList({ key: '总综合力', text: String(data.totalStat), maxWidth: width / 2 })
            ], width),
            divider,
            await drawAreaItems(data.item)
        ]
        if (calculationId) {
            summary.push(divider, drawListMerge([
                drawList({ key: '计算 ID（24 小时内有效）', text: calculationId, textSize: 34, maxWidth: width / 2 }),
                drawList({ key: '查看本次方案', text: `击打详情 ${calculationId}`, textSize: 32, maxWidth: width / 2 }),
            ], width))
        }
        summary.push(drawList({
            text: timingNotice(data), textSize: 30, maxWidth: width,
            color: data.hitTiming ? GUIDE_THEME.text : GUIDE_THEME.primary,
        }))
        if (data.timedOut && data.timeoutStage !== 'timing') {
            summary.push(drawList({ text: '组曲计算超时，已返回目前找到的最佳队伍。未确认全局最优。', textSize: 30, color: GUIDE_THEME.primary, maxWidth: width }))
        } else if (data.approximate) {
            summary.push(drawList({ text: '本次未确认全局最优，可能存在更高分的队伍。', textSize: 30, color: GUIDE_THEME.primary, maxWidth: width }))
        }
        if (data.description) {
            summary.push(drawList({ key: '备注', text: data.description, maxWidth: width }))
        }
        const imageList = [await drawTitle('计算', '结果'), await drawDatablock({ list: summary })]
        for (let i = 0; i < data.songList.length; i++) {
            imageList.push(await drawSongResult(data, i))
        }
        const BGimage = useEasyBG ? undefined : await new Event(eventId).getEventBGImage()
        return [await outputFinalBuffer({ imageList, useEasyBG, BGimage, text: 'Event', compress })]
    })
}
