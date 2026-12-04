import { Song, getMetaRanking, type SongMetaSkill } from "@/types/Song";
import { songQueryMetaLabel } from "@/types/SongQueryMeta";
import { Canvas } from 'skia-canvas'
import { drawTitle } from '@/components/title';
import { outputFinalBuffer } from '@/image/output'
import { drawSongInListInto } from '@/components/list/song';
import { drawDottedLine } from '@/image/dottedLine';
import { stackImageHorizontal } from '@/components/utils';
import { Server } from '@/types/Server';
import { serverNameFullList } from '@/config';
import { drawDatablock } from '@/components/dataBlock'
import { formatSeconds } from "@/components/list/time";
import mainAPI from "@/types/_Main";
import { matchSongList } from "./songList";
import { fuzzySearch, FuzzySearchResult } from "@/fuzzySearch";
import pLimit from "p-limit";
import { parentPort, threadId, isMainThread } from 'worker_threads';
import { drawTips } from "@/components/tips";
import { runWithRenderScope } from '@/image/renderScope';
const limitSub = pLimit(8);
const limitMain = pLimit(16);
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
    startX: 5,
    startY: 5,
    endX: 795,
    endY: 5,
    radius: 2,
    gap: 10,
    color: "#a8a8a8"
})

export async function drawSongMetaList(mainServer: Server, compress: boolean, searchCondition?: string, timeOffset = 30, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
        let difficultMask = 0b00000
        let isRatioMode = false
        if (searchCondition && searchCondition.includes('效率')) {
            isRatioMode = true
            searchCondition = searchCondition.replace(' 效率', '').replace('效率', '')
        }
        searchCondition = (searchCondition) ? searchCondition : ''
        searchCondition = searchCondition.toLowerCase()
        let difficultyCondition = searchCondition.split(' ')
        for (const [i, d] of difficultyCondition.entries()) {
            let cnDiffDesc = d.replace('谱', '').replace('铺', '')
            if (d == 'easy' || d == 'ez' || cnDiffDesc == '蓝' || cnDiffDesc == '紫') {
                difficultMask |= (1 << 0)
                difficultyCondition[i] = ''
            }
            else if (d == 'normal' || d == 'nl' || d == 'nm' || cnDiffDesc == '绿') {
                difficultMask |= (1 << 1)
                difficultyCondition[i] = ''
            }
            else if (d == 'hard' || d == 'hd' || cnDiffDesc == '黄') {
                difficultMask |= (1 << 2)
                difficultyCondition[i] = ''
            }
            else if (d == 'expert' || d == 'ex' || cnDiffDesc == '红') {
                difficultMask |= (1 << 3)
                difficultyCondition[i] = ''
            }
            else if (d == 'special' || d == 'sp' || cnDiffDesc == '粉') {
                difficultMask |= (1 << 4)
                difficultyCondition[i] = ''
            }
        }

        searchCondition = difficultyCondition.filter(x => (x != '')).join(' ')
        const fuzzySearchResult: FuzzySearchResult = (searchCondition != '') ? fuzzySearch(searchCondition) : null
        const matchedSongIds = fuzzySearchResult
            ? new Set(matchSongList(fuzzySearchResult, [Server.jp]).map((s) => s.songId))
            : null

        const drawRanking = isRatioMode ? drawMetaTimeRatioRankListDatablock : drawMetaRankListDatablock
        const tipText = `按${!isRatioMode ? '分数' : '周回效率'}排序 在一个周回内，歌曲本体时长 + ${timeOffset}秒选歌回房时间的周回效率，超出周回的结算分将被丢弃。`

        const [imageList, titleImage, tipsImage] = await Promise.all([
            Promise.all([true, false].map(withFever =>
                drawRanking(withFever, mainServer, fuzzySearchResult, matchedSongIds, difficultMask, timeOffset, withFever ? feverSkill : undefined)
            )),
            drawTitle('查询', `${serverNameFullList[mainServer]} 分数排行榜`),
            drawTips({ text: tipText, maxWidth: 1600 }),
        ])

        const all = [titleImage, stackImageHorizontal(imageList), tipsImage]
        const buffer = await outputFinalBuffer({
            imageList: all,
            useEasyBG: true,
            compress: compress
        })
        return [buffer]
    })
}

async function renderMetaColumnCanvas(
    selectedRows: Array<{ song: Song; difficultyId: number; text: string }>,
): Promise<Canvas[]> {
    if (selectedRows.length === 0) {
        return []
    }
    const rowStride = 75 + line.height
    const totalHeight = selectedRows.length * 75 + Math.max(0, selectedRows.length - 1) * line.height
    const colCanvas = new Canvas(800, totalHeight)
    const colCtx = colCanvas.getContext('2d')

    await Promise.all(
        selectedRows.map((row, idx) =>
            limitTask(async () => {
                const y = idx * rowStride
                await drawSongInListInto(colCtx, 0, y, row.song, row.difficultyId, row.text)
                if (idx < selectedRows.length - 1) {
                    colCtx.drawImage(line, 0, y + 75)
                }
            })
        )
    )
    return [colCanvas]
}

async function drawMetaRankListDatablock(
    Fever: boolean,
    mainServer: Server,
    matches: FuzzySearchResult,
    matchedSongIds: Set<number> | null,
    difficultyMask = 0b11111,
    timeOffset = 30,
    skill?: SongMetaSkill,
): Promise<Canvas> {
    if (!difficultyMask || difficultyMask == 0b00000) difficultyMask = 0b11111
    if (matches && matchedSongIds && matchedSongIds.size === 0) {
        return drawDatablock({ list: [], topLeftText: songQueryMetaLabel(Fever, skill) })
    }

    const level = (matches && matches['songLevels']) ? matches['songLevels'] : null
    const metaRanking = getMetaRanking(Fever, mainServer, skill);
    if (metaRanking.length === 0) {
        return drawDatablock({ list: [], topLeftText: songQueryMetaLabel(Fever, skill) })
    }
    const maxMeta = metaRanking[0].meta
    const metaTimeRatioRankMap = new Map<string, number>();
    [...metaRanking]
        .sort((a, b) => {
            return getMetaTimeRatio(b.meta, getSongLength(b.songId), timeOffset, 1)
                - getMetaTimeRatio(a.meta, getSongLength(a.songId), timeOffset, 1);
        })
        .forEach((item, index) => {
            metaTimeRatioRankMap.set(`${item.songId}_${item.difficulty}`, index + 1);
        });

    const selectedRows: Array<{ song: Song; difficultyId: number; text: string }> = []
    for (let i = 0; i < metaRanking.length; i++) {
        const songId = metaRanking[i].songId
        if (matchedSongIds && !matchedSongIds.has(songId)) continue
        const difficultyId = metaRanking[i].difficulty
        if ((difficultyMask & (1 << difficultyId)) === 0) continue
        const song = new Song(songId)
        if (level && !level.includes(song.difficulty[difficultyId].playLevel)) continue

        const metaTimeRatioRank = metaTimeRatioRankMap.get(`${song.songId}_${difficultyId}`) ?? '-'
        const precent = Math.round((metaRanking[i].meta / maxMeta * 100) * 100) / 100
        const metaTimeRatio = getMetaTimeRatio(metaRanking[i].meta, song.length, timeOffset, 1)
        selectedRows.push({
            song,
            difficultyId,
            text: `相对分数: ${precent}% #${metaRanking[i].rank + 1} / 时长：${formatSeconds(song.length)}（${metaTimeRatio}%/#${metaTimeRatioRank}）`,
        })
        if (selectedRows.length >= 50) break
    }

    const list = await renderMetaColumnCanvas(selectedRows)
    const topLeftText = songQueryMetaLabel(Fever, skill)
    return drawDatablock({ list, topLeftText })
}

async function drawMetaTimeRatioRankListDatablock(
    Fever: boolean,
    mainServer: Server,
    matches: FuzzySearchResult,
    matchedSongIds: Set<number> | null,
    difficultyMask = 0b11111,
    timeOffset = 30,
    skill?: SongMetaSkill,
): Promise<Canvas> {
    if (!difficultyMask || difficultyMask == 0b00000) difficultyMask = 0b11111
    if (matches && matchedSongIds && matchedSongIds.size === 0) {
        return drawDatablock({ list: [], topLeftText: songQueryMetaLabel(Fever, skill) })
    }

    const level = (matches && matches['songLevels']) ? matches['songLevels'] : null
    const metaRankingTemp = getMetaRanking(Fever, mainServer, skill);
    if (metaRankingTemp.length === 0) {
        return drawDatablock({ list: [], topLeftText: songQueryMetaLabel(Fever, skill) })
    }
    const maxMeta = metaRankingTemp[0].meta
    const metaRanking = [...metaRankingTemp].sort((a, b) =>
        getMetaTimeRatio(b.meta, getSongLength(b.songId), timeOffset, 1) - getMetaTimeRatio(a.meta, getSongLength(a.songId), timeOffset, 1)
    )

    const selectedRows: Array<{ song: Song; difficultyId: number; text: string }> = []
    for (let i = 0; i < metaRanking.length; i++) {
        const songId = metaRanking[i].songId
        if (matchedSongIds && !matchedSongIds.has(songId)) continue
        const difficultyId = metaRanking[i].difficulty
        if ((difficultyMask & (1 << difficultyId)) === 0) continue
        const song = new Song(songId)
        if (level && !level.includes(song.difficulty[difficultyId].playLevel)) continue

        const precent = Math.round((metaRanking[i].meta / maxMeta * 100) * 100) / 100
        const metaTimeRatio = getMetaTimeRatio(metaRanking[i].meta, song.length, timeOffset, 1)
        selectedRows.push({
            song,
            difficultyId,
            text: `相对分数: ${precent}% #${metaRanking[i].rank + 1} / 时长：${formatSeconds(song.length)}（${metaTimeRatio}%/#${i + 1}）`,
        })
        if (selectedRows.length >= 50) break
    }

    const list = await renderMetaColumnCanvas(selectedRows)
    const topLeftText = songQueryMetaLabel(Fever, skill)
    return drawDatablock({ list, topLeftText })
}

function getMetaTimeRatio(meta:number,songLength,timeOffset:number=30,round:number=1):number{
    let roundTime = 3600 * round
    let baseTime = (Math.floor(songLength) + timeOffset)
    let baseRatio = meta / baseTime
    let count = Math.floor(roundTime / baseTime)
    //console.log(baseTime,baseRatio,count,(baseRatio * count))
    return Math.round((baseRatio * count)*10000)/100
}

function getSongLength(songId:number):number{
    return mainAPI['songs'][songId.toString()]['length']
}

export async function genMetaRankCache(Fever: boolean, mainServer: Server) {
    const metaRanking = getMetaRanking(Fever, mainServer);
    const maxMeta = metaRanking[0].meta
    for (let i = 0; i < metaRanking.length; i++) {
        let difficultyId = metaRanking[i].difficulty
        /*   暂时用不上
        let song = new Song(metaRanking[i].songId)
        let precent = metaRanking[i].meta / maxMeta * 100
        precent = Math.round(precent * 100) / 100
        */
        try{
            mainAPI['metaCache'][Fever][mainServer][`${metaRanking[i].songId}`][difficultyId] = (metaRanking[i].rank + 1)
        }
        catch{
            mainAPI['metaCache'][Fever][mainServer][`${metaRanking[i].songId}`] ??= {}
            mainAPI['metaCache'][Fever][mainServer][`${metaRanking[i].songId}`][difficultyId] = (metaRanking[i].rank + 1)
        }

    }
}
