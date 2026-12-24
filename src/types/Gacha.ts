import { callAPIAndCacheResponse } from '@/api/getApi';
import mainAPI from '@/types/_Main';
import { Image, loadImage } from 'skia-canvas'
import { downloadFileCache, downloadFileCacheWithoutError } from '@/api/downloadFileCache'
import { isKnownNegativeUrl, tryReadLocalCache } from '@/api/downloadFile'
import { getScopedImage, loadImageScoped } from '@/image/renderScope'
import { Server, getServerByPriority, serverList } from '@/types/Server';
import { Event, getPresentEvent } from '@/types/Event';
import { globalDefaultServer, Bestdoriurl  } from '@/config';
import { LRUCache } from '@/LRUCache'
import { arraysEqual } from '@/api/utils';
import { stringToNumberArray } from '@/types/utils';

//let gachaDataCache = {}
const MAX_CACHE_SIZE = 300;  // 设置Event最大缓存量
const ENABLE_CACHE = true; // 是否启用缓存
//var cardDataCache = {}
const gachaDataCache=new LRUCache(MAX_CACHE_SIZE);
let gachaObjectSource = undefined
let gachaObjectCache = new Map<number, Gacha>()
let gachaRangeCache = new Map<string, Promise<Gacha[]>>()

function ensureGachaCacheVersion() {
    const source = mainAPI['gacha']
    if (source !== gachaObjectSource) {
        gachaObjectSource = source
        gachaObjectCache = new Map()
        gachaRangeCache = new Map()
    }
}

function getGachaInstance(gachaId: number): Gacha {
    ensureGachaCacheVersion()
    let gacha = gachaObjectCache.get(gachaId)
    if (!gacha) {
        gacha = new Gacha(gachaId)
        gachaObjectCache.set(gachaId, gacha)
    }
    return gacha
}

const typeName = {
    "permanent": "常驻",
    "special": "特殊",
    "birthday": "生日限定",
    "free": "免费",
    "dreamfes": "梦幻Fes限定",
    "kirafes": "闪光Fes限定",
    "limited": "期间限定",
    "miracle": "奇迹兑换券"
}
export function getGachaDataCacheSize(){
    return gachaDataCache.getCacheSize()
}
export class Gacha {
    gachaId: number;
    isExist = false
    data: object;
    resourceName: string;
    bannerAssetBundleName: string;
    gachaName: Array<string | null>;
    publishedAt: Array<number | null>;
    closedAt: Array<number | null>;
    type: string;
    newCards: Array<number | null>;

    //other
    details: Array<{
        [cardId: string]: {
            rarityIndex: number,
            weight: number,
            pickup?: boolean,
            pickUp?: boolean
        };
    } | null>;
    rates: Array<{
        [rarity: string]: {
            rate: number,
            weightTotal: number
        }
    }>
    paymentMethods: Array<{
        paymentMethod: string,
        gachaId: number,
        paymentType: string,
        quantity: number,
        paymentMethodId: number,
        count: number,
        behavior: string,
        pickup: boolean,
        maxSpinLimit: number,
        costItemQuantity: number,
        discountType: number,
        ticketId: number
    }>
    description: Array<string | null>;
    annotation: Array<string | null>;
    gachaPeriod: Array<string | null>;
    gachaType: string;
    information: {
        description: Array<string | null>,
        term: Array<string | null>,
        newMemberInfo: Array<string | null>,
        notice: Array<string | null>,
    }
    //用于计算
    pickUpCardId: Array<number>;
    isInitFull = false;

    constructor(gachaId: number) {
        this.gachaId = gachaId
        const gachaData = mainAPI['gacha'][gachaId.toString()]
        if (gachaData == undefined) {
            this.isExist = false;
            return
        }
        this.isExist = true;
        this.data = gachaData
        this.resourceName = gachaData['resourceName']
        this.bannerAssetBundleName = gachaData['bannerAssetBundleName']
        this.gachaName = gachaData['gachaName']
        this.publishedAt = gachaData['publishedAt'] ? stringToNumberArray(gachaData['publishedAt']) : []
        this.closedAt = gachaData['closedAt'] ? stringToNumberArray(gachaData['closedAt']) : []
        this.type = gachaData['type']
        this.newCards = gachaData['newCards']
    }
    async initFull(useCache: boolean = true) {
        if (this.isInitFull) {
            return
        }
        if (this.isExist == false) {
            return
        }
        let gachaData: object;
        if (gachaDataCache.has(this.gachaId) && !useCache) {
            gachaData = gachaDataCache.get(this.gachaId)
        }
        else {
            gachaData = await this.getData(useCache)
            if (ENABLE_CACHE) {
                gachaDataCache.set(this.gachaId, gachaData)
            }
        }

        this.isExist = true;
        this.resourceName = gachaData['resourceName'];
        this.bannerAssetBundleName = gachaData['bannerAssetBundleName'];
        this.gachaName = gachaData['gachaName'];
        this.publishedAt = gachaData['publishedAt'] ? stringToNumberArray(gachaData['publishedAt']) : [];
        this.closedAt = gachaData['closedAt'] ? stringToNumberArray(gachaData['closedAt']) : [];
        this.type = gachaData['type'];
        this.newCards = gachaData['newCards'];

        //other
        this.details = gachaData['details'];
        this.rates = gachaData['rates'];
        this.paymentMethods = gachaData['paymentMethods'];
        this.description = gachaData['description'];
        this.annotation = gachaData['annotation'];
        this.gachaPeriod = gachaData['gachaPeriod'];
        this.gachaType = gachaData['gachaType'];
        this.information = gachaData['information'];
        //加载pickUpCardId
        this.getGachaPickUpCardId()
        this.isInitFull = true
    }
    async getData(update: boolean = true) {
        var time = update ? 0 : 1 / 0
        let gachaData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/gacha/${this.gachaId}.json`, time,1,true,0)    // 下一次更新卡尺
        // 判断卡池信息是否过期
        //console.log(`${this.gachaId} 来自MainAPI：${this.publishedAt} 来自缓存：${gachaData['publishedAt']} 是否一样：${arraysEqual(gachaData['publishedAt'],this.publishedAt)}`)
        const cachedPublishedAt = gachaData['publishedAt'] ? stringToNumberArray(gachaData['publishedAt']) : [];
        if (!arraysEqual(cachedPublishedAt, this.publishedAt)){
            gachaData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/gacha/${this.gachaId}.json`, 0,1,false,2)
        }
        return gachaData
    }
    async getBannerImage(displayServerList?:Server[]): Promise<Image> {
        var server = getServerByPriority(this.publishedAt,displayServerList)
        if(this.bannerAssetBundleName == undefined) return (this.getGachaLogo([server]))
        const bannerUrl = `${Bestdoriurl}/assets/${Server[server]}/homebanner_rip/${this.bannerAssetBundleName}.png`
        const logoUrl = `${Bestdoriurl}/assets/${Server[server]}/gacha/screen/${this.resourceName}_rip/logo.png`

        const scopedBanner = getScopedImage(bannerUrl)
        if (scopedBanner) return scopedBanner
        const bannerBuf = await tryReadLocalCache(bannerUrl)
        if (bannerBuf) {
            return loadImageScoped(bannerUrl, async () => bannerBuf)
        }

        const scopedLogo = getScopedImage(logoUrl)
        if (scopedLogo) {
            if (!isKnownNegativeUrl(bannerUrl)) {
                void downloadFileCacheWithoutError(bannerUrl, false)
            }
            return scopedLogo
        }
        const logoBuf = await tryReadLocalCache(logoUrl)
        if (logoBuf) {
            if (!isKnownNegativeUrl(bannerUrl)) {
                void downloadFileCacheWithoutError(bannerUrl, false)
            }
            return loadImageScoped(logoUrl, async () => logoBuf)
        }

        try {
            return await loadImageScoped(bannerUrl, () => downloadFileCache(bannerUrl, false))
        } catch {
            return this.getGachaLogo([server])
        }
    }
    async getGachaBGImage(displayedServerList: Server[] = globalDefaultServer): Promise<Image> {
        if (!displayedServerList) displayedServerList = globalDefaultServer
        var server = getServerByPriority(this.publishedAt,displayedServerList)
        const primaryUrl = `${Bestdoriurl}/assets/${Server[server]}/gacha/screen/${this.resourceName}_rip/bg.png`
        const fallbackUrl = `${Bestdoriurl}/assets/${Server[server]}/gacha/screen/${this.resourceName}_rip/bg1.png`
        try {
            return await loadImageScoped(primaryUrl, () => downloadFileCache(primaryUrl, false))
        }
        catch (e) {
            return await loadImageScoped(fallbackUrl, () => downloadFileCache(fallbackUrl))
        }
    }
    async getGachaLogo(displayedServerList: Server[] = globalDefaultServer): Promise<Image> {
        if (!displayedServerList) displayedServerList = globalDefaultServer
        var server = getServerByPriority(this.publishedAt,displayedServerList)
        const logoUrl = `${Bestdoriurl}/assets/${Server[server]}/gacha/screen/${this.resourceName}_rip/logo.png`
        return await loadImageScoped(logoUrl, () => downloadFileCache(logoUrl))
    }
    getEventId() {
        var eventList: Array<number> = []
        for (let i = 0; i < serverList.length; i++) {
            var server = serverList[i]
            var tempEvent = getPresentEvent(server, this.publishedAt[server])
            if (tempEvent != null) {
                eventList.push(tempEvent.eventId)
            }
            else {
                eventList.push(null)
            }
        }
        return eventList
    }
    getTypeName() {
        if (typeName[this.type] == undefined) {
            return this.type
        }
        return typeName[this.type]
    }
    getGachaPickUpCardId() {
        this.pickUpCardId = []
        const server = getServerByPriority(this.publishedAt)
        const details = this.details?.[server]
        if (!details) return
        for (const i in details) {
            if (Object.prototype.hasOwnProperty.call(details, i)) {
                const element = details[i];
                if (element?.['pickup'] || element?.['pickUp']) {
                    this.pickUpCardId.push(Number(i))
                }
            }
        }
    }
    displayServerList:Server[] = [Server.jp]
    setDisplayServerList(list:Server[]){
        this.displayServerList = list
    }
}

//获取当前进行中的卡池
async function computePresentGachaList(server: Server, start: number, end: number): Promise<Array<Gacha>> {
    var gachaList: Array<Gacha> = []
    var gachaListMain = mainAPI['gacha']
    var gachaListTemp: Array<Gacha> = []
    var gachaInitFullPromise:Promise<Gacha>[]=[]
    for (const gachaId in gachaListMain) {
        if (Object.prototype.hasOwnProperty.call(gachaListMain, gachaId)) {
            const gacha = getGachaInstance(parseInt(gachaId))

            // 检查卡池持续时间是否与start和end有交集
            if (gacha.publishedAt[server] == null) {
                continue
            }
            if (gacha.publishedAt[server] <= end && gacha.closedAt[server] >= start) {
                if (gacha.type == 'free') {
                    continue
                }
               
                if (gacha.gachaName[Server.jp] != null) {
                    gachaListTemp.push(gacha)

                }else{
                    gachaList.push(gacha)
                }

            }
        }
    }
    for (let i = 0; i < gachaListTemp.length; i++) {
        const promise = (async function () {
            await gachaListTemp[i].initFull(false);
            return gachaListTemp[i];
        })();
        gachaInitFullPromise.push(promise);
    }
    const result = await Promise.all(gachaInitFullPromise)
    for(var r of result){
        if (r.gachaPeriod[Server.jp] == '期限なし') {
            continue
        }
        gachaList.push(r)
    }
    //console.log(gachaList)
    return gachaList

}

export function getPresentGachaList(server: Server, start: number = Date.now(), end: number = Date.now()): Promise<Array<Gacha>> {
    ensureGachaCacheVersion()
    const cacheKey = `${server}:${start}:${end}`
    const cached = gachaRangeCache.get(cacheKey)
    if (cached) return cached.then((list) => list.slice())
    const pending = computePresentGachaList(server, start, end)
    gachaRangeCache.set(cacheKey, pending)
    pending.catch(() => gachaRangeCache.delete(cacheKey))
    return pending.then((list) => list.slice())
    
}
