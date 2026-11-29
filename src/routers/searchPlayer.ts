import { drawPlayerDetail } from "@/view/playerDetail";
import { CutoffEventTop } from '@/types/CutoffEventTop';
import { getCurrentEvent } from '@/types/Event';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { listToBase64 } from '@/routers/utils';
import express from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';

const router = express.Router();
const rankQueryPattern = /^(?:tier|t)(\d+)$/i;
const playerIdPattern = /^[+-]?\d+$/;
const topRankCount = 10;

function parsePlayerQuery(value: unknown): { type: 'id' | 'rank'; value: number } | undefined {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    const text = String(value);
    const rankQuery = rankQueryPattern.exec(text.trim());
    if (rankQuery) return { type: 'rank', value: Number(rankQuery[1]) };
    if (playerIdPattern.test(text)) return { type: 'id', value: Number(text) };
    return undefined;
}

router.post('/',
    [
        body('playerId').custom(value => parsePlayerQuery(value) !== undefined),
        body('mainServer').custom(isServer),
        body('useEasyBG').isBoolean(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { playerId, mainServer, useEasyBG, compress } = req.body;

        try {
            const result = await commandSearchPlayer(playerId, getServerByServerId(mainServer), useEasyBG, compress);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

function getLatestCompleteRanking(points: CutoffEventTop['points']): number[] {
    const snapshots = new Map<number, Map<number, number>>();
    for (const point of points) {
        if (point?.time == null || point.uid == null || point.value == null) continue;
        const time = Number(point.time);
        const uid = Number(point.uid);
        const value = Number(point.value);
        if (!Number.isFinite(time) || !Number.isSafeInteger(uid) || uid < 1 || !Number.isFinite(value) || value < 0) continue;
        let scores = snapshots.get(time);
        if (!scores) {
            scores = new Map<number, number>();
            snapshots.set(time, scores);
        }
        scores.set(uid, value);
    }

    let latestTime = -Infinity;
    let latest: Map<number, number> | undefined;
    for (const [time, scores] of snapshots) {
        if (time > latestTime && scores.size >= topRankCount) {
            latestTime = time;
            latest = scores;
        }
    }
    return latest ? [...latest.entries()].sort((a, b) => b[1] - a[1]).slice(0, topRankCount).map(([uid]) => uid) : [];
}

export async function commandSearchPlayer(playerId: number | string, mainServer: Server, useEasyBG: boolean, compress: boolean): Promise<Array<Buffer | string>> {
    const query = parsePlayerQuery(playerId);
    if (!query) return ['请输入玩家 ID 或活动前十排名，例如 t1、tier10'];
    if (query.type === 'id') return await drawPlayerDetail(query.value, mainServer, useEasyBG, compress);

    const rank = query.value;
    if (rank < 1 || rank > topRankCount) return ['活动排名须在 1 到 10 之间'];

    const event = getCurrentEvent(mainServer);
    if (!event) return ['该服务器暂无已开始的活动'];

    const top = new CutoffEventTop(event.eventId, mainServer);
    await top.initFull();
    const uid = top.isExist ? getLatestCompleteRanking(top.points)[rank - 1] : undefined;
    if (uid === undefined) return ['该活动的前十榜单数据不足'];

    return await drawPlayerDetail(uid, mainServer, useEasyBG, compress);
}

export { router as searchPlayerRouter }
