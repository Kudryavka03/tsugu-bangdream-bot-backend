import { Song, SongMetaSkill, difficultyNameList, getAllSongsCached } from "@/types/Song";
import { preCacheIcon } from "@/types/_Main"
import { matchSongs, FuzzySearchResult } from "@/fuzzySearch"
import { Canvas, Image } from 'skia-canvas'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { drawDatablockHorizontal } from "@/components/dataBlock";
import { drawSongInListForQuerySongInto } from '@/components/list/song';
import { drawDottedLineImage } from '@/image/dottedLine';
import { getOptDrawCount } from '@/components/utils';
import { Server } from '@/types/Server';
import { globalDefaultServer } from '@/config';
import { getSongMetaReference } from '@/types/SongQueryMeta';
import { drawSongDetail } from "./songDetail";
import { scheduleQueryList, type QueryListCheckpoint } from '@/view/queryListPriority';
import { logger } from "@/logger";
import { drawTips } from "@/components/tips";
import { parentPort, threadId, isMainThread } from 'worker_threads';
import { loadImageOnce } from "@/components/card";
import { runWithRenderScope } from '@/image/renderScope';
if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }


// 紧凑化虚线分割（预栅格化复用位图）
const line = drawDottedLineImage({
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

    const render = (checkpoint?: QueryListCheckpoint) => runWithRenderScope(() =>
        tempSongList.length === 1
            ? drawSongDetail(tempSongList[0], displayedServerList, compress, mainServer, feverSkill, difficulty)
            : renderSongList(tempSongList, displayedServerList, compress, message, feverSkill, checkpoint)
    );
    return prioritizeQuery ? scheduleQueryList(tempSongList.length, render) : render();
}

async function drawSongRows<T>(
    songs: Song[],
    draw: (song: Song, index: number, yieldIfNeeded: () => Promise<void> | void) => Promise<T>,
    checkpoint?: QueryListCheckpoint,
): Promise<T[]> {
    const yieldIfNeeded = (): Promise<void> | void => (checkpoint ? checkpoint() : undefined);
    const tasks = songs.map(async (song, index) => {
        const preYield = yieldIfNeeded();
        if (preYield) await preYield;
        const value = await draw(song, index, yieldIfNeeded);
        const postYield = yieldIfNeeded();
        if (postYield) await postYield;
        return value;
    });
    if (!checkpoint) return Promise.all(tasks);

    const settled = await Promise.allSettled(tasks);
    const result = new Array<T>(settled.length);
    for (let i = 0; i < settled.length; i++) {
        const row = settled[i];
        if (row.status === 'rejected') throw row.reason;
        result[i] = row.value;
    }
    return result;
}

async function renderSongList(tempSongList: Song[], displayedServerList: Server[], compress: boolean, message?: string, feverSkill?: SongMetaSkill, checkpoint?: QueryListCheckpoint): Promise<Array<Buffer | string>> {
    // 多曲列表沿用普通查曲的全难度展示。
    const queryMetaReference = {
        fever: getSongMetaReference(true, feverSkill),
        noFever: getSongMetaReference(false)
    }

    var songImageListHorizontal: Array<Canvas | Image> = [];
    const maxCount = getOptDrawCount(tempSongList.length, 1000, 85, 10, 30)
    const columnSeparatorHeight = ((maxCount - 0.2) * 85)
    //表格用默认竖向虚线
    const line2: Image = drawDottedLineImage({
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

    const columnCount = Math.ceil(tempSongList.length / maxCount)
    const columns: Canvas[] = []
    for (let columnIndex = 0; columnIndex < columnCount; columnIndex++) {
        const rowCount = Math.min(maxCount, tempSongList.length - columnIndex * maxCount)
        const canvasHeight = rowCount * 75 + Math.max(0, rowCount - 1) * line.height
        columns.push(new Canvas(800, canvasHeight))
    }
    await drawSongRows(tempSongList, async (song, i, yieldIfNeeded) => {
        const jacket = await song.getSongJacketImage();
        const drawYield = yieldIfNeeded();
        if (drawYield) await drawYield;
        const columnIndex = Math.floor(i / maxCount)
        const rowIndex = i % maxCount
        const y = rowIndex * (75 + line.height)
        const ctx = columns[columnIndex].getContext('2d')
        await drawSongInListForQuerySongInto(ctx, 0, y, song, undefined, undefined, displayedServerList, undefined, queryMetaReference, undefined, 800, jacket);
        if (i < tempSongList.length - 1 && rowIndex < maxCount - 1) {
            ctx.drawImage(line, 0, y + 75);
        }
    }, checkpoint);
    for (let i = 0; i < columns.length; i++) {
        songImageListHorizontal.push(columns[i])
        if (i != columns.length - 1) songImageListHorizontal.push(line2)
    }
    if (checkpoint) {
        const pending = checkpoint();
        if (pending) await pending;
    }
    const { fever, noFever } = queryMetaReference
    const scoreTip = `有/无Fever：+${fever.scoreUp}% ${fever.duration}秒 / +${noFever.scoreUp}% ${noFever.duration}秒`
    const [titleImage, songListImage, tipsImage] = await Promise.all([
        drawTitle(`查询  共${tempSongList.length}条结果`, `歌曲列表`),
        drawDatablockHorizontal({ list: songImageListHorizontal }),
        drawTips({ text: scoreTip }),
    ])
    songImageListHorizontal.length = 0
    const all = [titleImage, songListImage, tipsImage]
    if (checkpoint) {
        const pending = checkpoint();
        if (pending) await pending;
    }
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
        releaseCanvasAfterEncode: true,
    })
    //return {{buffer},transferList: [buffer.buffer]}
    //console.log(Date.now())
    if(message) return [message,buffer]
    return [buffer] // 目前暂时没法0拷贝，还在想办法ing
}


export function matchSongList(matches: FuzzySearchResult, _displayedServerList: Server[], difficulty?: number) {
    return matchSongs(matches, getAllSongsCached(), difficulty);
}
