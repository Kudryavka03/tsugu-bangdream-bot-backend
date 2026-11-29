import { Song, SongMetaSkill, difficultyNameList } from "@/types/Song";
import mainAPI, { preCacheIcon, setMainAPI } from "@/types/_Main"
import { match, checkRelationList, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas } from 'skia-canvas'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { drawDatablockHorizontal } from "@/components/dataBlock";
import { drawSongInList, drawSongInListForQuerySong, drawSongInListForQuerySongInto } from '@/components/list/song';
import { drawDottedLine } from '@/image/dottedLine';
import { getOptDrawCount, getOptHeight, stackImage } from '@/components/utils';
import { Server } from '@/types/Server';
import { globalDefaultServer } from '@/config';
import { getSongMetaReference, songQueryMetaLabel } from '@/types/SongQueryMeta';
import { drawSongDetail } from "./songDetail";
import pLimit from 'p-limit'
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { parentPort, threadId, isMainThread } from 'worker_threads';
import { loadImageOnce } from "@/components/card";
const configuredSubConcurrency = Number(process.env.TSUGU_WORKER_LIST_CONCURRENCY)
const subConcurrency = Number.isFinite(configuredSubConcurrency) && configuredSubConcurrency > 0
    ? Math.floor(configuredSubConcurrency)
    : 4
const limitSub = pLimit(subConcurrency);
const limitMain = pLimit(7);
const limitTask = isMainThread ? limitMain : limitSub;
if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }


// 紧凑化虚线分割
const line = drawDottedLine({
    width: 800,
    height: 10,
    // Cover the ID and jacket columns as well as the title/meta column.
    startX: 5,
    startY: 5,
    endX: 795,
    endY: 5,
    radius: 2,
    gap: 10,
    color: "#a8a8a8"
})



export async function initForWorker() {
    await loadImageOnce()
    await preCacheIcon()
}
export async function drawSongList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, compress: boolean, message?: string, mainServer?: Server, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
   // const limit = pLimit(10000);    // 限制3首歌同时绘制 // 进worker了，不关主线程事了，随便造了
    
    var heavyLoad = false
    // 计算歌曲模糊搜索结果
    //console.log(matches)
    const difficulties = [...new Set(matches.difficulty ?? [])]
    if (difficulties.length > 1) return ['查曲只能指定一种难度，例如 查曲 ag lv27 ex']
    const [requestedDifficulty] = difficulties
    const difficulty = typeof requestedDifficulty === 'number' ? requestedDifficulty : undefined
    if (difficulties.length === 1 && (difficulty === undefined || !difficultyNameList[difficulty])) {
        return ['错误: 歌曲难度无效']
    }
    const tempSongList = matchSongList(matches, displayedServerList, difficulty)

    if (tempSongList.length == 0) {
        return [`没有搜索到符合条件的歌曲\nKeywords: ${matches._all}`]
    }
    if (tempSongList.length == 1) {
        return await drawSongDetail(tempSongList[0], displayedServerList, compress, mainServer, feverSkill, difficulty)
    }
    if (isMainThread && tempSongList.length >= 50) return null

    const queryMetaReference = {
        fever: getSongMetaReference(true, feverSkill),
        noFever: getSongMetaReference(false)
    }

    var songImageListHorizontal: Canvas[] = [];
    var songPromises: Promise<Canvas>[] = [];
    const useDirectColumns = true//process.env.TSUGU_SONG_LIST_DIRECT_COLUMNS === '1'
    const maxCount = getOptDrawCount(tempSongList.length, 1000, 85, 10, 30)
    const columnSeparatorHeight = ((maxCount - 0.2) * 85)
    //表格用默认竖向虚线
    const line2: Canvas = drawDottedLine({
        width: 30,
        height: columnSeparatorHeight,
        startX: 10,
        startY: 0,
        endX: 15,
        endY: columnSeparatorHeight - 5,
        radius: 2,
        gap: 10,
        color: "#a8a8a8"
    })

    if (useDirectColumns && !isMainThread && tempSongList.length >= 50) {
        heavyLoad = true
        logger('drawSongList', 'Direct column draw enabled. size=' + tempSongList.length)
        const columnCount = Math.ceil(tempSongList.length / maxCount)
        const directColumnPromises: Promise<void>[] = []
        const columns: Canvas[] = []
        for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
            const rowCount = Math.min(maxCount, tempSongList.length - columnIndex * maxCount)
            const canvasHeight = rowCount * 75 + Math.max(0, rowCount - 1) * line.height
            columns.push(new Canvas(800, canvasHeight))
        }
        for (let i = 0; i < tempSongList.length; i++) {
            const columnIndex = Math.floor(i / maxCount)
            const y = (i % maxCount) * (75 + line.height)
            const ctx = columns[columnIndex].getContext('2d')
            const rowIndex = i % maxCount
            directColumnPromises.push(
                limitTask(async () => {
                    await drawSongInListForQuerySongInto(ctx, 0, y, tempSongList[i], difficulty, undefined, displayedServerList, undefined, queryMetaReference)
                    if (i < tempSongList.length - 1 && rowIndex < maxCount - 1) {
                        ctx.drawImage(line, 0, y + 75)
                    }
                })
            )
        }
        await Promise.all(directColumnPromises)
        directColumnPromises.length = 0
        for (let i = 0; i < columns.length; i++) {
            songImageListHorizontal.push(columns[i])
            if (i != columns.length - 1) songImageListHorizontal.push(line2)
        }
    } else {
        if (tempSongList.length < 50) {
            for (let i = 0; i < tempSongList.length; i++) {
                songPromises.push(
                    limitTask(async () => (await drawSongInListForQuerySong(tempSongList[i], difficulty, undefined, displayedServerList, undefined, queryMetaReference)))
                )
            }
        } else {
            heavyLoad = true
            logger('drawSongList','Task Priority Level DOWN,Concurrent Level DOWN to sync draw! Reason: tempSongImageList is too large,size is ' + tempSongList.length);
            for (let i = 0; i < tempSongList.length; i++) {
                songPromises.push(
                    limitTask(async () => (await drawSongInListForQuerySong(tempSongList[i], difficulty, undefined, displayedServerList, undefined, queryMetaReference)))
                )
            }
        }
        var songImages = await Promise.all(songPromises);
        songPromises.length = 0 // clear memory
        var tempSongImageList: Canvas[] = [];
        for (let i = 0; i < songImages.length; i++) {
            var tempImage = songImages[i];
            if (i % maxCount == 0 && i!=0) {
                tempSongImageList.pop()
                songImageListHorizontal.push(stackImage(tempSongImageList,true))
                songImageListHorizontal.push(line2)
                tempSongImageList = []
            }
            tempSongImageList.push(tempImage)
            tempSongImageList.push(line)
            if (i == tempSongList.length - 1) {
                tempSongImageList.pop()
                songImageListHorizontal.push(stackImage(tempSongImageList,true))
                songImageListHorizontal.push(line2)
            }
        }
        songImageListHorizontal.pop();
        songImages.length = 0
        tempSongImageList.length = 0    // clear memory
    }
    var songListImage = await drawDatablockHorizontal({
        list: songImageListHorizontal
    })
    songImageListHorizontal.length = 0 // 同上
    var all = []
    all.push(await drawTitle(`查询  共${tempSongList.length}条结果`, `歌曲列表`))
    
    all.push(songListImage)
    const scoreTip = `出分百分比顺序为 ${songQueryMetaLabel(true, feverSkill)} / ${songQueryMetaLabel(false)}`
    all.push(await drawTips({ text: scoreTip }))
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress
    })
    //return {{buffer},transferList: [buffer.buffer]}
    //console.log(Date.now())
    if(message) return [message,buffer]
    return [buffer] // 目前暂时没法0拷贝，还在想办法ing
}


const disableBandCharaIdLimit = true
// 计算歌曲模糊搜索结果
export function matchSongList(matches: FuzzySearchResult, displayedServerList: Server[], difficulty?: number) {
    if (difficulty !== undefined) {
        matches = { ...matches };
        delete matches.difficulty;
    }
    const matchesDifficulty = (song: Song) => {
        if (difficulty === undefined) return true;
        const chart = song.difficulty[difficulty];
        return chart != null
            && (!matches.songLevels || matches.songLevels.includes(chart.playLevel))
            && (!matches.bandId || matches.bandId.includes(song.bandId));
    };
    var tempSongList: Array<Song> = [];
    var songIdList: Array<number> = Object.keys(mainAPI['songs']).map(Number)
    const title = matches._all?.[0];
    const matchAll = Object.keys(matches).length === 0;

    //console.log(songIdList.length);
     //new Error(songIdList)
    for (let i = 0; i < songIdList.length; i++) {
        
        const tempSong = new Song(songIdList[i]);
        if (!matchesDifficulty(tempSong)) continue;
        //console.log(tempSong)
        if (matchAll){
            tempSongList.push(tempSong)
            continue
        }
        for (let s of tempSong.musicTitle) {
            if (s && (s.toLowerCase().replace(/[!?]/g, '') === title || s.toLowerCase() === title)) {
                tempSongList.push(tempSong)
                break
            }
        }
    }
    if (tempSongList.length > 0)
        return tempSongList

    for (let i = 0; i < songIdList.length; i++) {
        const tempSong = new Song(songIdList[i]);
        if (!matchesDifficulty(tempSong)) continue;
        var isMatch = match(matches, tempSong, ['songId'],disableBandCharaIdLimit);
        /*
        //如果在所有所选服务器列表中都不存在，则不输出
        var numberOfNotReleasedServer = 0;
        for (var j = 0; j < displayedServerList.length; j++) {
            var server = displayedServerList[j];
            if (tempSong.publishedAt[server] == null) {
                numberOfNotReleasedServer++;
            }
        }
        if (numberOfNotReleasedServer == displayedServerList.length  {
            isMatch = false;
        }
        */  // 全服务器输出

        //如果有数字关系词，则判断关系词
        if (matches._relationStr != undefined) {
            //如果之后范围的话则直接判断
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempSong.songId, matches._relationStr as string[])
            }
        }

        if (isMatch) {
            tempSongList.push(tempSong);
        }
    }
    return tempSongList
}
