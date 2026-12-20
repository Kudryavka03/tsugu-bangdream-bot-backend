import { getTrackerTopData, TrackerTopDataType } from '@/api/trackerTopData';
import { buildLttbSeriesFromTimeline, MAX_CHART_POINTS_PER_DATASET } from '@/components/chart_Timeline';
import { normalizeTimestamp } from '@/components/list/time';
import { Server } from '@/types/Server';

export type TrackerTopPoint = {
    time: number;
    uid: number;
    value: number;
};

export type TrackerTopUser = {
    uid: number;
    name: string;
    introduction: string;
    rank: number;
    sid: number;
    strained: number;
    degrees: number[];
    ranking: number;
    currentPt: number;
};

export type TrackerTop10Options = {
    eventId: number;
    server: Server;
    type: TrackerTopDataType;
    songId?: number;
    startAt?: number;
    endAt?: number;
};

export interface PlayerTimePoint {
    time: number;
    value: number;
}

export interface TopTierHistoryResult {
    cutoffs: { time: number, ep: number }[];
    latestRanking: { uid: number, point: number }[];
}

export interface TopPointsIndex {
    pointsByUid: Map<number, PlayerTimePoint[]>;
    uniqueRawTimes: number[];
    uniqueNormalizedTimes: number[];
    history: TopTierHistoryResult;
}

/** Build a tier cutoff series from the complete ranking snapshots. */
export function getTopTierCutoffs(
    points: readonly TrackerTopPoint[],
    tier = 10,
): { time: number, ep: number }[] {
    return getTopTierHistory(points, tier).cutoffs;
}

function getTopTierHistoryFallback(points: readonly TrackerTopPoint[], tier: number): TopTierHistoryResult {
    const snapshots = new Map<number, Map<number, number>>();
    for (const point of points) {
        if (point?.time == null || point.uid == null || point.value == null) continue;
        const time = Number(point.time);
        const uid = Number(point.uid);
        const value = Number(point.value);
        if (!Number.isFinite(time) || !Number.isSafeInteger(uid) || uid < 1 || !Number.isFinite(value) || value < 0) continue;

        let scores = snapshots.get(time);
        if (!scores) {
            scores = new Map();
            snapshots.set(time, scores);
        }
        scores.set(uid, value);
    }

    const cutoffs: { time: number, ep: number }[] = [];
    let latestTime = -Infinity;
    let latestScores: Map<number, number> | undefined;
    for (const [time, scores] of snapshots) {
        if (scores.size < tier) continue;
        const ranking = [...scores.values()].sort((a, b) => b - a);
        cutoffs.push({ time, ep: ranking[tier - 1] });
        if (time > latestTime) {
            latestTime = time;
            latestScores = scores;
        }
    }
    const latestRanking = Array.from(latestScores ?? [], ([uid, point]) => ({ uid, point }))
        .sort((a, b) => b.point - a.point)
        .slice(0, tier);
    return { cutoffs: cutoffs.sort((a, b) => a.time - b.time), latestRanking };
}

class ContiguousTierAccumulator {
    private readonly tier: number;
    private hasCurrent = false;
    private curTime = -Infinity;
    private ordered = true;
    private groupUids: number[] = [];
    private groupVals: number[] = [];
    private sortScratch: number[] = [];
    private latestUids: number[] = [];
    private latestVals: number[] = [];
    readonly cutoffs: { time: number, ep: number }[] = [];

    constructor(tier: number) {
        this.tier = tier;
    }

    get isOrdered(): boolean {
        return this.ordered;
    }

    add(time: number, uid: number, value: number): boolean {
        if (!this.ordered) return false;
        if (this.hasCurrent && time !== this.curTime) {
            if (time < this.curTime) {
                this.ordered = false;
                return false;
            }
            this.flushGroup();
            this.curTime = time;
        } else if (!this.hasCurrent) {
            this.hasCurrent = true;
            this.curTime = time;
        }
        let found = -1;
        for (let i = 0; i < this.groupUids.length; i++) {
            if (this.groupUids[i] === uid) {
                found = i;
                break;
            }
        }
        if (found >= 0) {
            this.groupVals[found] = value;
        } else {
            this.groupUids.push(uid);
            this.groupVals.push(value);
        }
        return true;
    }

    private flushGroup(): void {
        const count = this.groupVals.length;
        if (count >= this.tier) {
            this.sortScratch.length = count;
            for (let i = 0; i < count; i++) {
                this.sortScratch[i] = this.groupVals[i];
            }
            this.sortScratch.sort((a, b) => b - a);
            this.cutoffs.push({ time: this.curTime, ep: this.sortScratch[this.tier - 1] });
            this.latestUids = this.groupUids.slice();
            this.latestVals = this.groupVals.slice();
        }
        this.groupUids.length = 0;
        this.groupVals.length = 0;
    }

    finish(): TopTierHistoryResult | null {
        if (!this.ordered) return null;
        if (this.hasCurrent) {
            this.flushGroup();
        }
        const pairs: { uid: number, point: number }[] = new Array(this.latestUids.length);
        for (let i = 0; i < this.latestUids.length; i++) {
            pairs[i] = { uid: this.latestUids[i], point: this.latestVals[i] };
        }
        pairs.sort((a, b) => b.point - a.point);
        return {
            cutoffs: this.cutoffs,
            latestRanking: pairs.slice(0, this.tier),
        };
    }
}

export function getTopTierHistory(points: readonly TrackerTopPoint[], tier = 10): TopTierHistoryResult {
    if (!Number.isSafeInteger(tier) || tier < 1) return { cutoffs: [], latestRanking: [] };

    const acc = new ContiguousTierAccumulator(tier);
    for (let i = 0; i < points.length; i++) {
        const point = points[i];
        if (point?.time == null || point.uid == null || point.value == null) continue;
        const time = Number(point.time);
        const uid = Number(point.uid);
        const value = Number(point.value);
        if (!Number.isFinite(time) || !Number.isSafeInteger(uid) || uid < 1 || !Number.isFinite(value) || value < 0) continue;
        if (!acc.add(time, uid, value)) {
            return getTopTierHistoryFallback(points, tier);
        }
    }
    return acc.finish() ?? getTopTierHistoryFallback(points, tier);
}

/** Single-pass index over raw Top points: groups by uid, tracks unique timestamps, and extracts tier history. */
export function buildTopPointsIndex(points: readonly TrackerTopPoint[], tier = 10): TopPointsIndex {
    const pointsByUid = new Map<number, PlayerTimePoint[]>();
    const lastTimeByUid = new Map<number, number>();
    const unsortedUids = new Set<number>();
    const uniqueRawTimes: number[] = [];
    let lastRawTime = -Infinity;
    let rawTimesOrdered = true;
    let allMs = true;
    const validHistoryTier = Number.isSafeInteger(tier) && tier >= 1;
    const tierAcc = validHistoryTier ? new ContiguousTierAccumulator(tier) : null;

    for (let i = 0; i < points.length; i++) {
        const point = points[i];
        if (!point || point.time == null || point.uid == null || point.value == null) continue;
        const time = Number(point.time);
        const uid = Number(point.uid);
        const value = Number(point.value);
        if (!Number.isFinite(time) || !Number.isFinite(uid) || !Number.isFinite(value)) continue;

        if (time < 1e12) allMs = false;

        if (rawTimesOrdered) {
            if (time > lastRawTime) {
                uniqueRawTimes.push(time);
                lastRawTime = time;
            } else if (time < lastRawTime) {
                rawTimesOrdered = false;
            }
        }

        let userArr = pointsByUid.get(uid);
        if (!userArr) {
            userArr = [];
            pointsByUid.set(uid, userArr);
            lastTimeByUid.set(uid, time);
        } else {
            const prevTime = lastTimeByUid.get(uid)!;
            if (time < prevTime) {
                unsortedUids.add(uid);
            } else {
                lastTimeByUid.set(uid, time);
            }
        }
        userArr.push({ time, value });

        if (tierAcc && tierAcc.isOrdered && Number.isSafeInteger(uid) && uid >= 1 && value >= 0) {
            tierAcc.add(time, uid, value);
        }
    }

    for (const uid of unsortedUids) {
        pointsByUid.get(uid)!.sort((a, b) => a.time - b.time);
    }

    let finalRawTimes = uniqueRawTimes;
    if (!rawTimesOrdered) {
        const timeSet = new Set<number>();
        for (let i = 0; i < points.length; i++) {
            const point = points[i];
            if (!point || point.time == null || point.uid == null || point.value == null) continue;
            const time = Number(point.time);
            const uid = Number(point.uid);
            const value = Number(point.value);
            if (!Number.isFinite(time) || !Number.isFinite(uid) || !Number.isFinite(value)) continue;
            timeSet.add(time);
        }
        finalRawTimes = Array.from(timeSet).sort((a, b) => a - b);
    }

    let uniqueNormalizedTimes = finalRawTimes;
    if (!allMs && finalRawTimes.length > 0) {
        const mapped = new Array<number>(finalRawTimes.length);
        for (let i = 0; i < finalRawTimes.length; i++) {
            mapped[i] = normalizeTimestamp(finalRawTimes[i]);
        }
        mapped.sort((a, b) => a - b);
        const deduped: number[] = [mapped[0]];
        for (let i = 1; i < mapped.length; i++) {
            if (mapped[i] !== mapped[i - 1]) deduped.push(mapped[i]);
        }
        uniqueNormalizedTimes = deduped;
    }

    const history = validHistoryTier
        ? (tierAcc!.finish() ?? getTopTierHistoryFallback(points, tier))
        : { cutoffs: [], latestRanking: [] };

    return {
        pointsByUid,
        uniqueRawTimes: finalRawTimes,
        uniqueNormalizedTimes,
        history,
    };
}

/** Build a player's full snapshot timeline (with -1 for absent ticks) without rescanning all points. */
export function buildPlayerSnapshotTimeline(
    index: TopPointsIndex,
    uid: number,
    order: 'asc' | 'desc' = 'asc',
    normalizeTime = true,
): PlayerTimePoint[] {
    const times = normalizeTime ? index.uniqueNormalizedTimes : index.uniqueRawTimes;
    const m = times.length;
    if (m === 0) return [];

    const rawUserPts = index.pointsByUid.get(uid);
    const asc = order === 'asc';
    const out = new Array<PlayerTimePoint>(m);

    if (!rawUserPts || rawUserPts.length === 0) {
        for (let i = 0; i < m; i++) {
            out[asc ? i : (m - 1 - i)] = { time: times[i], value: -1 };
        }
        return out;
    }

    let pts = rawUserPts;
    if (normalizeTime) {
        let alreadyNormalizedOrdered = true;
        let prev = -Infinity;
        for (let k = 0; k < rawUserPts.length; k++) {
            const rawT = rawUserPts[k].time;
            if (rawT < 1e12 || rawT < prev) {
                alreadyNormalizedOrdered = false;
                break;
            }
            prev = rawT;
        }
        if (!alreadyNormalizedOrdered) {
            pts = rawUserPts
                .map(p => ({ time: normalizeTimestamp(p.time), value: p.value }))
                .sort((a, b) => a.time - b.time);
        }
    }

    const n = pts.length;
    let j = 0;
    for (let i = 0; i < m; i++) {
        const t = times[i];
        while (j < n && pts[j].time < t) j++;
        let val = -1;
        if (j < n && pts[j].time === t) {
            while (j + 1 < n && pts[j + 1].time === t) j++;
            val = pts[j].value;
            j++;
        }
        out[asc ? i : (m - 1 - i)] = { time: t, value: val };
    }
    return out;
}

/** HHWX topdata representation used by the monthly and song T10 pages. */
export class TrackerTop10 {
    eventId: number;
    server: Server;
    type: TrackerTopDataType;
    songId?: number;
    startAt: number;
    endAt: number;
    status: 'not_start' | 'in_progress' | 'ended';
    isInitfull = false;
    isExist = true;
    dataSourceName = 'HHWX';
    points: TrackerTopPoint[] = [];
    users: TrackerTopUser[] = [];
    private pointsIndex?: TopPointsIndex;
    private indexedPointsRef?: TrackerTopPoint[];
    private userByUid?: Map<number, TrackerTopUser>;
    private indexedUsersRef?: TrackerTopUser[];

    constructor(options: TrackerTop10Options) {
        this.eventId = options.eventId;
        this.server = options.server;
        this.type = options.type;
        this.songId = options.songId;
        this.startAt = options.startAt ?? 0;
        this.endAt = options.endAt ?? 0;
        this.status = this.getStatus();
    }

    private getStatus(): 'not_start' | 'in_progress' | 'ended' {
        const time = Date.now();
        if (this.startAt && time < this.startAt) return 'not_start';
        if (this.endAt && time > this.endAt) return 'ended';
        return 'in_progress';
    }

    async initFull(): Promise<void> {
        if (this.isInitfull || !this.isExist) return;

        const result = await getTrackerTopData({
            server: this.server,
            eventId: this.eventId,
            type: this.type,
            songId: this.songId,
            endAt: this.endAt || undefined,
        });
        if (!result) {
            this.isExist = false;
            return;
        }
        this.dataSourceName = result.sourceName ?? 'HHWX';

        const rawPoints = result.points ?? [];
        const pts: TrackerTopPoint[] = [];
        let prevTime = -Infinity;
        let needsSort = false;
        for (let i = 0; i < rawPoints.length; i++) {
            const point = rawPoints[i];
            if (!point || point.uid == undefined || point.value == undefined) continue;
            const time = normalizeTimestamp(point.time);
            const uid = Number(point.uid);
            const value = Number(point.value);
            if (!Number.isFinite(time) || !Number.isFinite(uid) || !Number.isFinite(value)) continue;
            if (time < prevTime) needsSort = true;
            prevTime = time;
            pts.push({ time, uid, value });
        }
        if (needsSort) {
            pts.sort((a, b) => a.time - b.time);
        }
        this.points = pts;
        this.users = (result.users ?? [])
            .filter(user => user && user.uid != undefined)
            .map(user => ({
                uid: Number(user.uid),
                name: user.name ?? '',
                introduction: user.introduction ?? '',
                rank: Number(user.rank ?? 0),
                sid: Number(user.sid ?? 0),
                strained: Number(user.strained ?? 0),
                degrees: Array.isArray(user.degrees) ? user.degrees.map(Number) : [],
                ranking: 0,
                currentPt: 0,
            }));

        if (this.points.length === 0 || this.users.length === 0) {
            this.isExist = false;
            return;
        }

        if (!this.startAt) this.startAt = this.points[0].time;
        if (!this.endAt) this.endAt = this.points[this.points.length - 1].time;
        this.status = this.getStatus();

        const idx = this.ensurePointsIndex()!;
        const userMap = this.ensureUsersIndex()!;
        const latestRanking = idx.history.latestRanking;
        if (latestRanking.length < 10) {
            this.isExist = false;
            return;
        }
        for (let j = 0; j < latestRanking.length; j++) {
            const u = userMap.get(latestRanking[j].uid);
            if (u) {
                u.ranking = j + 1;
                u.currentPt = latestRanking[j].point;
            }
        }
        this.isInitfull = true;
    }

    private ensurePointsIndex(): TopPointsIndex | undefined {
        if (!this.points || this.points.length === 0) return undefined;
        if (!this.pointsIndex || this.indexedPointsRef !== this.points) {
            this.pointsIndex = buildTopPointsIndex(this.points, 10);
            this.indexedPointsRef = this.points;
        }
        return this.pointsIndex;
    }

    private ensureUsersIndex(): Map<number, TrackerTopUser> | undefined {
        if (!this.users) return undefined;
        if (!this.userByUid || this.indexedUsersRef !== this.users) {
            this.userByUid = new Map();
            for (let i = 0; i < this.users.length; i++) {
                this.userByUid.set(this.users[i].uid, this.users[i]);
            }
            this.indexedUsersRef = this.users;
        }
        return this.userByUid;
    }

    getTopTierHistory(tier = 10): TopTierHistoryResult {
        if (tier === 10) {
            return this.ensurePointsIndex()?.history ?? { cutoffs: [], latestRanking: [] };
        }
        return getTopTierHistory(this.points, tier);
    }

    getTopTierCutoffs(tier = 10): { time: number, ep: number }[] {
        return this.getTopTierHistory(tier).cutoffs;
    }

    getTrackedUids(): number[] {
        const idx = this.ensurePointsIndex();
        return idx ? Array.from(idx.pointsByUid.keys()) : [];
    }

    getPlayerPoints(uid: number): readonly PlayerTimePoint[] {
        return this.ensurePointsIndex()?.pointsByUid.get(uid) ?? [];
    }

    getPlayerSnapshotTimeline(uid: number, order: 'asc' | 'desc' = 'asc', normalizeTime = true): PlayerTimePoint[] {
        const idx = this.ensurePointsIndex();
        return idx ? buildPlayerSnapshotTimeline(idx, uid, order, normalizeTime) : [];
    }

    getChartData(setStartToZero = false, playerId?: number, excludedPlayerIds?: ReadonlySet<number>): { [key: number]: { x: number, y: number }[] } {
        const idx = this.ensurePointsIndex();
        if (!idx) return {};
        const chartDate: { [key: number]: { x: number, y: number }[] } = {};
        if (playerId != undefined) {
            if (excludedPlayerIds?.has(playerId)) return chartDate;
            const pts = idx.pointsByUid.get(playerId);
            if (pts && pts.length > 0) {
                chartDate[playerId] = buildLttbSeriesFromTimeline(pts, this.startAt, setStartToZero, MAX_CHART_POINTS_PER_DATASET);
            }
            return chartDate;
        }
        for (const [uid, pts] of idx.pointsByUid) {
            if (excludedPlayerIds?.has(uid) || pts.length === 0) continue;
            chartDate[uid] = buildLttbSeriesFromTimeline(pts, this.startAt, setStartToZero, MAX_CHART_POINTS_PER_DATASET);
        }
        return chartDate;
    }

    getLatestRanking(): { uid: number, point: number }[] {
        return this.ensurePointsIndex()?.history.latestRanking ?? [];
    }

    getUserByUid(id: number): TrackerTopUser {
        return this.ensureUsersIndex()?.get(id);
    }

    getUserNameById(id: number): string {
        const user = this.getUserByUid(id);
        return user?.name ?? id.toString();
    }
}
