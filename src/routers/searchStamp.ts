import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { globalDefaultServer } from '@/config';
import { middleware } from '@/routers/middleware';
import { listToBase64, ReplyItem } from '@/routers/utils';
import { getCurrentEvent, getEventIdBySchedule } from '@/types/Event';
import { isServer, isServerList, Server, serverList } from '@/types/Server';
import {
    buildStampCatalog,
    extractServerOverride,
    filterStampCatalog,
    getEventRewardStamps,
    getStampMedia,
    parseEventStampQueryInput,
    parseStampListFilter,
    resolveStamp,
    resolveStampAnimationAvailability,
    resolveStampEventIds,
    resolveStampVoiceAvailability,
    StampFetchDeps,
} from '@/types/Stamp';
import mainAPI from '@/types/_Main';
import { drawStampList } from '@/view/stampList';

const router = express.Router();
const eventStampRouter = express.Router();

function getEventDisplayTitle(
    eventSummary: any,
    mainServer?: Server,
    displayedServerList?: Server[],
): string {
    const names = Array.isArray(eventSummary?.eventName) ? eventSummary.eventName : [];
    const order = [
        ...(mainServer !== undefined ? [mainServer] : []),
        ...(displayedServerList ?? []),
        Server.jp,
        ...serverList,
    ];
    for (const server of order) {
        const name = names[server];
        if (typeof name === 'string' && name.trim()) {
            return name.trim();
        }
    }
    return '';
}

function appendOverlapHintBeforeAudio(media: ReplyItem[], eventId: string, eventTitle: string): ReplyItem[] {
    if (media.length === 0 || typeof media[0] === 'string') {
        return media;
    }
    const hint = eventTitle
        ? `提示: 编号 ${eventId} 同时对应活动「${eventTitle}」，如需查询活动奖励表情请使用：查活动表情 ${eventId}`
        : `提示: 编号 ${eventId} 同时对应 ${eventId} 号活动，如需查询活动奖励表情请使用：查活动表情 ${eventId}`;
    const audioIndex = media.findIndex(item => item && typeof item === 'object' && !Buffer.isBuffer(item) && item.type === 'audio');
    if (audioIndex === -1) {
        return [...media, hint];
    }
    return [...media.slice(0, audioIndex), hint, ...media.slice(audioIndex)];
}

router.post(
    '/',
    [
        body('text').isString(),
        body('mainServer').optional().custom(isServer),
        body('displayedServerList').optional().custom(isServerList),
        body('server').optional().custom(isServer),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { text, mainServer, displayedServerList, server, compress } = req.body;
        try {
            const result = await commandSearchStamp(text, mainServer, displayedServerList, server, undefined, compress ?? true);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

eventStampRouter.post(
    '/',
    [
        body('text').optional().isString(),
        body('mainServer').optional().custom(isServer),
        body('displayedServerList').optional().custom(isServerList),
        body('server').optional().custom(isServer),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { text, mainServer, displayedServerList, server } = req.body;
        try {
            const result = await commandSearchEventStamp(text ?? '', mainServer, displayedServerList, server);
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

export async function commandSearchStamp(
    text: string,
    mainServer?: Server,
    displayedServerList?: Server[],
    explicitServer?: Server,
    deps?: StampFetchDeps,
    compress = true,
): Promise<ReplyItem[]> {
    const extracted = extractServerOverride(text, explicitServer);
    if (extracted.ok === false) {
        return [extracted.error];
    }

    if (extracted.tokens.length === 0) {
        return ['错误: 请输入要查询的表情 ID、名称或角色，例如：查表情 bilibili35 或 查表情 香澄'];
    }

    const allEvents = deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined);

    if (extracted.tokens.length === 1) {
        const singleToken = extracted.tokens[0];
        const resolved = resolveStamp(
            singleToken,
            {
                mainServer,
                displayedServerList,
                serverOverride: extracted.serverOverride,
            },
            deps?.allStamps,
        );
        if (resolved.ok === true) {
            const media = await getStampMedia(
                resolved.stamp,
                {
                    strictServer: extracted.serverOverride !== undefined,
                    mainServer,
                    displayedServerList,
                },
                deps,
            );
            if (/^[1-9]\d*$/.test(singleToken) && Number(singleToken) <= 999) {
                const eventSummary = allEvents?.[singleToken];
                if (eventSummary) {
                    const eventTitle = getEventDisplayTitle(eventSummary, extracted.serverOverride ?? mainServer, displayedServerList);
                    return appendOverlapHintBeforeAudio(media, singleToken, eventTitle);
                }
            }
            return media;
        } else {
            const isHardStampError =
                resolved.error.includes('尚未加载')
                || resolved.error.includes('不存在（可用服务器：')
                || resolved.error.includes('暂无可用图片')
                || /^#\d+$/.test(singleToken);
            if (isHardStampError) {
                return [resolved.error];
            }

            if (/^[1-9]\d*$/.test(singleToken) && Number(singleToken) <= 999 && allEvents?.[singleToken]) {
                return getEventRewardStamps(
                    Number(singleToken),
                    {
                        mainServer,
                        displayedServerList,
                        serverOverride: extracted.serverOverride,
                        strictServer: extracted.serverOverride !== undefined,
                    },
                    deps,
                );
            }
        }
    }

    const filter = parseStampListFilter(extracted.tokens);
    if (!filter) {
        if (extracted.tokens.length === 1) {
            return [`错误: 未找到表情「${extracted.tokens[0]}」`];
        }
        return ['错误: 参数过多或无法识别关键词，请使用：查表情 <表情ID/名称/角色/乐队> [服务器]'];
    }

    const allStamps = deps?.allStamps ?? (mainAPI['stamps'] as Record<string, any> | undefined);
    if (!allStamps || typeof allStamps !== 'object' || Object.keys(allStamps).length === 0) {
        return ['错误: 表情数据尚未加载，请稍后重试'];
    }

    const catalog = buildStampCatalog(
        {
            mainServer,
            displayedServerList,
            serverOverride: extracted.serverOverride,
        },
        allStamps,
    );
    if (catalog.length === 0) {
        return ['没有搜索到符合条件的表情'];
    }

    await Promise.all([
        resolveStampVoiceAvailability(catalog, deps?.callAPIAndCacheResponse),
        resolveStampAnimationAvailability(catalog, deps?.callAPIAndCacheResponse, extracted.serverOverride !== undefined),
    ]);
    const matched = filterStampCatalog(catalog, filter);
    if (matched.length === 0) {
        return ['没有搜索到符合条件的表情'];
    }

    if (matched.length === 1) {
        const only = matched[0];
        return getStampMedia(
            {
                stampId: only.stampId,
                imageName: only.imageName,
                assetServer: only.assetServer,
                availableServers: only.availableServers,
            },
            {
                strictServer: extracted.serverOverride !== undefined,
                mainServer,
                displayedServerList,
            },
            deps,
        );
    }

    await resolveStampEventIds(matched, { allStamps, allEvents }, deps);

    return drawStampList(matched, {
        compress,
        deps,
        strictServer: extracted.serverOverride !== undefined,
        preferredServer: extracted.serverOverride ?? mainServer,
    });
}

export async function commandSearchEventStamp(
    text: string = '',
    mainServer?: Server,
    displayedServerList?: Server[],
    explicitServer?: Server,
    deps?: StampFetchDeps,
): Promise<ReplyItem[]> {
    const parsed = parseEventStampQueryInput(text, explicitServer);
    if (parsed.ok === false) {
        return [parsed.error];
    }

    let eventId: number | undefined;
    if (parsed.mode === 'id') {
        eventId = parsed.eventId;
    } else {
        const scheduleServer = parsed.serverOverride ?? mainServer ?? displayedServerList?.[0] ?? globalDefaultServer[0];
        const offset = parsed.mode === 'schedule' ? undefined : parsed.offset;
        eventId = offset === 0
            ? getCurrentEvent(scheduleServer)?.eventId
            : getEventIdBySchedule(scheduleServer, offset);
        if (eventId === undefined && offset !== undefined && offset > 0) {
            const currentJpEvent = getCurrentEvent(Server.jp);
            if (!currentJpEvent) {
                return ['错误: 日服没有已开始的活动'];
            }
            eventId = currentJpEvent.eventId;
        }
        if (eventId === undefined) {
            return [offset === 0 ? '错误: 该服务器没有已开始的活动' : '该服务器暂无可查询的活动'];
        }
    }

    return getEventRewardStamps(
        eventId,
        {
            mainServer,
            displayedServerList,
            serverOverride: parsed.serverOverride,
            strictServer: parsed.serverOverride !== undefined,
        },
        deps,
    );
}

export { router as searchStampRouter, eventStampRouter as searchEventStampRouter };
