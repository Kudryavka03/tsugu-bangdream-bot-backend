import { Server, getServerByServerId } from '@/types/Server';
import { listToBase64 } from '@/routers/utils';
import { isServer } from '@/types/Server';
import { body } from 'express-validator';
import express from 'express';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { drawMonthlyRankingTopSleepStat } from "@/monthlyRanking/view/monthlyRankingCutoffEventTop";
import { getPresentMonthlyRanking } from "@/types/MonthlyRanking";
import { isMonthlyRankingIdInput, resolveMonthlyRankingIdInput } from '@/monthlyRanking/monthlyRankingPeriod';
import {
  MAX_TOP_RATE_SLEEP_MINUTES,
  MIN_TOP_RATE_SLEEP_MINUTES,
  parseTopRateSleepMinutes,
} from '@/types/topRateSleep';

const router = express.Router();

router.post(
  '/',
  [
    body('mainServer').custom(isServer),
    body('monthlyRankingId').optional().custom(isMonthlyRankingIdInput),
    body('playerId').optional().isInt(),
    body('tier').optional().isInt(),
    body('time').optional().isInt({ min: MIN_TOP_RATE_SLEEP_MINUTES, max: MAX_TOP_RATE_SLEEP_MINUTES }).toInt(),
    body('compress').optional().isBoolean(),
  ],
  middleware,
  async (req: Request, res: Response) => {

    const { mainServer, monthlyRankingId, playerId, tier, time, compress } = req.body;

    try {
      const result = await commandMonthlyRankingTopSleepStat(getServerByServerId(mainServer), monthlyRankingId, playerId, time, tier, compress);
      res.send(listToBase64(result));
    } catch (e) {
      console.log(e);
      res.status(500).send({ status: 'failed', data: '内部错误' });
    }
  }
);

export async function commandMonthlyRankingTopSleepStat(mainServer: Server, monthlyRankingId: number | string | undefined, playerId: number, time: number | undefined, tier: number, compress: boolean): Promise<Array<Buffer | string>> {
  if (!playerId && !tier) {
    return ['请输入玩家id或排名']
  }
  const parsedSleep = parseTopRateSleepMinutes(time);
  if (parsedSleep.ok === false) {
    return [parsedSleep.error];
  }
  const resolved = resolveMonthlyRankingIdInput(monthlyRankingId, mainServer);
  if (resolved.ok === false) {
    return [resolved.error];
  }
  let resolvedId = resolved.monthlyRankingId;
  if (resolvedId == undefined) {
    const presentMonthlyRanking = getPresentMonthlyRanking(mainServer);
    if (!presentMonthlyRanking) {
      return [`错误: ${mainServer} 当前没有可用月榜`];
    }
    resolvedId = presentMonthlyRanking.monthlyRankingId;
  }
  return await drawMonthlyRankingTopSleepStat(resolvedId, playerId, tier, mainServer, parsedSleep.minutes, compress)
}

export { router as monthlyRankingTopSleepStatRouter }
