import { BestdoriapiPath, Bestdoriurl, StarFx_Url, configPath, gameDataFixPath } from '@/config'
import { callAPIAndCacheResponse } from '@/api/getApi'
import { EventCatalog, mergeEventCatalog } from '@/api/eventCatalog'
import { readExcelFileForOther, readJSON, stringToNumberArray } from '@/types/utils'
import { readExcelFile } from '@/types/utils'
import { arraysEqual } from '@/api/utils'
import { invalidateCachedEventDetail } from './Event'
import { logger } from '@/logger'
import * as path from 'path'
import { getBandIcon } from './Band'
import { Server, getIcon, getServerByServerId } from './Server'
import { Attribute } from './Attribute'
import { parentPort, threadId,isMainThread  } from'worker_threads';
import { updateWorkerSyncState } from '@/WorkerPool';
import { genMetaRankCache } from '@/view/songMetaList'
import { manualLoadFuzzyConfig } from '@/fuzzySearch'
import { clearMeasureCache } from '@/image/text'
import { getPD_Size } from '@/api/downloader'
import { runSubscriptCache } from './CutoffCacheSystem'

if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }
let mainAPI: object = {}//main对象,用于存放Bestdori和补充源的API数据
let bestdoriEvents: EventCatalog = {}
let starFxEvents: EventCatalog = {}
let lastMergedEventCatalogJson = ''
let mainAPIRevision = 0
export function getMainAPIRevision(): number {
    return mainAPIRevision
}
export function bumpMainAPIRevision(): number {
    mainAPIRevision++
    return mainAPIRevision
}
const fuzzySearchDebug = false
export const appStartTime = new Date().getTime()
export let TopRateSpeed = null
 let TopRateSpeedCacheTime
export let cardsCNfix = {}, skillCNfix = {}, areaItemFix = {}, eventCharacterParameterBonusFix = {}, songNickname: any[] = [], eventNickname: any[] = [], playerNumber: any[] = []
export function setMainAPI(data) {
    if (data == null){
        logger('setMainAPI','setMainAPI try to set an null value,abort.')
        return
    } 
    for (const key in data) {
        mainAPI[key] = data[key];
    }
    lastMergedEventCatalogJson = ''
    mainAPIRevision++
    manualLoadFuzzyConfig()
    logger('setMainAPI','Set apiData to Worker Successfully.')
    clearMeasureCache()
    logger('getPD_Size',getPD_Size())
}
export function setOtherFix(data) {
    //console.log(data)
    if (data == null){
        logger('setOtherFix','setOtherFix try to set an null value,abort.')
        return
    } 
    if (data.cardsCNfix !== undefined) cardsCNfix = data.cardsCNfix
    areaItemFix = data.areaItemFix
    skillCNfix = data.skillCNfix
    eventCharacterParameterBonusFix = data.eventCharacterParameterBonusFix
    songNickname = data.songNickname
    eventNickname = data.eventNickname
    if (data.playerNumber !== undefined) {
        playerNumber = data.playerNumber
    }
    logger('setOtherFix','Set setOtherFix to Worker Successfully.')
}
var preCacheIconFlags = false
//加载mainAPI
export async function preCacheIcon() {
    if (!preCacheIconFlags) {
        preCacheIconFlags = true;
        logger('mainAPI', 'PreCache Icon...');
        const tasks: Promise<unknown>[] = [];
        const inlineIconWidth = 40;
        for (const bandId of [1, 2, 3, 4, 5, 18, 21, 45, 46]) {
            tasks.push(getBandIcon(bandId, inlineIconWidth));
        }

        for (const key in Server) {
            const value = Number(key);
            if (!isNaN(value)) {
                tasks.push(getIcon(value as Server, inlineIconWidth));
            }
        }
        for (const attributeName of ['cool', 'happy', 'pure', 'powerful']) {
            tasks.push(new Attribute(attributeName).getIcon(inlineIconWidth));
        }
        await Promise.allSettled(tasks);
    }
}
export async function loadMainAPINow(){
    try{
        await loadMainAPI()
        return "Local cache is up-to-date with upstream."
    }
    catch(e){
        return e
    }
    
}
function applyLocalConfigOverlays() {
    if (mainAPI['cards']) {
        for (const key in cardsCNfix) {
            mainAPI['cards'][key] = cardsCNfix[key]
        }
    }
    if (mainAPI['skills']) {
        for (const key in skillCNfix) {
            mainAPI['skills'][key] = skillCNfix[key]
        }
    }
    if (mainAPI['areaItems']) {
        for (const key in areaItemFix) {
            mainAPI['areaItems'][key] = areaItemFix[key]
        }
    }

    if (mainAPI['songs']) {
        for (const song of Object.values(mainAPI['songs']) as any[]) {
            if (song && typeof song === 'object') {
                delete song.nickname
            }
        }
        if (Array.isArray(songNickname)) {
            for (let i = 0; i < songNickname.length; i++) {
                const element = songNickname[i];
                const rawId = element?.['Id'];
                if (rawId == null || rawId === '') continue;
                const song = mainAPI['songs'][rawId.toString()];
                if (song && element['Nickname'] != null && String(element['Nickname']).trim() !== '') {
                    song['nickname'] = String(element['Nickname']);
                }
            }
        }
    }

    if (mainAPI['events']) {
        for (const event of Object.values(mainAPI['events']) as any[]) {
            if (event && typeof event === 'object') {
                delete event.nickname;
                delete event.totalPlayerDataCN;
                delete event.bannedPlayerDataCN;
            }
        }
        if (Array.isArray(eventNickname)) {
            for (let i = 0; i < eventNickname.length; i++) {
                const element = eventNickname[i];
                const rawId = element?.['Id'];
                if (rawId == null || rawId === '') continue;
                const event = mainAPI['events'][rawId.toString()];
                if (event && element['Nickname'] != null && String(element['Nickname']).trim() !== '') {
                    event['nickname'] = String(element['Nickname']);
                }
            }
        }
        if (Array.isArray(playerNumber)) {
            for (let i = 0; i < playerNumber.length; i++) {
                const element = playerNumber[i];
                const rawId = element?.['活动编号'];
                if (rawId == null || rawId === '') continue;
                const event = mainAPI['events'][rawId.toString()];
                if (!event) continue;
                if (element['当期人数'] != null && element['当期人数'] !== '') {
                    event['totalPlayerDataCN'] = element['当期人数'];
                }
                if (element['封挂数'] != null && element['封挂数'] !== '') {
                    event['bannedPlayerDataCN'] = element['封挂数'];
                }
            }
        }
    }
}

export async function reloadLocalConfigFiles(syncWorkers: boolean = true, skipIfUnchanged: boolean = false): Promise<void> {
    if (!isMainThread) {
        return;
    }

    let anyLocalXlsxChanged = false;

    try { //能够实时更新而不重启清空缓存
        const songNicknameData = await readExcelFile(path.join(configPath, fuzzySearchDebug ? 'nickname_song_test.xlsx' : 'nickname_song.xlsx'));
        if (songNicknameData != null) {
            songNickname = songNicknameData;  // 尽量避免定时更新api的时候无法查询到任何歌曲
            anyLocalXlsxChanged = true;
        }
    } catch (e) {
        logger('mainAPI', `读取nickname_song.xlsx失败: ${e}`);
    }

    try { //能够实时更新而不重启清空缓存    EventNickname Fix
        const eventNicknameData = await readExcelFileForOther(path.join(configPath, 'nickname_event.xlsx'));
        if (eventNicknameData != null) {
            eventNickname = eventNicknameData;
            anyLocalXlsxChanged = true;
        }
    } catch (e) {
        logger('mainAPI', `读取nickname_event.xlsx失败: ${e}`);
    }

    try { //能够实时更新而不重启清空缓存    PlayerNumber Fix
        const playerNumberData = await readExcelFileForOther(path.join(configPath, 'playernumber.xlsx'));
        if (playerNumberData != null) {
            playerNumber = playerNumberData;
            anyLocalXlsxChanged = true;
        }
    } catch (e) {
        logger('mainAPI', `读取playernumber.xlsx失败: ${e}`);
    }

    if (skipIfUnchanged && !anyLocalXlsxChanged) {
        return;
    }

    applyLocalConfigOverlays();
    manualLoadFuzzyConfig();
    mainAPIRevision++;

    if (syncWorkers) {
        updateWorkerSyncState(
            mainAPI,
            { cardsCNfix, skillCNfix, areaItemFix, eventCharacterParameterBonusFix, songNickname, eventNickname, playerNumber }
        );
    }
}

async function loadEventCatalog(url: string, useCache: boolean, timeoutMs?: number): Promise<EventCatalog | undefined> {
    try {
        const data = await callAPIAndCacheResponse(url, useCache ? Infinity : 0, 3, false, 1, timeoutMs);
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('Invalid event catalog');
        }
        return data as EventCatalog;
    } catch (error) {
        logger('mainAPI', `load event catalog ${url} failed: ${error}`);
        return undefined;
    }
}

async function refreshEventCatalog(useCache: boolean): Promise<boolean> {
    const [bestdori, starFx] = await Promise.all([
        loadEventCatalog(Bestdoriurl + BestdoriapiPath.events, useCache),
        loadEventCatalog(StarFx_Url + '/api/events', useCache, 8_000),
    ]);
    if (!bestdori && !starFx) return false;
    const nextBestdori = bestdori ?? bestdoriEvents;
    const nextStarFx = starFx ?? starFxEvents;
    const nextMerged = mergeEventCatalog(nextBestdori, nextStarFx);
    const nextMergedJson = JSON.stringify(nextMerged);
    bestdoriEvents = nextBestdori;
    starFxEvents = nextStarFx;
    if (nextMergedJson === lastMergedEventCatalogJson && mainAPI['events']) {
        return false;
    }
    const prevEvents = mainAPI['events'];
    if (prevEvents && typeof prevEvents === 'object' && typeof invalidateCachedEventDetail === 'function') {
        for (const key of Object.keys(nextMerged)) {
            const eventId = Number(key);
            if (!Number.isFinite(eventId)) continue;
            const prevEntry = prevEvents[key];
            const nextEntry = nextMerged[key];
            if (
                !prevEntry ||
                !arraysEqual(stringToNumberArray(prevEntry.startAt ?? []), stringToNumberArray(nextEntry?.startAt ?? [])) ||
                !arraysEqual(stringToNumberArray(prevEntry.endAt ?? []), stringToNumberArray(nextEntry?.endAt ?? []))
            ) {
                invalidateCachedEventDetail(eventId);
            }
        }
    }
    lastMergedEventCatalogJson = nextMergedJson;
    mainAPI['events'] = nextMerged;
    return true;
}

async function loadMainAPI(useCache: boolean = false) {
    if (!isMainThread){
        if(eventCharacterParameterBonusFix) eventCharacterParameterBonusFix = await readJSON(path.join(gameDataFixPath, 'eventCharacterParameterBonusFix.json'))
        
        return
    } 
    logger('mainAPI', 'loading mainAPI...')
    let anyUpstreamChanged = useCache;
    const promiseAll = Object.keys(BestdoriapiPath).map(async (key) => {
        if (key === 'events') {
            if (await refreshEventCatalog(useCache)) {
                anyUpstreamChanged = true;
            }
            return;
        }
        if (useCache) {
            mainAPI[key] = await callAPIAndCacheResponse(Bestdoriurl + BestdoriapiPath[key], 1 / 0,3,false);
            anyUpstreamChanged = true;
            return mainAPI[key];
        } else {
            try {
                const prevRef = mainAPI[key];
                const nextRef = await callAPIAndCacheResponse(Bestdoriurl + BestdoriapiPath[key],0,3,false);
                if (nextRef !== prevRef) {
                    mainAPI[key] = nextRef;
                    anyUpstreamChanged = true;
                }
                return mainAPI[key];
            } catch (e) {
                logger('mainAPI', `load ${key} failed`)
            }
        }
    });
    await Promise.all(promiseAll);

    if (useCache) {
        cardsCNfix = await readJSON(path.join(gameDataFixPath, 'cardsCNfix.json'))
        skillCNfix = await readJSON(path.join(gameDataFixPath, 'skillsCNfix.json'))
        areaItemFix = await readJSON(path.join(gameDataFixPath, 'areaItemFix.json'))
        eventCharacterParameterBonusFix = await readJSON(path.join(gameDataFixPath, 'eventCharacterParameterBonusFix.json'))
    }

    await reloadLocalConfigFiles(true, !anyUpstreamChanged);

    logger('mainAPI', 'mainAPI loaded')

}
//TopRateSpeedCacheTime = new Date().getTime()
logger('mainAPI', "initializing...")
loadMainAPI(true).then(async () => {
    preCacheIcon()
    await runSubscriptCache()
    logger('mainAPI', "initializing done")
    loadMainAPI()
})

if (isMainThread) setInterval(loadMainAPI, 1000 * 60 * 5)//5分钟更新一次

export default mainAPI
