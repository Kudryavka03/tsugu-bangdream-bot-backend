import express, { Request, Response, Router } from 'express';
import { body } from 'express-validator';
import { getDateByServerTimezone } from '@/components/list/time';
import { globalDefaultServer, serverNameFullList } from '@/config';
import { fuzzySearch, FuzzySearchResult, isFuzzySearchResult, match } from '@/fuzzySearch';
import { parseBirthdayOffset, parseCharacterBirthday } from '@/routers/characterSearchInput';
import {
    getRequireCommand,
    getRequireOffset,
    hasCurrentEventReference,
    requireStatus,
    resolveCurrentEventReferences,
} from '@/routers/eventSearchInput';
import { middleware } from '@/routers/middleware';
import { parseLatestSongQuery, parseSongSearch, resolveSongServerAlias } from '@/routers/searchSong';
import { extractStampEventQueryText, resolveEventsByStampQuery } from '@/routers/searchEvent';
import type { StampFetchDeps } from '@/types/Stamp';
import { isInteger, listToBase64, parseSearchDate } from '@/routers/utils';
import {
    Character,
    getCharacterBirthdayByOffset,
    getCharacterIdsByBirthday,
    getNearestCharacterBirthday,
} from '@/types/Character';
import { Event, getCurrentEvent, getEventIdBySchedule, getEventListByTimeRange, hasSongRanking } from '@/types/Event';
import { isServer, isServerList, Server } from '@/types/Server';
import { Song, getLatestReleasedSongs, getPresentSongList } from '@/types/Song';
import mainAPI from '@/types/_Main';
import { drawCardList, matchCardList } from '@/view/cardList';
import { drawCharacterList } from '@/view/characterList';
import { getEventGachaAndCardList } from '@/view/eventDetail';
import { drawEventList, matchEventList } from '@/view/eventList';
import { drawSongList, matchSongList } from '@/view/songList';
import {
    formatCardBasicText,
    formatCharacterBasicText,
    formatEventBasicText,
    formatSongBasicText,
} from '@/view/textInfo';

const birthdaySearchHelp = '今天没有角色生日。\n可以通过角色ID、关键词或生日查询，例如：\n查角色名 10\n查角色名 吉他\n查角色名 7.21\n查角色名 +（下一个生日）\n查角色名 -（上一个生日）';

export type SongResolutionResult =
    | { ok: true; songs: Song[] }
    | { ok: false; error: string };

export async function resolveSongsForQuery(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
): Promise<SongResolutionResult> {
    if (input == null || (typeof input === 'string' && input.trim() === '')) {
        const server = mainServer ?? displayedServerList[0] ?? globalDefaultServer[0];
        const event = getCurrentEvent(server);
        if (!event) {
            return { ok: false, error: `错误: ${serverNameFullList[server]}没有已开始的活动` };
        }
        await event.initFull();
        const rankingSongIds = hasSongRanking(event.eventType)
            ? (event.musics?.[server] ?? []).map(music => music.musicId)
            : [];
        const songIds = [...new Set(rankingSongIds.length > 0
            ? rankingSongIds
            : getPresentSongList(server, event.startAt[server], event.endAt[server] + 1000 * 60 * 60).map(s => s.songId))];
        if (songIds.length === 0) {
            return { ok: false, error: `${serverNameFullList[server]}当前活动没有歌榜歌曲或相关歌曲` };
        }
        const songs = songIds.map(id => new Song(id)).filter(s => s.isExist);
        return songs.length > 0 ? { ok: true, songs } : { ok: false, error: '没有搜索到符合条件的歌曲' };
    }

    let fuzzySearchResult: FuzzySearchResult;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        const latest = parseLatestSongQuery(trimmed);
        if (latest) {
            const serverAlias = latest[1];
            const server = serverAlias === undefined
                ? mainServer ?? displayedServerList[0] ?? globalDefaultServer[0]
                : resolveSongServerAlias(serverAlias);
            if (server === undefined) {
                return { ok: false, error: '错误: 服务器不存在' };
            }
            const songs = getLatestReleasedSongs(server);
            if (songs.length === 0) {
                return { ok: false, error: `${serverNameFullList[server]}没有已发布的歌曲` };
            }
            return { ok: true, songs };
        }
        if (isInteger(trimmed)) {
            const song = new Song(parseInt(trimmed, 10));
            if (!song.isExist) {
                return { ok: false, error: '错误: 歌曲不存在' };
            }
            return { ok: true, songs: [song] };
        }
        fuzzySearchResult = parseSongSearch(trimmed);
    } else {
        fuzzySearchResult = input;
    }

    if (Object.keys(fuzzySearchResult).length === 0) {
        return { ok: false, error: '错误: 没有有效的关键词' };
    }

    const difficulties = [...new Set(fuzzySearchResult.difficulty ?? [])];
    if (difficulties.length > 1) {
        return { ok: false, error: '查曲只能指定一种难度，例如 查曲名 ag lv27 ex' };
    }
    const difficulty = typeof difficulties[0] === 'number' ? difficulties[0] : undefined;
    const matched = matchSongList(fuzzySearchResult, displayedServerList, difficulty);
    if (matched.length === 0) {
        return { ok: false, error: '没有搜索到符合条件的歌曲' };
    }
    return { ok: true, songs: matched };
}

export async function commandSearchSongName(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    compress = true,
): Promise<Array<Buffer | string>> {
    const resolved = await resolveSongsForQuery(displayedServerList, input, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }
    if (resolved.songs.length === 1) {
        return [await formatSongBasicText(resolved.songs[0], displayedServerList, mainServer)];
    }
    return drawSongList(
        { songId: resolved.songs.map(s => s.songId), _all: [] },
        displayedServerList,
        compress,
        undefined,
        mainServer,
        undefined,
        true,
    );
}

export async function commandSearchEventName(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    compress = true,
    deps?: StampFetchDeps,
): Promise<Array<Buffer | string>> {
    if (input == null || (typeof input === 'string' && !input.trim())) {
        const eventId = getEventIdBySchedule(mainServer);
        if (eventId === undefined) return ['该服务器暂无可查询的下一期活动'];
        const servers = [mainServer, ...displayedServerList.filter(s => s !== mainServer)];
        return [await formatEventBasicText(new Event(eventId), servers, mainServer)];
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
        if (resolved.eventIds.length === 1) {
            const servers = [mainServer, ...displayedServerList.filter(s => s !== mainServer)];
            return [await formatEventBasicText(new Event(resolved.eventIds[0]), servers, mainServer)];
        }
        return drawEventList({ eventId: resolved.eventIds }, displayedServerList, compress, undefined, mainServer, undefined, true);
    }

    let fuzzySearchResult: FuzzySearchResult;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        const command = getRequireCommand(trimmed);
        const offset = getRequireOffset(trimmed);
        if (offset !== null || (command !== null && matchEventList({ _all: [trimmed] }, displayedServerList, true).length === 0)) {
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
            const servers = [detailServer, ...displayedServerList.filter(s => s !== detailServer)];
            return [await formatEventBasicText(new Event(eventId), servers, detailServer)];
        }

        let resolvedText = resolveCurrentEventReferences(trimmed);
        const referencesCurrentEvent = hasCurrentEventReference(resolvedText);
        if (referencesCurrentEvent) {
            const currentEvent = getCurrentEvent(mainServer);
            if (!currentEvent) return ['错误: 该服务器没有已开始的活动'];
            resolvedText = resolveCurrentEventReferences(resolvedText, currentEvent.eventId);
        }
        const dateRange = parseSearchDate(resolvedText);
        if (dateRange) {
            const list = getEventListByTimeRange(dateRange.rangeStart, dateRange.rangeEnd, displayedServerList);
            if (list.length === 0) return ['没有搜索到符合条件的活动'];
            if (list.length === 1) return [await formatEventBasicText(list[0], displayedServerList, mainServer)];
            return drawEventList({ eventId: list.map(e => e.eventId) }, displayedServerList, compress, undefined, mainServer, undefined, true);
        }
        if (isInteger(resolvedText)) {
            const servers = referencesCurrentEvent
                ? [mainServer, ...displayedServerList.filter(s => s !== mainServer)]
                : displayedServerList;
            return [await formatEventBasicText(new Event(parseInt(resolvedText, 10)), servers, mainServer)];
        }
        fuzzySearchResult = fuzzySearch(resolvedText, 'event');
    } else {
        fuzzySearchResult = { ...input };
        if (input._relationStr) {
            const relations = input._relationStr.map(v => resolveCurrentEventReferences(String(v)));
            if (relations.some(hasCurrentEventReference)) {
                const currentEvent = getCurrentEvent(mainServer);
                if (!currentEvent) return ['错误: 该服务器没有已开始的活动'];
                fuzzySearchResult._relationStr = relations.map(v => resolveCurrentEventReferences(v, currentEvent.eventId));
            } else {
                fuzzySearchResult._relationStr = relations;
            }
        }
    }

    if (Object.keys(fuzzySearchResult).length === 0) {
        return ['错误: 没有有效的关键词'];
    }

    const matched = matchEventList(fuzzySearchResult, displayedServerList);
    if (matched.length === 0) {
        return ['没有搜索到符合条件的活动'];
    }
    if (matched.length === 1) {
        const servers = [mainServer, ...displayedServerList.filter(s => s !== mainServer)];
        return [await formatEventBasicText(matched[0], servers, mainServer)];
    }
    return drawEventList({ eventId: matched.map(e => e.eventId) }, displayedServerList, compress, undefined, mainServer, undefined, true);
}

export async function commandSearchCardName(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    useEasyBG = true,
    compress = true,
    after_training = true,
): Promise<Array<Buffer | string>> {
    if (input == null || (typeof input === 'string' && input.trim() === '')) {
        const server = mainServer ?? displayedServerList[0] ?? globalDefaultServer[0];
        const event = getCurrentEvent(server);
        if (!event) {
            return [`错误: ${serverNameFullList[server]}没有已开始的活动`];
        }
        await event.initFull();
        const { gachaCardList } = await getEventGachaAndCardList(event, server);
        const cardIds = [...new Set([...gachaCardList.map(c => c.cardId), ...(event.rewardCards ?? [])])];
        if (cardIds.length === 0) {
            return [`${serverNameFullList[server]}当前活动没有卡池卡牌或奖励卡牌`];
        }
        return commandSearchCardName(
            [...new Set([server, ...displayedServerList])],
            { cardId: cardIds, _all: [] },
            server,
            useEasyBG,
            compress,
            after_training,
        );
    }

    let fuzzySearchResult: FuzzySearchResult;
    if (typeof input === 'string') {
        if (input.includes('花前')) {
            after_training = false;
        }
        const cleaned = input.replace(/花前|花后/g, '').trim();
        if (!cleaned) {
            return commandSearchCardName(displayedServerList, '', mainServer, useEasyBG, compress, after_training);
        }
        if (isInteger(cleaned)) {
            const { Card } = await import('@/types/Card');
            const card = new Card(parseInt(cleaned, 10));
            return [await formatCardBasicText(card, displayedServerList, mainServer)];
        }
        if (/^\d{1,2}\s*\.\s*\d{1,2}$/.test(cleaned)) {
            const birthday = parseCharacterBirthday(cleaned);
            if (!birthday) return ['错误: 无效的生日日期'];
            const characterIds = await getCharacterIdsByBirthday(birthday.month, birthday.day);
            if (characterIds.length === 0) return ['没有搜索到该日期生日的角色'];
            fuzzySearchResult = { characterId: characterIds, type: ['birthday'] };
            displayedServerList = [...new Set([...displayedServerList, Server.jp])];
        } else {
            fuzzySearchResult = fuzzySearch(cleaned, true);
        }
    } else {
        fuzzySearchResult = input;
    }

    if (Object.keys(fuzzySearchResult).length === 0) {
        return ['错误: 没有有效的关键词'];
    }

    const matched = matchCardList(fuzzySearchResult, displayedServerList);
    if (matched.length === 0) {
        return ['没有搜索到符合条件的卡牌'];
    }
    if (matched.length === 1) {
        return [await formatCardBasicText(matched[0], displayedServerList, mainServer)];
    }
    return drawCardList(
        { cardId: matched.map(c => c.cardId), _all: [] },
        displayedServerList,
        useEasyBG,
        compress,
        after_training,
        undefined,
        true,
    );
}

async function resolveCharactersByIds(
    characterIds: number[],
    displayedServerList: Server[],
    mainServer: Server,
    compress = true,
): Promise<Array<Buffer | string>> {
    const matched = matchCharacters({ characterId: characterIds }, displayedServerList);
    if (matched.length === 0) return ['没有搜索到符合条件的角色'];
    if (matched.length === 1) return [await formatCharacterBasicText(matched[0], displayedServerList, mainServer)];
    return drawCharacterList({ characterId: matched.map(c => c.characterId) }, displayedServerList, compress);
}

function matchCharacters(matches: FuzzySearchResult, displayedServerList: Server[]): Character[] {
    const matched: Character[] = [];
    for (const id of Object.keys(mainAPI['characters'] ?? {}).map(Number)) {
        const ch = new Character(id);
        let isMatch = match(matches, ch, ['scoreUpMaxValue']);
        const unreleasedCount = displayedServerList.filter(s => ch.characterName?.[s] == null).length;
        if (unreleasedCount === displayedServerList.length) {
            isMatch = false;
        }
        if (isMatch) {
            matched.push(ch);
        }
    }
    return matched;
}

export async function commandSearchCharacterName(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    compress = true,
): Promise<Array<Buffer | string>> {
    if (input == null || (typeof input === 'string' && !input.trim())) {
        const now = Date.now();
        for (const server of new Set([mainServer, Server.jp])) {
            const date = getDateByServerTimezone(now, server);
            const characterIds = await getCharacterIdsByBirthday(date.getUTCMonth() + 1, date.getUTCDate());
            if (characterIds.length > 0) {
                const servers = [...new Set([server, ...displayedServerList, Server.jp])];
                return resolveCharactersByIds(characterIds, servers, mainServer, compress);
            }
        }
        const nearest = await getNearestCharacterBirthday(getDateByServerTimezone(now, mainServer));
        if (!nearest) return [birthdaySearchHelp];
        const servers = [...new Set([mainServer, ...displayedServerList, Server.jp])];
        const result = await resolveCharactersByIds(nearest.characterIds, servers, mainServer, compress);
        const hint = `${birthdaySearchHelp}\n距离今天最近的生日是 ${nearest.month}月${nearest.day}日：`;
        if (result.length === 1 && typeof result[0] === 'string') {
            return [`${hint}\n${result[0]}`];
        }
        // Image before text for adapter-qq combined MEDIA message.
        return [...result, hint];
    }

    let fuzzySearchResult: FuzzySearchResult;
    if (typeof input === 'string') {
        const trimmed = input.trim();
        const offset = parseBirthdayOffset(trimmed);
        if (offset !== null) {
            const date = getDateByServerTimezone(Date.now(), mainServer);
            const birthday = await getCharacterBirthdayByOffset(date, offset);
            if (!birthday) return ['没有搜索到有生日信息的角色'];
            const servers = [...new Set([mainServer, ...displayedServerList, Server.jp])];
            return resolveCharactersByIds(birthday.characterIds, servers, mainServer, compress);
        }
        const isCharacterId = /^\d+$/.test(trimmed);
        const characterId = isCharacterId ? Number(trimmed) : null;
        if (isCharacterId && characterId !== null) {
            const ch = new Character(characterId);
            if (ch.isExist) {
                return [await formatCharacterBasicText(ch, displayedServerList, mainServer)];
            }
        }
        const birthday = parseCharacterBirthday(trimmed);
        if (birthday) {
            const characterIds = await getCharacterIdsByBirthday(birthday.month, birthday.day);
            if (characterIds.length === 0) return ['没有搜索到符合条件的角色'];
            const servers = [...new Set([...displayedServerList, Server.jp])];
            return resolveCharactersByIds(characterIds, servers, mainServer, compress);
        }
        if (isCharacterId) {
            return ['错误: 角色不存在'];
        }
        fuzzySearchResult = fuzzySearch(trimmed);
    } else {
        fuzzySearchResult = input;
    }

    if (Object.keys(fuzzySearchResult).length === 0) {
        return ['错误: 没有有效的关键词'];
    }

    const matched = matchCharacters(fuzzySearchResult, displayedServerList);
    if (matched.length === 0) {
        return ['没有搜索到符合条件的角色'];
    }
    if (matched.length === 1) {
        return [await formatCharacterBasicText(matched[0], displayedServerList, mainServer)];
    }
    return drawCharacterList({ characterId: matched.map(c => c.characterId) }, displayedServerList, compress);
}

function isErrorReplyText(text: string): boolean {
    return /^(?:错误:|没有搜索到|该服务器暂无)/.test(text.trim());
}

function createTextInfoRouter(
    handler: (
        displayedServerList: Server[],
        input: string | FuzzySearchResult | undefined,
        mainServer: Server | undefined,
        options: { compress: boolean; useEasyBG: boolean },
    ) => Promise<Array<Buffer | string>>,
): Router {
    const router = express.Router();
    router.post(
        '/',
        [
            body('displayedServerList').optional().custom(isServerList),
            body('mainServer').optional().custom(isServer),
            body('fuzzySearchResult').optional().custom(isFuzzySearchResult),
            body('text').optional().isString(),
            body('compress').optional().isBoolean(),
            body('useEasyBG').optional().isBoolean(),
        ],
        middleware,
        async (req: Request, res: Response) => {
            const { displayedServerList, mainServer, fuzzySearchResult, text, compress, useEasyBG } = req.body;
            const searchText = typeof text === 'string' ? text.trim() : undefined;
            if (searchText && fuzzySearchResult) {
                return res.status(422).json({ status: 'failed', data: 'text 与 fuzzySearchResult 不能同时存在' });
            }
            try {
                const servers: Server[] = Array.isArray(displayedServerList) && displayedServerList.length > 0
                    ? displayedServerList
                    : (mainServer !== undefined ? [mainServer, ...globalDefaultServer.filter(s => s !== mainServer)] : globalDefaultServer);
                const result = await handler(servers, searchText || fuzzySearchResult || '', mainServer, {
                    compress: compress ?? true,
                    useEasyBG: useEasyBG ?? true,
                });
                if (result.length === 1 && typeof result[0] === 'string' && !isErrorReplyText(result[0])) {
                    res.locals.skipErrorPage = true;
                }
                res.send(listToBase64(result));
            } catch (e) {
                console.log(e);
                res.status(500).json({ status: 'failed', data: '内部错误' });
            }
        },
    );
    return router;
}

export const searchSongNameRouter = createTextInfoRouter((servers, input, mainServer, opts) =>
    commandSearchSongName(servers, input, mainServer, opts.compress),
);
export const searchEventNameRouter = createTextInfoRouter((servers, input, mainServer, opts) =>
    commandSearchEventName(servers, input, mainServer, opts.compress),
);
export const searchCardNameRouter = createTextInfoRouter((servers, input, mainServer, opts) =>
    commandSearchCardName(servers, input, mainServer, opts.useEasyBG, opts.compress),
);
export const searchCharacterNameRouter = createTextInfoRouter((servers, input, mainServer, opts) =>
    commandSearchCharacterName(servers, input, mainServer, opts.compress),
);
