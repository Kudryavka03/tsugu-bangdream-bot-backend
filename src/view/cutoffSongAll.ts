import type { Canvas, Image } from 'skia-canvas';
import { canUseFlatSongCutoffs, getSongCutoffData, getSongCutoffPoints, previousSongCutoffTier, songCutoffTiers, type SongCutoffData } from '@/api/songCutoffData';
import { getSongT1History } from '@/api/songTopScoreData';
import { drawCutoffChartSongAll } from '@/components/chart/cutoffChart';
import { drawDatablock } from '@/components/dataBlock';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { drawList, line } from '@/components/list';
import { drawSongInList } from '@/components/list/song';
import { drawSongCutoffComparison } from '@/components/list/songCutoffComparison';
import { changeTimefomant } from '@/components/list/time';
import { drawTitle } from '@/components/title';
import { serverNameFullList, statusName } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import { logger } from '@/logger';
import { Cutoff } from '@/types/Cutoff';
import { Event, getResolvedEventTimeWindow } from '@/types/Event';
import { Server } from '@/types/Server';
import { Song } from '@/types/Song';

const songOverviewTiers = songCutoffTiers.filter(tier => tier <= 2000);

export async function drawCutoffSongAll(
    event: Event,
    mainServer: Server,
    compress: boolean,
    songId?: number,
    t1DataFromLookup?: SongCutoffData,
): Promise<Array<Buffer | string>> {
    const resolvedWindow = getResolvedEventTimeWindow(event, mainServer);
    const startAt = resolvedWindow?.startAt ?? event.startAt[mainServer];
    const endAt = resolvedWindow?.endAt ?? event.endAt[mainServer];
    const serverName = serverNameFullList[mainServer];
    if (startAt == null || endAt == null) return [`${serverName}没有该活动的举办时间`];
    if (Date.now() < startAt) return ['活动未开始'];

    const isMedley = event.eventType === 'medley';
    const serverSongIds = event.getSongIds(mainServer);
    const songIds = serverSongIds.length > 0 ? serverSongIds : event.getSongIds(Server.jp);
    const allowFlatCutoffs = canUseFlatSongCutoffs(event.eventType, songIds.length);
    const pointsFor = (data: SongCutoffData) => getSongCutoffPoints(data, isMedley, songId, allowFlatCutoffs);
    const t10Points = getSongCutoffData(mainServer, event.eventId, 10).then(pointsFor);
    const results = await Promise.allSettled(songOverviewTiers.map(async tier => {
        const lookup = tier === 1 ? t1DataFromLookup : undefined;
        const rawPoints = tier === 10 ? await t10Points
            : pointsFor(lookup ?? await getSongCutoffData(mainServer, event.eventId, tier));
        if (rawPoints.length === 0) return undefined;
        const history = tier === 1 ? await getSongT1History(event, mainServer, songId, rawPoints, undefined, t10Points) : undefined;
        const points = history?.points ?? rawPoints;

        const cutoff = new Cutoff(event.eventId, mainServer, tier, {
            startAt, endAt, eventType: 'song', dataSourceName: 'HHWX',
        });
        await cutoff.initFull({ cutoffs: points, dailyIncrementDivisor: 1 });
        return { cutoff, correction: history?.latestCorrection };
    }));
    const cutoffs = new Map<number, Cutoff>();
    results.forEach((result, index) => {
        const tier = songOverviewTiers[index];
        if (result.status === 'rejected') {
            logger('drawCutoffSongAll', `读取活动 ${event.eventId} 歌榜 T${tier} 失败 (${result.reason})`);
        } else if (result.value) {
            cutoffs.set(tier, result.value.cutoff);
        }
    });
    if (cutoffs.size === 0) return [`${serverName}没有该活动的歌榜档线数据`];

    const t1 = cutoffs.get(1)?.latestCutoff.ep;
    const firstTier = results[0];
    const t1Correction = firstTier.status === 'fulfilled' ? firstTier.value?.correction : undefined;
    const status = cutoffs.values().next().value.status;
    const song = songId === undefined ? undefined : new Song(songId);
    const songRow = song === undefined
        ? drawList({ key: '歌榜歌曲', text: '组曲总分' })
        : await drawSongInList(song, undefined, undefined, [mainServer]).catch(error => {
            logger('drawCutoffSongAll', `歌曲信息加载失败 (${error})`);
            const title = song.musicTitle?.[mainServer] ?? song.musicTitle?.find(Boolean);
            return drawList({ key: '歌榜歌曲', text: title ? `${songId} ${title}` : String(songId) });
        });
    const list: Array<Canvas | Image> = [songRow, line, drawList({ key: '状态', text: statusName[status] })];
    for (const tier of songOverviewTiers) {
        const cutoff = cutoffs.get(tier);
        list.push(line);
        if (!cutoff) {
            list.push(drawList({ key: `T${tier}`, text: '暂无档线数据' }));
            continue;
        }

        const { ep, time } = cutoff.latestCutoff;
        const inProgress = cutoff.status === 'in_progress';
        const rows = [`${inProgress ? '最新分数线' : '最终分数线'} ${ep}`];
        if (tier === 1 && t1Correction) rows.push(`T1 取原榜 T${t1Correction.effectiveT1Rank}`);
        if (inProgress) rows.push(`更新时间 ${changeTimefomant(time, mainServer)}`);
        list.push(drawList({ key: `T${tier}`, text: rows.join('\n') }));

        const previousTier = previousSongCutoffTier(tier);
        if (previousTier !== undefined) {
            list.push(drawSongCutoffComparison({
                current: ep,
                t1,
                previousTier,
                previous: cutoffs.get(previousTier)?.latestCutoff.ep,
            }));
        }
    }

    const eventBlock = await drawEventDatablock(event, [mainServer]).catch(error => {
        logger('drawCutoffSongAll', `活动信息加载失败 (${error})`);
        return drawDatablock({ list: [drawList({ key: '活动ID', text: String(event.eventId) })] });
    });
    const chart = await drawCutoffChartSongAll([...cutoffs.values()]);
    list.push(line, chart);
    return [await outputFinalBuffer({
        imageList: [
            await drawTitle('歌榜档线列表', serverName),
            eventBlock,
            await drawDatablock({ list }),
        ],
        useEasyBG: true,
        compress,
    })];
}
