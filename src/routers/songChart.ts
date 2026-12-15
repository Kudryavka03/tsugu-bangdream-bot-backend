import express from 'express';
import { body } from 'express-validator';
import { fuzzySearch } from '@/fuzzySearch';
import { isInteger, listToBase64 } from '@/routers/utils';
import { isServerList } from '@/types/Server';
import { drawSongChart } from '@/view/songChart';
import { getServerByServerId, Server } from '@/types/Server';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { drawSongList, matchSongList } from '@/view/songList';
import { piscina } from '@/WorkerPool';

const router = express.Router();

router.post(
    '/',
    [
        // Express-validator checks for type validation
        body('displayedServerList').custom(isServerList),
        body('songId').optional().isString(),
        body('difficultyId').isInt().optional(),
        body('compress').optional().isBoolean(),
        body('mirror').optional().isBoolean()
    ],
    middleware,
    async (req: Request, res: Response) => {


        const { displayedServerList, songId, difficultyId, compress,mirror } = req.body;

        try {
            const result = await commandSongChart(displayedServerList, songId, compress, difficultyId,mirror);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);


export async function commandSongChart(displayedServerList: Server[], songId: any, compress: boolean, difficultyId = 3, mirror = false): Promise<Array<Buffer | string>> {
    /*
    text = text.toLowerCase()
    var fuzzySearchResult = fuzzySearch(text)
    console.log(fuzzySearchResult)
    if (fuzzySearchResult.difficulty === undefined) {
        return ['错误: 不正确的难度关键词,可以使用以下关键词:easy,normal,hard,expert,special,EZ,NM,HD,EX,SP']
    }
    */
    if (isInteger(songId)) {
        return await drawSongChart(songId, difficultyId, displayedServerList, compress,mirror)
    }else{
        const fuzzySearchResult = typeof songId === 'string' ? fuzzySearch(songId) : {};
        if (Object.keys(fuzzySearchResult).length === 0) {
            return ['错误: 没有有效的关键词'];
        }
        const candidates = matchSongList(fuzzySearchResult, displayedServerList)
        // Resolve the title first, then choose between its available versions.
        // A single result still gets the normal detail refresh in drawSongChart.
        const tempSongList = candidates.length > 1
            ? candidates.filter(song => song.difficulty[difficultyId])
            : candidates

        if (tempSongList.length == 0) {
            return [candidates.length ? '没找到这难度' : '没有搜索到符合条件的歌曲']
        }
        else if (tempSongList.length == 1) {
            var songIdNum = tempSongList[0].songId
            return await drawSongChart(songIdNum, difficultyId, displayedServerList, compress,mirror)
        }
        else if (tempSongList.length > 1) {

            const matches = tempSongList.length === candidates.length ? fuzzySearchResult
                : { songId: tempSongList.map(song => song.songId) }
            var result = await drawSongList(matches,displayedServerList,compress,'搜索存在多个结果，建议改用歌曲ID进行谱面搜索：')
                if (result == null){
                    result = (await piscina.drawList.run({
                        matches,
                        displayedServerList,
                        compress,
                        message:'搜索存在多个结果，建议改用歌曲ID进行谱面搜索：'
                    })).map(toBuffer)
                }
                // ➜ 直接调用 worker
                return result;
        }

    }
}
function toBuffer(x: any): Buffer | string {
    if (x instanceof Uint8Array && !(x instanceof Buffer)) {
        return Buffer.from(x);
    }
    return x; // string 或已是 Buffer
}

export { router as songChartRouter }
