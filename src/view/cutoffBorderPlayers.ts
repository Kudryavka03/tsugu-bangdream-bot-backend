import { Canvas, Image } from 'skia-canvas';
import {
    getCutoffBorderOverviewData,
    getCutoffBorderPlayersData,
} from '@/api/cutoffDataSource';
import type {
    LatestBorderUser,
    LatestRawSingleSnapshot,
    LatestRawSongEntry,
} from '@/api/cutoffManagerData';
import { drawDatablock } from '@/components/dataBlock';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { drawMonthlyRankingDatablock } from '@/components/dataBlock/monthlyRanking';
import { drawList, line } from '@/components/list';
import { drawPlayerRankingInList } from '@/components/list/playerRanking';
import { drawSongInList } from '@/components/list/song';
import { changeTimefomant } from '@/components/list/time';
import { drawTips } from '@/components/tips';
import { drawTitle } from '@/components/title';
import { getCutoffManagerUrl, serverNameFullList } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import { Event } from '@/types/Event';
import { MonthlyRanking } from '@/types/MonthlyRanking';
import { Server } from '@/types/Server';
import { Song } from '@/types/Song';

export type CutoffBorderQueryType = 'event' | 'song' | 'monthly' | 'all';

export interface DrawCutoffBorderOptions {
    server: Server;
    type?: CutoffBorderQueryType;
    eventId?: number;
    songId?: number;
    songIndex?: number;
    tier?: number;
    includeTop10?: boolean;
    compress?: boolean;
}

function selectDisplayUsers(
    topUsers: LatestBorderUser[],
    borderUsers: LatestBorderUser[],
    opts: { tier?: number; includeTop10?: boolean },
): LatestBorderUser[] {
    if (opts.tier !== undefined) {
        const fromBorder = borderUsers.filter((u) => u.ranking === opts.tier);
        const fromTop = topUsers.filter((u) => u.ranking === opts.tier);
        return fromBorder.length ? fromBorder : fromTop;
    }
    if (opts.includeTop10) {
        const combined = [...topUsers, ...borderUsers];
        combined.sort((a, b) => a.ranking - b.ranking || b.point - a.point);
        const dedup = new Map<string, LatestBorderUser>();
        for (const u of combined) {
            dedup.set(`${u.ranking}:${u.uid}`, u);
        }
        return [...dedup.values()];
    }
    if (borderUsers.length > 0) {
        return borderUsers.slice().sort((a, b) => a.ranking - b.ranking);
    }
    // Story events have no borderUsers in the game schema; fall back to Top10
    return topUsers.slice().sort((a, b) => a.ranking - b.ranking);
}

async function renderUserRows(users: LatestBorderUser[], server: Server): Promise<Canvas[]> {
    const out: Canvas[] = [];
    for (let i = 0; i < users.length; i++) {
        const u = users[i];
        const bg = i % 2 === 0 ? 'white' : '#f1f1f1';
        try {
            const canvas = await drawPlayerRankingInList(
                {
                    uid: u.uid,
                    name: u.name,
                    introduction: u.introduction,
                    rank: u.rank,
                    sid: u.sid,
                    strained: u.strained,
                    degrees: Array.isArray(u.degrees) ? u.degrees : [],
                    ranking: u.ranking,
                    currentPt: u.point,
                },
                bg,
                server,
                800,
                110,
                undefined,
                { scale: 1 },
            );
            if (canvas) out.push(canvas);
        } catch {
            out.push(
                drawList({
                    key: `#${u.ranking}`,
                    text: `${u.name || '-'} (UID ${u.uid} / Lv.${u.rank}) · ${u.point} 分`,
                }),
            );
        }
    }
    return out;
}

export function orderSongsForEvent(
    songs: LatestRawSongEntry[],
    eventId: number,
    server: Server,
): LatestRawSongEntry[] {
    if (songs.length <= 1) return songs.slice();
    let canonicalOrder: number[] = [];
    try {
        const ev = new Event(eventId);
        if (ev.isExist) {
            const srvSongs = ev.getSongIds(server);
            canonicalOrder = srvSongs.length > 0 ? srvSongs : ev.getSongIds(Server.jp);
        }
    } catch {
        canonicalOrder = [];
    }
    const orderIndex = new Map<number, number>();
    canonicalOrder.forEach((id, idx) => {
        if (!orderIndex.has(id)) orderIndex.set(id, idx);
    });
    return songs.slice().sort((a, b) => {
        const ia = orderIndex.has(a.musicId) ? orderIndex.get(a.musicId)! : Number.MAX_SAFE_INTEGER;
        const ib = orderIndex.has(b.musicId) ? orderIndex.get(b.musicId)! : Number.MAX_SAFE_INTEGER;
        if (ia !== ib) return ia - ib;
        return a.musicId - b.musicId;
    });
}

export function selectSingleSong(
    orderedSongs: LatestRawSongEntry[],
    opts: { songId?: number; songIndex?: number },
): { entry: LatestRawSongEntry; selectedIndex: number; total: number; didFallback: boolean } | null {
    if (orderedSongs.length === 0) return null;
    if (opts.songId !== undefined) {
        const idx = orderedSongs.findIndex((s) => s.musicId === opts.songId);
        if (idx >= 0) {
            return { entry: orderedSongs[idx], selectedIndex: idx + 1, total: orderedSongs.length, didFallback: false };
        }
        return { entry: orderedSongs[0], selectedIndex: 1, total: orderedSongs.length, didFallback: true };
    }
    const requested = opts.songIndex !== undefined && opts.songIndex >= 1 ? opts.songIndex : 1;
    if (requested <= orderedSongs.length) {
        return {
            entry: orderedSongs[requested - 1],
            selectedIndex: requested,
            total: orderedSongs.length,
            didFallback: false,
        };
    }
    return {
        entry: orderedSongs[0],
        selectedIndex: 1,
        total: orderedSongs.length,
        didFallback: true,
    };
}

async function renderSingleSnapshotBlock(
    snap: LatestRawSingleSnapshot,
    server: Server,
    opts: { tier?: number; includeTop10?: boolean },
): Promise<Canvas> {
    const rows = selectDisplayUsers(snap.topUsers, snap.borderUsers, opts);
    const list: Array<Image | Canvas> = rows.length
        ? await renderUserRows(rows, server)
        : [drawList({ text: '暂无玩家记录' })];
    return drawDatablock({ list, topLeftText: '档线' });
}

async function renderSingleSongBlock(
    songEntry: LatestRawSongEntry,
    server: Server,
    opts: { tier?: number; includeTop10?: boolean },
): Promise<Canvas> {
    const list: Array<Image | Canvas> = [];
    if (songEntry.isMedley || songEntry.musicId === 0) {
        list.push(drawList({ key: '歌榜歌曲', text: '组曲总分 (Medley)' }));
    } else {
        let songDrawn = false;
        try {
            const song = new Song(songEntry.musicId);
            if (song.isExist) {
                list.push(await drawSongInList(song, undefined, undefined, [server]));
                songDrawn = true;
            }
        } catch {
            songDrawn = false;
        }
        if (!songDrawn) {
            list.push(drawList({ key: '歌榜歌曲', text: `${songEntry.musicId}` }));
        }
    }

    const rows = selectDisplayUsers(songEntry.topUsers, songEntry.borderUsers, opts);
    list.push(line);
    if (!rows.length) {
        list.push(drawList({ text: '暂无玩家记录' }));
    } else {
        list.push(...(await renderUserRows(rows, server)));
    }
    return drawDatablock({ list, topLeftText: '档线' });
}

async function buildEventInfoBlock(
    eventId: number | undefined,
    fallbackName: string | undefined,
    server: Server,
): Promise<Canvas | null> {
    if (!eventId) return null;
    try {
        const ev = new Event(eventId);
        if (ev.isExist) {
            return await drawEventDatablock(ev, [server]);
        }
    } catch {
        // Fall through to text card
    }
    return drawDatablock({
        list: [drawList({ text: `${fallbackName || `活动 #${eventId}`}   ID: ${eventId}` })],
    });
}

async function buildMonthlyInfoBlock(
    monthlyId: number | undefined,
    fallbackName: string | undefined,
    server: Server,
): Promise<Canvas | null> {
    if (!monthlyId) return null;
    try {
        const mr = new MonthlyRanking(monthlyId);
        if (mr.isExist) {
            return await drawMonthlyRankingDatablock(mr, [server]);
        }
    } catch {
        // Fall through to text card
    }
    return drawDatablock({
        list: [drawList({ text: `ID: ${monthlyId} / ${fallbackName || `月榜 #${monthlyId}`}` })],
    });
}

function formatMissingTierMessage(tier: number, availableTiers?: number[]): string {
    const clean = Array.isArray(availableTiers)
        ? [...new Set(availableTiers.filter((t) => Number.isFinite(t) && t > 0))].sort((a, b) => a - b)
        : [];
    if (clean.length > 0) {
        return `国服暂无 T${tier} 档位玩家记录（当前可用档位：${clean.join(', ')}）`;
    }
    return `国服暂无 T${tier} 档位玩家记录`;
}

export async function drawCutoffBorderPlayers(options: DrawCutoffBorderOptions): Promise<Array<Buffer | string>> {
    const server = options.server;
    const type: CutoffBorderQueryType = options.type ?? 'event';
    const compress = options.compress !== false;
    const serverName = serverNameFullList[server] ?? `Server ${server}`;
    if (server !== Server.cn) {
        return [`错误: 查档位功能为国服专属（自建数据源），暂不支持${serverName}`];
    }
    const rowOpts = { tier: options.tier, includeTop10: options.includeTop10 };
    const hasCm = Boolean(getCutoffManagerUrl());

    if (type === 'all') {
        let ovRes;
        try {
            ovRes = await getCutoffBorderOverviewData({ server, includeRaw: false });
        } catch {
            return ['错误: 国服自建数据源暂时不可用，请稍后重试'];
        }
        const overview = ovRes?.data;
        if (!overview || (!overview.event && !overview.song && !overview.monthly)) {
            return [
                hasCm
                    ? `${serverName} 暂无最新档线快照`
                    : `${serverName} 未配置 CUTOFF_MANAGER_URL，无法查询最新档线快照`,
            ];
        }
        const imageList: Array<Image | Canvas> = [await drawTitle('查档线', serverName)];
        const infoEventId = overview.event?.eventId ?? overview.song?.eventId;
        const infoName = overview.event?.eventName ?? overview.song?.eventName;
        const evBlock = await buildEventInfoBlock(infoEventId, infoName, server);
        if (evBlock) imageList.push(evBlock);
        const timestamps: number[] = [];
        if (overview.event) {
            imageList.push(await renderSingleSnapshotBlock(overview.event, server, rowOpts));
            timestamps.push(overview.event.fetchedAt);
        }
        if (overview.song && overview.song.songs.length) {
            const ordered = orderSongsForEvent(overview.song.songs, overview.song.eventId, server);
            const picked = selectSingleSong(ordered, { songId: options.songId, songIndex: options.songIndex });
            if (picked) {
                imageList.push(await renderSingleSongBlock(picked.entry, server, rowOpts));
                timestamps.push(picked.entry.fetchedAt);
            }
        }
        if (overview.monthly) {
            const mrBlock = await buildMonthlyInfoBlock(overview.monthly.eventId, overview.monthly.eventName, server);
            if (mrBlock) imageList.push(mrBlock);
            imageList.push(await renderSingleSnapshotBlock(overview.monthly, server, rowOpts));
            timestamps.push(overview.monthly.fetchedAt);
        }
        const latestTs = timestamps.length ? Math.max(...timestamps) : Date.now();
        imageList.push(await drawTips({ text: `采样时间：${changeTimefomant(latestTs, server)}` }));
        return [
            await outputFinalBuffer({
                imageList,
                useEasyBG: true,
                text: 'Cutoff Border Players',
                compress,
            }),
        ];
    }

    if (type === 'event') {
        let fetched;
        try {
            fetched = await getCutoffBorderPlayersData({
                server,
                type: 'event',
                eventId: options.eventId,
                tier: options.tier,
                includeRaw: false,
            });
        } catch {
            return ['错误: 国服自建数据源暂时不可用，请稍后重试'];
        }
        const res = fetched?.data;
        if (!res || res.type !== 'event') {
            return [
                hasCm
                    ? `${serverName} 暂无最新活动档线快照`
                    : `${serverName} 未配置 CUTOFF_MANAGER_URL，无法查询活动档线快照`,
            ];
        }
        if (options.tier !== undefined && selectDisplayUsers(res.topUsers, res.borderUsers, rowOpts).length === 0) {
            return [formatMissingTierMessage(options.tier, res.tiers)];
        }
        const imageList: Array<Image | Canvas> = [await drawTitle('活动档线', serverName)];
        const infoBlock = await buildEventInfoBlock(res.eventId, res.eventName, server);
        if (infoBlock) imageList.push(infoBlock);
        imageList.push(await renderSingleSnapshotBlock(res, server, rowOpts));
        imageList.push(await drawTips({ text: `采样时间：${changeTimefomant(res.fetchedAt, server)}` }));
        return [
            await outputFinalBuffer({
                imageList,
                useEasyBG: true,
                text: 'Cutoff Border Players',
                compress,
            }),
        ];
    }

    if (type === 'song') {
        let fetched;
        try {
            fetched = await getCutoffBorderPlayersData({
                server,
                type: 'song',
                eventId: options.eventId,
                // Do not pass songId filter when falling back by index or songId so backend can auto-fallback to song 1
                songId: undefined,
                tier: options.tier,
                includeRaw: false,
            });
        } catch {
            return ['错误: 国服自建数据源暂时不可用，请稍后重试'];
        }
        const res = fetched?.data;
        if (!res || res.type !== 'song' || !res.songs.length) {
            return [
                hasCm
                    ? `${serverName} 暂无最新歌榜档线快照`
                    : `${serverName} 未配置 CUTOFF_MANAGER_URL，无法查询歌榜档线快照`,
            ];
        }
        const ordered = orderSongsForEvent(res.songs, res.eventId, server);
        const picked = selectSingleSong(ordered, {
            songId: options.songId,
            songIndex: options.songIndex,
        });
        if (!picked) {
            return [`${serverName} 暂无最新歌榜档线快照`];
        }
        if (options.tier !== undefined && selectDisplayUsers(picked.entry.topUsers, picked.entry.borderUsers, rowOpts).length === 0) {
            return [formatMissingTierMessage(options.tier, picked.entry.tiers)];
        }

        const imageList: Array<Image | Canvas> = [await drawTitle('歌榜档线', serverName)];
        const infoBlock = await buildEventInfoBlock(res.eventId, res.eventName, server);
        if (infoBlock) imageList.push(infoBlock);
        imageList.push(await renderSingleSongBlock(picked.entry, server, rowOpts));

        const tipsLines = [`采样时间：${changeTimefomant(picked.entry.fetchedAt, server)}`];
        if (picked.didFallback) {
            tipsLines.push(`该活动仅有 ${picked.total} 个歌榜，已自动显示第 1 首`);
        } else if (picked.total > 1) {
            tipsLines.push(`当前显示第 ${picked.selectedIndex}/${picked.total} 首曲目（可用 查歌榜档线 1~${picked.total} 切换）`);
        }
        imageList.push(await drawTips({ text: tipsLines.join('\n') }));

        return [
            await outputFinalBuffer({
                imageList,
                useEasyBG: true,
                text: 'Cutoff Border Players',
                compress,
            }),
        ];
    }

    // type === 'monthly'
    let fetched;
    try {
        fetched = await getCutoffBorderPlayersData({
            server,
            type: 'monthly',
            eventId: options.eventId,
            tier: options.tier,
            includeRaw: false,
        });
    } catch {
        return ['错误: 国服自建数据源暂时不可用，请稍后重试'];
    }
    const res = fetched?.data;
    if (!res || res.type !== 'monthly') {
        return [
            hasCm
                ? `${serverName} 暂无最新月榜档线快照`
                : `${serverName} 未配置 CUTOFF_MANAGER_URL，无法查询月榜档线快照`,
        ];
    }
    if (options.tier !== undefined && selectDisplayUsers(res.topUsers, res.borderUsers, rowOpts).length === 0) {
        return [formatMissingTierMessage(options.tier, res.tiers)];
    }
    const imageList: Array<Image | Canvas> = [await drawTitle('月榜档线', serverName)];
    const mrBlock = await buildMonthlyInfoBlock(res.eventId, res.eventName, server);
    if (mrBlock) imageList.push(mrBlock);
    imageList.push(await renderSingleSnapshotBlock(res, server, rowOpts));
    imageList.push(await drawTips({ text: `采样时间：${changeTimefomant(res.fetchedAt, server)}` }));
    return [
        await outputFinalBuffer({
            imageList,
            useEasyBG: true,
            text: 'Cutoff Border Players',
            compress,
        }),
    ];
}
