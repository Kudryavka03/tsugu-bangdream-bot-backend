import { Event } from '@/types/Event';
import { Card } from '@/types/Card'
import { drawList, drawListByServerList, drawListMerge, drawListTextWithImages } from '@/components/list';
import { drawDottedLine } from '@/image/dottedLine'
import { drawDatablock } from '@/components/dataBlock'
import { Image, Canvas } from 'skia-canvas'
import { drawAttributeInList } from '@/components/list/attribute'
import { drawCharacterInList } from '@/components/list/character'
import { statConfig } from '@/components/list/stat'
import { Server } from '@/types/Server';
import { drawTitle } from '@/components/title'
import { outputFinalBuffer } from '@/image/output'
import { Song } from '@/types/Song'
import { drawSongInListBig } from '@/components/list/song';
import { resizeImage, stackImage } from '@/components/utils';
import { drawCardIcon } from '@/components/card'
import { runWithRenderScope } from '@/image/renderScope'
import { drawCrispImage } from '@/image/resample'
import { eventTypeList, playerDetail, previewLimit, ptLiveVariants } from '@/teamBuilder/types';
import { drawText } from '@/image/text';
import { AreaItemType, AreaItemTypeList } from '@/types/AreaItem';
import { Band } from '@/types/Band';
import { Attribute } from '@/types/Attribute'
import mainAPI, { eventCharacterParameterBonusFix } from '@/types/_Main';
import { Character } from '@/types/Character';
import { drawRoundedRectWithText } from '@/image/drawRect';
import { checkCard } from '@/teamBuilder/dataPrepare';
export async function drawTeamBuildDetail(player: playerDetail, server: Server, useEasyBG: boolean, compress: boolean, page = 1) {
    return runWithRenderScope(async () => {
    const event = new Event(player.currentEvent)
    if (!event.isExist) {
        return ['错误: 活动不存在']
    }
    if (!ptLiveVariants.has(event.eventType)) {
        return ['错误：活动序号' + player.currentEvent + `类型为${event.eventType}，请使用 组队计算+活动序号 设置正确的活动`]
    }
    let defaultServer: Server = server
    if (!event.startAt[defaultServer]) {
        defaultServer = Server.jp
    }
    const cardIds = Object.keys(player.cardList).filter(id => mainAPI['cards']?.[id])
    const pageCount = Math.max(1, Math.ceil(cardIds.length / previewLimit))
    if (page > pageCount) return [`卡池共 ${pageCount} 页，请用「组队计算 -p 页码」查看。`]
    await event.initFull()
    if (!Object.keys(event.eventCharacterParameterBonus ?? {}).length) {
        event.eventCharacterParameterBonus = eventCharacterParameterBonusFix?.[event.eventId] ?? {}
    }
    var list: Array<Image | Canvas> = []
    const widthMax = 1200, line: Canvas = drawDottedLine({
        width: widthMax,
        height: 30,
        startX: 5,
        startY: 15,
        endX: widthMax - 5,
        endY: 15,
        radius: 2,
        gap: 10,
        color: "#a8a8a8"
    })

    //bannner
    var eventBannerImage = await event.getBannerImage()
    list.push(resizeImage({
        image: eventBannerImage,
        widthMax
    }))
    list.push(new Canvas(widthMax, 30))

    //标题
    list.push(await drawListByServerList(event.eventName, '活动名称', [defaultServer], widthMax))
    list.push(line)

    //类型
    var typeImage = await drawList({
        key: '类型', text: event.getTypeName(), maxWidth: widthMax
    })

    //活动ID
    var IdImage = await drawList({
        key: 'ID', text: event.eventId.toString(), maxWidth: widthMax
    })

    list.push(drawListMerge([typeImage, IdImage], widthMax))
    if (event.eventType === 'mission_live') {
        list.push(drawList({ text: '任务 LIVE 请填写活动支援乐队综合力，例如「开始计算 pt 支援282999」。', textSize: 32, maxWidth: widthMax }))
    } else if (!eventTypeList.includes(event.eventType)) {
        list.push(drawList({ text: '本活动仅支持 PT 最大化，请发送「开始计算 pt」。', maxWidth: widthMax }))
    }
    list.push(line)

    //活动属性加成
    var attributeImage = []
    attributeImage.push(await drawList({
        key: '活动加成'
    }))
    var attributeList = event.getAttributeList()
    for (const i in attributeList) {
        if (Object.prototype.hasOwnProperty.call(attributeList, i)) {
            const element = attributeList[i];
            attributeImage.push(await drawAttributeInList({
                content: element,
                text: ` +${i}%`
            }))
        }
    }

    //活动角色加成
    var characterImage = []
    characterImage.push(await drawList({
        key: '活动角色加成'
    }))
    var characterList = event.getCharacterList()
    for (const i in characterList) {
        if (Object.prototype.hasOwnProperty.call(characterList, i)) {
            const element = characterList[i];
            characterImage.push(await drawCharacterInList({
                content: element,
                text: ` +${i}%`
            }))
        }
    }

    //活动偏科加成(stat)
    var statText = ''
    for (const i in event.eventCharacterParameterBonus) {
        if (i == 'eventId') {
            continue
        }
        if (Object.prototype.hasOwnProperty.call(event.eventCharacterParameterBonus, i)) {
            const element = event.eventCharacterParameterBonus[i];
            if (element == 0) {
                continue
            }
            statText += `${statConfig[i].name} + ${element}%  `
        }
    }
    var statImage = await drawList({
        key: '活动偏科加成',
        text: statText
    })
    list.push(drawListMerge([stackImage(attributeImage), stackImage(characterImage), undefined, statImage], widthMax))
    list.push(line)
    
    //成员加成
    list.push(await drawList({
        key: '活动成员加成'
    }))
    var cardList = event.getMemberList()
    for (const i in cardList) {
        if (Object.prototype.hasOwnProperty.call(cardList, i)) {
            // const element = cardList[i];
            const cardIconList: Array<Image | Canvas | string> = await Promise.all(
                cardList[i].map(card =>
                    drawCardIcon({
                        card,
                        cardIdVisible: true,
                        skillTypeVisible: true,
                        cardTypeVisible: true,
                        trainingStatus: false
                    })
                )
            )
            cardIconList.push(`  +${i}%`)
            list.push(drawListTextWithImages({
                content: cardIconList,
                maxWidth: widthMax
            }))
        }
    }
    
    var listImage = await drawDatablock({ list })
    //创建最终输出数组

    var all = []
    all.push(await drawTitle('查询', '活动'))

    all.push(listImage)

    //选择歌曲
    const songList = player.eventSongs[player.currentEvent]
    const songImage = await Promise.all(
        songList.map(({ songId, difficulty }) => drawSongInListBig(new Song(songId), difficulty))
    )
    all.push(await drawDatablock({
        topLeftText: '选择歌曲',
        list: [drawListMerge(songImage, widthMax, true, "bottom")]
    }))

    //卡牌列表
    const cardIconList = await Promise.all(
        cardIds.slice((page - 1) * previewLimit, page * previewLimit).map(cardId => {
            const { training, illustTrainingStatus, limitBreakRank, skillLevel } = player.cardList[cardId]
            return drawCardIcon({
                card: new Card(parseInt(cardId)),
                trainingStatus: training ?? true,
                illustTrainingStatus: illustTrainingStatus,
                limitBreakRank,
                cardIdVisible: true,
                skillTypeVisible: true,
                cardTypeVisible: false,
                skillLevel
            })
        })
    )
    const cardIconListInList = [], rowMax = 6
    for (var i = 0; i < cardIconList.length; i += rowMax) {
        cardIconListInList.push(drawListTextWithImages({
            content: cardIconList.slice(i, i + rowMax),
            spacing: 16,
            maxWidth: widthMax
        }))
    }
    if (cardIds.length > previewLimit) {
        cardIconListInList.push(await drawText({
            text: `共 ${cardIds.length} 张 · 第 ${page}/${pageCount} 页 · 组队计算 -p 页码 · 全部卡牌参与计算`,
            maxWidth: widthMax
        }))
    }
    const msg = checkCard(player, event.eventType)
    if (msg.length > 0) {
        cardIconListInList.push(await drawText({
            text: cardIds.length < Object.keys(player.cardList).length
                ? `${msg}，或发送「删除卡牌 卡牌ID」移除失效卡牌`
                : msg,
            maxWidth: widthMax
        }))
    }
    all.push(await drawDatablock({
        topLeftText: '卡牌列表',
        list: cardIconListInList,
        maxWidth: widthMax
    }))

    //区域道具加成
    const areaItemList = [], areaItemPercent = player.getAreaItemPercent(server)
    for (const key in areaItemPercent) {
        areaItemList.push(await drawList({
            key: AreaItemTypeList[key],
            maxWidth: widthMax
        }))
        const list = []
        let rowMax
        switch (parseInt(key)) {
            case AreaItemType.band:
                for (const bandId in areaItemPercent[key]) {
                    const content = []
                    content.push(bandId == '1000' ? await drawText({
                        text: '全部乐队',
                        maxWidth: widthMax
                    }) : resizeImage({
                        image: await (new Band(parseInt(bandId))).getLogo(),
                        heightMax: 80
                    }))
                    content.push(` +${Math.round(areaItemPercent[key][bandId].stat.performance * 10000) / 100}%`)
                    list.push(drawListTextWithImages({
                        content,
                        maxWidth: widthMax
                    }))
                }
                rowMax = 3
                break
            case AreaItemType.attribute:
                const keys = Object.keys(areaItemPercent[key])
                keys.sort()
                for (const attribute of keys) {
                    const content = []
                    content.push(attribute == '~all' ? await drawText({
                        text: '全部颜色',
                        maxWidth: widthMax
                    }) : resizeImage({
                        image: await (new Attribute(attribute)).getIcon(40),
                        heightMax: 40
                    }))
                    content.push(` +${Math.round(areaItemPercent[key][attribute].stat.performance * 10000) / 100}%`)
                    list.push(drawListTextWithImages({
                        content,
                        lineSpacing: 40,
                        maxWidth: widthMax
                    }))
                }
                rowMax = 4
                break
            case AreaItemType.magazine:
                for (const stat in areaItemPercent[key]) {
                    const text = `${statConfig[stat].name} +${Math.round(areaItemPercent[key][stat].stat[stat] * 10000) / 100}%`
                    list.push(await drawList({
                        text,
                        lineSpacing: 40,
                        maxWidth: widthMax
                    }))
                }
                rowMax = 3
                break
        }
        for (var i = 0; i < list.length; i += rowMax) {
            const tmplist = list.slice(i, i + rowMax)
            areaItemList.push(drawListMerge(tmplist, widthMax, false, "center"))
        }
        areaItemList.push(line)
    }
    areaItemList.pop()
    all.push(await drawDatablock({
        topLeftText: '区域道具加成',
        list: areaItemList
    }))

    //角色加成

    const characterBounsList = []
    {
        const canvas = new Canvas(widthMax, 100)
        const ctx = canvas.getContext("2d")
        ctx.drawCanvas(drawRoundedRectWithText({
            text: `演出`,
            textSize: 40,
            height: 60,
            color: "#E675A0"
        }), 130, 0)
        ctx.drawCanvas(drawRoundedRectWithText({
            text: `技巧`,
            textSize: 40,
            height: 60,
            color: "#6EB8E7"
        }), Math.round(widthMax / 3 + 130), 0)
        ctx.drawCanvas(drawRoundedRectWithText({
            text: `形象`,
            textSize: 40,
            height: 60,
            color: "#F6C964"
        }), Math.round(widthMax / 3 * 2 + 130), 0)
        const list = [], rowMax = 5, iconWidth = 50, height = 150, spacing = 5, bouns = player.characterBouns, width = Math.round(widthMax / rowMax)
        for (const i in mainAPI['characters']) {
            const character = new Character(parseInt(i))
            const icon = await character.getIcon()
            const canvas = new Canvas(width, height)
            const ctx = canvas.getContext("2d")
            drawCrispImage(ctx, icon, spacing, Math.round((height - iconWidth) / 2), iconWidth, iconWidth)
            ctx.drawCanvas(drawRoundedRectWithText({
                text: `${(bouns[i].potential.performance * 100).toFixed(1)}% ${(bouns[i].characterTask.performance * 100).toFixed(1)}%`,
                textSize: 25,
                color: "#E675A0",
                height: 40,
                width: width - iconWidth - 3 * spacing,
            }), iconWidth + 2 * spacing, spacing)
            ctx.drawCanvas(drawRoundedRectWithText({
                text: `${(bouns[i].potential.technique * 100).toFixed(1)}% ${(bouns[i].characterTask.technique * 100).toFixed(1)}%`,
                textSize: 25,
                color: "#6EB8E7",
                height: 40,
                width: width - iconWidth - 3 * spacing
            }), iconWidth + 2 * spacing, Math.round(height / 3 + spacing))
            ctx.drawCanvas(drawRoundedRectWithText({
                text: `${(bouns[i].potential.visual * 100).toFixed(1)}% ${(bouns[i].characterTask.visual * 100).toFixed(1)}%`,
                textSize: 25,
                color: "#F6C964",
                height: 40,
                width: width - iconWidth - 3 * spacing
            }), iconWidth + 2 * spacing, Math.round(height / 3 * 2 + spacing))
            list.push(canvas)
        }
        characterBounsList.push(canvas)
        for (let i = 0; i < list.length; i += rowMax) {
            const tmplist = list.slice(i, i + rowMax)
            characterBounsList.push(drawListMerge(tmplist, widthMax, false, "center"))
            characterBounsList.push(new Canvas(1, 5))
        }
        characterBounsList.pop()
    }
    all.push(await drawDatablock({
        topLeftText: '角色加成',
        list: characterBounsList
    }))
    
    
    var BGimage = useEasyBG ? undefined : (await event.getEventBGImage())

    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: useEasyBG,
        BGimage,
        text: 'Event',
        compress: compress,
    })

    return [buffer];
    });
}
