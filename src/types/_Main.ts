import { BestdoriapiPath, Bestdoriurl, configPath } from '@/config'
import { callAPIAndCacheResponse } from '@/api/getApi'
import { readExcelFileForOther, readJSON } from '@/types/utils'
import { readExcelFile } from '@/types/utils'
import { logger } from '@/logger'
import * as path from 'path'
import { getBandIcon } from './Band'
import { Server, getIcon, getServerByServerId } from './Server'
import { Attribute, attributeIconCache } from './Attribute'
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
let mainAPI: object = {}//main对象,用于存放所有api数据,数据来源于Bestdori网站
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
import { initRoundedJacketFrame65 } from '@/image/surfaceShadow';
var preCacheIconFlags = false
//加载mainAPI
export async function preCacheIcon() {
    if (!preCacheIconFlags) {
        preCacheIconFlags = true;
        logger('mainAPI', 'PreCache Icon...');
        initRoundedJacketFrame65();
        const tasks: Promise<unknown>[] = [];
        for (let i = 1; i < 6; i++) {
            tasks.push(getBandIcon(i));
        }
        tasks.push(getBandIcon(18));
        tasks.push(getBandIcon(21));
        tasks.push(getBandIcon(45));
        tasks.push(getBandIcon(46));

        for (const key in Server) {
            const value = Number(key);
            if (!isNaN(value)) {
                tasks.push(getIcon(value as Server));
            }
        }
        const attributeList = ["cool", "happy", "pure", "powerful"];
        for (const attributeName of attributeList) {
            if (attributeIconCache[attributeName] == undefined) {
                tasks.push(new Attribute(attributeName).getIcon());
            }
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
            if (mainAPI['areaItems'][key] == undefined) {
                mainAPI['areaItems'][key] = areaItemFix[key]
            }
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

export async function reloadLocalConfigFiles(syncWorkers: boolean = true): Promise<void> {
    if (!isMainThread) {
        return;
    }

    try { //能够实时更新而不重启清空缓存
        const songNicknameData = await readExcelFile(path.join(configPath, fuzzySearchDebug ? 'nickname_song_test.xlsx' : 'nickname_song.xlsx'));
        if (songNicknameData != null) songNickname = songNicknameData;  // 尽量避免定时更新api的时候无法查询到任何歌曲
    } catch (e) {
        logger('mainAPI', `读取nickname_song.xlsx失败: ${e}`);
    }

    try { //能够实时更新而不重启清空缓存    EventNickname Fix
        const eventNicknameData = await readExcelFileForOther(path.join(configPath, 'nickname_event.xlsx'));
        if (eventNicknameData != null) eventNickname = eventNicknameData;
    } catch (e) {
        logger('mainAPI', `读取nickname_event.xlsx失败: ${e}`);
    }

    try { //能够实时更新而不重启清空缓存    PlayerNumber Fix
        const playerNumberData = await readExcelFileForOther(path.join(configPath, 'playernumber.xlsx'));
        if (playerNumberData != null) playerNumber = playerNumberData;
    } catch (e) {
        logger('mainAPI', `读取playernumber.xlsx失败: ${e}`);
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

async function loadMainAPI(useCache: boolean = false) {
    if (!isMainThread){
        if(eventCharacterParameterBonusFix) eventCharacterParameterBonusFix = await readJSON(path.join(configPath, 'eventCharacterParameterBonusFix.json'))
        
        return
    } 
    logger('mainAPI', 'loading mainAPI...')
    const promiseAll = Object.keys(BestdoriapiPath).map(async (key) => {
        const maxRetry = 3
        if (useCache) {
            return mainAPI[key] = await callAPIAndCacheResponse(Bestdoriurl + BestdoriapiPath[key], 1 / 0,3,false);
        } else {
            try {
                return mainAPI[key] = await callAPIAndCacheResponse(Bestdoriurl + BestdoriapiPath[key],0,3,false);
            } catch (e) {
                logger('mainAPI', `load ${key} failed`)
            }
        }
    });
    await Promise.all(promiseAll);

    if (useCache) {
        cardsCNfix = await readJSON(path.join(configPath, 'cardsCNfix.json'))
        skillCNfix = await readJSON(path.join(configPath, 'skillsCNfix.json'))
        areaItemFix = await readJSON(path.join(configPath, 'areaItemFix.json'))
        eventCharacterParameterBonusFix = await readJSON(path.join(configPath, 'eventCharacterParameterBonusFix.json'))
    }

    await reloadLocalConfigFiles(true);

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
