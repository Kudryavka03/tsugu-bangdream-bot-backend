import { Song, SongMetaSkill, difficultyNameList } from "@/types/Song";
import mainAPI, { preCacheIcon } from "@/types/_Main"
import { match, checkRelationList, createFullNameMatcher, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas } from 'skia-canvas'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { drawDatablockHorizontal } from "@/components/dataBlock";
import { drawSongInListForQuerySong, drawSongInListForQuerySongInto } from '@/components/list/song';
import { drawDottedLine } from '@/image/dottedLine';
import { getOptDrawCount, stackImage } from '@/components/utils';
import { Server } from '@/types/Server';
import { globalDefaultServer } from '@/config';
import { getSongMetaReference } from '@/types/SongQueryMeta';
import { drawSongDetail } from "./songDetail";
import { scheduleQueryList, type QueryListCheckpoint } from '@/view/queryListPriority';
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
export async function drawSongList(matches: FuzzySearchResult, displayedServerList: Server[] = globalDefaultServer, compress: boolean, message?: string, mainServer?: Server, feverSkill?: SongMetaSkill, prioritizeQuery = false): Promise<Array<Buffer | string>> {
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
    if (!prioritizeQuery && isMainThread && tempSongList.length >= 50) return null;

    const render = (checkpoint?: QueryListCheckpoint) => tempSongList.length === 1
        ? drawSongDetail(tempSongList[0], displayedServerList, compress, mainServer, feverSkill, difficulty)
        : renderSongList(tempSongList, displayedServerList, compress, message, feverSkill, checkpoint);
    return prioritizeQuery ? scheduleQueryList(tempSongList.length, render) : render();
}

async function drawSongRows<T>(songs: Song[], draw: (song: Song, index: number) => Promise<T>, checkpoint?: QueryListCheckpoint): Promise<T[]> {
    if (!checkpoint) return Promise.all(songs.map((song, index) => limitTask(() => draw(song, index))));

    const result: T[] = [];
    const batchSize = 3;
    for (let start = 0; start < songs.length; start += batchSize) {
        await checkpoint();
        const batch = songs.slice(start, start + batchSize);
        const settled = await Promise.allSettled(batch.map((song, offset) => draw(song, start + offset)));
        for (const row of settled) {
            if (row.status === 'rejected') throw row.reason;
            result.push(row.value);
        }
    }
    return result;
}

async function renderSongList(tempSongList: Song[], displayedServerList: Server[], compress: boolean, message?: string, feverSkill?: SongMetaSkill, checkpoint?: QueryListCheckpoint): Promise<Array<Buffer | string>> {
    // 多曲列表沿用普通查曲的全难度展示。
    const queryMetaReference = {
        fever: getSongMetaReference(true, feverSkill),
        noFever: getSongMetaReference(false)
    }

    var songImageListHorizontal: Canvas[] = [];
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

    if ((!isMainThread || checkpoint) && tempSongList.length >= 50) {
        logger('drawSongList', 'Direct column draw enabled. size=' + tempSongList.length)
        const columnCount = Math.ceil(tempSongList.length / maxCount)
        const columns: Canvas[] = []
        for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
            const rowCount = Math.min(maxCount, tempSongList.length - columnIndex * maxCount)
            const canvasHeight = rowCount * 75 + Math.max(0, rowCount - 1) * line.height
            columns.push(new Canvas(800, canvasHeight))
        }
        await drawSongRows(tempSongList, async (song, i) => {
            const columnIndex = Math.floor(i / maxCount)
            const y = (i % maxCount) * (75 + line.height)
            const ctx = columns[columnIndex].getContext('2d')
            const rowIndex = i % maxCount
            await drawSongInListForQuerySongInto(ctx, 0, y, song, undefined, undefined, displayedServerList, undefined, queryMetaReference);
            if (i < tempSongList.length - 1 && rowIndex < maxCount - 1) {
                ctx.drawImage(line, 0, y + 75);
            }
        }, checkpoint);
        for (let i = 0; i < columns.length; i++) {
            songImageListHorizontal.push(columns[i])
            if (i != columns.length - 1) songImageListHorizontal.push(line2)
        }
    } else {
        const songImages = await drawSongRows(tempSongList,
            song => drawSongInListForQuerySong(song, undefined, undefined, displayedServerList, undefined, queryMetaReference),
            checkpoint);
        var tempSongImageList: Canvas[] = [];
        for (let i = 0; i < songImages.length; i++) {
            var tempImage = songImages[i];
            if (i % maxCount == 0 && i!=0) {
                if (checkpoint) await checkpoint();
                tempSongImageList.pop()
                songImageListHorizontal.push(stackImage(tempSongImageList,true))
                songImageListHorizontal.push(line2)
                tempSongImageList = []
            }
            tempSongImageList.push(tempImage)
            tempSongImageList.push(line)
            if (i == tempSongList.length - 1) {
                if (checkpoint) await checkpoint();
                tempSongImageList.pop()
                songImageListHorizontal.push(stackImage(tempSongImageList,true))
                songImageListHorizontal.push(line2)
            }
        }
        songImageListHorizontal.pop();
        songImages.length = 0
        tempSongImageList.length = 0    // clear memory
    }
    if (checkpoint) await checkpoint();
    var songListImage = await drawDatablockHorizontal({
        list: songImageListHorizontal
    })
    songImageListHorizontal.length = 0 // 同上
    var all = []
    all.push(await drawTitle(`查询  共${tempSongList.length}条结果`, `歌曲列表`))
    
    all.push(songListImage)
    const { fever, noFever } = queryMetaReference
    const scoreTip = `有/无Fever：+${fever.scoreUp}% ${fever.duration}秒 / +${noFever.scoreUp}% ${noFever.duration}秒`
    all.push(await drawTips({ text: scoreTip }))
    if (checkpoint) await checkpoint();
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
        highClarity: true,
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
    const tempSongList: Song[] = [];
    const fullMatches: Song[] = [];
    const songIdList = Object.keys(mainAPI['songs']).map(Number);
    const matchesName = createFullNameMatcher(matches._all);
    const matchAll = Object.keys(matches).length === 0;

    for (const songId of songIdList) {
        const tempSong = new Song(songId);
        if (!matchesDifficulty(tempSong)) continue;
        const isFullMatch = matchesName(tempSong.musicTitle, tempSong.nickname);
        if (!isFullMatch && fullMatches.length > 0) continue;
        let isMatch = isFullMatch || matchAll || match(matches, tempSong, ['songId'], disableBandCharaIdLimit);

        //如果有数字关系词，则判断关系词
        if (matches._relationStr != undefined) {
            //如果之后范围的话则直接判断
            if (isMatch || Object.keys(matches).length == 1) {
                isMatch = checkRelationList(tempSong.songId, matches._relationStr as string[])
            }
        }

        if (isMatch) {
            (isFullMatch ? fullMatches : tempSongList).push(tempSong);
        }
    }
    return fullMatches.length ? fullMatches : tempSongList;
}
