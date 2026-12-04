import { Song, difficultyName } from '@/types/Song'
import { Band } from '@/types/Band'
import * as BestdoriPreview from '@/components/BestdoriPreview.cjs'
import { getServerByPriority } from '@/types/Server'
import { Server } from '@/types/Server'
import { Bestdoriurl, assetsRootPath, globalDefaultServer, projectRoot, serverNameFullList } from '@/config';
import * as fs from 'fs';
import * as path from 'path';
import Piscina from 'piscina'
import { callAPIAndCacheResponse } from '@/api/getApi'

let BestdoriPreviewPool: Piscina | null = null;
function getBestdoriPreviewPool(): Piscina {
    if (!BestdoriPreviewPool) {
        const localWorker = path.resolve(__dirname, "../components/BestdoriPreview.cjs");
        const fallbackWorker = path.join(projectRoot, "src/components/BestdoriPreview.cjs");
        const workerPath = fs.existsSync(localWorker) ? localWorker : fallbackWorker;
        BestdoriPreviewPool = new Piscina({
            filename: workerPath,
            minThreads: 0,
            maxThreads: 1,
            idleTimeout: 60000,
            execArgv: [],
            env: { ...process.env, PROJECT_ROOT: __dirname, ASROOT: assetsRootPath },
        });
    }
    return BestdoriPreviewPool;
}

export const MIRROR_CHART_NOTICE = '当前谱面为镜像谱面';

export async function drawSongChart(songId: number, difficultyId: number, displayedServerList: Server[] = globalDefaultServer, compress: boolean,mirror?:boolean): Promise<Array<Buffer | string>> {
    const song = new Song(songId)
    if (!song.isExist) {
        return ['没找到这首歌']
    }
    const songChartDownload = song.getSongChart(difficultyId)   //  Preload Charts.
    await song.initFull()
    if (!song.difficulty[difficultyId]) {
        return ['没找到这难度']
    }

    const server = getServerByPriority(song.publishedAt, displayedServerList)
    const band = new Band(song.bandId)
    const bandName = band.bandName[server]
    const coverBuffer = song.getSongJacketBuffer([Server.jp,Server.cn])
    var songChart = await songChartDownload
    if (songChart == null){
        return ['谱面数据没法下载，再试一次看看']
    }
    // 没有并行的可能。
    /*
    const tempcanv = await BestdoriPreview.DrawPreview({
        id: song.songId,
        title: song.musicTitle[server],
        artist: bandName,
        author: song.detail.lyricist[server],
        level: song.difficulty[difficultyId].playLevel,
        diff: difficultyName[difficultyId],
        cover: song.getSongJacketImageURL(displayedServerList)
    }, songChart as any)
    */
   var chartData = cloneChartData(songChart as any);
   const isMirrored = Boolean(mirror);
   if (isMirrored) mirrorCharts(chartData)
   const {buffer } = await getBestdoriPreviewPool().run({
    meta:{id: song.songId,
    title: song.musicTitle[server],
    artist: bandName,
    author: song.detail.lyricist[server],
    level: song.difficulty[difficultyId].playLevel,
    diff: difficultyName[difficultyId],
    cover: await coverBuffer,
    mirror: isMirrored
    },chartData},{name:'DrawPreview'})
    //console.log(buffer.buffer, buffer.byteOffset, buffer.length)
    const chartBuffer = Buffer.from(buffer.buffer);
    return isMirrored ? [MIRROR_CHART_NOTICE, chartBuffer] : [chartBuffer]
/*
    let buffer:Buffer
    if( compress!=undefined && compress){
        buffer = await tempcanv.toBuffer('jpeg',{quality:0.5})
    }
    else{
        buffer = await tempcanv.toBuffer('png')
    }
*/
    //return [buffer]
}
const totalCountsLane =  7 - 1
function cloneChartData(chartData){
    return JSON.parse(JSON.stringify(chartData))
}
function mirrorCharts(chartData){
    function mirrorLane(data){
        if (!data || typeof data !== 'object') {
            return;
        }
        if (data.lane!== undefined) {
            data.lane = totalCountsLane - data.lane
            if (data.direction === 'Left') data.direction = 'Right'
            else if (data.direction === 'Right') data.direction = 'Left'
        }
        else{
            for(let key of (Object.keys(data))){
                mirrorCharts(data[key])
            }
        }
    }
    if (!chartData || typeof chartData !== 'object') {
        return;
    }
    for(let obj of chartData){
        mirrorLane(obj)
    }
}
