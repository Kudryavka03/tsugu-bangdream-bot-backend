import { Server, getServerByServerId, isServer } from "@/types/Server";
import { listToBase64Old } from '@/routers/utils';
import { compositionResultDB } from "@/database/compositionResultDB";
import express from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { Event, getPresentEvent } from '@/types/Event';
import { drawResult } from "@/view/calcResult";
import { Card } from "@/types/Card";
import { eventTypeList } from "@/teamBuilder/types";
import { authorizeTeamClient } from '@/teamBuilder/authorization'

const router = express.Router();
router.use(authorizeTeamClient)
const resultDB = new compositionResultDB(
    process.env.MONGODB_URI ?? 'mongodb://localhost:27017/',
    process.env.MONGODB_DATABASE_NAME || 'tsugu-bangdream-bot'
)

router.post('/',
    [
        body('mainServer').custom(isServer),
        body('eventId').optional().isInt({ min: 1 }).toInt(),
        body('id').optional().isInt({ min: 1 }).toInt(),
        body('useEasyBG').isBoolean().toBoolean(),
        body('compress').optional().isBoolean().toBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { mainServer, eventId, id, useEasyBG, compress } = req.body;

        try {
            const result = await commandSearchComposition(getServerByServerId(mainServer), useEasyBG, compress, eventId, id);
            res.send(listToBase64Old(result));
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandSearchComposition(mainServer: Server, useEasyBG: boolean, compress: boolean, eventId?: number, id = 1): Promise<Array<Buffer | string>> {
    eventId ??= getPresentEvent(mainServer)?.eventId
    if (!eventId) return ['未找到当前活动，请指定活动序号']
    const event = new Event(eventId)
    if (!event.isExist) return [`活动 ${eventId} 不存在`]
    if (!eventTypeList.includes(event.eventType)) return [`活动 ${eventId} 不支持组队计算`]

    const { compositionList } = await resultDB.getEvent(eventId)
    if (compositionList.length === 0) return ['当前活动未上传组队方案']
    if (!Number.isInteger(id) || id < 1 || id > compositionList.length) {
        return [`当前活动共有 ${compositionList.length} 个方案，请选择 1 至 ${compositionList.length} 之间的序号`]
    }
    const result = compositionList[id - 1]
    for (const info of [...result.team.flat(), ...result.capital]) {
        info.card = new Card(info.card.cardId)
        if (!info.card.isExist) return [`缺少卡牌 ${info.card.cardId} 的数据，暂时无法显示该方案`]
    }
    const res: Array<Buffer | string> = []
    if (compositionList.length > 1) {
        res.push(`方案（${id}/${compositionList.length}）`)
    }
    res.push(...await drawResult(result, eventId, useEasyBG, compress))
    return res
}

export { router as searchCompositionRouter }
