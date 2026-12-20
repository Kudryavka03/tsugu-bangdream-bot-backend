import { canUseFlatSongCutoffs, getSongCutoffData, getSongCutoffPoints, peekSongCutoffData, previousSongCutoffTier, type SongCutoffData } from '@/api/songCutoffData';
import { getSongTopHistory, SongTopCorrection } from '@/api/songTopScoreData';
import { Event, getResolvedEventTimeWindow, hasSongRanking } from '@/types/Event';
import { Server } from '@/types/Server';
import { Song } from '@/types/Song';
import { Image, Canvas } from 'skia-canvas';
import { drawList, line, drawListMerge } from '@/components/list';
import { drawDatablock } from '@/components/dataBlock';
import { drawTitle } from '@/components/title';
import { drawSongListInListWithMoreDetailKey } from '@/components/list/song';
import { drawSongCutoffComparison } from '@/components/list/songCutoffComparison';
import { outputFinalBuffer } from '@/image/output';
import { changeTimePeriodFormat } from '@/components/list/time';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { logger } from '@/logger';
import { drawCutoffSongChart, CutoffSongChartEntry } from '@/components/chart/cutoffSongChart';

export async function drawCutoffSongsDetail(
    eventId: number,
    tier: number,
    mainServer: Server,
    compress: boolean,
    songIdFilter?: number,
    event: Event = new Event(eventId),
    tierDataFromLookup?: SongCutoffData,
): Promise<Array<Buffer | string>> {
    if (!event.isExist) {
        return ['错误: 活动不存在'];
    }

    await event.initFull();

    const isMedley = event.eventType === 'medley';
    const defaultServer = songIdFilter === undefined ? Server.jp : mainServer;
    const defaultSongs = event.getSongIds(defaultServer);
    const songIds = defaultSongs.length > 0 ? defaultSongs : event.getSongIds(defaultServer === Server.jp ? mainServer : Server.jp);
    if (!hasSongRanking(event.eventType) || songIds.length === 0) {
        return ['错误: 该活动不是歌榜活动或没有歌曲数据'];
    }
    if (isMedley && songIdFilter !== undefined) return ['错误: 组曲活动只提供整组歌榜'];
    if (songIdFilter !== undefined && !songIds.includes(songIdFilter)) return [`错误: 活动中不存在歌曲${songIdFilter}`];
    const allowFlatCutoffs = canUseFlatSongCutoffs(event.eventType, songIds.length);
    const selectedSongs = songIdFilter !== undefined ? [songIdFilter] : isMedley ? songIds.slice(0, 1) : songIds;
    const pointsFor = (data: SongCutoffData | undefined, songId: number) => getSongCutoffPoints(data, isMedley, songId, allowFlatCutoffs);
    const hasSelectedSong = (data: SongCutoffData) => selectedSongs.some(songId => pointsFor(data, songId).length > 0);
    const resolvedWindow = getResolvedEventTimeWindow(event, mainServer);
    const startAt = resolvedWindow?.startAt ?? event.startAt[mainServer];
    const endAt = resolvedWindow?.endAt ?? event.endAt[mainServer];
    const fromTopData = tier === 1 || tier === 10;
    const tierLookup = fromTopData ? undefined : tierDataFromLookup ?? await peekSongCutoffData(mainServer, eventId, tier);
    const requestedData = fromTopData ? undefined : tierDataFromLookup
        ? Promise.resolve(tierDataFromLookup) : getSongCutoffData(mainServer, eventId, tier, endAt);
    if (tierLookup && !hasSelectedSong(tierLookup) && !hasSelectedSong(await requestedData)) {
        return ['错误: 歌曲信息加载失败'];
    }

    const topHistories = Promise.all(selectedSongs.map(songId => getSongTopHistory(event, mainServer, isMedley ? undefined : songId)));
    const previousTier = previousSongCutoffTier(tier);
    const previousData = previousTier > 10
        ? getSongCutoffData(mainServer, eventId, previousTier, endAt).catch(error => {
            logger('drawCutoffSongsDetail', `读取活动 ${eventId} 歌榜 T${previousTier} 失败 (${error})`);
            return undefined;
        })
        : undefined;
    const [tierData, histories, previous] = await Promise.all([requestedData, topHistories, previousData]);
    const entries = selectedSongs.map((songId, index) => ({
        song: new Song(songId), history: histories[index],
        tierPoints: tier === 1 ? histories[index].t1 : tier === 10 ? histories[index].cutoffs : pointsFor(tierData, songId),
    }))
        .filter(entry => entry.tierPoints.length > 0);
    if (entries.length === 0) return ['错误: 歌曲信息加载失败'];

    const eventBannerPromise = drawEventDatablock(event, [mainServer]).catch(err => {
        logger('drawEventDatablock error:', err);
        return null;
    });

    const t1Score = new Map<number, number>();
    const t1Corrections = new Map<number, SongTopCorrection>();
    const tierScore = new Map<number, number>();
    const tierPrevScore = new Map<number, number>();
    const latestUpdateTime = new Map<number, number>();
    const tierFirstSameScore = new Map<number, number>();
    const chartEntries: CutoffSongChartEntry[] = [];

    for (const { song, tierPoints: tierList, history } of entries) {
        const songId = song.songId;
        const { t1: t1List, rawT1Score, latestT1Correction } = history;
        const lastTier = tierList[tierList.length - 1];
        const prevTier = [...tierList].reverse().find(point => point.ep < lastTier.ep)?.ep;
        const firstSamePointTier = tierList.find(point => point.ep === lastTier.ep)?.time;
        if (rawT1Score !== undefined) t1Score.set(songId, rawT1Score);
        if (latestT1Correction) t1Corrections.set(songId, latestT1Correction);
        tierScore.set(songId, lastTier.ep);
        tierPrevScore.set(songId, prevTier);
        latestUpdateTime.set(songId, lastTier.time);
        tierFirstSameScore.set(songId, firstSamePointTier);
        chartEntries.push({
            song,
            t1List,
            tierList,
            previousScore: (previousTier === 10 ? history.cutoffs : pointsFor(previous, songId)).at(-1)?.ep,
        });
    }
    const summaryList: Array<Image | Canvas> = [];

    summaryList.push(new Canvas(800, 30));
    summaryList.push(await drawList({ key: '活动名称', text: event.eventName[mainServer] || event.eventName[Server.jp] || '' }));

    const now = Date.now();
    const hasEnded = endAt != null && now >= endAt;
    if (!hasEnded) {
        const remainingText = endAt != null
            ? changeTimePeriodFormat(Math.max(0, endAt - now), false)
            : '未知';
        const latestTimeStamp = Math.max(...Array.from(latestUpdateTime.values(), v => v || 0));
        const updateText = latestTimeStamp > 0
            ? `${changeTimePeriodFormat(Math.max(0, now - latestTimeStamp), true)}前`
            : '未知';

        summaryList.push(line);
        summaryList.push(drawListMerge([
            await drawList({ key: '活动剩余时间', text: remainingText }),
            await drawList({ key: '更新时间', text: updateText })
        ]));
    }

    const songDataBlockPromises: Promise<Canvas>[] = [];
    let songIndex = 0;
    for (const { song, previousScore } of chartEntries) {
        const songId = song.songId;
        const latest = tierScore.get(songId);
        const prev = tierPrevScore.get(songId);
        const t1 = t1Score.get(songId);
        const correction = t1Corrections.get(songId);
        if (latest == null) {
            continue;
        }

        const incrementText = prev == null ? '+0' : `+${latest - prev}`;

        const label = `歌曲${++songIndex}`;
        songDataBlockPromises.push((async () => {
            const songDetailList: Array<Image | Canvas> = [];
            songDetailList.push(await drawSongListInListWithMoreDetailKey([song], undefined, label, [mainServer], false));
            const timeSinceSameScore = latestUpdateTime.get(songId) - tierFirstSameScore.get(songId);
            const timeTips = timeSinceSameScore > 0 ? `${changeTimePeriodFormat(timeSinceSameScore, true)}前` : '现在';
            songDetailList.push(line);
            if (tier === 1 && correction) {
                songDetailList.push(drawListMerge([
                    drawList({ key: '原 T1 分数', text: String(correction.originalT1Score) }),
                    drawList({ key: `T${correction.effectiveT1Rank} 分数（修正）`, text: String(correction.effectiveT1Score) }),
                ]));
            } else {
                songDetailList.push(await drawList({ key: '最新分数', text: `${latest} (${timeTips} ${incrementText})` }));
            }
            if (previousTier !== undefined) {
                songDetailList.push(line);
                songDetailList.push(drawSongCutoffComparison({
                    current: latest,
                    t1,
                    previousTier,
                    previous: previousScore,
                }));
            }
            if (correction) {
                songDetailList.push(drawList({
                    key: tier === 1 ? '⚠T1分数异常' : '⚠原始T1分数异常',
                    text: tier === 1 ? undefined : `T1 取原榜 T${correction.effectiveT1Rank}`,
                    RoundedRectColor: '#dc3545',
                    RoundedRectTextColor: '#ffffff',
                }));
            }
            return drawDatablock({ list: songDetailList });
        })());
    }
    const songDataBlocks = await Promise.all(songDataBlockPromises);
    if (songDataBlocks.length === 0) {
        return ['错误: 歌曲信息加载失败'];
    }

    const all: Array<Image | Canvas> = [];
    all.push(await drawTitle('查询', `歌榜 T${tier}`));
    const eventBannerCanvas = await eventBannerPromise;

    if (eventBannerCanvas) all.push(eventBannerCanvas);
    all.push(await drawDatablock({ list: summaryList }));
    all.push(...songDataBlocks);

    if (startAt != null && endAt != null && chartEntries.length > 0) {
        all.push(await drawDatablock({ list: [await drawCutoffSongChart(chartEntries, tier, startAt, endAt, mainServer, previousTier)] }));
    }

    const buffer = await outputFinalBuffer({ imageList: all, useEasyBG: true, text: 'Event', compress });
    return [buffer];
}
