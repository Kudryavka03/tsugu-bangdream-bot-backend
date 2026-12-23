import { serverNameFullList } from '@/config';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { getDefaultCutoffEventId } from '@/types/Event';
import { getPresentMonthlyRanking } from '@/types/MonthlyRanking';
import { isMonthlyRankingServer } from '@/types/monthlyRankingPeriod';
import { isMonthlyRankingIdInput, resolveMonthlyRankingIdInput } from '@/monthlyRanking/monthlyRankingPeriod';
import { listToBase64 } from '@/routers/utils';
import { body } from 'express-validator';
import express, { Request, Response } from 'express';
import {
    drawTopRateChanged,
    drawTopRateDetail,
    drawTopRateScatter,
    drawTopRateSleep,
    drawTopRateSpeedRank,
    TopRateSourceKind,
} from '@/view/cutoffEventTop';
import { drawEventTopMinuteSpeed } from '@/view/eventTopMinuteSpeed';
import type { TopRateTimeWindow } from '@/types/topRateSpeedWindow';
import {
    MAX_TOP_RATE_SLEEP_MINUTES,
    MIN_TOP_RATE_SLEEP_MINUTES,
    parseTopRateSleepMinutes,
} from '@/types/topRateSleep';
import { middleware } from '@/routers/middleware';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('playerId').optional().isInt(),
        body('tier').optional().isInt(),
        body('count').optional().isInt(),
        body('compress').optional().isBoolean(),
        body('mode').optional().isInt(),    // 1：实时查岗  2：查变动  3：查停摆  4：散点图  5：分速表
        body('eventId').optional().isInt(),
        body('day').optional().isInt(),
        body('limit').optional(),
        body('targetType').optional().isIn(['event', 'monthly']),
        body('monthlyRankingId').optional().custom(isMonthlyRankingIdInput),
        body('sleepMinutes').optional().isInt({ min: MIN_TOP_RATE_SLEEP_MINUTES, max: MAX_TOP_RATE_SLEEP_MINUTES }).toInt(),
        body(['from', 'to']).optional().isInt({ min: 0, max: 8_640_000_000_000_000 }).toInt(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, playerId, tier, count, compress, mode, eventId, day, limit, from, to, targetType, monthlyRankingId, sleepMinutes } = req.body;
        const range = from === undefined && to === undefined ? undefined : { from, to };
        const sourceKind: TopRateSourceKind = targetType === 'monthly' ? 'monthly' : 'event';

        try {
            const result = await commandTopRateDetail(
                getServerByServerId(mainServer),
                playerId,
                tier,
                compress,
                count,
                mode,
                eventId,
                day,
                parseTopRateLimit(limit),
                range,
                sourceKind,
                monthlyRankingId,
                sleepMinutes,
            );
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandTopRateDetail(
    mainServer: Server,
    playerId: number,
    tier: number,
    compress: boolean,
    maxCount?: number,
    mode: number = 0,
    eventId: number = 0,
    day?: number,
    limit?: { min?: number, max?: number, minInclusive?: boolean, maxInclusive?: boolean },
    range?: TopRateTimeWindow,
    targetType: TopRateSourceKind = 'event',
    monthlyRankingId?: number | string,
    sleepMinutes?: number,
): Promise<Array<Buffer | string>> {
    const isMonthly = targetType === 'monthly';
    const resolveTargetId = (): { ok: true; id: number } | { ok: false; error: string } => {
        if (!isMonthly) {
            const id = Number(eventId) || getDefaultCutoffEventId(mainServer);
            return id ? { ok: true, id } : { ok: false, error: '该服务器暂无已开始的活动' };
        }
        if (!isMonthlyRankingServer(mainServer)) {
            return { ok: false, error: `错误: ${serverNameFullList[mainServer]} 暂不支持月榜前十查询` };
        }
        const resolved = resolveMonthlyRankingIdInput(monthlyRankingId ?? (eventId ? eventId : undefined), mainServer);
        if (resolved.ok === false) return { ok: false, error: resolved.error };
        if (resolved.monthlyRankingId != null) return { ok: true, id: resolved.monthlyRankingId };
        const present = getPresentMonthlyRanking(mainServer);
        if (!present) return { ok: false, error: `错误: ${serverNameFullList[mainServer]} 当前没有可用月榜` };
        return { ok: true, id: present.monthlyRankingId };
    };

    if (mode == 5) {
        if (range?.from !== undefined && range?.to !== undefined && range.from >= range.to) {
            return ['开始时间须早于结束时间'];
        }
        const target = resolveTargetId();
        if (target.ok === false) return [target.error];
        return await drawEventTopMinuteSpeed(target.id, mainServer, compress, range, targetType);
    }
    const speedRank = mode == 1 || (mode == 0 && (playerId == 0 || playerId == 1 || tier == 0));
    if (!speedRank && !playerId && !tier) {
        // 这里查前十车速总表
        return ['请输入玩家id或排名'];
    }
    if (range) {
        if (range.from !== undefined && range.to !== undefined && range.from >= range.to) {
            return ['开始时间须早于结束时间'];
        }
        if (!speedRank && mode != 4) return ['指定时段请使用前十车速或查散点图'];
    }
    if (mode == 4) {
        if (tier != undefined && (tier < 1 || tier > 10)) return ['排名须在 1 到 10 之间'];
        if (playerId != undefined && playerId < 1) return ['请输入有效的玩家 ID'];
        if (maxCount != undefined && maxCount < 1) return ['记录次数须为正整数'];
        if (day != undefined && day < 1) return [`${isMonthly ? '月榜' : '活动'}天数须为正整数`];
        const target = resolveTargetId();
        if (target.ok === false) return [target.error];
        return await drawTopRateScatter(target.id, playerId, tier, maxCount, mainServer, compress, day, limit, range, targetType);
    }
    if (speedRank && range) {
        const target = resolveTargetId();
        if (target.ok === false) return [target.error];
        return await drawTopRateSpeedRank(target.id, playerId, tier, maxCount, mainServer, compress, undefined, range, targetType);
    }
    const target = resolveTargetId();
    if (target.ok === false) return [isMonthly ? target.error : '错误：没有可查询的活动'];
    const selectedId = target.id;

    if (mode == 1) return await drawTopRateSpeedRank(selectedId, playerId, tier, maxCount, mainServer, compress, undefined, undefined, targetType);
    if (mode == 3) {
        if (sleepMinutes !== undefined) {
            const parsedSleep = parseTopRateSleepMinutes(sleepMinutes);
            if (parsedSleep.ok === false) return [parsedSleep.error];
        }
        return await drawTopRateSleep(selectedId, playerId, tier, maxCount, mainServer, compress, undefined, targetType, sleepMinutes);
    }
    if (mode == 2) return await drawTopRateChanged(selectedId, playerId, tier, maxCount, mainServer, compress, undefined, targetType);
    return await drawTopRateDetail(selectedId, playerId, tier, maxCount, mainServer, compress, day, limit, targetType);
}

export { router as topRateDetailRouter };

function parseTopRateLimit(limit: any): { min?: number, max?: number, minInclusive?: boolean, maxInclusive?: boolean } | undefined {
    if (limit == undefined || limit === '') {
        return undefined;
    }
    if (typeof limit == 'object') {
        const result: { min?: number, max?: number, minInclusive?: boolean, maxInclusive?: boolean } = {};
        if (limit.min != undefined && !isNaN(Number(limit.min))) {
            result.min = Number(limit.min);
            result.minInclusive = limit.minInclusive === true;
        }
        if (limit.max != undefined && !isNaN(Number(limit.max))) {
            result.max = Number(limit.max);
            result.maxInclusive = limit.maxInclusive === true;
        }
        return result.min == undefined && result.max == undefined ? undefined : result;
    }
    const text = normalizeTopRateLimit(String(limit));
    const compareMatch = text.match(/^(>=|<=|>|<)(\d+)$/);
    if (compareMatch) {
        const value = Number(compareMatch[2]);
        if (compareMatch[1].startsWith('>')) {
            return { min: value, minInclusive: compareMatch[1] == '>=' };
        }
        return { max: value, maxInclusive: compareMatch[1] == '<=' };
    }
    const rangeMatch = text.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
        const left = Number(rangeMatch[1]);
        const right = Number(rangeMatch[2]);
        return {
            min: Math.min(left, right),
            max: Math.max(left, right),
            minInclusive: true,
            maxInclusive: true,
        };
    }
    return undefined;
}

function normalizeTopRateLimit(limit: string): string {
    return limit.trim()
        .replace(/＞/g, '>')
        .replace(/＜/g, '<')
        .replace(/＝/g, '=')
        .replace(/\s/g, '');
}
