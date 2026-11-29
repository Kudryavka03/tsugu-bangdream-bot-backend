import { Card } from "@/types/Card";
import mainAPI, { preCacheIcon, setMainAPI } from "@/types/_Main"
import { match, checkRelationList, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas } from 'skia-canvas'
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { line } from '@/components/list';
import { stackImage, stackImageHorizontal, resizeImage } from '@/components/utils'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { Server, getIcon, getServerByName, getServerByPriority } from '@/types/Server'
import { Event, getPresentEvent, sortEventList } from '@/types/Event';
import type { SongMetaSkill } from '@/types/Song';
import { drawCardListInList } from '@/components/list/cardIconList';
import { GetProbablyTimeDifference, changeTimefomant } from '@/components/list/time';
import { drawTextWithImages } from '@/image/text';
import { drawEventDetail, getEventGachaAndCardList } from './eventDetail'
import { drawDottedLine } from '@/image/dottedLine'
import { statConfig } from '@/components/list/stat'
import { globalDefaultServer } from '@/config';
import { Image } from 'skia-canvas';
import pLimit from 'p-limit'
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { getLogicalHeight } from '@/image/surfaceShadow';
import { planEventListLayout, EventListColumn } from './eventListLayout';
import { appendEventListRewardStamps, drawEventListHeading } from './eventListVisual';
const configuredEventConcurrency = Number(process.env.TSUGU_EVENT_LIST_CONCURRENCY)
const eventSubConcurrency = Number.isFinite(configuredEventConcurrency) && configuredEventConcurrency > 0
    ? Math.floor(configuredEventConcurrency)
    : 3
const limitSub = pLimit(eventSubConcurrency);
const limitMain = pLimit(7);
const maxHeight = 7000
const maxColumns = 7
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { loadImageOnce } from "@/components/card";

if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }



//表格用默认虚线


export async function initForWorker() {
    await loadImageOnce()
    await preCacheIcon()
}
export async function drawEventList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, compress: boolean,apiData?:object, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0], feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    if (apiData) {
        setMainAPI(apiData)
        //await loadImageOnce()
        //await preCacheIcon()
    }
    //计算模糊搜索结果
    var heavyLoad = false
    var tempEventList: Array<Event> = [];//最终输出的活动列表
    var eventIdList: Array<number> = Object.keys(mainAPI['events']).map(Number);//所有活动ID列表
    for (let i = 0; i < eventIdList.length; i++) {
        const tempEvent = new Event(eventIdList[i]);
        var isMatch = match(matches, tempEvent, ['eventId']);
        
        // 如果在所有所选服务器列表中都不存在，则不输出
        var numberOfNotReleasedServer = 0;
        for (var j = 0; j < displayedServerList.length; j++) {
            var server = displayedServerList[j];
            if (tempEvent.startAt[server] == null) {
                numberOfNotReleasedServer++;
            }
        }
        if (numberOfNotReleasedServer == displayedServerList.length) {
            isMatch = false;
        }
          // 全服务器输出

        //如果有数字关系词，则判断关系词
        if (matches._relationStr != undefined) {
            //如果之后范围的话则直接判断
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempEvent.eventId, matches._relationStr as string[])
            }
        }

        if (isMatch) {
            tempEventList.push(tempEvent);
        }
    }
    if (tempEventList.length == 0) {
        return ['没有搜索到符合条件的活动']
    }
    if (tempEventList.length == 1) {
        return await drawEventDetail(tempEventList[0].eventId,[...new Set([mainServer, ...displayedServerList])],true,compress,mainServer,feverSkill)
    }
    // 按照开始时间排序
    sortEventList(tempEventList,displayedServerList)
    if (tempEventList.length >= 25 && isMainThread) return null

    var eventPromises: Promise<{ index: number, image: Canvas }>[] = [];
    //console.log(tempEventList)
    await Promise.all(tempEventList.map(e => e.initFull(false)));
    if (tempEventList.length <25 && isMainThread){ // 如果查询数量少于25且我不是Worker
        for (let i = 0; i < tempEventList.length; i++) {
            eventPromises.push(
                limitMain(async () => ({
                    index: i,
                    image: await drawEventInList(
                        tempEventList[i],
                        displayedServerList,
                        mainServer
                    )
                }))
            )
        }
    }
    else{   // 降级同步输出
        if (isMainThread) return null // 如果不是worker，那么就返回null。Null被中间件捕获到后会直接发去Worker请求
        logger('drawEventList','Concurrent Level down to sync draw! Reason: tempEventList is too large,size is ' + tempEventList.length);
        heavyLoad = true
        for (let i = 0; i < tempEventList.length; i++) {
            eventPromises.push(
                limitSub(async () => ({
                    index: i,
                    image: await drawEventInList(
                        tempEventList[i],
                        displayedServerList,
                        mainServer
                    )
                }))
            )
        }
    }

    var eventResults = await Promise.all(eventPromises);
    eventPromises.length = 0    // 清理对promise的引用
    eventResults.sort((a, b) => a.index - b.index);

    const title = await drawTitle(`查询  共${tempEventList.length}条结果`, '活动列表');
    const tips = heavyLoad ? await drawTips({text:'[优先级降级] 查询数量过多，CiRCLE工作人员喘不过气啦！'}) : undefined;
    const pages = planEventListLayout(eventResults.map(result => result.image), {
        rowGap: line.height,
        columnGap: 30,
        minimumColumnWidth: line.width,
        maxHeight,
        maxColumns,
        outerWidth: 200,
        // drawDatablockHorizontal padding, output margin and component gaps.
        outerHeight: 100 + 80 + getLogicalHeight(title) + 34 * (tips ? 3 : 2) + (tips ? getLogicalHeight(tips) : 0),
        minimumOutputWidth: Math.max(title.width, tips?.width ?? 0),
    });
    const output: Array<Buffer | string> = [];
    if (pages.length > 1) output.push('活动列表过长，已经拆分输出');
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
        const page = pages[pageIndex];
        const images: Canvas[] = [];
        for (let columnIndex = 0; columnIndex < page.columns.length; columnIndex++) {
            if (columnIndex > 0) images.push(drawDottedLine({
                width: 30, height: page.height,
                startX: 15, startY: 5, endX: 15, endY: page.height - 5,
                radius: 2, gap: 10, color: '#a8a8a8',
            }));
            images.push(drawEventColumn(eventResults, page.columns[columnIndex]));
        }
        const all: Canvas[] = [
            pages.length === 1 ? title : await drawTitle(`查询  共${tempEventList.length}条结果`, `活动列表 ${pageIndex + 1}/${pages.length}`),
            await drawDatablockHorizontal({ list: images }),
        ];
        if (tips) all.push(tips);
        output.push(await outputFinalBuffer({ imageList: all, useEasyBG: true, compress }));
        // Release each page's source activity canvases before rendering the next.
        for (const column of page.columns) {
            for (let index = column.start; index < column.end; index++) eventResults[index].image = undefined;
        }
    }
    return output;

}
function drawEventColumn(eventResults: { image: Canvas }[], column: EventListColumn): Canvas {
    const images: Canvas[] = [];
    const rowLine = column.width === line.width ? line : drawDottedLine({
        width: column.width, height: line.height,
        startX: 5, startY: line.height / 2, endX: column.width - 5, endY: line.height / 2,
        radius: 2, gap: 10, color: '#a8a8a8',
    });
    for (let index = column.start; index < column.end; index++) {
        if (index > column.start) images.push(rowLine);
        images.push(eventResults[index].image);
    }
    const content = stackImage(images);
    // A single short activity can be narrower than the shared row separators.
    if (content.width === column.width) return content;
    const canvas = new Canvas(column.width, content.height);
    canvas.getContext('2d').drawImage(content, 0, 0);
    return canvas;
}
async function drawEventInList(event: Event, displayedServerList: Server[] = globalDefaultServer, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0]): Promise<Canvas> {
    //await event.initFull(false) //优化调度

    var textSize = 25 * 3 / 4;
    var content = []
    var Tips = []
    //活动类型
    const nameServer = getServerByPriority(event.eventName.map(name => name || null), [mainServer, ...displayedServerList]);
    const titleImage = drawEventListHeading(`ID: ${event.eventId}  ${event.getTypeName()}  ${event.eventName[nameServer] ?? ''}`, textSize);
    //活动时间
    var numberOfServer = Math.min(displayedServerList.length, 2)
    const currentEvent = getPresentEvent(getServerByName("cn"));
    var getIconPromise:Promise<Image>[] = []
    for (var i = 0; i < numberOfServer; i++) {
        let server = displayedServerList[i]
        if (server == getServerByName('cn') && event.startAt[server] == null ) {//&& event.eventId > currentEvent.eventId
            getIconPromise.push(getIcon(server))
            Tips.push(`${changeTimefomant(GetProbablyTimeDifference(event.eventId, currentEvent),Server.cn)} (预计开放)\n`)
        }
        else {
            getIconPromise.push(getIcon(server))
            Tips.push(`${changeTimefomant(event.startAt[server],server)} - ${changeTimefomant(event.endAt[server],server)}\n`)
        }
    }
    //console.log(`${changeTimefomant(GetProbablyTimeDifference(299, currentEvent))}`)
    //活动加成
    //属性
    var attributeListPromise:Promise<Image>[] = []
    var attributeList = event.getAttributeList()
    var attributePrecent = []
    for (var precent in attributeList) {
        for (var i = 0; i < attributeList[precent].length; i++) {
            attributeListPromise.push(attributeList[precent][i].getIcon())
        }
        attributePrecent.push(`+${precent}% `)
    }
    var characterListPromise:Promise<Image>[] = []
    //角色

    var characterPrecent = []
    var characterList = event.getCharacterList()
    for (var precent in characterList) {
        for (var i = 0; i < characterList[precent].length; i++) {
            characterListPromise.push(characterList[precent][i].getIcon())
        }
        characterPrecent.push(`+${precent}% `)
    }
    var statText = ''
    //偏科，如果有的话
    if (Object.keys(event.eventCharacterParameterBonus).length != 0) {
        
        for (const i in event.eventCharacterParameterBonus) {
            if (i == 'eventId') {
                continue
            }
            if (Object.prototype.hasOwnProperty.call(event.eventCharacterParameterBonus, i)) {
                const element = event.eventCharacterParameterBonus[i];
                if (element == 0) {
                    continue
                }
                statText += ` ${statConfig[i].name} +${element}%`
            }
        }
        //content.push(statText)
    }
    var getBannerImagePromise:Promise<Image | Canvas>[] = []
    getBannerImagePromise.push(event.getBannerImage([...new Set([mainServer, ...displayedServerList])]))


    //活动期间卡池卡牌
    var cardList: Card[] = []
    var cardIdList: number[] = []//用于去重
    var getEventGachaAndCardListPromise = []
    
    
    for (var i = 0; i < displayedServerList.length; i++) {
        var server = displayedServerList[i]
        // var EventGachaAndCardList = await getEventGachaAndCardList(event, server, true)
        getEventGachaAndCardListPromise.push(getEventGachaAndCardList(event, server, true))
    }
    
    
   // 这里只展示活动Up的那五张卡牌
   /*
    var server = Server.jp
    getEventGachaAndCardListPromise.push(getEventGachaAndCardList(event, server, true))
    */

    const results = await Promise.all([
        Promise.all(getIconPromise),
        Promise.all(attributeListPromise),
        Promise.all(characterListPromise),
        Promise.all(getBannerImagePromise),
        Promise.all(getEventGachaAndCardListPromise),
        event.getRewardStamp(mainServer),
    ]);
    const [
        getIconResult,
        attributeListResult,
        characterListResult,
        getBannerImageResult,
        getEventGachaAndCardListResult,
        rewardStamps,
    ] = results

    // clear ref
    getIconPromise.length = 0
    attributeListPromise.length = 0
    characterListPromise.length = 0
    getBannerImagePromise.length = 0
    getEventGachaAndCardListPromise.length = 0
    
    for(var i = 0;i<getIconResult.length;i++){
        content.push(getIconResult[i], Tips[i])
    }

    for(var ap of attributePrecent){
        for(var r1 of attributeListResult){
            content.push(r1)
        }
        content.push(`${ap}`)
    }



    for(var cp of characterPrecent){
        for(var r2 of characterListResult){
            content.push(r2)
        }
        content.push(`${cp}`)
    }

    content.push(statText)
    var bannerImageR = getBannerImageResult[0]


    var textImage = stackImage([titleImage, drawTextWithImages({
        content: content,
        textSize,
        maxWidth: 500
    })]);
    content.length = 0
    Tips.length = 0     // clear mem
    const eventBannerImage = resizeImage({
        image: bannerImageR,
        heightMax: 100
    })
    var imageUp = stackImageHorizontal([eventBannerImage, new Canvas(20, 1), textImage])

    //const getEventGachaAndCardListResult = await Promise.all(getEventGachaAndCardListPromise)

    for(var getEventGachaAndCardListResultSub of getEventGachaAndCardListResult){
        var tempGachaCardList = getEventGachaAndCardListResultSub.gachaCardList
        for (let i = 0; i < tempGachaCardList.length; i++) {
            const tempCard = tempGachaCardList[i];
            if (cardIdList.indexOf(tempCard.cardId) != -1) {
                continue
            }
            cardIdList.push(tempCard.cardId)
            cardList.push(tempCard)
        }
    }

    var rewardCards = event.rewardCards
    for (var i = 0; i < rewardCards.length; i++) {
        cardList.push(new Card(rewardCards[i]))
    }
    var imageDown = await drawCardListInList({
        cardList: cardList,
        lineHeight: 110,
        trainingStatus: false,
        cardIdVisible: true,
        leftPadding: 3,
    })
    const result = stackImage([imageUp, appendEventListRewardStamps(imageDown, rewardStamps ?? [])]);


    return result
}
