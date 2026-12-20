import type { SongCutoffPoint } from '@/api/songCutoffData';
import { getTrackerTopData, TrackerTopDataPoint, TrackerTopDataUser } from '@/api/trackerTopData';
import { normalizeTimestamp } from '@/components/list/time';
import { logger } from '@/logger';
import { Event, getDefaultCutoffEventId, getResolvedEventTimeWindow } from '@/types/Event';
import { Server } from '@/types/Server';
import { evaluateSongTopScores, getSongTopReviewStart } from '@/types/songTopScoreRule';

type PlayerLevel = Pick<TrackerTopDataUser, 'uid' | 'rank'>;

interface SongRankingData {
    points: readonly TrackerTopDataPoint[];
    users: readonly PlayerLevel[];
}

export interface SongTopCorrection {
    time: number;
    originalT1Score: number;
    effectiveT1Score: number;
    effectiveT1Rank: number;
    excludedUids: ReadonlySet<number>;
}

type SongRanking = { uid: number; point: number }[];

export interface SongTopSnapshotData {
    ranking: SongRanking;
    cutoffs: SongCutoffPoint[];
    correction?: SongTopCorrection;
}

export interface SongTopHistory extends SongTopSnapshotData {
    t1: SongCutoffPoint[];
    rawT1Score?: number;
    latestT1Correction?: SongTopCorrection;
    sourceName?: string;
}

function collectSongSnapshots(points: readonly TrackerTopDataPoint[], startAt: number, now: number) {
    const snapshots = new Map<number, Map<number, number>>();
    for (const point of points) {
        if (!point) continue;
        const time = normalizeTimestamp(point.time);
        const uid = Number(point.uid);
        const score = Number(point.value);
        if (!Number.isFinite(time) || time < startAt || time > now ||
            !Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(score) || score <= 0) continue;
        let snapshot = snapshots.get(time);
        if (!snapshot) {
            snapshot = new Map();
            snapshots.set(time, snapshot);
        }
        snapshot.set(uid, Math.max(score, snapshot.get(uid) ?? 0));
    }
    return snapshots;
}

function getPlayerLevels(users: readonly PlayerLevel[]) {
    return new Map(users.filter(Boolean).map(user => [Number(user.uid), Number(user.rank)]));
}

function rankSongSnapshot(snapshot: ReadonlyMap<number, number>): SongRanking {
    return Array.from(snapshot, ([uid, point]) => ({ uid, point }))
        .sort((a, b) => b.point - a.point)
        .slice(0, 10);
}

function evaluateSongSnapshot(
    time: number,
    ranking: SongRanking,
    levels: ReadonlyMap<number, number>,
    startAt: number | null | undefined,
    endAt: number | null | undefined,
): SongTopCorrection | undefined {
    const result = evaluateSongTopScores(
        ranking.map(({ uid, point }) => ({ score: point, level: levels.get(uid) })),
        startAt, endAt, time,
    );
    if (result?.lastFlaggedRank === undefined) return;
    return {
        time,
        originalT1Score: ranking[0].point,
        effectiveT1Score: result.effectiveT1Score,
        effectiveT1Rank: result.effectiveT1Rank,
        excludedUids: new Set(ranking.slice(0, result.lastFlaggedRank).map(({ uid }) => uid)),
    };
}

export function buildSongTopHistory(
    event: Event,
    server: Server,
    data: SongRankingData | undefined,
    now: number = Date.now(),
): SongTopHistory {
    const t1: SongCutoffPoint[] = [];
    const cutoffs: SongCutoffPoint[] = [];
    let ranking: SongRanking = [];
    if (!data) return { t1, cutoffs, ranking };
    const window = getResolvedEventTimeWindow(event, server);
    const startAt = window?.startAt ?? event.startAt[server];
    const endAt = window?.endAt ?? event.endAt[server];
    const snapshots = [...collectSongSnapshots(data.points, startAt ?? 0, now)].sort(([a], [b]) => a - b);
    let latestComplete: number | undefined;
    for (const [time, players] of snapshots) {
        if (players.size >= 10) latestComplete = time;
    }
    const nextMinute = Math.ceil(endAt / 60_000) * 60_000;
    const closingBoundary = nextMinute - endAt <= 1000 ? nextMinute : endAt;
    const reviewStart = latestComplete !== undefined && latestComplete <= closingBoundary + 1000 &&
        getDefaultCutoffEventId(server, now) === event.eventId ? getSongTopReviewStart(startAt, endAt) : undefined;
    const levels = reviewStart === undefined ? undefined : getPlayerLevels(data.users);
    let correction: SongTopCorrection | undefined;
    let latestT1Correction: SongTopCorrection | undefined;
    let rawT1Score: number | undefined;
    for (const [time, snapshot] of snapshots) {
        const ranked = rankSongSnapshot(snapshot);
        const complete = ranked.length === 10;
        const reviewed = complete && reviewStart !== undefined && time >= reviewStart
            ? evaluateSongSnapshot(time, ranked, levels!, startAt, endAt) : undefined;
        rawT1Score = ranked[0].point;
        latestT1Correction = reviewed;
        t1.push({ time, ep: reviewed?.effectiveT1Score ?? rawT1Score });
        if (complete) {
            cutoffs.push({ time, ep: ranked[9].point });
            ranking = ranked;
            correction = reviewed;
        }
    }
    return { t1, rawT1Score, latestT1Correction, cutoffs, ranking, correction };
}

export async function getSongTopHistory(event: Event, server: Server, songId?: number): Promise<SongTopHistory> {
    const window = getResolvedEventTimeWindow(event, server);
    const endAt = window?.endAt ?? event.endAt?.[server];
    const data = await getTrackerTopData({ server, eventId: event.eventId, type: 'song', songId, endAt }).catch(error => {
        logger('getSongTopHistory', '读取歌榜前十失败 (' + error + ')');
        return null;
    });
    const history = buildSongTopHistory(event, server, data ? { points: data.points ?? [], users: data.users ?? [] } : undefined);
    if (data?.sourceName) history.sourceName = data.sourceName;
    return history;
}
