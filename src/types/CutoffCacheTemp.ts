import { CutoffDataSourceResult, CutoffPoint, CutoffTrackerResponse, getCutoffTrackerData } from '@/api/cutoffDataSource';
import { logger } from '@/logger';
import type { Server } from './Server';

const TEMP_CACHE_TTL_MS = 3 * 60_000;

export interface CutoffKey {
    server: Server;
    eventId: number;
    tier: number;
    startAt?: number;
    endAt: number;
    nextStartAt?: number;
}

type Tracker = CutoffDataSourceResult<CutoffTrackerResponse>;
const minute = (p: CutoffPoint) => Math.floor(p.time / 60_000);

// 两组数据均已按时间排序。相同时间段保留已有点，上游只补空缺，不能越过前后两个实时分数。
export function mergeTrackerPoints(upstream: CutoffPoint[], existing: CutoffPoint[], byMinute = false) {
    const slot = byMinute ? minute : (p: CutoffPoint) => p.time;
    const merged: CutoffPoint[] = [];
    let i = 0;
    for (const point of upstream) {
        const bucket = slot(point);
        while (i < existing.length && slot(existing[i]) < bucket) merged.push({ ...existing[i++] });
        const next = existing[i];
        if (next && (slot(next) === bucket || point.ep > next.ep)) continue;
        if (i && point.ep < existing[i - 1].ep) continue;
        if (byMinute && merged.length && slot(merged.at(-1)) === bucket) continue;
        merged.push({ ...point });
    }
    while (i < existing.length) merged.push({ ...existing[i++] });
    return merged;
}

// 每个正在推送的国服活动档位一份。只有 append 能启动或重新激活，查询不续期。
export class CutoffCacheTemp {
    private points: CutoffPoint[] = [];
    private sourceName = '实时';
    private pending?: Promise<Tracker | null>;
    private fillOnReturn = false;

    constructor(private readonly key: CutoffKey) {}

    // 排期重叠时，下一期开始的瞬间就不再是当期，不必等本期结束或下一期推送。
    get activeUntil() {
        return Math.min(this.key.endAt, this.key.nextStartAt ?? Infinity);
    }

    get latest() {
        return this.points.at(-1);
    }

    get fresh(): boolean {
        const now = Date.now();
        const last = this.latest;
        return !!last && now < this.activeUntil && last.time <= now && now - last.time < TEMP_CACHE_TTL_MS;
    }

    get refreshing() {
        return !!this.pending;
    }

    append(point: CutoffPoint, local?: Tracker | null) {
        const refresh = !this.fresh;
        if (this.latest && minute(this.latest) === minute(point)) this.points.pop();
        this.points.push({ ...point });
        if (!refresh) return;

        // 先让查询看到本地历史和推送，再异步补齐。合并时读取当前数组，保留下载期间收到的推送。
        this.merge(local);
        if (this.fillOnReturn) return;
        this.fillOnReturn = true;
        void this.fetch().catch(error => {
            logger('CutoffCacheTemp', `刷新 ${this.key.eventId} T${this.key.tier} 失败: ${error}`);
        });
    }

    private fetch() {
        const { server, eventId, tier, endAt } = this.key;
        this.pending ??= getCutoffTrackerData({ server, eventId, tier, endAt, forceReadCache: false, validateFreshness: true })
            .then(result => {
                // 过期查询与新推送可共用同一次下载，但只有推送能触发回填。
                if (this.fillOnReturn) this.merge(result);
                return result;
            }).finally(() => {
                this.pending = undefined;
                this.fillOnReturn = false;
            });
        return this.pending;
    }

    private merge(result?: Tracker | null) {
        const now = Date.now();
        const cutoffs = result?.data.cutoffs;
        if (!Array.isArray(cutoffs) || !cutoffs.length || now >= this.activeUntil) return;
        const points = cutoffs.filter(p => Number.isSafeInteger(p?.time) && p.time >= (this.key.startAt ?? 0)
            && p.time <= now && Number.isSafeInteger(p.ep) && p.ep >= 0);
        if (!points.length) return;
        this.points = mergeTrackerPoints(points, this.points, true);
        this.sourceName = `${result.sourceName} + 实时`;
    }

    private replaceFromUpstream(result?: Tracker | null) {
        const now = Date.now();
        const cutoffs = result?.data.cutoffs;
        if (!Array.isArray(cutoffs) || !cutoffs.length || now >= this.activeUntil) return;
        const upstreamPoints = cutoffs
            .filter(p => Number.isSafeInteger(p?.time) && p.time >= (this.key.startAt ?? 0)
                && p.time <= now && Number.isSafeInteger(p.ep) && p.ep >= 0)
            .sort((a, b) => a.time - b.time)
            .map(p => ({ ...p }));
        if (!upstreamPoints.length) return;
        const upstreamTail = upstreamPoints[upstreamPoints.length - 1];
        const newerLocal = this.points
            .filter(p => p.time > upstreamTail.time && p.ep >= upstreamTail.ep)
            .sort((a, b) => a.time - b.time);
        this.points = newerLocal.length
            ? mergeTrackerPoints(upstreamPoints, newerLocal, true)
            : upstreamPoints;
        this.sourceName = newerLocal.length ? `${result.sourceName} + 实时` : result.sourceName;
    }

    async forceRefreshFromUpstream(): Promise<Tracker | null> {
        const { server, eventId, tier, endAt } = this.key;
        try {
            const result = await getCutoffTrackerData({
                server,
                eventId,
                tier,
                endAt,
                forceReadCache: false,
                validateFreshness: true,
                forceFullRefresh: true,
            });
            if (result?.data.cutoffs?.length) {
                this.replaceFromUpstream(result);
            }
            return result;
        } catch (error) {
            logger('CutoffCacheTemp', `强制刷新 ${this.key.eventId} T${this.key.tier} 失败: ${error}`);
            return null;
        }
    }

    // Cutoff 在绘图及结算预处理中会修改点，不能把内部数组或上游 JSON 直接交给它。
    snapshot(): Tracker | undefined {
        if (!this.fresh) return;
        return { sourceName: this.sourceName, data: { result: true, cutoffs: this.points.map(p => ({ ...p })) } };
    }

    async readUpstream(): Promise<Tracker | null> {
        const result = await this.fetch();
        // 过期查询不回填；等待期间若有新推送，优先返回刚合并的快照。
        return this.snapshot() ?? result;
    }
}
