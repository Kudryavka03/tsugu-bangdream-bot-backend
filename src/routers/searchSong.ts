import express from 'express';
import { body } from 'express-validator';
import { drawSongList } from '@/view/songList';
import { config as fuzzySearchConfig, fuzzySearch, FuzzySearchResult, isFuzzySearchResult } from '@/fuzzySearch';
import { isInteger, listToBase64 } from '@/routers/utils';
import { isServer, isServerList } from '@/types/Server';
import { drawSongDetail } from '@/view/songDetail';
import { getLatestReleasedSongs, getPresentSongList, Song, SongMetaSkill } from '@/types/Song';
import { isSongMetaSkill } from '@/types/SongQueryMeta';
import { getServerByName, Server } from '@/types/Server';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { piscina } from '@/WorkerPool';
import mainAPI, { appStartTime, loadMainAPINow } from '@/types/_Main';
import { globalDefaultServer, serverNameFullList, switchDataSource, USE_HHWX_SOURCE_PREFER } from '@/config';
import { clearMeasureCache } from '@/image/text';
import { getApiDataCacheSize, getPD_Size } from '@/api/downloader';
import { getCardDataCacheSize } from '@/types/Card';
import { getCurrentEvent, getEventDataCacheSize, hasSongRanking } from '@/types/Event';
import { getGachaDataCacheSize } from '@/types/Gacha';
import { getDownloadFileCacheSize } from '@/api/downloadFileCache';
import { compareSameDataArray } from '@/view/cutoffEventTop';
import { drawCutoffSongsDetail } from '@/view/cutoffSong';
import { changeTimePeriodFormat } from '@/components/list/time';

const router = express.Router();

router.post(
    '/',
    [
        // Express-validator checks for type validation
        body('displayedServerList').custom(isServerList),
        body('mainServer').optional().custom(isServer),
        body('fuzzySearchResult').optional().custom(isFuzzySearchResult),
        body('text').optional().isString(),
        body('compress').optional().isBoolean(),
        body('feverSkill').optional().custom(isSongMetaSkill),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { displayedServerList, mainServer, fuzzySearchResult, text, compress, feverSkill } = req.body;
        if (text == "fetch" || text == "同步数据"|| text == "立即同步"|| text == "33824"|| text == "873283"|| text == "7963" || text == "7337374"){
            return res.send(listToBase64([await loadMainAPINow()]));
        }
        if (text == "compareSameDataArrayDev"){
            var a = (compareSameDataArray([1,1,2],[1,2,1]))
            var b = (compareSameDataArray([1,1,2],[1,2,2]))
            var c = (compareSameDataArray([NaN],[1]))
            console.log(a,b,c)
            return res.send(listToBase64([ `${a} ${b} ${c}`]));
        }
        if (text == "8734499"){
            return res.send(listToBase64([await switchDataSource()]));
        }
        if (text == "2532722243"){
            return res.send(listToBase64([await clearMeasureCache(true)]));
        }
        if (text == "45622542"){
            global.gc?.()
            return res.send(listToBase64(['已尝试触发GC']));
        }
        if (text == "ycxsong"){
            return res.send(listToBase64(await drawCutoffSongsDetail(311,100,Server.cn,true)));
            return 
        }
        if (text == "6364636"){
            const nowtime = new Date().getTime()  - appStartTime
            const m = process.memoryUsage();
            var str = '[Tsugu Runtime Memory Infomation]\n' + '已运行' + changeTimePeriodFormat(nowtime)+'\n'
            console.log(`[MEM] rss=${(m.rss/1024/1024).toFixed(1)}MB, heapUsed=${(m.heapUsed/1024/1024).toFixed(1)}MB, heapTotal=${(m.heapTotal/1024/1024).toFixed(1)}MB, ext=${(m.external/1024/1024).toFixed(1)}MB`);
            str+=(`[MEM] rss=${(m.rss/1024/1024).toFixed(1)}MB, heapUsed=${(m.heapUsed/1024/1024).toFixed(1)}MB, heapTotal=${(m.heapTotal/1024/1024).toFixed(1)}MB, ext=${(m.external/1024/1024).toFixed(1)}MB`);
            try {
                // @ts-ignore
                const handles = process._getActiveHandles();
                // @ts-ignore
                const requests = process._getActiveRequests();
                str +='\n'
                console.log(`[MEM] handles=${handles.length}, requests=${requests.length}`);
                str+=(`[MEM] handles=${handles.length}, requests=${requests.length}`);
                var cache = clearMeasureCache()
                var pd = getPD_Size()
                console.log(cache);
                console.log(pd);
                str +='\n'
                str += cache
                //str +='\n'
                str += pd
                console.log('eventDataCache size:', getEventDataCacheSize());
                console.log('cardDataCache size:', getCardDataCacheSize());
                console.log('gachaDataCache size:', getGachaDataCacheSize());
                console.log('downloadFileCacheSize:', getDownloadFileCacheSize());
                console.log('APIDataCacheSize:', getApiDataCacheSize());
                str +='\n'
                str += `eventDataCache size:${getEventDataCacheSize()}\n`
                str += `cardDataCache size:${getCardDataCacheSize()}\n`
                str += `gachaDataCache size:${getGachaDataCacheSize()}\n`
                str += `downloadFileCache size:${getDownloadFileCacheSize()}\n`
                str += `APIDataCache size:${getApiDataCacheSize()}\n`
              } catch {}

            return res.send(listToBase64([str]));
        }
        // 检查 text 和 fuzzySearchResult 是否同时存在
        const searchText = text?.trim();
        if (searchText && fuzzySearchResult) {
            return res.status(422).json({ status: 'failed', data: 'text 与 fuzzySearchResult 不能同时存在' });
        }

        try {
            const result = await commandSongWorker(displayedServerList, searchText || fuzzySearchResult || '', compress, mainServer, feverSkill);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);


export async function commandSong(displayedServerList: Server[], input: string | FuzzySearchResult | undefined, compress: boolean, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0], feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {

    if (input == null || (typeof input === 'string' && input.trim() === '')) {
        return await commandCurrentEventSongs(displayedServerList, compress, mainServer, feverSkill);
    }

    let fuzzySearchResult: FuzzySearchResult

    // 根据 input 的类型执行不同的逻辑
    if (typeof input === 'string') {
        const latest = parseLatestSongQuery(input);
        if (latest) return await commandLatestSongs(displayedServerList, compress, mainServer, latest[1], feverSkill);
        if (isInteger(input)) {
            return await drawSongDetail(new Song(parseInt(input)), displayedServerList, compress, mainServer, feverSkill)
        }
        fuzzySearchResult = fuzzySearch(input, 'song')
        //console.log(fuzzySearchResult)
    } else {
        // 使用 fuzzySearch 逻辑
        fuzzySearchResult = input
    }

    if (Object.keys(fuzzySearchResult).length == 0) {
        return ['错误: 没有有效的关键词']
    }
    return await drawSongList(fuzzySearchResult, displayedServerList, compress, undefined, mainServer, feverSkill)
}
export async function commandSongWorker(displayedServerList: Server[], input: string | FuzzySearchResult | undefined, compress: boolean, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0], feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {

    if (input == null || (typeof input === 'string' && input.trim() === '')) {
        return await commandCurrentEventSongs(displayedServerList, compress, mainServer, feverSkill);
    }

    let fuzzySearchResult: FuzzySearchResult;
    if (typeof input === 'string') {
        const latest = parseLatestSongQuery(input);
        if (latest) return await commandLatestSongs(displayedServerList, compress, mainServer, latest[1], feverSkill);
        if (isInteger(input)) {
            /*
            return await piscina.drawDetail.run({
                songId: parseInt(input),
                displayedServerList,
                compress
            });
            */
            return await drawSongDetail(new Song(parseInt(input)), displayedServerList, compress, mainServer, feverSkill)
        }   // 这个主线程跑就行
        fuzzySearchResult = fuzzySearch(input, 'song');
        console.log(fuzzySearchResult)
    } else {
        fuzzySearchResult = input;
    }

    if (Object.keys(fuzzySearchResult).length == 0) {
        return ['错误: 没有有效的关键词'];
    }
    var result = await drawSongList(fuzzySearchResult, displayedServerList, compress, undefined, mainServer, feverSkill);
    if (result == null){
        result = (await piscina.drawList.run({
            matches: fuzzySearchResult,
            displayedServerList,
            compress,
            mainAPI:null,
            mainServer,
            feverSkill
        })).map(toBuffer)
    }
    // ➜ 直接调用 worker
    return result;
}

function parseLatestSongQuery(input: string): RegExpMatchArray | null {
    return input.trim().match(/^latest(?:\s+(.+))?$/is);
}

export function resolveSongServerAlias(name: string): Server | undefined {
    const alias = name.trim().toLowerCase();
    const server = alias === '中国服' ? Server.cn : getServerByName(alias);
    if (isServer(server)) return server;

    for (const [id, aliases] of Object.entries(fuzzySearchConfig.server ?? {})) {
        const serverId = Number(id);
        if (isServer(serverId) && aliases.some(value => typeof value === 'string' && value.toLowerCase() === alias)) {
            return serverId;
        }
    }
    return undefined;
}

async function commandLatestSongs(displayedServerList: Server[], compress: boolean, mainServer?: Server, serverAlias?: string, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    const server = serverAlias === undefined
        ? mainServer ?? displayedServerList[0] ?? globalDefaultServer[0]
        : resolveSongServerAlias(serverAlias);
    if (server === undefined) return ['错误: 服务器不存在'];

    const songs = getLatestReleasedSongs(server);
    if (songs.length === 0) return [`${serverNameFullList[server]}没有已发布的歌曲`];

    const servers = [...new Set([server, ...displayedServerList])];
    if (songs.length === 1) return await drawSongDetail(songs[0], servers, compress, server, feverSkill);
    return await commandSongWorker(servers, { songId: songs.map(song => song.songId), _all: [] }, compress, server, feverSkill);
}

export async function commandCurrentEventSongs(displayedServerList: Server[], compress: boolean, mainServer?: Server, feverSkill?: SongMetaSkill): Promise<Array<Buffer | string>> {
    const server = mainServer ?? displayedServerList[0] ?? globalDefaultServer[0];
    const event = getCurrentEvent(server);
    if (!event) {
        return [`错误: ${serverNameFullList[server]}没有已开始的活动`];
    }
    await event.initFull();

    const rankingSongIds = hasSongRanking(event.eventType)
        ? (event.musics?.[server] ?? []).map(music => music.musicId)
        : [];
    const songIds = [...new Set(rankingSongIds.length > 0
        ? rankingSongIds
        : getPresentSongList(server, event.startAt[server], event.endAt[server] + 1000 * 60 * 60).map(song => song.songId))];
    if (songIds.length === 0) {
        return [`${serverNameFullList[server]}当前活动没有歌榜歌曲或相关歌曲`];
    }

    // 精确匹配活动歌曲，避免把歌曲 ID 当作其他模糊关键词。
    return await commandSongWorker([...new Set([server, ...displayedServerList])], { songId: songIds, _all: [] }, compress, server, feverSkill);
}

function toBuffer(x: any): Buffer | string {
    if (x instanceof Uint8Array && !(x instanceof Buffer)) {
        return Buffer.from(x);
    }
    return x; // string 或已是 Buffer
}
export { router as searchSongRouter }

