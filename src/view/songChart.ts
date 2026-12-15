import { Song, difficultyName } from '@/types/Song'
import { Band } from '@/types/Band'
import { getServerByPriority, Server } from '@/types/Server'
import { assetsRootPath, globalDefaultServer, projectRoot } from '@/config';
import * as fs from 'fs';
import * as path from 'path';
import Piscina from 'piscina'
import { getPreviewChart } from '@/api/songChart'
import { mirrorChart } from '@/components/previewChart'
import { loadSprites } from '@/components/chartDrawing'

let BestdoriPreviewPool: Piscina | null = null;
function getBestdoriPreviewPool(): Piscina {
    if (!BestdoriPreviewPool) {
        const localWorker = path.resolve(__dirname, "../components/BestdoriPreview.cjs");
        const fallbackWorker = path.join(projectRoot, "src/components/BestdoriPreview.cjs");
        const workerPath = fs.existsSync(localWorker) ? localWorker : fallbackWorker;
        BestdoriPreviewPool = new Piscina({
            filename: workerPath,
            minThreads: 1,
            maxThreads: 1,
            idleTimeout: Infinity,
            execArgv: [],
            env: { ...process.env, PROJECT_ROOT: __dirname, ASROOT: assetsRootPath },
        });
    }
    return BestdoriPreviewPool;
}

// The micro renderer runs here. The ordinary preview uses its own Skia
// objects in the persistent worker. Each context loads its sprites once.
export async function warmSongChart(): Promise<void> {
    await Promise.all([
        loadSprites(assetsRootPath),
        getBestdoriPreviewPool().run(null, { name: 'warmPreview' }),
    ])
}

export const MIRROR_CHART_NOTICE = '当前谱面为镜像谱面';

export async function drawSongChart(songId: number, difficultyId: number, displayedServerList: Server[] = globalDefaultServer, compress: boolean, mirror?: boolean): Promise<Array<Buffer | string>> {
    const song = new Song(songId)
    if (!song.isExist) {
        return ['没找到这首歌']
    }
    // The song index already includes the title, jacket and levels. Only a
    // newly released difficulty can require fetching a separate detail file.
    if (!song.difficulty[difficultyId]) await song.initFull()
    if (!song.difficulty[difficultyId]) {
        return ['没找到这难度']
    }

    const server = getServerByPriority(song.publishedAt, displayedServerList)
    const band = new Band(song.bandId)
    const bandName = band.bandName?.[server] || band.bandName?.find(Boolean)
    const [cover, songChart] = await Promise.all([
        song.getSongJacketBuffer([Server.jp, Server.cn]),
        getPreviewChart(song, difficultyId),
    ])
    if (!Array.isArray(songChart) || !songChart.length) {
        return ['谱面数据没法下载，再试一次看看']
    }
    const isMirrored = Boolean(mirror);
    const meta = {
        id: song.songId,
        title: song.musicTitle?.[server] || song.musicTitle?.find(Boolean),
        artist: bandName,
        length: song.length,
        level: song.difficulty[difficultyId].playLevel,
        diff: difficultyName[difficultyId],
        mirror: isMirrored,
        compress: compress !== false,
    }
    const { buffer } = await getBestdoriPreviewPool().run({
        meta: { ...meta, cover },
        chartData: isMirrored ? mirrorChart(songChart) : songChart,
    }, { name: 'DrawPreview' })
    const chartBuffer = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    return isMirrored ? [MIRROR_CHART_NOTICE, chartBuffer] : [chartBuffer]
}
