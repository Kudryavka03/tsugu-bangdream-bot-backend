import { callAPIAndCacheResponse } from '@/api/getApi';
import { Canvas, Image, loadImage } from 'skia-canvas'
import { downloadFileCache, downloadFileCacheWithoutError } from '@/api/downloadFileCache'
import { isKnownNegativeUrl, tryReadLocalCache } from '@/api/downloadFile'
import { Server, getServerByPriority, serverList } from '@/types/Server'
import mainAPI from '@/types/_Main';
import { Attribute } from '@/types/Attribute';
import { Character } from '@/types/Character';
import { globalDefaultServer, Bestdoriurl, enablePredictedEventActivation } from '@/config';
import { readJSONFromBuffer, stringToNumberArray } from '@/types/utils'
import { logger } from '@/logger';
import { Card } from './Card';
import { GetProbablyTimeDifference, canEstimateEventStart, getServerUtcOffset, normalizeTimestamp } from '@/components/list/time';
import { LRUCache } from '@/LRUCache'
import { assetErrorImageBuffer } from '@/image/utils';
import { getScopedImage, loadImageScoped } from '@/image/renderScope';
import { arraysEqual } from '@/api/utils';

//var eventDataCache = {}
const MAX_CACHE_SIZE = 600;  // 设置Event最大缓存量（高于全量活动数，避免 0-9999 顺序扫描发生 LRU 抖动）
const ENABLE_CACHE = true; // 是否启用缓存
//var cardDataCache = {}
const eventDataCache= new LRUCache(MAX_CACHE_SIZE);
const pendingEventDataLoads = new Map<string, Promise<object>>();

export function invalidateCachedEventDetail(eventId?: number): void {
    if (eventId === undefined) {
        eventDataCache.clear();
    } else {
        eventDataCache.delete(eventId);
    }
}

const typeName = {
    "story": "一般活动 (协力)",
    "versus": "竞演LIVE (对邦)",
    "live_try": "LIVE试炼 (EX)",
    "challenge": "挑战LIVE (CP)",
    "mission_live": "任务LIVE (协力)",
    "festival": "团队LIVE FES (5v5)",
    "medley": "组曲LIVE (3组曲)"
}

export function hasSongRanking(eventType: string): boolean {
    return eventType === 'versus' || eventType === 'challenge' || eventType === 'medley';
}

const coopFeverRule = '普通协力 | 达成条件获得 Fever';
const eventFeverRules = new Map([
    ['story', [coopFeverRule]],
    ['live_try', [coopFeverRule]],
    ['mission_live', [coopFeverRule]],
    ['festival', ['团队LIVE Fes | 有 Fever']],
    ['versus', ['活动歌榜（对邦） | 无 Fever']],
    ['challenge', [
        coopFeverRule,
        '活动歌榜（挑战LIVE） | 无 Fever'
    ]],
    ['medley', ['活动歌榜（组曲LIVE） | 无 Fever']]
]);

const eventModesWithFeverSongs = new Set(['story', 'live_try', 'mission_live', 'festival'])

export function eventSongsUseFever(eventType: string): boolean {
    return eventModesWithFeverSongs.has(eventType)
}

export function getEventFeverRuleLines(eventType: string): string[] {
    return [...(eventFeverRules.get(eventType) ?? [])];
}

function getEventSongIds(songs: unknown): number[] {
    if (!Array.isArray(songs)) return [];

    const ids = new Set<number>();
    for (const song of songs) {
        const id = Number(typeof song === 'object' ? song?.musicId : song);
        if (Number.isSafeInteger(id) && id > 0) ids.add(id);
    }
    return [...ids];
}

export interface EventTeamListEntry {
    eventId: number;
    teamId: number;
    teamName: string;
    iconFileName: string;
    themeTitle: string;
}

export interface EventTeamList {
    entries: EventTeamListEntry[];
}

export function getEventDataCacheSize(){
    return eventDataCache.getCacheSize()
}
export class Event {
    eventId: number;
    isExist: boolean = false;
    isInitFull = false;
    data = null;
    eventType: string;
    eventName: Array<string | null>;
    bannerAssetBundleName: string;
    startAt: Array<number | null>;
    endAt: Array<number | null>;
    attributes: Array<{
        attribute: "happy" | "cool" | "powerful" | "pure";
        percent: number;
    }>;
    characters: Array<{
        characterId: number;
        percent: number;
    }>;
    eventAttributeAndCharacterBonus: {
        pointPercent: number;
        parameterPercent: number;
    }
    members: Array<{
        eventId: number;
        situationId: number;
        percent: number;
        seq: number;
    }>;
    musics?: Array<
        Array<
            {
                musicId: number,
                musicRankingRewards?: Array<{
                    fromRank: number,
                    toRank: number,
                    resourceType: string,
                    resourceId: number,
                    quantity: number
                }>
            }
        >
        | null>
    rewardCards: Array<number>
    teamList: EventTeamList = { entries: [] };

    //other
    //enableFlag: Array<null>;
    assetBundleName: string;
    publicStartAt: Array<number | null>;
    publicEndAt: Array<number | null>;
    /*
    distributionStartAt: Array<number | null>;
    distributionEndAt: Array<number | null>;
    bgmAssetBundleName: string;
    bgmFileName: string;
    aggregateEndAt: Array<number | null>;
    exchangeEndAt: Array<number | null>;
    */
    pointRewards: Array<
        Array<
            {
                point: string,
                rewardType: string,
                rewardId?: number
                rewardQuantity: number,
            }
        >
        | null
    >
    rankingRewards: Array<
        Array<
            {
                fromRank: number,
                toRank: number,
                rewardType: string,
                rewardId: number
                rewardQuantity: number,
            }
        >
        | null
    >
    eventCharacterParameterBonus?: {//偏科
        performance?: number,
        technique?: number,
        visual?: number
    } = {}
    limitBreaks: Array<Array<number>>
    themeTitle:string[]
    //以下用于模糊搜索
    characterId: number[]
    attribute: string[]
    bandId: number[]
    nickname: string[]
    isInitfull: boolean = false
    private _initFullPromise: Promise<void> | null = null
    private _initFullUpdate = false

    constructor(eventId: number) {
        this.eventId = eventId
        const eventData = mainAPI['events']?.[eventId.toString()]
        if (eventData == undefined) {
            this.isExist = false;
            return
        }
        this.isExist = true;
        this.assetBundleName = eventData['assetBundleName']
        this.eventType = eventData['eventType'];
        this.eventName = eventData['eventName'];
        this.bannerAssetBundleName = eventData['bannerAssetBundleName'];
        this.startAt = stringToNumberArray(eventData['startAt'] ?? []);
        this.endAt = stringToNumberArray(eventData['endAt'] ?? []);
        this.attributes = eventData['attributes'] ?? [];
        this.characters = eventData['characters'] ?? [];
        this.rewardCards = eventData['rewardCards'] ?? [];
        this.teamList = eventData['teamList'] ?? { entries: [] };
        this.nickname = eventData['nickname']?eventData['nickname']:[]
        //用于模糊搜索
        this.characterId = []
        for (let i = 0; i < this.characters.length; i++) {
            const element = this.characters[i];
            this.characterId.push(element.characterId)
        }
        this.attribute = []
        for (let i = 0; i < this.attributes.length; i++) {
            const element = this.attributes[i];
            this.attribute.push(element.attribute)
        }
        //如果所有character来自同一个band，则bandId为该bandId
        this.bandId = []
        let isSameBand = true
        for (var i = 0; i < this.characters.length; i++) {
            if (new Character(this.characters[i].characterId).bandId != new Character(this.characters[0].characterId).bandId) {
                isSameBand = false
                break
            }
        }
        if (isSameBand && this.characters.length > 0) {
            this.bandId.push(new Character(this.characters[0].characterId).bandId)
        }
        else if (!isSameBand) {
            this.bandId.push(0)
        }
    }
    async initFull(useCache: boolean = true) {
        if (this.isInitFull) {
            return
        }

        if (this.isExist == false) {
            return
        }

        if (this._initFullPromise) {
            if (!useCache || this._initFullUpdate) {
                return this._initFullPromise
            }
            await this._initFullPromise
        }

        this._initFullUpdate = useCache
        let currentTask: Promise<void>
        currentTask = (async () => {
            let detail;
            if (eventDataCache.has(this.eventId) && !useCache) {
                detail = eventDataCache.get(this.eventId)
                this.data = detail
            }
            else {
                try {
                    detail = await this.getData(useCache)
                    if (ENABLE_CACHE && detail) eventDataCache.set(this.eventId, detail)
                } catch (error) {
                    logger('Event', `Unable to load detail for event ${this.eventId}: ${error}`)
                }
            }
            const summary = mainAPI['events']?.[this.eventId];
            const eventData = { ...summary, ...detail };
            this.eventType = eventData['eventType'] ?? this.eventType;
            this.eventName = serverList.map(server => detail?.eventName?.[server] ?? summary?.eventName?.[server] ?? null);
            this.assetBundleName = eventData['assetBundleName'] ?? this.assetBundleName;
            this.bannerAssetBundleName = eventData['bannerAssetBundleName'] ?? this.bannerAssetBundleName;
            this.startAt = stringToNumberArray(serverList.map(server => detail?.startAt?.[server] ?? summary?.startAt?.[server] ?? null));
            this.endAt = stringToNumberArray(serverList.map(server => detail?.endAt?.[server] ?? summary?.endAt?.[server] ?? null));
            this.attributes = eventData['attributes'] ?? this.attributes;
            this.characters = eventData['characters'] ?? this.characters;
            this.teamList = eventData['teamList'] ?? this.teamList;
            this.members = eventData['members'] ?? [];
            this.eventAttributeAndCharacterBonus = eventData['eventAttributeAndCharacterBonus'];
            this.musics = eventData['musics'] ?? [];
            this.rewardCards = eventData['rewardCards'] ?? this.rewardCards;
            //other
            //this.enableFlag = eventData['enableFlag'];
            this.publicStartAt = stringToNumberArray(eventData['publicStartAt'] ?? []);
            this.publicEndAt = stringToNumberArray(eventData['publicEndAt'] ?? []);
            this.pointRewards = eventData['pointRewards'] ?? [];
            this.rankingRewards = eventData['rankingRewards'] ?? [];
            this.themeTitle = eventData['themeTitle']??[];
            if (eventData['eventCharacterParameterBonus'] != undefined) {
                this.eventCharacterParameterBonus = eventData['eventCharacterParameterBonus']
            }
            this.limitBreaks = Array.from({ length: 6 }, () => (new Array<number>(5)).fill(0))
            for (const { rarity, rank, percent } of eventData['limitBreaks'] ?? []) {
                this.limitBreaks[rarity][rank] = percent
            }
            
            this.isInitFull = true
            this.isInitfull = true
        })().finally(() => {
            if (this._initFullPromise === currentTask) {
                this._initFullPromise = null
            }
        })
        this._initFullPromise = currentTask
        return currentTask
    }
    getSongIds(server: Server): number[] {
        const detailSongs = this.musics?.[server];
        const songs = Array.isArray(detailSongs) && detailSongs.length > 0
            ? detailSongs
            : mainAPI['events']?.[this.eventId]?.['musics']?.[server];
        return getEventSongIds(songs);
    }

    async getData(update: boolean = true): Promise<object> {
        if(this.data!= null) return this.data   // 如果存在了则直接返回this.data,不再访问callAPIAndCacheResponse
        const loadKey = `${this.eventId}:${update ? 1 : 0}`;
        const existing = pendingEventDataLoads.get(loadKey);
        if (existing) {
            const shared = await existing;
            this.data = shared;
            return shared;
        }
        let task: Promise<object>;
        task = (async () => {
            var time = update ? 0 : 1 / 0
            var eventData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/events/${this.eventId}.json`, time,3,!update,0);
            if (!update) {
                const cachedStartAt = stringToNumberArray(eventData?.['startAt'] ?? []);
                const summaryStartAt = stringToNumberArray(mainAPI['events']?.[this.eventId]?.['startAt'] ?? []);
                if (!arraysEqual(cachedStartAt, summaryStartAt)) {
                    eventData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/events/${this.eventId}.json`, 0,3,false,1)
                }
            }
            return eventData;
        })().finally(() => {
            if (pendingEventDataLoads.get(loadKey) === task) {
                pendingEventDataLoads.delete(loadKey);
            }
        });
        pendingEventDataLoads.set(loadKey, task);
        const eventData = await task;
        this.data = eventData
        //console.log(eventData)
        //eventData["eventCharacterParameterBonus"] = eventData["eventCharacterParameterBonus"] ?? eventCharacterParameterBonusFix[this.eventId.toString()]
        return eventData
    }
    async getBannerImage(displayedServerList: Server[] = globalDefaultServer): Promise<Image> {
        if (!displayedServerList) displayedServerList = globalDefaultServer
        const server = getServerByPriority(this.startAt, displayedServerList)
        const primaryUrl = `${Bestdoriurl}/assets/${Server[server]}/event/${this.assetBundleName}/images_rip/banner.png`
        const fallbackUrl = this.bannerAssetBundleName
            ? `${Bestdoriurl}/assets/${Server[Server.jp]}/homebanner_rip/${this.bannerAssetBundleName}.png`
            : null

        const scopedPrimary = getScopedImage(primaryUrl)
        if (scopedPrimary) return scopedPrimary
        const primaryBuf = await tryReadLocalCache(primaryUrl)
        if (primaryBuf) {
            return loadImageScoped(primaryUrl, async () => primaryBuf)
        }

        if (fallbackUrl) {
            const scopedFallback = getScopedImage(fallbackUrl)
            if (scopedFallback) {
                if (!isKnownNegativeUrl(primaryUrl)) {
                    void downloadFileCacheWithoutError(primaryUrl, false)
                }
                return scopedFallback
            }
            const fallbackBuf = await tryReadLocalCache(fallbackUrl)
            if (fallbackBuf) {
                if (!isKnownNegativeUrl(primaryUrl)) {
                    void downloadFileCacheWithoutError(primaryUrl, false)
                }
                return loadImageScoped(fallbackUrl, async () => fallbackBuf)
            }
        }

        try {
            return await loadImageScoped(primaryUrl, () => downloadFileCache(primaryUrl, false))
        } catch (e) {
            logger(`Event`, `"${e}"`);
            if (!fallbackUrl) {
                return loadImageScoped('event-banner-placeholder', async () => assetErrorImageBuffer);
            }
            return await loadImageScoped(fallbackUrl, () => downloadFileCache(fallbackUrl))
        }
    }
    async getEventBGImage(): Promise<Image> {
        var server = getServerByPriority(this.startAt)
        var BGImageBuffer = await downloadFileCache(`${Bestdoriurl}/assets/${Server[server]}/event/${this.assetBundleName}/topscreen_rip/bg_eventtop.png`)
        return await loadImage(BGImageBuffer)
    }
    //活动规则轮播图
    async getEventSlideImage(tempServer: Server): Promise<Image[]> {
        const server = getServerByPriority(this.startAt, [tempServer])
        const result: Image[] = []
        const baseUrl = `${Bestdoriurl}/assets/${Server[server]}/event/${this.assetBundleName}/slide_rip/`
        let ruleNumber = 1
        while (true) {
            try {
                const url = `${baseUrl}rule${ruleNumber}.png`
                const SlideImageBuffer = await downloadFileCache(url, false)
                result.push(await loadImage(SlideImageBuffer))
            } catch (e) {
                break
            }
            ruleNumber++
        }
        return result
    }
    //活动主界面trim
    async getEventTopscreenTrimImage(): Promise<Image> {
        const server = getServerByPriority(this.startAt)
        const url = `${Bestdoriurl}/assets/${Server[server]}/event/${this.assetBundleName}/topscreen_rip/trim_eventtop.png`
        const TopscreenTrimImageBuffer = await downloadFileCache(url)
        return await loadImage(TopscreenTrimImageBuffer)
    }
    async getEventLogoImage(tempServer: Server): Promise<Image> {
        const server = getServerByPriority(this.startAt, [tempServer])
        var LogoImageBuffer = await downloadFileCache(`${Bestdoriurl}/assets/${Server[server]}/event/${this.assetBundleName}/images_rip/logo.png`)
        return await loadImage(LogoImageBuffer)
    }
    getTypeName() {
        if (typeName[this.eventType] == undefined) {
            return this.eventType
        }
        return typeName[this.eventType]
    }
    getAttributeList() {//反向排序加成，返回{percent:[attribute]}
        var attribute = this.attributes
        var attributeList: { [precent: string]: Array<Attribute> } = {}
        for (const i in attribute) {
            if (Object.prototype.hasOwnProperty.call(attribute, i)) {
                const element = attribute[i];
                var percent = element.percent
                if (attributeList[percent.toString()] == undefined) {
                    attributeList[percent.toString()] = []
                }
                attributeList[percent.toString()].push(new Attribute(element.attribute))
            }
        }
        return (attributeList)
    }
    getCharacterList() {
        var character = this.characters
        var characterList: { [precent: string]: Array<Character> } = {}
        for (const i in character) {
            if (Object.prototype.hasOwnProperty.call(character, i)) {
                const element = character[i];
                var percent = element.percent
                if (characterList[percent.toString()] == undefined) {
                    characterList[percent.toString()] = []
                }
                characterList[percent.toString()].push(new Character(element.characterId))
            }
        }
        return (characterList)
    }
    getMemberList() {
        var member = this.members
        var memberList: { [precent: string]: Array<Card> } = {}
        for (const i in member) {
            if (Object.prototype.hasOwnProperty.call(member, i)) {
                const element = member[i];
                var percent = element.percent
                if (memberList[percent.toString()] == undefined) {
                    memberList[percent.toString()] = []
                }
                memberList[percent.toString()].push(new Card(element.situationId))
            }
        }
        return (memberList)
    }
    getRewardStampIds(server: Server): number[] {
        const stampRewardIds = new Set<number>();
        // 各服奖励可能不同；只有该服数据缺失时才使用日服备份。
        const rewards = (this.pointRewards?.[server] ?? this.pointRewards?.[Server.jp] ?? []).filter(Boolean)
        const rankingRewards = (this.rankingRewards?.[server] ?? this.rankingRewards?.[Server.jp] ?? []).filter(Boolean)
        for (const reward of [...rewards, ...rankingRewards]) {
            if (reward.rewardId == null) continue;
            if (reward.rewardType === 'stamp' || reward.rewardType === 'voice_stamp') stampRewardIds.add(reward.rewardId);
        }
        return [...stampRewardIds];
    }
    async getRewardStamp(server:Server): Promise<Image[]> {
        const allStamps = mainAPI['stamps'] ?? {};
        const preferredServer = this.startAt[server] != null && this.startAt[server] <= Date.now() ? server : Server.jp;
        // Future activities prefer already available JP assets, but CN-exclusive
        // rewards still retain their CN asset instead of disappearing.
        const assetServers = [...new Set([preferredServer, server, Server.jp])];
        const images = await Promise.all(this.getRewardStampIds(server).map(async stampId => {
            const urls = assetServers.flatMap(assetServer => {
                const name = allStamps[stampId]?.imageName?.[assetServer];
                return name ? [`${Bestdoriurl}/assets/${Server[assetServer]}/stamp/01_rip/${name}.png`] : [];
            });
            for (const url of urls) {
                try {
                    return await loadImageScoped(url, async () => {
                        const buffer = await downloadFileCache(url, false);
                        if (!buffer?.length || (assetErrorImageBuffer && buffer.equals(assetErrorImageBuffer))) {
                            throw new Error('empty or error stamp asset');
                        }
                        return buffer;
                    });
                } catch {
                    // A failed download or decode retries the same reward ID's
                    // other localized asset, without dropping unrelated stamps.
                }
            }
            logger('Event.getRewardStamp', `Unable to load event ${this.eventId} reward stamp ${stampId}; tried ${urls.join(', ') || 'no known asset'}`);
            return undefined;
        }));
        const availableImages = images.filter((image): image is Image => image != null);
        return availableImages.length ? availableImages : undefined;
    }
    async getRewardStampVoice(server:Server):Promise<Buffer[]>{
        if (!this.isExist) return [];
        if (!this.isInitFull) await this.initFull();
        const stampRewardIds = new Set<number>();
        const voiceStampIds = new Set<number>();
        const allStamps = mainAPI['stamps'] ?? {};
        // 各服奖励可能不同；只有该服数据缺失时才使用日服备份。
        const rewards = (this.pointRewards?.[server] ?? this.pointRewards?.[Server.jp] ?? []).filter(Boolean)
        const rankingRewards = (this.rankingRewards?.[server] ?? this.rankingRewards?.[Server.jp] ?? []).filter(Boolean)
        for (const reward of [...rewards, ...rankingRewards]) {
            if (reward.rewardId == null) continue;
            if (reward.rewardType === 'stamp' || reward.rewardType === 'voice_stamp') stampRewardIds.add(reward.rewardId);
            if (reward.rewardType === 'voice_stamp') voiceStampIds.add(reward.rewardId);
        }
        const preferredServer = this.startAt[server] != null && this.startAt[server] <= Date.now() ? server : Server.jp;
        // Future activities prefer already available JP assets, but CN-exclusive
        // rewards still retain their CN asset instead of disappearing.
        const assetServers = [...new Set([preferredServer, server, Server.jp])];
        const voice = await Promise.all([...stampRewardIds].map(async stampId => {
            const urls = assetServers.flatMap(assetServer => {
                const name = allStamps[stampId]?.imageName?.[assetServer];
                return name && !name.includes('bilibili') ? [`${Bestdoriurl}/assets/${Server[assetServer]}/sound/voice_stamp_rip/${name}.mp3`] : [];
            });
            for (const url of urls) {
                try {
                    const buffer = await downloadFileCache(url, false);
                    if (!buffer?.length || buffer.equals(assetErrorImageBuffer)) continue;
                    return buffer;
                } catch {
                    // A failed download or decode retries the same reward ID's
                    // other localized asset, without dropping unrelated stamps.
                }
            }
            if (voiceStampIds.has(stampId) && urls.length) {
                logger('Event.getRewardStampVoice', `Unable to load event ${this.eventId} reward voice ${stampId}; tried ${urls.join(', ') || 'no known asset'}`);
            }
            return undefined;
        }));
        return voice.filter((buffer): buffer is Buffer => Buffer.isBuffer(buffer) && buffer.length > 0 && !buffer.equals(assetErrorImageBuffer));
    }
    async getRewardDeco(server:Server): Promise<Image> {
        
        //const allStamps = await callAPIAndCacheResponse(`${Bestdoriurl}/api/stamps/all.2.json`)
        const allDeco = mainAPI['deco']
        if(!this.rankingRewards[server]){   // Undefined处理
            return undefined
        }
        const rewards = this.rankingRewards[server].filter(Boolean)
        let rewardId = -1
        for(let i = 0; i < rewards?.length; i++){
            if(rewards[i].rewardType == 'deco_pins'){
                rewardId = rewards[i].rewardId
                break
            }
        }
        let decoAssentName = ''
        for(const i in allDeco){
            if(i == rewardId.toString()){
                decoAssentName = allDeco[i]['assetBundleName']
            }
        }
        if (rewardId == -1) return undefined
        if(decoAssentName == ''){
            return undefined
        }
        let serverName = 'cn'
        if(this.startAt[server] && this.startAt[server] < Date.now()){
            serverName = Server[server]
        }
        try {
            const decoBuffer = await downloadFileCache(`${Bestdoriurl}/assets/${serverName}/deco/pins_rip/${decoAssentName}.png`)
            return await loadImage(decoBuffer)
        }
        catch{
            return undefined
        }
    }
    async getTeamIcon(server:Server): Promise<Image[]>{
        let teamIconAssetName  = []
        //console.log(this.teamList)
        if ((this.teamList.entries.length!=0)){
            teamIconAssetName.push(this.teamList.entries[0].iconFileName)
            teamIconAssetName.push(this.teamList.entries[1].iconFileName)
            //console.log(teamIconAssetName)
            //console.log(this.teamList.entries[0])
            //console.log(this.teamList.entries[1])
        }
        
        else return undefined
        if (teamIconAssetName.length<2) return undefined
        try {
            const ImageListPromise:Promise<Buffer>[] = []
            for(const assetName of teamIconAssetName){
                ImageListPromise.push(downloadFileCache(`${Bestdoriurl}/assets/jp/event/${this.assetBundleName}/images_rip/${assetName}.png`,false).catch(() => undefined))
            }
            const ImageBufferList = await Promise.all(ImageListPromise)
            let ImageList:Image[] = []
            for(const ImageBuffer of ImageBufferList){
                if(ImageBuffer) ImageList.push(await loadImage(ImageBuffer))
            }
            if (ImageList.length == 0) return undefined
            return ImageList
        }
        catch{
            return undefined
        }
    }
    getDaysOfEvent(ts: number,server:Server) {
        if (!this.startAt)  return  0;
        const offsetMs = getServerUtcOffset(server) * 60 * 60 * 1000
        const eventStartAtTime = normalizeTimestamp(this.startAt[server])
        //console.log(this.startAt)
        const timestamp = normalizeTimestamp(ts)

        const serverStartTime = eventStartAtTime + offsetMs

        const startDate = new Date(serverStartTime)

        const hour = startDate.getUTCHours()
        const minute = startDate.getUTCMinutes()
        const second = startDate.getUTCSeconds()
        const millisecond = startDate.getUTCMilliseconds()

        let firstDayEndServerTime =
            serverStartTime +
            ((86400000 + 4 * 60 * 60 * 1000)
                - hour * 60 * 60 * 1000
                - minute * 60 * 1000
                - second * 1000
                - millisecond)

        const firstDayEndTime = firstDayEndServerTime - offsetMs

        if (timestamp < firstDayEndTime) {
            return 0
        } else {
            return Math.ceil((timestamp - firstDayEndTime) / 86400000)
        }
    }
}
//按月榜时间范围（各服 startAt/endAt 数组）获取同期相关活动
export function getEventListByDisplayServerListTimeRange(rangeStart?: number[], rangeEnd?: number[], displayedServerList: Server[] = globalDefaultServer) {
    const eventIdList: Array<number> = Object.keys(mainAPI['events']).map(Number);
    const tempEventList: Array<Event> = [];

    if (rangeStart == null && rangeEnd == null) {
        return tempEventList;
    }

    let baseServer: Server = Server.jp;
    let hasFoundBase = false;

    for (let i = 0; i < displayedServerList.length; i++) {
        const server = displayedServerList[i];
        if ((rangeStart && rangeStart[server] != null) || (rangeEnd && rangeEnd[server] != null)) {
            baseServer = server;
            hasFoundBase = true;
            break;
        }
    }

    if (!hasFoundBase) {
        baseServer = Server.jp;
    }

    const limitStart = rangeStart ? rangeStart[baseServer] : null;
    const limitEnd = rangeEnd ? rangeEnd[baseServer] : null;

    if (limitStart == null && limitEnd == null) {
        return tempEventList;
    }

    const eventCache = new Map<number, Event>();
    const presentEventByServer = new Map<Server, Event | null>();

    presentEventByServer.set(baseServer, getPresentEvent(baseServer));

    for (let i = 0; i < eventIdList.length; i++) {
        const eventId = eventIdList[i];
        let tempEvent = eventCache.get(eventId);
        if (!tempEvent) {
            tempEvent = new Event(eventId);
            eventCache.set(eventId, tempEvent);
        }

        const timeWindow = getEventTimeWindowByServer(tempEvent, baseServer, presentEventByServer.get(baseServer) ?? null);

        if (!timeWindow) continue;

        const { startAt, endAt } = timeWindow;

        if ((limitEnd == null || startAt < limitEnd) && (limitStart == null || endAt > limitStart)) {
            tempEventList.push(tempEvent);
        }
    }

    return tempEventList;
}

//按时间范围获取符合条件的活动
export function getEventListByTimeRange(rangeStart?: number, rangeEnd?: number, displayedServerList: Server[] = globalDefaultServer) {
    const eventIdList: Array<number> = Object.keys(mainAPI['events']).map(Number);
    const tempEventList: Array<Event> = [];

    if (rangeStart == null && rangeEnd == null) {
        return tempEventList;
    }

    const eventCache = new Map<number, Event>();
    const presentEventByServer = new Map<Server, Event | null>();
    for (let i = 0; i < displayedServerList.length; i++) {
        const server = displayedServerList[i];
        if (!presentEventByServer.has(server)) {
            presentEventByServer.set(server, getPresentEvent(server));
        }
    }

    for (let i = 0; i < eventIdList.length; i++) {
        const eventId = eventIdList[i];
        let tempEvent = eventCache.get(eventId);
        if (!tempEvent) {
            tempEvent = new Event(eventId);
            eventCache.set(eventId, tempEvent);
        }

        for (let j = 0; j < displayedServerList.length; j++) {
            const server = displayedServerList[j];
            const timeWindow = getEventTimeWindowByServer(tempEvent, server, presentEventByServer.get(server) ?? null);

            if (!timeWindow) continue;

            const { startAt, endAt } = timeWindow;

            // 仅保留与目标时间范围有交集的活动
            if ((rangeEnd == null || startAt < rangeEnd) && (rangeStart == null || endAt > rangeStart)) {
                tempEventList.push(tempEvent);
                break;
            }
        }
    }
    return tempEventList;
}

function getEventTimeWindowByServer(event: Event, server: Server, presentEvent: Event | null): { startAt: number, endAt: number } | null {
    const startAt = event.startAt[server];
    const endAt = event.endAt[server];
    if (startAt != null && endAt != null) {
        return { startAt, endAt };
    }

    // 对国服/国际服/台服未来活动使用预测时间窗口
    if (!canEstimateEventStart(server) || !presentEvent || event.eventId <= presentEvent.eventId) {
        return null;
    }

    const jpStartAt = event.startAt[Server.jp];
    const jpEndAt = event.endAt[Server.jp];
    if (jpStartAt == null || jpEndAt == null || jpEndAt <= jpStartAt) {
        return null;
    }

    const forecastStartAt = GetProbablyTimeDifference(event.eventId, presentEvent, server);
    if (!Number.isFinite(forecastStartAt)) {
        return null;
    }

    return {
        startAt: forecastStartAt,
        endAt: forecastStartAt + (jpEndAt - jpStartAt),
    };
}
// 查询指令使用严格的开始时间，避免 getPresentEvent 提前一天选中下一期。
export function getCurrentEvent(server: Server, time: number = Date.now()): Event | null {
    const currentId = getLatestStartedEventId(server, time);
    return currentId == null ? null : new Event(currentId);
}

type EventSummary = {
    startAt: (string | number | null)[];
    endAt?: (string | number | null)[];
    eventType: string;
    musics?: unknown[];
};

function getLatestStartedEventId(server: Server, time: number, matches?: (data: EventSummary) => boolean): number | undefined {
    let currentId: number | undefined;
    let latestStartAt = -Infinity;
    for (const [id, data] of Object.entries<EventSummary>(mainAPI['events'] ?? {})) {
        const rawStartAt = data.startAt?.[server];
        if (rawStartAt == null || (typeof rawStartAt === 'string' && rawStartAt.trim() === '')) continue;
        const startAt = Number(rawStartAt);
        if (!Number.isFinite(startAt) || startAt > time) continue;
        if (startAt > latestStartAt || (startAt === latestStartAt && Number(id) > currentId)) {
            if (matches && !matches(data)) continue;
            latestStartAt = startAt;
            currentId = Number(id);
        }
    }
    return currentId;
}

function getActiveEventId(server: Server, time: number): number | undefined {
    return getLatestStartedEventId(server, time, event => Number(event.endAt?.[server] ?? NaN) >= time);
}

export function getCurrentOrLatestEndedEventId(server: Server, time: number = Date.now()): number | undefined {
    const activeId = getActiveEventId(server, time);
    if (activeId !== undefined) return activeId;
    return getLatestEndedEventId(server, time);
}

export function getLatestEndedEventId(server: Server, time: number = Date.now()): number | undefined {
    let latestId: number | undefined;
    let latestEndAt = -Infinity;
    for (const [id, event] of Object.entries<EventSummary>(mainAPI['events'] ?? {})) {
        const startAt = Number(event.startAt?.[server] ?? NaN);
        const endAt = Number(event.endAt?.[server] ?? NaN);
        if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt < startAt || endAt > time) continue;
        if (endAt > latestEndAt || (endAt === latestEndAt && Number(id) > latestId)) {
            latestId = Number(id);
            latestEndAt = endAt;
        }
    }
    return latestId;
}

export function getEventIdBySchedule(server: Server, offset?: number, time: number = Date.now()): number | undefined {
    const activeId = getActiveEventId(server, time);
    if (offset === undefined && activeId !== undefined) return activeId;
    if (activeId == undefined && offset) offset+=1  // 没有活动举办的时候应该主动为offset+1，不然没活动的时候chd = chd+1
    // 如果没有正在进行的活动那么getActiveEventId会返回undefined
    const events = Object.entries<EventSummary>(mainAPI['events'] ?? {}).map(([id, event]) => ({
        id: Number(id),
        startAt: Number(event.startAt?.[server] ?? NaN),
        jpStartAt: Number(event.startAt?.[Server.jp] ?? NaN),
    }));
    const schedule = events.filter(event => Number.isFinite(event.startAt))
        .sort((a, b) => a.startAt - b.startAt || a.id - b.id);
    const anchorId = activeId ?? getLatestStartedEventId(server, time);
    const anchorIndex = schedule.findIndex(event => event.id === anchorId);
    const targetIndex = anchorIndex + (offset ?? 1);    // 默认+1
    if (targetIndex < schedule.length || server !== Server.cn) return schedule[targetIndex]?.id;

    // 国服后续排期未公布时，参考最近已结束活动之后的日服顺序。
    const completedId = getLatestStartedEventId(server, time, event =>
        event.startAt?.[Server.jp] != null && Number(event.endAt?.[server] ?? NaN) < time);
    const jpBaseline = events.find(event => event.id === (completedId ?? anchorId))?.jpStartAt;
    const pending = events.filter(event =>
        !Number.isFinite(event.startAt) && Number.isFinite(event.jpStartAt) && event.jpStartAt > jpBaseline)
        .sort((a, b) => a.jpStartAt - b.jpStartAt || a.id - b.id);
    return pending[targetIndex - schedule.length]?.id;
}

export interface ResolvedEventTimeWindow {
    startAt: number;
    endAt: number;
    isPredicted: boolean;
}

export function getPredictionBaseEvent(server: Server): Event | null {
    if (!canEstimateEventStart(server)) return null;

    let bestId: number | null = null;
    let bestStartAt = -Infinity;
    for (const [id, data] of Object.entries<EventSummary>(mainAPI['events'] ?? {})) {
        const eventId = Number(id);
        if (!Number.isSafeInteger(eventId) || eventId <= 0 || eventId >= 1000) continue;
        const rawStartAt = data?.startAt?.[server];
        const rawEndAt = data?.endAt?.[server];
        if (rawStartAt == null || rawStartAt === '' || rawEndAt == null || rawEndAt === '') continue;
        const startAt = Number(rawStartAt);
        const endAt = Number(rawEndAt);
        if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt < startAt) continue;
        if (startAt > bestStartAt || (startAt === bestStartAt && eventId > (bestId ?? -1))) {
            bestId = eventId;
            bestStartAt = startAt;
        }
    }

    return bestId != null ? new Event(bestId) : null;
}

// The JP and CN editions finish at different local clock times. Reuse the
// number of calendar days, then apply the last known CN closing time.
function projectedEnd(server: Server, start: number, jpStart: number, jpEnd: number, anchor?: Event | null) {
    const fallback = start + (jpEnd - jpStart);
    if (server !== Server.cn) return fallback;
    const knownEnd = (anchor ?? getPredictionBaseEvent(server))?.endAt?.[server];
    if (!Number.isFinite(knownEnd) || !knownEnd) return fallback;
    const day = 86_400_000;
    const jpDay = (t: number) => Math.floor((t + 9*3_600_000)/day);
    const cnOffset = 8*3_600_000;
    const days = jpDay(jpEnd) - jpDay(jpStart);
    const end = (Math.floor((start+cnOffset)/day)+days)*day + (knownEnd+cnOffset)%day - cnOffset;
    return end>start ? end : fallback;
}

export function getResolvedEventTimeWindow(
    eventOrId: Event | number,
    server: Server,
    baseEvent?: Event | null,
): ResolvedEventTimeWindow | null {
    const event = typeof eventOrId === 'number' ? new Event(eventOrId) : eventOrId;
    if (!event?.isExist) return null;

    const startAt = event.startAt?.[server];
    const endAt = event.endAt?.[server];
    const jpStartAt = event.startAt?.[Server.jp];
    const jpEndAt = event.endAt?.[Server.jp];

    if (startAt != null && Number.isFinite(startAt)) {
        if (endAt != null && Number.isFinite(endAt) && endAt >= startAt) {
            return { startAt, endAt, isPredicted: false };
        }
        if (jpStartAt != null && jpEndAt != null && Number.isFinite(jpStartAt) && Number.isFinite(jpEndAt) && jpEndAt > jpStartAt) {
            return { startAt, endAt: projectedEnd(server,startAt,jpStartAt,jpEndAt,baseEvent), isPredicted: false };
        }
        return null;
    }

    if (!enablePredictedEventActivation || !canEstimateEventStart(server)) return null;
    const anchor = baseEvent !== undefined ? baseEvent : getPredictionBaseEvent(server);
    if (!anchor) return null;

    const predictedStartAt = GetProbablyTimeDifference(event.eventId, anchor, server);
    if (!Number.isFinite(predictedStartAt)) return null;
    if (jpStartAt == null || jpEndAt == null || !Number.isFinite(jpStartAt) || !Number.isFinite(jpEndAt) || jpEndAt <= jpStartAt) {
        return null;
    }

    return {
        startAt: predictedStartAt,
        endAt: projectedEnd(server,predictedStartAt,jpStartAt,jpEndAt,anchor),
        isPredicted: true,
    };
}

export function getDefaultCutoffEvent(server: Server, time: number = Date.now()): Event | null {
    const activeId = getActiveEventId(server, time);
    if (activeId !== undefined) return new Event(activeId);

    let bestId = getLatestStartedEventId(server, time);

    if (enablePredictedEventActivation && canEstimateEventStart(server)) {
        let bestStartAt = bestId !== undefined ? Number(mainAPI['events']?.[bestId]?.startAt?.[server]) : -Infinity;
        const anchor = getPredictionBaseEvent(server);
        if (anchor) {
            for (const [id, data] of Object.entries<EventSummary>(mainAPI['events'] ?? {})) {
                const eventId = Number(id);
                if (!Number.isSafeInteger(eventId) || eventId <= 0 || eventId >= 1000) continue;
                if (data?.startAt?.[server] != null) continue;
                if (anchor.eventId < 1000 && eventId <= anchor.eventId) continue;

                const window = getResolvedEventTimeWindow(eventId, server, anchor);
                if (!window || window.startAt > time) continue;
                if (window.startAt > bestStartAt || (window.startAt === bestStartAt && eventId > (bestId ?? -1))) {
                    bestStartAt = window.startAt;
                    bestId = eventId;
                }
            }
        }
    }

    return bestId !== undefined ? new Event(bestId) : null;
}

export function getDefaultCutoffEventId(server: Server, time: number = Date.now()): number | undefined {
    return getDefaultCutoffEvent(server, time)?.eventId;
}

export function getLatestSongRankingEventId(server: Server, songId?: number, time: number = Date.now()): number | undefined {
    let bestId = getLatestStartedEventId(server, time, event => {
        if (!hasSongRanking(event.eventType)) return false;
        // 国服可能先同步排期，曲目信息可在选中活动后从详情读取。
        if (server === Server.cn && songId === undefined && Number(event.endAt?.[server] ?? NaN) >= time) return true;
        const serverSongIds = getEventSongIds(event.musics?.[server]);
        const songIds = server === Server.cn && serverSongIds.length === 0
            ? getEventSongIds(event.musics?.[Server.jp])
            : serverSongIds;
        if (songId === undefined) return songIds.length > 0;
        return event.eventType !== 'medley' && songIds.includes(songId);
    });

    if (enablePredictedEventActivation && canEstimateEventStart(server) && getActiveEventId(server, time) === undefined) {
        let bestStartAt = bestId !== undefined ? Number(mainAPI['events']?.[bestId]?.startAt?.[server]) : -Infinity;
        const anchor = getPredictionBaseEvent(server);
        if (anchor) {
            for (const [id, data] of Object.entries<EventSummary>(mainAPI['events'] ?? {})) {
                const eventId = Number(id);
                if (!Number.isSafeInteger(eventId) || eventId <= 0 || eventId >= 1000) continue;
                if (data?.startAt?.[server] != null) continue;
                if (anchor.eventId < 1000 && eventId <= anchor.eventId) continue;
                if (!hasSongRanking(data.eventType)) continue;

                const window = getResolvedEventTimeWindow(eventId, server, anchor);
                if (!window || window.startAt > time) continue;

                const serverSongIds = getEventSongIds(data.musics?.[server]);
                const songIds = serverSongIds.length > 0 ? serverSongIds : getEventSongIds(data.musics?.[Server.jp]);
                const matches = songId === undefined ? songIds.length > 0 : (data.eventType !== 'medley' && songIds.includes(songId));
                if (!matches) continue;

                if (window.startAt > bestStartAt || (window.startAt === bestStartAt && eventId > (bestId ?? -1))) {
                    bestStartAt = window.startAt;
                    bestId = eventId;
                }
            }
        }
    }

    return bestId;
}

//获取当前进行中的活动,如果期间没有活动，则返回上一个刚结束的活动
export function getPresentEvent(server: Server, time?: number) {
    //if (server == Server.cn) return new Event(301)
    if (!time) {
        time = Date.now()
    }
    var eventList: Array<number> = []
    var eventListMain = mainAPI['events']
    for (var key in eventListMain) {
        var event = new Event(parseInt(key))
        //如果在活动进行时
        if (event.startAt[server] != null && event.endAt[server] != null) {
            if (event.startAt[server] - 1000 * 60 * 60 * 24 <= time && event.endAt[server] >= time) {
                //提前一天
                eventList.push(parseInt(key))
            }
        }
    }
    let eventEndAtFlags:number = 0
    //如果没有活动进行中，则返回上一个刚结束的活动
    if (eventList.length == 0) {
        for (var key in eventListMain) {
            var event = new Event(parseInt(key))
            //如果在活动进行时
            if (event.startAt[server] != null && event.endAt[server] != null) {
                if (event.endAt[server] <= time) {
                    if(event.endAt[server] > eventEndAtFlags){
                        eventList.push(parseInt(key))
                        eventEndAtFlags = event.endAt[server]
                    }
                }
            }
        }
    }

    //如果没有活动，则返回null
    if (eventList.length == 0) {
        return null
    }

    //如果有多个活动，则返回最后一个
    return new Event(eventList[eventList.length - 1])
}
function getLastestEventId(server: Server){
    var eventListMain = mainAPI['events']
    let startAt:number = 0
    let eventId:number

    for (var key in eventListMain) {
        var r = new Event(parseInt(key))
        if(r.startAt[server] > startAt){
            startAt = r.startAt[server]
            eventId = r.eventId
        } 
    }
    return eventId
}
//根据服务器，将活动列表排序
export function sortEventList(tempEventList: Event[], displayedServerList: Server[] = globalDefaultServer) {
    const primaryServer = displayedServerList[0];
    const primaryPresentEvent = canEstimateEventStart(primaryServer) ? getPresentEvent(primaryServer) : null;
    tempEventList.sort((a, b) => {
        for (var i = 0; i < displayedServerList.length; i++) {
            var server = displayedServerList[i]
            if (a.startAt[server] == null || b.startAt[server] == null) {
                if (i === 0 && primaryPresentEvent != null) {
                    // 再尝试通过预估时间排序
                    let prvEvent = a.startAt[server] == null
                        ? GetProbablyTimeDifference(a.eventId, primaryPresentEvent, server)
                        : a.startAt[server];
                    let nxtEvent = b.startAt[server] == null
                        ? GetProbablyTimeDifference(b.eventId, primaryPresentEvent, server)
                        : b.startAt[server];
                    if (Number.isFinite(prvEvent) && Number.isFinite(nxtEvent) && prvEvent != nxtEvent) {
                        return prvEvent - nxtEvent
                    }
                }
                continue
            }
            if (a.startAt[server] != b.startAt[server]) {
                return a.startAt[server] - b.startAt[server]
            }
        }
        return 0
    })
}

//通过活动与服务器，获得活动类型相同的 前5期活动
export function getRecentEventListByEventAndServer(event: Event, server: Server, count: number, sameType: boolean = false) {
    const anchor = getPredictionBaseEvent(server);
    const targetStartAt = getResolvedEventTimeWindow(event, server, anchor)?.startAt ?? event.startAt[server];
    if (targetStartAt == null || !Number.isFinite(targetStartAt)) {
        return [];
    }

    const eventIdList: Array<number> = Object.keys(mainAPI['events'] ?? {}).map(Number);
    const candidates: Array<{ event: Event; startAt: number }> = [];
    for (let i = 0; i < eventIdList.length; i++) {
        const tempEvent = new Event(eventIdList[i]);
        if (tempEvent.startAt[server] == null && tempEvent.eventId !== event.eventId) {
            continue;
        }
        if (sameType && tempEvent.eventType != event.eventType) {
            continue;
        }
        const startAt = getResolvedEventTimeWindow(tempEvent, server, anchor)?.startAt ?? tempEvent.startAt[server];
        if (startAt == null || !Number.isFinite(startAt) || startAt > targetStartAt) {
            continue;
        }
        candidates.push({ event: tempEvent, startAt });
    }
    candidates.sort((a, b) => a.startAt - b.startAt || a.event.eventId - b.event.eventId);
    return candidates.slice(Math.max(0, candidates.length - count)).map(item => item.event);
}

class Frame {
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    borderLeft: number;
    borderRight: number;
    borderTop: number;
    borderBottom: number;
    paddingLeft: number;
    paddingRight: number;
    paddingTop: number;
    paddingBottom: number;
}

export async function getAnimatedStamp(baseImageName: string, server: Server, frame?: number): Promise<Canvas> {

    // script
    // example hhttps://bestdori.com/assets/cn/animestamp_bilibili112_rip/assets-star-forassetbundle-startapp-stampanime-animestamp_bilibili112-animestamp_bilibili112.asset
    const scriptUrl = `${Bestdoriurl}/assets/${Server[server]}/${baseImageName}_rip/assets-star-forassetbundle-startapp-thumbnail-animedegree-${baseImageName}-${baseImageName}.asset`
    const srciptBuffer = await downloadFileCache(scriptUrl)
    const script = await readJSONFromBuffer(srciptBuffer)
    const frames: Array<Frame> = script['Base']['mSprites'] as Array<Frame>
    const framecount = frames.length
    if (!frame) {
        //random frame
        frame = Math.floor(Math.random() * framecount)
    }

    // texture
    // example https://bestdori.com/assets/cn/ani_degree_bilibili_day1_rip/ani_degree_bilibili_day1.png
    // example https://bestdori.com/assets/cn/animestamp_bilibili112_rip/assets-star-forassetbundle-startapp-stampanime-animestamp_bilibili112-animestamp_bilibili112.png
    const textureUrlOld = `${Bestdoriurl}/assets/${Server[server]}/${baseImageName}_rip/${baseImageName}.png`
    const textureUrlNew = `${Bestdoriurl}/assets/${Server[server]}/${baseImageName}_rip/assets-star-forassetbundle-startapp-thumbnail-animedegree-${baseImageName}-${baseImageName}.png`
    // 后期使用了统一的资源路径
    const useTextureUrlOldAssetWhitelist = ['ani_degree_bilibili_day1','ani_degree_bilibili_092701','ani_degree_bilibili_collabo','ani_degree_bilibili_6years']
    var useTextureUrlOld = false
    for(var l of useTextureUrlOldAssetWhitelist){
        if (baseImageName == l){
            useTextureUrlOld = true
            break
        }
    }
    const textureBuffer = await downloadFileCache(useTextureUrlOld?textureUrlOld:textureUrlNew)
    const texture = await loadImage(textureBuffer)

    //get frame data
    const frameData = frames[frame]
    const canvas = new Canvas(frameData.width, frameData.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(texture, frameData.x, frameData.y, frameData.width, frameData.height, 0, 0, frameData.width, frameData.height)
    //return frame image
    return canvas
}
export function checkEventEndOrNot(server:Server,eventId:Number){
    let endTime = mainAPI["events"]?.[eventId.toString()]?.endAt?.[server]
    if (!endTime){
        return false
    }else if (Number(endTime) < new Date().getTime()){
        return true
    }
    return false
}
