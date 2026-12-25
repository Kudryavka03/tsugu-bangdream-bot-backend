import { Event, eventSongsUseFever, getEventFeverRuleLines, hasSongRanking } from '@/types/Event';
import { getEventScoreLeaders, getEventTopTeam, type EventScoreLeader } from '@/types/EventScoreLeader';
import { Card } from '@/types/Card'
import { Character } from '@/types/Character';
import { drawList, line, drawListByServerList, drawListMerge, drawListTextWithImages } from '@/components/list';
import { drawCardIcon } from '@/components/card';
import { drawDatablock } from '@/components/dataBlock'
import { drawGachaDatablock } from '@/components/dataBlock/gacha'
import { Image, Canvas } from 'skia-canvas'
import { drawBannerImageCanvas } from '@/components/dataBlock/utils'
import { drawTimeInList } from '@/components/list/time';
import { drawText } from '@/image/text';
import { GUIDE_THEME } from '@/image/theme';
import { drawAttributeInList } from '@/components/list/attribute'
import { drawCharacterInList } from '@/components/list/character'
import { statConfig } from '@/components/list/stat'
import { drawCardListInList } from '@/components/list/cardIconList'
import { getPresentGachaList, Gacha, getGachaCatalogGeneration } from '@/types/Gacha'
import { getServerByPriority, Server, serverList } from '@/types/Server';
import { drawTitle } from '@/components/title'
import { outputFinalBuffer } from '@/image/output'
import { drawDegreeListOfEvent } from '@/components/list/degreeList';
import { Song, SongMetaSkill, getPresentSongList } from '@/types/Song'
import { drawSongListDataBlock } from '@/components/dataBlock/songList';
import { globalDefaultServer, serverNameFullList } from '@/config';
import { drawSongInListForQuerySongInto, drawSongListInListWithMoreDetail } from '@/components/list/song';
import { getSongMetaReference } from '@/types/SongQueryMeta';
import { getLogicalHeight } from '@/image/surfaceShadow';
import mainAPI from '@/types/_Main';
import { drawEventTeamIconBlock } from '@/components/dataBlock/eventTeams';
import { LRUCacheAny } from '@/LRUCache';
import { runWithRenderScope } from '@/image/renderScope';
import { arraysEqual } from '@/api/utils';
import { stringToNumberArray } from '@/types/utils';

interface CardReleaseFingerprint {
    rarity: unknown;
    type: unknown;
    releasedAt: Array<number | null>;
}

let endedEventGachaCacheRef: object | null = null;
let endedEventGachaCatalogGen = -1;
let endedEventCardsCacheRef: object | null = null;
let endedEventCardsSnapshot = new Map<number, CardReleaseFingerprint>();
let endedEventCardsCatalogGen = 0;
let endedEventLastCardsGen = -1;
const endedEventGachaIdsCache = new LRUCacheAny(3000);

function getEndedEventCardsGeneration(cardsObj: any): number {
    if (cardsObj === endedEventCardsCacheRef) {
        return endedEventCardsCatalogGen;
    }
    endedEventCardsCacheRef = cardsObj ?? null;
    if (!cardsObj || typeof cardsObj !== 'object') {
        if (endedEventCardsSnapshot.size > 0) {
            endedEventCardsSnapshot = new Map();
            endedEventCardsCatalogGen++;
        }
        return endedEventCardsCatalogGen;
    }
    const nextSnapshot = new Map<number, CardReleaseFingerprint>();
    let changed = false;
    for (const key of Object.keys(cardsObj)) {
        const cardId = Number(key);
        if (!Number.isFinite(cardId)) continue;
        const raw = cardsObj[key];
        const fp: CardReleaseFingerprint = {
            rarity: raw?.['rarity'],
            type: raw?.['type'],
            releasedAt: raw?.['releasedAt'] ? stringToNumberArray(raw['releasedAt']) : [],
        };
        nextSnapshot.set(cardId, fp);
        const prev = endedEventCardsSnapshot.get(cardId);
        if (!prev || prev.rarity !== fp.rarity || prev.type !== fp.type || !arraysEqual(prev.releasedAt, fp.releasedAt)) {
            changed = true;
        }
    }
    if (!changed && nextSnapshot.size !== endedEventCardsSnapshot.size) {
        changed = true;
    }
    endedEventCardsSnapshot = nextSnapshot;
    if (changed) {
        endedEventCardsCatalogGen++;
    }
    return endedEventCardsCatalogGen;
}

export async function drawEventDetail(eventId: number, displayedServerList: Server[] = globalDefaultServer, useEasyBG: boolean, compress: boolean, mainServer?: Server, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    return runWithRenderScope(() => drawEventDetailInner(eventId, displayedServerList, useEasyBG, compress, mainServer, feverSkill));
}

async function drawEventDetailInner(eventId: number, displayedServerList: Server[] = globalDefaultServer, useEasyBG: boolean, compress: boolean, mainServer?: Server, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    const event = new Event(eventId)
    if (!event.isExist) {
        return ['错误: 活动不存在']
    }
    const summaryEndAt = event.endAt
    const nowMs = Date.now()
    const hasAnySchedule = summaryEndAt?.some(t => t != null && Number.isFinite(Number(t)))
    const isAllEnded = Boolean(hasAnySchedule && summaryEndAt.every(t => t == null || Number(t) < nowMs))
    await event.initFull(!isAllEnded)
    const requestedLeaderServer = mainServer ?? displayedServerList[0] ?? globalDefaultServer[0]
    const hasSchedule = (server: Server) => {
        const startAt = event.startAt[server]
        const endAt = event.endAt[server]
        return Number.isFinite(startAt) && Number.isFinite(endAt) && startAt > 0 && endAt >= startAt
    }
    const leaderServer = requestedLeaderServer === Server.cn && !hasSchedule(Server.cn) && hasSchedule(Server.jp)
        ? Server.jp
        : requestedLeaderServer
    const useFever = eventSongsUseFever(event.eventType)
    var list: Array<Image | Canvas> = []
    const bannerImagePromise: Promise<Image>[] = []; 
    //bannner
    bannerImagePromise.push(event.getBannerImage(displayedServerList))
    // var eventBannerImage = await event.getBannerImage()     // 要改，往后
    //var eventBannerImageCanvas = drawBannerImageCanvas(eventBannerImage)    // 这个不需要


    //标题


    //类型
    var typeImage = await drawList({
        key: '类型', text: event.getTypeName()
    })

    //活动ID
    var IdImage = await drawList({
        key: 'ID', text: event.eventId.toString()
    })

    var characterList = event.getCharacterList()
    /*
    for (const i in characterList) {
        if (Object.prototype.hasOwnProperty.call(characterList, i)) {
            const element = characterList[i];
            list.push(await drawCharacterInList({
                content: element,
                text: ` +${i}%`
            }))
        }
    }
    */
    const drawCharacterInListPromise: Promise<Image | Canvas>[] = [];
    for (const i in characterList) {
        if (Object.prototype.hasOwnProperty.call(characterList, i)) {
            const element = characterList[i];
            // 不 await，直接把 Promise 放进数组
            drawCharacterInListPromise.push(drawCharacterInList({
                content: element,
                text: ` +${i}%`
            }));
        }
    }

    // const characterListPromiseTask = await Promise.all(drawCharacterInListPromise);
    /*
    for(const i of characterListPromiseTask){
        list.push(i)
    }
    */
    //牌子
    const drawDegreeListOfEventPromise: Promise<Image | Canvas>[] = []; 
    drawDegreeListOfEventPromise.push(drawDegreeListOfEvent(event, displayedServerList))


    const drawSongListInListPromise: Promise<Image | Canvas>[] = []
    const songIdsByServer = serverList.map(server => event.getSongIds(server))
    const rankedServer = getServerByPriority(songIdsByServer.map(ids => ids.length || null), [requestedLeaderServer, ...displayedServerList])
    const degreeSongs = rankedServer === undefined ? [] : songIdsByServer[rankedServer].map(id => new Song(id)).filter(song => song.isExist)
    if (degreeSongs.length > 0) {
        const heading = hasSongRanking(event.eventType) ? '歌榜歌曲' : '活动歌曲'
        drawSongListInListPromise.push(drawSongListInListWithMoreDetail(
            degreeSongs, undefined, undefined, [rankedServer], useFever, heading, useFever ? feverSkill : undefined
        ))
    }

    const drawSongListInListMorePromise: Promise<Image | Canvas>[] = []; 
    const relatedSongMeta = useFever ? getSongMetaReference(true, feverSkill) : undefined
    for (let i = 0; i < displayedServerList.length; i++) {
        const server = displayedServerList[i];
        if (event.startAt[server] == null || event.endAt[server] == null) {
            continue
        }
        const songList: Song[] = getPresentSongList(server, event.startAt[server], event.endAt[server] + 1000 * 60 * 60);

        if (songList.length !== 0) {
            const isDuplicate = isSameSongList(degreeSongs,songList)    // 这里使用原本的实现， 节省cpu

            if (isDuplicate) continue
            const heading = `${serverNameFullList[server]}相关歌曲`
            drawSongListInListMorePromise.push(drawSongListDataBlock(
                songList,
                heading,
                undefined,
                relatedSongMeta
                    ? (ctx, x, y, song) => drawSongInListForQuerySongInto(ctx, x, y, song, undefined, undefined, [server], true, undefined, relatedSongMeta)
                    : undefined,
            ))
        }
    }

    //活动表情
    const getRewardStampPromise: Promise<(Image | Canvas)[]>[] = []; 
    getRewardStampPromise.push(event.getRewardStamp(displayedServerList[0]))
    // const stampImage = await event.getRewardStamp(displayedServerList[0])
    // 活动装饰
    const getRewardDecoPromise: Promise<Image | Canvas>[] = []; 
    getRewardDecoPromise.push(event.getRewardDeco(displayedServerList[0]))
    // FES Team Icon
    const getTeamIconPromise: Promise<Image[]>[] = []; 
    getTeamIconPromise.push(event.getTeamIcon(displayedServerList[0]))
    //奖励卡牌
    var rewardCardList: Card[] = []
    for (let i = 0; i < event.rewardCards.length; i++) {
        const cardId = event.rewardCards[i];
        rewardCardList.push(new Card(cardId))
    }
    const drawCardListInListPromise: Promise<Image | Canvas>[] = []; 
    drawCardListInListPromise.push(drawCardListInList({
        key: '奖励卡牌',
        cardList: rewardCardList,
        cardIdVisible: true,
        skillTypeVisible: true,
        cardTypeVisible: true,
        trainingStatus: false,
        lineHeight: rewardCardList.length > 5 ? 180 : undefined
    }))

    var gachaCardList: Card[] = []
    var gachaCardIdList: number[] = []//用于去重
    var gachaImageList: Canvas[] = []
    var gachaIdList: number[] = []//用于去重
    const drawGachaDatablockPromise: Promise<Canvas>[] = [];     //这个是gachaImageList
    //活动期间卡池卡牌
    var getEventGachaAndCardPromiseList:Promise<{ gachaList, gachaCardList }>[]= []

    for (var i = 0; i < displayedServerList.length; i++) {
        var server = displayedServerList[i]
        if (event.startAt[server] == null) {
            //getEventGachaAndCardPromiseList.push(null)
        }
        getEventGachaAndCardPromiseList.push(getEventGachaAndCardList(event, server, true))
    }
    const getEventGachaAndCardFinalList = await Promise.all(getEventGachaAndCardPromiseList);
    //console.log(getEventGachaAndCardFinalList)
    let serverFlags:Server = null
    for (var i = 0; i < displayedServerList.length; i++) {
        var server = displayedServerList[i]
        if (event.startAt[server] == null) {
            continue
        }
            var EventGachaAndCardList = getEventGachaAndCardFinalList[i]
            var tempGachaList = EventGachaAndCardList.gachaList
            var tempGachaCardList = EventGachaAndCardList.gachaCardList
            for (let q = 0; q < tempGachaList.length; q++) {
                const tempGacha = tempGachaList[q];
                /*
                if (q == 0) console.log('---------------------------------------------------')
                console.log(tempGacha.gachaId)
                */
                if (gachaIdList.indexOf(tempGacha.gachaId) != -1) {
                    continue
                }
                if (serverFlags!= displayedServerList[i]) {
                    //console.log(serverFlags,displayedServerList[i])
                    drawGachaDatablockPromise.push(drawGachaDatablock(tempGacha, `${serverNameFullList[server]}相关卡池`,[displayedServerList[i]]))
                    //gachaImageList.push(await drawGachaDatablock(tempGacha, `${serverNameFullList[server]}相关卡池`))
                    serverFlags = displayedServerList[i]
                }
                else {
                    drawGachaDatablockPromise.push(drawGachaDatablock(tempGacha,null,[displayedServerList[i]]))
                    //gachaImageList.push(await drawGachaDatablock(tempGacha))
                }
                gachaIdList.push(tempGacha.gachaId)
            }
            for (let q = 0; q < tempGachaCardList.length; q++) {
                const tempCard = tempGachaCardList[q];
                if (gachaCardIdList.indexOf(tempCard.cardId) != -1) {
                    continue
                }
                gachaCardIdList.push(tempCard.cardId)
                gachaCardList.push(tempCard)
            }
        
    }
    //if (gachaCardIdList.length >0) drawCardListInListPromise.push(line)
    drawCardListInListPromise.push(drawCardListInList({    // 这个是不需要等待IO的
        key: '活动期间卡池卡牌',
        cardList: gachaCardList,
        cardIdVisible: true,
        skillTypeVisible: true,
        cardTypeVisible: true,
        trainingStatus: false,
        lineHeight: gachaCardList.length > 5 ? 180 : undefined
    }))



    // const drawCardListInListPromise: Promise<Image | Canvas>[] = []; 
    //歌曲



    const eventTeamBlocksPromise: Promise<EventTeamBlocks> = !hasSchedule(leaderServer)
        ? Promise.resolve({ recommendations: [] })
        : getEventScoreLeaders(event, leaderServer).then(leaders => drawEventTeamBlocks(event, leaderServer, leaders))
    const attributeList = event.getAttributeList()
    const attributeEntries = Object.keys(attributeList).filter(k => Object.prototype.hasOwnProperty.call(attributeList, k))
    const results = await Promise.all([
        Promise.all(bannerImagePromise),
        Promise.all(drawCharacterInListPromise),
        Promise.all(drawDegreeListOfEventPromise),
        Promise.all(drawSongListInListPromise),
        Promise.all(getRewardStampPromise),
        Promise.all(drawCardListInListPromise),
        Promise.all(drawGachaDatablockPromise),
        Promise.all(drawSongListInListMorePromise),
        Promise.all(getRewardDecoPromise),
        Promise.all(getTeamIconPromise),
        eventTeamBlocksPromise,
        drawListByServerList(event.eventName, '活动名称', displayedServerList),
        drawTimeInList({ key: '开始时间', content: event.startAt, eventId: event.eventId, estimateCNTime: true }, displayedServerList),
        drawTimeInList({ key: '结束时间', content: event.endAt, eventId: event.eventId, calcLens: true }, displayedServerList),
        Promise.all(attributeEntries.map(k => drawAttributeInList({ content: attributeList[k], text: ` +${k}%` }))),
        drawTitle('查询', '活动'),
    ]);
    const [
        bannerImageResult,
        drawCharacterInListResult,
        drawDegreeListOfEventResult,
        drawSongListInListResult,
        getRewardStampResult,
        drawCardListInListResult,
        drawGachaDatablockResult,
        drawSongListInListMoreResult,
        getRewardDecoResult,
        teamIconResult,
        eventTeamBlocks,
        eventNameImage,
        startTimeImage,
        endTimeImage,
        attributeRowImages,
        titleHeaderImage,
    ] = results;

    var eventBannerImage = bannerImageResult[0]
    var eventBannerImageCanvas = drawBannerImageCanvas(eventBannerImage)
    list.push(eventBannerImageCanvas)
    list.push(new Canvas(800, 30))
    //标题
    list.push(eventNameImage)
    list.push(line)
    list.push(drawListMerge([typeImage, IdImage]))
    list.push(line)
    const feverRules = getEventFeverRuleLines(event.eventType)
    if (feverRules.length > 0) {
        list.push(drawList({ key: 'Fever规则', text: feverRules.join('\n'), textSize: 32 }))
        list.push(line)
    }
    //开始时间 & 结束时间
    list.push(startTimeImage)
    list.push(line)
    list.push(endTimeImage)
    list.push(line)
    //活动属性加成
    list.push(drawList({ key: '活动加成' }))
    for (const attrImg of attributeRowImages) {
        list.push(attrImg)
    }
    list.push(line)

    //活动角色加成
    list.push(await drawList({
        key: '活动角色加成'
    }))
    var characterList = event.getCharacterList()
    const characterListPromiseTask = drawCharacterInListResult;
    for(const i of characterListPromiseTask){
        list.push(i)
    }
    list.push(line)
    //活动偏科加成(stat)
    if (Object.keys(event.eventCharacterParameterBonus).length != 0) {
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
        list.push(await drawList({
            key: '活动偏科加成',
            text: statText
        }))
        list.push(line)
    }
    if (event.eventType == 'festival' && teamIconResult[0] && teamIconResult[0].length >= 2 && event.teamList.entries.length >= 2) {
        const themeTitle = event.themeTitle[displayedServerList[0]]?event.themeTitle[displayedServerList[0]]:event.themeTitle[0]?event.themeTitle[0]:event.teamList.entries[0].themeTitle
        const teamIconCanvas = drawEventTeamIconBlock(teamIconResult[0], [event.teamList.entries[0].teamName, event.teamList.entries[1].teamName],themeTitle);
        //console.log(teamIconCanvas)
        list.push(
            await drawList({
                key: '队伍',
                content: [teamIconCanvas],
                textSize: teamIconCanvas.height,
                lineHeight: teamIconCanvas.height,
                spacing: 7
            })
        );
        list.push(line);
    }
    if (getRewardDecoResult[0]){
        list.push(
            await drawList({
                key: '活动装饰',
                content: [getRewardDecoResult[0]],
                textSize: 64,
                lineHeight: 64
            })
        )
        list.push(line)
    }
    for(const i of drawDegreeListOfEventResult){
        list.push(i)
        list.push(line)
    }
    for(const i of drawSongListInListResult){
        list.push(i)
        list.push(line)
    }

    if (getRewardStampResult[0]){
        list.push(
            await drawList({
                key: '活动表情',
                content: getRewardStampResult[0].filter(Boolean),
                textSize: 160,
                lineHeight: 160,
                spacing:7
            })
        )
        list.push(line)
    }

    for(const i of drawCardListInListResult){
        
        list.push(i)
        list.push(line)
    }
    
    for(const i of drawGachaDatablockResult){
        gachaImageList.push(i)
    }
    



    if(mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']){
        var totalPlayerDataCN = await drawList({
            text:  mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']?'参与数 ' +mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']+'人':'暂无数据'
        })
        var bannedPlayerDataCN = await drawList({
            text: mainAPI['events'][event.eventId.toString()]['bannedPlayerDataCN']?'违规数 ' + mainAPI['events'][event.eventId.toString()]['bannedPlayerDataCN']+'人':'暂无数据'
        })
        //list.push(line)
        list.push(
            await drawList({
                key: '国服 参与人数 Beta.',
                //content: [totalPlayerDataCN,bannedPlayerDataCN],
                textSize: 30
                //lineHeight: 40*1.5
            })
        )
        list.push(drawListMerge([totalPlayerDataCN, bannedPlayerDataCN]))
    }else{
        list.pop()
    }

    if (eventTeamBlocks.recommendations.length > 0) {
        list.push(line, ...eventTeamBlocks.recommendations)
    }

    var listImage = await drawDatablock({ list })
    //创建最终输出数组

    var all = []
    all.push(titleHeaderImage)

    all.push(listImage)

    for(const i of drawSongListInListMoreResult){
        all.push(i)
    }

    //卡池
    for (let i = 0; i < gachaImageList.length; i++) {
        all.push(gachaImageList[i])
    }
    if (eventTeamBlocks.topTeam) all.push(eventTeamBlocks.topTeam)

    var buffer = await outputFinalBuffer({
        imageList: all,
        usePureBG: true,
        text: 'Event',
        compress: compress,
        releaseCanvasAfterEncode: true,
    })

    return [buffer];
}

interface EventTeamBlocks {
    recommendations: Canvas[]
    topTeam?: Canvas
}

async function drawEventTeamBlocks(event: Event, server: Server, leaders: EventScoreLeader[]): Promise<EventTeamBlocks> {
    if (leaders.length === 0) return { recommendations: [] }

    const serverName = serverNameFullList[server]
    const showCoopTeam = event.eventType !== 'versus' && event.eventType !== 'medley'
    const [team, leaderRows] = await Promise.all([
        showCoopTeam ? getEventTopTeam(event, server, leaders[0]) : undefined,
        Promise.all(leaders.map(({ card, scoreUp, duration }) => drawEventTeamCardRow(
            card, server, `ID:${card.cardId} | 得分 +${scoreUp}% | ${duration} 秒`
        )))
    ])
    const recommendations = [
        drawList({ key: `活动期间推荐队长（${serverName}）` }),
        ...leaderRows.flatMap((row, index) => index === 0 ? [row] : [line, row])
    ]
    if (!team) return { recommendations }

    const teamCards = await drawCardListInList({
        cardList: team.members.map(({ card }) => card),
        cardIdVisible: true,
        trainingStatus: true,
        lineHeight: 180,
        leaderCardId: team.leader.card.cardId,
        server,
    })
    const teamSummary = drawList({ text: `总综合（满破＋角色养成＋满级区域道具） ${team.totalPower}`, textSize: 30 })
    const teamNote = drawList({ text: '*非真实计算，请以实际为准', textSize: 26, color: GUIDE_THEME.muted })
    const topTeam = await drawDatablock({
        topLeftText: `活动期间推荐协力队伍（${serverName}）`,
        list: [teamSummary, line, teamCards, teamNote]
    })
    return { recommendations, topTeam }
}

async function drawEventTeamCardRow(card: Card, server: Server, details: string): Promise<Canvas> {
    const names = new Character(card.characterId).characterName ?? []
    const characterName = names[getServerByPriority(names, [server])] ?? `角色 ${card.characterId}`
    const prefixes = card.prefix ?? []
    const cardName = prefixes[getServerByPriority(prefixes, [server])]
    const title = cardName ? `${characterName}（${cardName}）` : characterName
    const icon = await drawCardIcon({ card, trainingStatus: true, server }, 64)
    const description = drawText({
        text: `${title}\n${details}`,
        textSize: 28,
        lineHeight: 34,
        maxWidth: 690
    })
    return drawListTextWithImages({
        content: [icon, description],
        spacing: 14,
        lineSpacing: 6
    })
}

function isSameSongSet(a: Song[], b: Song[]): boolean {     //此实现考虑了内容一致但顺序不一样的清空
    if (a.length !== b.length) return false;
    const setA = new Set(a.map(s => s.songId));
    for (const s of b) {
        if (!setA.has(s.songId)) return false;
    }
    return true;
}
function isSameSongList(a: Song[], b: Song[]): boolean {    // 这是原本的实现，不考虑顺序。
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i].songId !== b[i].songId) return false;
    }
    return true;
}



export async function getEventGachaAndCardList(event: Event, mainServer: Server, useCache = false) {
    if (event.startAt[mainServer] == null) {
        return { gachaCardList: [], gachaList: [] }
    }
    const gachasObj = mainAPI['gacha'];
    const cardsObj = mainAPI['cards'];
    const gachaGen = typeof getGachaCatalogGeneration === 'function' ? getGachaCatalogGeneration() : -1;
    const cardsGen = getEndedEventCardsGeneration(cardsObj);
    const gachaChanged = gachaGen >= 0
        ? gachaGen !== endedEventGachaCatalogGen
        : gachasObj !== endedEventGachaCacheRef;
    if (gachaChanged || cardsGen !== endedEventLastCardsGen) {
        endedEventGachaCacheRef = gachasObj ?? null;
        endedEventGachaCatalogGen = gachaGen;
        endedEventLastCardsGen = cardsGen;
        endedEventGachaIdsCache.clear();
    }
    const endAtMs = Number(event.endAt[mainServer]);
    const isEndedEvent = useCache && Number.isFinite(endAtMs) && endAtMs > 0 && endAtMs < Date.now();
    const hasGachaCatalog = Boolean(gachasObj && typeof gachasObj === 'object' && Object.keys(gachasObj).length > 0);
    const canUseEndedCache = isEndedEvent && hasGachaCatalog;
    const endedKey = `${event.eventId}:${mainServer}`;
    if (canUseEndedCache && endedEventGachaIdsCache.has(endedKey)) {
        const cached = endedEventGachaIdsCache.get(endedKey) as { gachaIds: number[]; cardIds: number[] };
        return {
            gachaCardList: cached.cardIds.map(id => new Card(id)),
            gachaList: cached.gachaIds.map(id => new Gacha(id)),
        };
    }

    var gachaList: Gacha[] = []
    var gachaIdList = []//用于去重
    let tempGachaList = await getPresentGachaList(mainServer, event.startAt[mainServer], event.endAt[mainServer])
    for (var j = 0; j < tempGachaList.length; j++) {
        if (gachaIdList.indexOf(tempGachaList[j].gachaId) == -1 && tempGachaList[j].publishedAt[mainServer]) {
            gachaList.push(tempGachaList[j])
            gachaIdList.push(tempGachaList[j].gachaId)
        }
    }
    var gachaCardIdList: number[] = []
    const promiseList: Promise<void>[] = []; 

    for (var i = 0; i < gachaList.length; i++) {


        const p = (async function () {
            var tempGacha = gachaList[i]
            if (tempGacha.type == 'birthday') { // 加载生日池
                //return;
            }
            if (tempGacha.publishedAt[mainServer]){
                //console.log("tempGacha initFull 这里不应该一段一段出现。")
                await tempGacha.initFull(!useCache)
                // console.log(tempGacha.pickUpCardId)
                var tempCardList = null;
                tempCardList = tempGacha.pickUpCardId
                /*
                //检查是否有超过7张稀有度2的卡牌，发布了太多2星卡的卡池会被跳过
                var rarity2CardNum = 0
                for (var j = 0; j < tempCardList.length; j++) {
                    let tempCard = new Card(tempCardList[j])
                    if (tempCard.rarity == 2) {
                        rarity2CardNum++
                    }
                } 
                if (rarity2CardNum > 6) {
                    continue
                }
                */
                for (var j = 0; j < tempCardList.length; j++) {
                    var tempCardId = tempCardList[j]
                    if (gachaCardIdList.indexOf(tempCardId) == -1) {
                        gachaCardIdList.push(tempCardId)
                    }
                }
            }
        })();
        promiseList.push(p)
    }
    await Promise.all(promiseList)
    var gachaCardList: Card[] = []
    for (var i = 0; i < gachaCardIdList.length; i++) {
        var tempCardId = gachaCardIdList[i]
        var tempCard = new Card(tempCardId)
        //如果卡牌的发布时间不在活动期间内，则不显示
        if (tempCard.releasedAt[mainServer] < event.startAt[mainServer] - 1000 * 60 * 60 * 24 || tempCard.releasedAt[mainServer] > event.endAt[mainServer]) {
            continue
        }
        gachaCardList.push(tempCard)
    }

    gachaCardList.sort((a, b) => {
        return a.rarity - b.rarity
    })
    gachaList.sort((a, b) => {
        if (a.publishedAt[mainServer] != b.publishedAt[mainServer]) {
            return a.publishedAt[mainServer] - b.publishedAt[mainServer]
        }
        else {
            return a.gachaId - b.gachaId
        }
    })
    if (canUseEndedCache) {
        endedEventGachaIdsCache.set(endedKey, {
            gachaIds: gachaList.map(g => g.gachaId),
            cardIds: gachaCardList.map(c => c.cardId),
        });
    }
    return { gachaCardList, gachaList }
}
