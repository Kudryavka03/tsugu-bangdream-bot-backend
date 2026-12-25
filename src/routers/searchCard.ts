import express from 'express';
import { body } from 'express-validator';
import { drawCardDetail } from '@/view/cardDetail';
import { drawCardList } from '@/view/cardList';
import { isInteger, listToBase64, listToLegacyJsonBuffer } from '@/routers/utils';
import { isServer, isServerList, Server } from '@/types/Server';
import { fuzzySearch, FuzzySearchResult, isFuzzySearchResult } from '@/fuzzySearch';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { runForegroundQuery } from '@/view/queryListPriority';
import { Event, getCurrentEvent } from '@/types/Event';
import { getEventGachaAndCardList } from '@/view/eventDetail';
import { globalDefaultServer, serverNameFullList } from '@/config';
import { getCharacterIdsByBirthday } from '@/types/Character';
import { parseCharacterBirthday } from './characterSearchInput';

const router = express.Router();

router.post(
    '/event',
    [
        body('displayedServerList').isArray().bail().custom(isServerList),
        body('mainServer').optional().custom(isServer),
        body('eventId').isInt({ min: 1 }).bail().toInt().custom(Number.isSafeInteger),
        body('useEasyBG').isBoolean().toBoolean(),
        body('compress').optional().isBoolean().toBoolean(),
    ],
    middleware,
    async (req, res, next) => {
        const { displayedServerList, mainServer, eventId, useEasyBG, compress } = req.body;
        try {
            const result = await commandEventCards(displayedServerList, useEasyBG, compress, mainServer, true, eventId);
            if (req.app?.locals?.legacyTsugu === true && typeof listToLegacyJsonBuffer === 'function') {
                res.type('application/json').send(listToLegacyJsonBuffer(result));
            } else {
                res.send(listToBase64(result));
            }
        } catch (error) {
            next(error);
        }
    },
);

router.post(
    '/',
    [
        body('displayedServerList').custom(isServerList),
        body('mainServer').optional().custom(isServer),
        body('text').optional().isString(),
        body('fuzzySearchResult').optional().custom(isFuzzySearchResult),
        body('useEasyBG').isBoolean(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        var { displayedServerList, mainServer, text, fuzzySearchResult, useEasyBG, compress } = req.body;
        var after_training = true
        const inputText = text ?? '';
        if (inputText.includes('花前')) {
            after_training = false
            
            text = inputText.replace('花前','')
        }
        text = text?.trim();
        // 检查 text 和 fuzzySearchResult 是否同时存在
        if (text && fuzzySearchResult) {
            return res.status(500).json({ status: 'failed', data: 'text 与 fuzzySearchResult 不能同时存在' });
        }

        try {
            const result = await commandCard(displayedServerList, text || fuzzySearchResult || '', useEasyBG, compress, after_training, mainServer);
            if (req.app?.locals?.legacyTsugu === true && typeof listToLegacyJsonBuffer === 'function') {
                res.type('application/json').send(listToLegacyJsonBuffer(result));
            } else {
                res.send(listToBase64(result));
            }
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function commandCard(displayedServerList: Server[], input: string | FuzzySearchResult | undefined, useEasyBG: boolean, compress?: boolean,after_training:boolean = true, mainServer?: Server) {

    if (input == null || (typeof input === 'string' && input.trim() === '')) {
        return await commandCurrentEventCards(displayedServerList, useEasyBG, compress, mainServer, after_training);
    }
    
    let fuzzySearchResult: FuzzySearchResult
    // 根据 input 的类型执行不同的逻辑
    if (typeof input === 'string') {
        input = input.trim()
        if (isInteger(input)) {
            var inputId = parseInt(input)
            //if (inputId == 947) return getDoujinshiSayoHina()
            return await runForegroundQuery(() => drawCardDetail(inputId, displayedServerList, useEasyBG, compress))
        }
        // 查卡只将完整的“月.日”识别为生日，保留纯数字卡牌 ID 的含义。
        if (/^\d{1,2}\s*\.\s*\d{1,2}$/.test(input)) {
            const birthday = parseCharacterBirthday(input)
            if (!birthday) return ['错误: 无效的生日日期']
            const characterIds = await getCharacterIdsByBirthday(birthday.month, birthday.day)
            if (characterIds.length === 0) return ['没有搜索到该日期生日的角色']
            fuzzySearchResult = { characterId: characterIds, type: ['birthday'] }
            displayedServerList = [...new Set([...displayedServerList, Server.jp])]
        } else {
            fuzzySearchResult = fuzzySearch(input, true)
        }
    } else {
        // 使用 fuzzySearch 逻辑
        fuzzySearchResult = input
    }

    if (Object.keys(fuzzySearchResult).length == 0) {
        return ['错误: 没有有效的关键词']
    }

    return await drawCardList(fuzzySearchResult, displayedServerList, useEasyBG, compress, after_training, undefined, true);
}

export async function commandCurrentEventCards(displayedServerList: Server[], useEasyBG: boolean, compress?: boolean, mainServer?: Server, after_training: boolean = true): Promise<Array<Buffer | string>> {
    return commandEventCards(displayedServerList, useEasyBG, compress, mainServer, after_training);
}

async function commandEventCards(
    displayedServerList: Server[], useEasyBG: boolean, compress?: boolean,
    mainServer?: Server, afterTraining = true, eventId?: number,
): Promise<Array<Buffer | string>> {
    const requested = mainServer ?? displayedServerList[0] ?? globalDefaultServer[0];
    const event = eventId === undefined ? getCurrentEvent(requested) : new Event(eventId);
    if (!event) {
        return [`错误: ${serverNameFullList[requested]}没有已开始的活动`];
    }
    if (!event.isExist) return ['错误: 活动不存在'];
    let server = requested;
    // events/all.6 已包含各服排期和奖励卡牌，按编号查询时无需再下载单期详情。
    if (eventId === undefined || !Array.isArray(event.rewardCards)) await event.initFull();
    if (eventId !== undefined) {
        const hasSchedule = (id: Server) => event.startAt[id] > 0 && event.endAt[id] >= event.startAt[id];
        if (!hasSchedule(requested)) {
            if (!hasSchedule(Server.jp)) return [`错误: 活动 ${eventId} 暂无可用排期`];
            server = Server.jp;
        }
    }
    const { gachaCardList } = await getEventGachaAndCardList(event, server, eventId !== undefined);
    const cardIds = [...new Set([...gachaCardList.map(card => card.cardId), ...(event.rewardCards ?? [])])];
    if (cardIds.length === 0) {
        const label = eventId === undefined ? '当前活动' : `活动 ${eventId}`;
        return [`${serverNameFullList[server]}${label}没有卡池卡牌或奖励卡牌`];
    }

    const servers = [...new Set([server, ...displayedServerList])];
    // 精确匹配活动卡牌，沿用单结果详情、多结果列表的输出方式。
    const result = await commandCard(servers, { cardId: cardIds, _all: [] }, useEasyBG, compress, afterTraining, server);
    return server === requested ? result : [`${serverNameFullList[requested]}暂无活动 ${eventId} 的排期，以下为日服卡牌。\n`, ...result];
}



export async function getDoujinshiSayoHina(){
    var DoujinshiSayoHinaList = [
        "(Bang Dream! SayoHina doujin) ki君mi - B62544-冰川雙子《大切な人》-v3",
        "(C97) [Daisan-keitai (Kura)] Doushite Saikin Kuttsuku no? (BanG Dream!)",
        "(C97) [VOLUTES (Kurogane Kenn)] The Desert on the Horizon (BanG Dream!)",
        "(C99) [VOLUTES (Kurogane Kenn)] Futago no Kyuusoku - Le Repos des Jumelles | The Twins' Relaxation (BanG Dream!) [English] [/u/ scanlations]",
        "(C97) [Hatakewotagayasudake (Various)] 3417 Omnibus (BanG Dream!)",
        "(BanG Dreamer's Party! 7th STAGE) [Ishiyakiimo (Various)] Kyou wa Issho ni Netemo Ii? (BanG Dream!)",
    ]
    var text = []
    const max = DoujinshiSayoHinaList.length;
    const randomInt = Math.floor(Math.random() * (max  -1));
    //text.join(DoujinshiSayoHinaList[randomInt])
    text.push(DoujinshiSayoHinaList[randomInt])
    //console.log(DoujinshiSayoHinaList[randomInt])
    return text
}

export { router as searchCardRouter }
