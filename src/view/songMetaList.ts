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

const rowsPerColumn = 50
const difficultyIds = new Map<string, number>([
    ['easy', 0], ['ez', 0], ['蓝', 0], ['紫', 0],
    ['normal', 1], ['nl', 1], ['nm', 1], ['绿', 1],
    ['hard', 2], ['hd', 2], ['黄', 2],
    ['expert', 3], ['ex', 3], ['红', 3],
    ['special', 4], ['sp', 4], ['粉', 4],
])

interface MetaQuery {
    range?: { start: number; end: number }
    noFever: boolean
    isRatioMode: boolean
    difficultyMask: number
    levels?: FuzzySearchResult['songLevels']
    songIds?: Set<number>
}

function parseMetaQuery(input: string, server: Server): MetaQuery | string {
    const isRatioMode = input.includes('效率')
    const text = input.replace('效率', '').toLowerCase()
    const noFeverPattern = /(?:^|\s)(?:无\s*|no[\s-]*)fever榜?(?=\s|[#＃]|$)/
    const noFever = noFeverPattern.test(text)
    const query = text.replace(noFeverPattern, ' ')
    // 只提取带 # 的独立名次，保留普通的歌曲 ID 范围（如 50-100）。
    const rankPattern = /(?:^|\s)[#＃](\d+)(?:\s*[-－]\s*[#＃]?(\d+))?(?=\s|$)/
    const match = query.match(rankPattern)
    const range = match && { start: Number(match[1]), end: Number(match[2] ?? match[1]) }
    const remaining = query.replace(rankPattern, ' ').trim()
    if (/(?:^|\s)[#＃]\d/.test(remaining) || (range && (
        !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
        range.start < 1 || range.end < range.start
    ))) {
        return '请指定一个有效的出分名次或范围，例如 #100、#50-#100 或 #50-100。'
    }

    let difficultyMask = 0
    const keywords: string[] = []
    for (const token of remaining.split(/\s+/)) {
        const id = difficultyIds.get(token.replace(/[谱铺]$/, ''))
        if (id !== undefined) difficultyMask |= 1 << id
        else if (token) keywords.push(token)
    }
    const matches = keywords.length ? fuzzySearch(keywords.join(' ')) : undefined
    const songIds = matches && new Set(matchSongList(matches, [server]).map(song => song.songId))
    return { range, noFever, isRatioMode, difficultyMask: difficultyMask || 0b11111, levels: matches?.songLevels, songIds }
}

interface MetaRow {
    song: Song
    difficultyId: number
    text: string
}

export async function drawSongMetaList(mainServer: Server, compress: boolean, searchCondition = '', timeOffset = 30, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    const query = parseMetaQuery(searchCondition, mainServer)
    if (typeof query === 'string') return [query]

    const { range, noFever, isRatioMode } = query
    const skill = noFever ? undefined : feverSkill
    const ranking = selectMetaRows(!noFever, mainServer, query, timeOffset, skill)
    const label = songQueryMetaLabel(!noFever, skill)
    const rangeLabel = range ? (range.start === range.end ? `#${range.start}` : `#${range.start}-#${range.end}`) : ''
    if (!ranking.length && (range || noFever)) {
        return [`${noFever ? '无' : '有'} Fever${rangeLabel ? ' ' + rangeLabel : ''} 没有符合条件的谱面`]
    }

    // 均分页数，避免末尾的并列谱面单独占一张图。
    const pageCount = Math.max(1, Math.ceil(ranking.length / (2 * rowsPerColumn)))
    const rowsPerPage = Math.ceil(ranking.length / pageCount)
    const tipText = `按${isRatioMode ? '周回效率' : '分数'}排序。出分名次按原始分数计算，同分并列。周回效率计入${timeOffset}秒选歌回房时间，超时结算的分数不计入。`
    const buffers: Buffer[] = []
    for (let page = 0; page < pageCount; page++) {
        const rows = ranking.slice(page * rowsPerPage, (page + 1) * rowsPerPage)
        const columns: Array<{ rows: MetaRow[]; label: string }> = []
        if (range && ranking.length > rowsPerColumn) {
            const mid = Math.ceil(rows.length / 2)
            columns.push({ rows: rows.slice(0, mid), label }, { rows: rows.slice(mid), label })
        } else {
            columns.push({ rows, label })
        }
        if (!range && !noFever) {
            columns.push({ rows: selectMetaRows(false, mainServer, query, timeOffset), label: songQueryMetaLabel(false) })
        }

        const pageLabel = pageCount > 1 ? ` · ${page + 1}/${pageCount}` : ''
        const title = range ? `查询  ${rangeLabel}  共${ranking.length}条${pageLabel}` : '查询'
        buffers.push(await runWithRenderScope(async () => {
            const [imageList, titleImage, tipsImage] = await Promise.all([
                Promise.all(columns.map(async ({ rows, label }) => drawDatablock({
                    list: await renderMetaColumnCanvas(rows), topLeftText: label,
                }))),
                drawTitle(title, `${serverNameFullList[mainServer]} 分数排行榜`),
                drawTips({ text: tipText, maxWidth: columns.length === 1 ? 900 : 1600 }),
            ])
            return outputFinalBuffer({
                imageList: [titleImage, stackImageHorizontal(imageList), tipsImage],
                useEasyBG: true,
                compress,
                releaseCanvasAfterEncode: true,
            })
        }, { crisp: true }))
    }
    return buffers
}

async function renderMetaColumnCanvas(selectedRows: MetaRow[]): Promise<Canvas[]> {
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

function selectMetaRows(
    withFever: boolean,
    server: Server,
    { range, isRatioMode, difficultyMask, songIds, levels }: MetaQuery,
    timeOffset: number,
    skill?: SongMetaSkill,
): MetaRow[] {
    if (songIds?.size === 0) return []
    const byScore = getMetaRanking(withFever, server, skill).map(entry => ({
        ...entry,
        ratio: getMetaTimeRatio(entry.meta, getSongLength(entry.songId), timeOffset),
        ratioRank: 0,
    }))
    if (!byScore.length) return []

    // 两种排名都基于全服谱面。效率排序只改变展示顺序，# 始终指向出分名次。
    const maxMeta = byScore[0].meta
    const byRatio = [...byScore].sort((a, b) => b.ratio - a.ratio)
    byRatio.forEach((entry, index) => { entry.ratioRank = index + 1 })

    const selectedRows: MetaRow[] = []
    for (const entry of isRatioMode ? byRatio : byScore) {
        const rank = entry.rank + 1
        if (range && (rank < range.start || rank > range.end)) continue
        if (songIds && !songIds.has(entry.songId)) continue
        const difficultyId = entry.difficulty
        if ((difficultyMask & (1 << difficultyId)) === 0) continue
        const song = new Song(entry.songId)
        if (levels && !levels.includes(song.difficulty[difficultyId].playLevel)) continue

        const percent = Math.round(entry.meta / maxMeta * 10000) / 100
        selectedRows.push({
            song,
            difficultyId,
            text: `相对分数: ${percent}% #${rank} / 时长：${formatSeconds(song.length)}（${entry.ratio}%/#${entry.ratioRank}）`,
        })
        if (!range && selectedRows.length >= rowsPerColumn) break
    }
    return selectedRows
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
