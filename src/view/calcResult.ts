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
import { AreaItemType } from '@/types/AreaItem'
import { Attribute } from '@/types/Attribute'
import { Band, getBandIcon } from '@/types/Band'
import { Event } from '@/types/Event'
import { Song } from '@/types/Song'

const width = 1020
const columnWidth = width / 3

async function drawBandItem(target: string) {
    const key = '乐队道具'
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
    const attribute = String(items[AreaItemType.attribute])
    const attributeItem = attribute === '~all'
        ? drawList({ key: '颜色道具', text: '全部颜色', maxWidth: columnWidth })
        : drawListTextWithImages({
            key: '颜色道具',
            content: await Promise.all(attribute.split(',').map(value => new Attribute(value).getIcon(40))),
            maxWidth: columnWidth
        })
    const magazine = statConfig[items[AreaItemType.magazine]]
    return drawListMerge([
        await drawBandItem(String(items[AreaItemType.band])),
        attributeItem,
        drawList({ key: '杂志道具', text: magazine.name, maxWidth: columnWidth })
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
    const stats = stackImage([
        drawList({ key: '分数', text: String(data.score[i]), maxWidth: columnWidth }),
        new Canvas(1, 40),
        drawList({ key: '综合力', text: String(data.stat[i]), maxWidth: columnWidth })
    ])
    const list = [drawListMerge([songImage, captainImage, stats], width), new Canvas(1, 16)]

    // Older saved compositions only contain the first five skill activations.
    if (order) {
        const positions = order.recommendedTeamCardIds
        list.push(drawListTextWithImages({
            key: '推荐站位（从左到右 1 至 5 号位）',
            content: positions.map(id => iconById.get(id)),
            maxWidth: width,
            spacing: 20
        }))
        const slots = [...order.skillOrderCardIds, captainId].map(id => positions.indexOf(id) + 1)
        const probability = (100 * order.maxScorePathCount / order.totalPathCount).toFixed(2)
        list.push(drawListMerge([
            drawList({ key: '技能触发顺序（第 6 次为队长）', text: slots.join(' → '), textSize: 34, maxWidth: 580 }),
            drawList({
                key: data.hitTiming ? '最高分顺序权重' : '最高分概率',
                text: `${probability}%（${order.maxScorePathCount}/${order.totalPathCount}）`,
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

export async function drawResult(data: buildResult, eventId: number, useEasyBG: boolean, compress: boolean) {
    return runWithRenderScope(async () => {
        const approximate = data.approximate || data.skillQueueNotices?.some(n => n.searchMayBeSuboptimal)
        const summary = [
            drawListMerge([
                drawList({ key: approximate ? '方案总分' : '最高总分', text: String(data.totalScore), maxWidth: width / 2 }),
                drawList({ key: '总综合力', text: String(data.totalStat), maxWidth: width / 2 })
            ], width),
            drawDottedLine({ width, height: 30, startX: 5, startY: 15, endX: width - 5, endY: 15, radius: 2, gap: 10, color: GUIDE_THEME.divider }),
            await drawAreaItems(data.item)
        ]
        if (data.approximate) {
            summary.push(drawList({ text: '本次未确认全局最优，可能存在更高分的队伍。', textSize: 30, color: GUIDE_THEME.primary, maxWidth: width }))
        }
        if (data.hitTiming) {
            summary.push(drawList({ text: '已开启击打优化，各技能顺序分别计算最佳击打时机。', textSize: 30, maxWidth: width }))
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
