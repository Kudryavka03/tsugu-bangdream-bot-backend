import { isInteger, parseSearchDate } from '@/routers/utils';
import { checkRelationList, fuzzySearch, FuzzySearchResult, isFuzzySearchResult } from '@/fuzzySearch';
import { drawEventDetail } from '@/view/eventDetail';
import { drawEventList, matchEventList } from '@/view/eventList';
import { isServer, Server } from '@/types/Server';
import { listToBase64, listToLegacyJsonBuffer } from '@/routers/utils';
import { isServerList } from '@/types/Server';
import express from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';
import { Event, getCurrentEvent, getEventIdBySchedule, getEventListByTimeRange } from '@/types/Event';
import { SongMetaSkill } from '@/types/Song';
import { isSongMetaSkill } from '@/types/SongQueryMeta';
import { globalDefaultServer } from '@/config';
import {
    filterEventIdsByRewardStamps,
    hasEventStampKeyword,
    parseEventStampSearchQuery,
    StampApiEntry,
    StampFetchDeps,
    stripEventStampKeyword,
} from '@/types/Stamp';
import mainAPI from '@/types/_Main';
import { getRequireCommand, getRequireOffset, hasCurrentEventReference, requireStatus, resolveCurrentEventReferences } from './eventSearchInput';
import { runForegroundQuery } from '@/view/queryListPriority';

const router = express.Router();

router.post('/',
    [
        // Define validation rules using express-validator
        body('displayedServerList').custom(isServerList),
        body('mainServer').optional().custom(isServer),
        body('fuzzySearchResult').optional().custom(isFuzzySearchResult),
        body('text').optional().isString(),
        body('useEasyBG').isBoolean(),
        body('compress').optional().isBoolean(),
        body('feverSkill').optional().custom(isSongMetaSkill),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { displayedServerList, fuzzySearchResult, text, useEasyBG, compress, mainServer, feverSkill } = req.body;
        const searchText = text?.trim();
        
        // 检查 text 和 fuzzySearchResult 是否同时存在
        if (searchText && fuzzySearchResult) {
            return res.status(422).json({ status: 'failed', data: 'text 与 fuzzySearchResult 不能同时存在' });
        }
        try {
            const result = await commandEvent(displayedServerList, searchText || fuzzySearchResult, useEasyBG, compress, mainServer, feverSkill);
            if (req.app?.locals?.legacyTsugu === true && typeof listToLegacyJsonBuffer === 'function') {
                res.type('application/json').send(listToLegacyJsonBuffer(result));
            } else {
                res.send(listToBase64(result));
            }
        } catch (e) {
            console.log(e);
            res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    }
);

export async function resolveEventsByStampQuery(
    rawInput: string,
    displayedServerList: Server[] = globalDefaultServer,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    deps?: StampFetchDeps,
): Promise<{ ok: true; eventIds: number[] } | { ok: false; error: string }> {
    const allStamps = deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined);
    const allEvents = deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined);
    if (!deps?.eventStampIndex && (!allStamps || typeof allStamps !== 'object' || Object.keys(allStamps).length === 0)) {
        return { ok: false, error: '错误: 表情数据尚未加载，请稍后重试' };
    }

    let stripped = stripEventStampKeyword(rawInput);
    stripped = resolveCurrentEventReferences(stripped);
    if (hasCurrentEventReference(stripped)) {
        const currentEvent = getCurrentEvent(mainServer);
        if (!currentEvent) {
            return { ok: false, error: '错误: 该服务器没有已开始的活动' };
        }
        if (/^(?:now|现在|n)$/i.test(stripped.trim())) {
            stripped = `=${currentEvent.eventId}`;
        } else {
            stripped = resolveCurrentEventReferences(stripped, currentEvent.eventId);
        }
    }

    const parsedResult = parseEventStampSearchQuery(stripped, {
        mainServer,
        displayedServerList,
        allStamps,
    });
    if (parsedResult.ok === false) {
        return parsedResult;
    }

    const { parsed } = parsedResult;
    let candidateEvents: Event[];
    if (parsed.eventText) {
        const eventFuzzy = fuzzySearch(parsed.eventText, 'event');
        candidateEvents = matchEventList(eventFuzzy, displayedServerList);
        if (parsed.eventRelations.length > 0) {
            candidateEvents = candidateEvents.filter(ev => checkRelationList(ev.eventId, parsed.eventRelations));
        }
    } else if (parsed.eventRelations.length > 0) {
        candidateEvents = matchEventList({ _relationStr: parsed.eventRelations }, displayedServerList);
    } else {
        candidateEvents = Object.keys(allEvents ?? {})
            .map(Number)
            .sort((a, b) => a - b)
            .map(id => new Event(id))
            .filter(ev => ev.isExist && displayedServerList.some(server => ev.startAt[server] != null));
    }

    for (const dateRange of parsed.dateRanges) {
        const inRangeIds = new Set(
            getEventListByTimeRange(dateRange.rangeStart, dateRange.rangeEnd, displayedServerList).map(ev => ev.eventId),
        );
        candidateEvents = candidateEvents.filter(ev => inRangeIds.has(ev.eventId));
    }

    if (candidateEvents.length === 0) {
        return { ok: true, eventIds: [] };
    }

    const eventIds = await filterEventIdsByRewardStamps(
        candidateEvents.map(ev => ev.eventId),
        parsed,
        {
            allStamps: deps?.allStamps,
            allEvents: deps?.allEvents,
            mainServer,
            displayedServerList,
        },
        deps,
    );
    return { ok: true, eventIds };
}

export function extractStampEventQueryText(input: string | FuzzySearchResult): string | null {
    if (typeof input === 'string') {
        return hasEventStampKeyword(input) ? input : null;
    }
    if (input && typeof input === 'object' && Array.isArray(input._all) && input._all.some(v => typeof v === 'string' && hasEventStampKeyword(v))) {
        const parts = input._all.map(String);
        if (Array.isArray(input._relationStr)) {
            for (const rel of input._relationStr) {
                parts.push(String(rel));
            }
        }
        return parts.join(' ');
    }
    return null;
}

export async function commandEvent(displayedServerList: Server[], input: string | FuzzySearchResult | undefined, useEasyBG: boolean, compress: boolean, mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0], feverSkill?: SongMetaSkill, deps?: StampFetchDeps): Promise<Array<Buffer | string>> {

    if (input == null || (typeof input === 'string' && !input.trim())) {
        const eventId = getEventIdBySchedule(mainServer);
        if (eventId === undefined) return ['该服务器暂无可查询的下一期活动'];
        const servers = [mainServer, ...displayedServerList.filter(server => server !== mainServer)];
        return runForegroundQuery(() => drawEventDetail(eventId, servers, useEasyBG, compress, mainServer, feverSkill));
    }

    const stampEventQuery = extractStampEventQueryText(input);
    if (stampEventQuery !== null) {
        const resolved = await resolveEventsByStampQuery(stampEventQuery, displayedServerList, mainServer, deps);
        if (resolved.ok === false) {
            return [resolved.error];
        }
        if (resolved.eventIds.length === 0) {
            return ['没有搜索到符合条件的活动'];
        }
        return drawEventList({ eventId: resolved.eventIds }, displayedServerList, compress, undefined, mainServer, feverSkill, true);
    }

    let fuzzySearchResult: FuzzySearchResult
    // 根据 input 的类型执行不同的逻辑
    if (typeof input === 'string') {
        const command = getRequireCommand(input);
        const offset = getRequireOffset(input);
        // 状态关键词也可能出现在正式活动名中，例如「最后一棒」。
        if (offset !== null || (command !== null && matchEventList({ _all: [input] }, displayedServerList, true).length === 0)) {
            const eventOffset = offset ?? (command === requireStatus.prev ? -1 : command === requireStatus.next ? 1 : 0);
            let eventId = eventOffset === 0 ? getCurrentEvent(mainServer)?.eventId : getEventIdBySchedule(mainServer, eventOffset);
            let detailServer = mainServer;
            if (eventId === undefined && eventOffset > 0) {
                const currentJpEvent = getCurrentEvent(Server.jp);
                if (!currentJpEvent) return ['错误: 日服没有已开始的活动'];
                eventId = currentJpEvent.eventId;
                detailServer = Server.jp;
            }
            if (eventId === undefined) return [eventOffset === 0 ? '错误: 该服务器没有已开始的活动' : '错误: 活动不存在'];
            const servers = [detailServer, ...displayedServerList.filter(server => server !== detailServer)];
            return runForegroundQuery(() => drawEventDetail(eventId, servers, useEasyBG, compress, detailServer, feverSkill));
        }
        input = resolveCurrentEventReferences(input);
        const referencesCurrentEvent = hasCurrentEventReference(input);
        if (referencesCurrentEvent) {
            const currentEvent = getCurrentEvent(mainServer);
            if (!currentEvent) return ['错误: 该服务器没有已开始的活动'];
            input = resolveCurrentEventReferences(input, currentEvent.eventId);
        }
        const dateRange = parseSearchDate(input);
        if (dateRange) {
            const tempEventList = getEventListByTimeRange(dateRange.rangeStart, dateRange.rangeEnd, displayedServerList);
            if (tempEventList.length == 0) {
                return ['没有搜索到符合条件的活动'];
            }
            return drawEventList({ eventId: tempEventList.map(event => event.eventId) }, displayedServerList, compress, undefined, mainServer, feverSkill, true);
        }
        if (isInteger(input)) {
            const servers = referencesCurrentEvent
                ? [mainServer, ...displayedServerList.filter(server => server !== mainServer)]
                : displayedServerList;
            const eventId = parseInt(input);
            return runForegroundQuery(() => drawEventDetail(eventId, servers, useEasyBG, compress, mainServer, feverSkill));
        }
        fuzzySearchResult = fuzzySearch(input, 'event');
    } else {
        // 使用 fuzzySearch 逻辑
        fuzzySearchResult = { ...input };
        if (input._relationStr) {
            const relations = input._relationStr.map(value => resolveCurrentEventReferences(String(value)));
            if (relations.some(hasCurrentEventReference)) {
                const currentEvent = getCurrentEvent(mainServer);
                if (!currentEvent) return ['错误: 该服务器没有已开始的活动'];
                fuzzySearchResult._relationStr = relations.map(value => resolveCurrentEventReferences(value, currentEvent.eventId));
            } else {
                fuzzySearchResult._relationStr = relations;
            }
        }
    }

    if (Object.keys(fuzzySearchResult).length == 0) {
        return ['错误: 没有有效的关键词']
    }
    return drawEventList(fuzzySearchResult, displayedServerList, compress, undefined, mainServer, feverSkill, true);
}
export { router as searchEventRouter }
