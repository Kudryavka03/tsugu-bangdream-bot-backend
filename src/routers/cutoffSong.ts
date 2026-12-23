import { drawCutoffSongsDetail } from '@/view/cutoffSong';
import { drawCutoffSongAll } from '@/view/cutoffSongAll';
import { drawSongTop10 } from '@/view/songTop10';
import { Server, getServerByServerId, isServer } from '@/types/Server';
import { Event, getLatestSongRankingEventId, getResolvedEventTimeWindow, hasSongRanking } from '@/types/Event';
import { Song } from '@/types/Song';
import { getSongCutoffData, getSongCutoffPoints, songCutoffTiers, type SongCutoffData } from '@/api/songCutoffData';
import { serverNameFullList } from '@/config';
import { createCutoffReply, type SetRankingHint, type SuggestTier } from '@/routers/cutoffReply';
import { body } from 'express-validator';
import express from 'express';
import { middleware } from '@/routers/middleware';
import { Request, Response } from 'express';

const router = express.Router();

router.post(
    '/',
    [
        body('mainServer').custom(isServer),
        body('tier').custom(value => value === 'all' || /^-?\d+$/.test(String(value))),
        body('eventId').optional().isInt(),
        body('songId').optional().isInt(),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {

        const { mainServer, tier, eventId, songId, compress } = req.body;

        try {
            const reply = createCutoffReply(req, res);
            const result = await commandCutoffSong(getServerByServerId(mainServer), tier, compress, eventId, songId, reply.suggest, reply.setHint);
            reply.send(result);
        } catch (e) {
            console.log(e);
            res.status(500).send({ status: 'failed', data: '内部错误' });
        }
    }
);

type SongCandidate = { tier: number | 'all'; eventId?: number; songId?: number };

function isPositiveInt(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function hasImageResult(result: Array<Buffer | string>): boolean {
    return Array.isArray(result) && result.some(item => Buffer.isBuffer(item));
}

function getKnownEventSongIds(event: Event, mainServer: Server): number[] {
    const serverSongIds = event.getSongIds(mainServer);
    return serverSongIds.length > 0 ? serverSongIds : event.getSongIds(Server.jp);
}

function isOriginalSongQueryValid(
    mainServer: Server,
    rawTier: number | 'all',
    explicitEventId?: number,
    explicitSongId?: number,
): boolean {
    if (rawTier !== 'all' && (!isPositiveInt(rawTier) || !songCutoffTiers.includes(rawTier))) {
        return false;
    }
    if (explicitEventId !== undefined) {
        if (!isPositiveInt(explicitEventId)) return false;
        const event = new Event(explicitEventId);
        if (!event.isExist || !hasSongRanking(event.eventType)) return false;
        if (event.eventType === 'medley') return explicitSongId === undefined;
        if (explicitSongId !== undefined) {
            if (!isPositiveInt(explicitSongId)) return false;
            const songIds = getKnownEventSongIds(event, mainServer);
            if (songIds.length > 0 && !songIds.includes(explicitSongId)) return false;
        }
        return true;
    }
    if (explicitSongId !== undefined && !isPositiveInt(explicitSongId)) return false;
    return getLatestSongRankingEventId(mainServer, explicitSongId) !== undefined;
}

function canRenderSongCandidate(
    mainServer: Server,
    candTier: number | 'all',
    candEventId?: number,
    candSongId?: number,
): boolean {
    if (candTier !== 'all' && (!isPositiveInt(candTier) || !songCutoffTiers.includes(candTier))) {
        return false;
    }
    if (candEventId !== undefined) {
        if (!isPositiveInt(candEventId)) return false;
        const event = new Event(candEventId);
        if (!event.isExist || !hasSongRanking(event.eventType)) return false;
        if (event.eventType === 'medley') return candSongId === undefined;
        const songIds = getKnownEventSongIds(event, mainServer);
        if (candSongId !== undefined) {
            if (!isPositiveInt(candSongId)) return false;
            return songIds.length > 0 ? songIds.includes(candSongId) : new Song(candSongId).isExist;
        }
        return songIds.length <= 1;
    }
    if (candSongId !== undefined && !isPositiveInt(candSongId)) return false;
    const resolvedEventId = getLatestSongRankingEventId(mainServer, candSongId);
    if (resolvedEventId === undefined) return false;
    const event = new Event(resolvedEventId);
    if (!event.isExist || !hasSongRanking(event.eventType)) return false;
    if (candSongId === undefined && event.eventType !== 'medley') {
        return getKnownEventSongIds(event, mainServer).length <= 1;
    }
    return true;
}

function buildSongSwapCandidates(
    rawTier: number | 'all',
    explicitEventId?: number,
    explicitSongId?: number,
): SongCandidate[] {
    const candidates: SongCandidate[] = [];
    const seen = new Set<string>([`${rawTier}:${explicitEventId ?? ''}:${explicitSongId ?? ''}`]);
    const add = (cand: SongCandidate) => {
        const key = `${cand.tier}:${cand.eventId ?? ''}:${cand.songId ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push(cand);
    };

    if (explicitEventId !== undefined && explicitSongId !== undefined) {
        add({ tier: rawTier, eventId: explicitSongId, songId: explicitEventId });
        if (typeof rawTier === 'number' && isPositiveInt(rawTier)) {
            add({ tier: explicitEventId, eventId: rawTier, songId: explicitSongId });
            add({ tier: explicitSongId, eventId: explicitEventId, songId: rawTier });
            add({ tier: explicitEventId, eventId: explicitSongId, songId: rawTier });
            add({ tier: explicitSongId, eventId: rawTier, songId: explicitEventId });
        }
        return candidates;
    }

    if (explicitEventId !== undefined && explicitSongId === undefined) {
        if (typeof rawTier === 'number' && isPositiveInt(rawTier) && rawTier !== explicitEventId) {
            add({ tier: explicitEventId, eventId: rawTier, songId: undefined });
            add({ tier: explicitEventId, eventId: undefined, songId: rawTier });
        }
        if (rawTier === 'all' || (isPositiveInt(rawTier) && songCutoffTiers.includes(rawTier))) {
            add({ tier: rawTier, eventId: undefined, songId: explicitEventId });
        }
        return candidates;
    }

    if (explicitEventId === undefined && explicitSongId !== undefined) {
        if (typeof rawTier === 'number' && isPositiveInt(rawTier) && rawTier !== explicitSongId) {
            // Preserve existing `song-event` hint when tier is valid and songId matches a song-ranking event.
            if (songCutoffTiers.includes(rawTier)) {
                const asEvent = new Event(explicitSongId);
                if (asEvent.isExist && hasSongRanking(asEvent.eventType)) {
                    return [];
                }
            }
            add({ tier: explicitSongId, eventId: undefined, songId: rawTier });
            add({ tier: explicitSongId, eventId: rawTier, songId: undefined });
        }
        return candidates;
    }

    return candidates;
}

export async function commandCutoffSong(
    mainServer: Server, tier: number | 'all', compress: boolean, eventId?: number, songId?: number,
    suggest?: SuggestTier, setHint?: SetRankingHint,
): Promise<Array<Buffer | string>> {
    const rawTier = tier === 'all' ? tier : Number(tier);
    const explicitEventId = eventId !== undefined && eventId !== null && Number(eventId) !== 0
        ? Number(eventId)
        : undefined;
    const explicitSongId = songId == undefined ? undefined : Number(songId);

    if (!isOriginalSongQueryValid(mainServer, rawTier, explicitEventId, explicitSongId)) {
        for (const cand of buildSongSwapCandidates(rawTier, explicitEventId, explicitSongId)) {
            if (!canRenderSongCandidate(mainServer, cand.tier, cand.eventId, cand.songId)) continue;
            try {
                const swapped = await executeCutoffSong(
                    mainServer,
                    cand.tier,
                    compress,
                    cand.eventId,
                    cand.songId,
                    undefined,
                    undefined,
                );
                if (hasImageResult(swapped)) return swapped;
            } catch {
                // Fall back to next candidate or original error/suggestion handling.
            }
        }
    }

    return await executeCutoffSong(mainServer, tier, compress, eventId, songId, suggest, setHint);
}

async function executeCutoffSong(
    mainServer: Server, tier: number | 'all', compress: boolean, eventId?: number, songId?: number,
    suggest?: SuggestTier, setHint?: SetRankingHint,
): Promise<Array<Buffer | string>> {
    const normalizedTier = tier === 'all' ? tier : Number(tier);
    if (!normalizedTier && !suggest) {
        return ['请输入排名'];
    }
    const unsupported = normalizedTier !== 'all' && !songCutoffTiers.includes(normalizedTier);
    if (unsupported && !suggest) {
        return [`错误: 档位请输入 all 或以下数字之一：${songCutoffTiers.join(', ')}`];
    }
    const normalizedSongId = songId == undefined ? undefined : Number(songId);
    const selectedEventId = Number(eventId) || getLatestSongRankingEventId(mainServer, normalizedSongId);
    // A bare number can be both an event and a song in an older event.
    // Offer the alternative only after the song lookup failed, using the local event summary.
    function suggestEvent() {
        if (!setHint || eventId != null || !normalizedSongId || normalizedSongId === selectedEventId) return;
        const alternative = new Event(normalizedSongId);
        if (alternative.isExist && hasSongRanking(alternative.eventType)) {
            setHint({ kind: 'song-event', eventId: normalizedSongId, matchedEventId: selectedEventId });
        }
    }
    if (selectedEventId === undefined) {
        suggestEvent();
        const serverName = serverNameFullList[mainServer];
        return [normalizedSongId === undefined
            ? `${serverName}没有已开始的歌榜活动`
            : `${serverName}没有已开始的活动提供歌曲 ${normalizedSongId} 的单曲歌榜`];
    }
    const event = new Event(selectedEventId);
    if (!event.isExist) return ['错误: 活动不存在'];
    // 档位不合法时只读活动汇总，不为生成建议请求活动详情。
    if (!unsupported) {
        const startAt = event.startAt[mainServer];
        const endAt = event.endAt[mainServer];
        try {
            await event.initFull();
        } catch {
            // 单活动详情不可用时，仍可使用活动汇总中的歌榜歌曲。
        }
        // 活动汇总可能已更新本服排期，单活动详情仍在使用旧缓存。
        if (startAt != null) event.startAt[mainServer] = startAt;
        if (endAt != null) event.endAt[mainServer] = endAt;
    }
    if (!hasSongRanking(event.eventType)) return ['错误: 该活动没有歌榜'];

    const isMedley = event.eventType === 'medley';
    if (isMedley && normalizedSongId !== undefined) {
        setHint?.({ kind: 'medley', eventId: selectedEventId });
        return [`组曲活动只提供整组歌榜，请输入 gb ${normalizedTier} ${Server[mainServer]} -e ${selectedEventId}`];
    }
    const serverSongIds = event.getSongIds(mainServer);
    let songIds = serverSongIds.length > 0 ? serverSongIds : event.getSongIds(Server.jp);
    const resolvedWindow = getResolvedEventTimeWindow(event, mainServer);
    const eventEndAt = resolvedWindow?.endAt ?? event.endAt[mainServer];
    let trackerData: SongCutoffData | undefined;
    const discoveryTier = normalizedTier === 'all' || normalizedTier <= 10 ? 20 : normalizedTier;
    if (!unsupported && !isMedley && songIds.length === 0 && mainServer === Server.cn &&
        event.startAt[mainServer] != null && event.startAt[mainServer] <= Date.now()) {
        trackerData = await getSongCutoffData(mainServer, selectedEventId, discoveryTier, eventEndAt)
            .catch(() => undefined);
        if (trackerData?.cutoffs && !Array.isArray(trackerData.cutoffs)) {
            songIds = Object.keys(trackerData.cutoffs).map(Number).filter(id =>
                Number.isSafeInteger(id) && id > 0 && getSongCutoffPoints(trackerData, false, id).length > 0 && new Song(id).isExist);
            event.musics = [...(event.musics ?? [])];
            event.musics[mainServer] = songIds.map(musicId => ({ musicId }));
        }
    }
    function songChoices() {
        return songIds.map(id => {
            const titles = new Song(id).musicTitle;
            return { id, title: titles?.[mainServer] || titles?.find(Boolean) || `歌曲 ${id}` };
        });
    }
    if (songIds.length > 0 && normalizedSongId !== undefined && !songIds.includes(normalizedSongId)) {
        setHint?.({ kind: 'song-choices', eventId: selectedEventId, songs: songChoices() });
        return [`错误: 活动中不存在歌曲 ${normalizedSongId}`];
    }
    if (unsupported) return suggest(Number(normalizedTier), songCutoffTiers, '歌榜');
    if (songIds.length === 0) return [`错误: 第 ${selectedEventId} 期活动没有歌曲数据`];
    if (!isMedley && normalizedSongId === undefined && songIds.length > 1) {
        const choices = songChoices();
        setHint?.({ kind: 'song-choices', eventId: selectedEventId, songs: choices });
        const songs = choices.map(({ id, title }) => `${id} ${title}`);
        const example = `${normalizedTier} ${songIds[0]} ${selectedEventId} ${Server[mainServer]}`;
        return [`第 ${selectedEventId} 期活动有多首歌曲，请选择一首查询。\n${songs.join('\n')}\n输入示例：gb ${example}\n也可输入：ycxmusic ${example}`];
    }

    const selectedSongId = isMedley ? undefined : normalizedSongId ?? songIds[0];
    const result = normalizedTier === 'all'
        ? await drawCutoffSongAll(event, mainServer, compress ?? false, selectedSongId,
            trackerData && { tier: discoveryTier, data: trackerData })
        : normalizedTier === 10
            ? await drawSongTop10(event, mainServer, compress ?? false, selectedSongId)
            : await drawCutoffSongsDetail(selectedEventId, normalizedTier, mainServer, compress ?? false, selectedSongId, event,
                discoveryTier === normalizedTier ? trackerData : undefined);
    if (result.length === 1 && typeof result[0] === 'string') suggestEvent();
    return result;
}

export { router as cutoffSongRouter }
