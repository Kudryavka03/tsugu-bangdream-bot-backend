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

const MAX_CACHE_SIZE = 800;  // 设置Gacha详情最大缓存量
const ENABLE_CACHE = true; // 是否启用缓存
const gachaDataCache=new LRUCache(MAX_CACHE_SIZE);
const pendingGachaDataLoads = new Map<string, Promise<object>>();

interface GachaSummaryFingerprint {
    resourceName: unknown;
    bannerAssetBundleName: unknown;
    type: unknown;
    gachaName: unknown;
    publishedAt: Array<number | null>;
    closedAt: Array<number | null>;
    newCards: unknown;
}

let gachaObjectSource: unknown = undefined;
let gachaSummarySnapshot = new Map<number, GachaSummaryFingerprint>();
let gachaCatalogGeneration = 0;
let gachaObjectCache = new Map<number, Gacha>();
let gachaRangeCache = new Map<string, Promise<Gacha[]>>();

function buildGachaSummaryFingerprint(raw: any): GachaSummaryFingerprint {
    return {
        resourceName: raw?.['resourceName'],
        bannerAssetBundleName: raw?.['bannerAssetBundleName'],
        type: raw?.['type'],
        gachaName: raw?.['gachaName'],
        publishedAt: raw?.['publishedAt'] ? stringToNumberArray(raw['publishedAt']) : [],
        closedAt: raw?.['closedAt'] ? stringToNumberArray(raw['closedAt']) : [],
        newCards: raw?.['newCards'],
    };
}

function isSameGachaSummary(a: GachaSummaryFingerprint, b: GachaSummaryFingerprint): boolean {
    return (
        a.resourceName === b.resourceName &&
        a.bannerAssetBundleName === b.bannerAssetBundleName &&
        a.type === b.type &&
        arraysEqual(a.gachaName, b.gachaName) &&
        arraysEqual(a.publishedAt, b.publishedAt) &&
        arraysEqual(a.closedAt, b.closedAt) &&
        arraysEqual(a.newCards, b.newCards)
    );
}

function ensureGachaCacheVersion(): number {
    const source = mainAPI['gacha'];
    if (source === gachaObjectSource) {
        return gachaCatalogGeneration;
    }
    const hadPreviousSource = gachaObjectSource !== undefined;
    gachaObjectSource = source;

    if (!source || typeof source !== 'object') {
        if (gachaSummarySnapshot.size > 0 || gachaObjectCache.size > 0 || gachaRangeCache.size > 0) {
            gachaSummarySnapshot = new Map();
            gachaObjectCache = new Map();
            gachaRangeCache = new Map();
            gachaCatalogGeneration++;
        }
        return gachaCatalogGeneration;
    }

    const nextSnapshot = new Map<number, GachaSummaryFingerprint>();
    let anyChanged = false;

    for (const key of Object.keys(source)) {
        const gachaId = Number(key);
        if (!Number.isFinite(gachaId)) continue;
        const rawEntry = source[key];
        const nextFp = buildGachaSummaryFingerprint(rawEntry);
        nextSnapshot.set(gachaId, nextFp);

        const prevFp = gachaSummarySnapshot.get(gachaId);
        if (!prevFp || !isSameGachaSummary(prevFp, nextFp)) {
            anyChanged = true;
            if (hadPreviousSource) {
                gachaObjectCache.delete(gachaId);
                gachaDataCache.delete(gachaId);
            }
        } else {
            const existingInstance = gachaObjectCache.get(gachaId);
            if (existingInstance) {
                existingInstance.data = rawEntry;
            }
        }
    }

    for (const prevId of gachaSummarySnapshot.keys()) {
        if (!nextSnapshot.has(prevId)) {
            anyChanged = true;
            gachaObjectCache.delete(prevId);
            gachaDataCache.delete(prevId);
        }
    }

    gachaSummarySnapshot = nextSnapshot;
    if (anyChanged) {
        gachaRangeCache = new Map();
        gachaCatalogGeneration++;
    }
    return gachaCatalogGeneration;
}

export function getGachaCatalogGeneration(): number {
    return ensureGachaCacheVersion();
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
    private _initFullPromise: Promise<void> | null = null;
    private _initFullUpdate = false;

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
        if (this._initFullPromise) {
            if (!useCache || this._initFullUpdate) {
                return this._initFullPromise
            }
            await this._initFullPromise
        }

        this._initFullUpdate = useCache
        let currentTask: Promise<void>
        currentTask = (async () => {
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
        })().finally(() => {
            if (this._initFullPromise === currentTask) {
                this._initFullPromise = null
            }
        })
        this._initFullPromise = currentTask
        return currentTask
    }
    async getData(update: boolean = true) {
        const loadKey = `${this.gachaId}:${update ? 1 : 0}`;
        const existing = pendingGachaDataLoads.get(loadKey);
        if (existing) {
            return existing;
        }
        let task: Promise<object>;
        task = (async () => {
            var time = update ? 0 : 1 / 0
            let gachaData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/gacha/${this.gachaId}.json`, time,1,true,0)    // 下一次更新卡尺
            const cachedPublishedAt = gachaData['publishedAt'] ? stringToNumberArray(gachaData['publishedAt']) : [];
            if (!arraysEqual(cachedPublishedAt, this.publishedAt)){
                gachaData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/gacha/${this.gachaId}.json`, 0,1,false,2)
            }
            return gachaData
        })().finally(() => {
            if (pendingGachaDataLoads.get(loadKey) === task) {
                pendingGachaDataLoads.delete(loadKey);
            }
        });
        pendingGachaDataLoads.set(loadKey, task);
        return task;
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
