import {
    peekSongCutoffData, refreshSongCutoffData, setScheduledSongCutoffEvents, songCutoffTiers, type SongCutoffData,
} from '@/api/songCutoffData';
import { songCutoffSampleTimes } from '@/api/songCutoffCache';
import { Event, getCurrentOrLatestEndedEventId, getLatestEndedEventId, getResolvedEventTimeWindow, hasSongRanking } from '@/types/Event';
import { serverList, type Server } from '@/types/Server';
import { logger } from '@/logger';

const minute = 60_000;
const delay = 30_000;
const closingFollowUp = 15 * minute;
const closingGrace = 15 * minute;
const closingConfirmation = 5 * minute;

export interface SongRankingWindow {
    server: Server;
    eventId: number;
    startAt: number;
    endAt: number;
    songIds?: readonly number[];
}

function closingMinute(endAt: number): number {
    return Math.ceil(endAt / minute) * minute;
}

export function expectedSongCutoffSlot(event: SongRankingWindow, now: number): number | undefined {
    const end = closingMinute(event.endAt);
    const final = end + closingFollowUp;
    const probeTime = now - delay;
    if (probeTime < event.startAt || probeTime >= final + closingGrace) return undefined;
    if (probeTime >= final) return final;
    if (probeTime >= end) return end;
    const interval = 30 * minute;
    const offset = 15 * minute;
    const slot = Math.floor((probeTime - offset) / interval) * interval + offset;
    return slot >= event.startAt ? slot : undefined;
}

function reachedSlot(data: SongCutoffData | undefined, slot: number, everyTrack: boolean, songIds?: readonly number[]): boolean {
    const times = songCutoffSampleTimes(data);
    const cutoffs = data?.cutoffs;
    if (songIds?.length && (Array.isArray(cutoffs) || !songIds.every(id => cutoffs?.[id]?.length))) return false;
    return times.length > 0 && (everyTrack ? times.every(time => time >= slot) : times.some(time => time >= slot));
}

type Round = {
    slot: number;
    ready: boolean;
    nextAt: number;
    tiers: Set<number>;
    verifyPartial: Set<number>;
    confirmClosing?: Set<number>;
};

export class SongCutoffSchedule {
    private readonly rounds = new Map<string, Round>();
    private readonly running = new Set<string>();

    constructor(
        private readonly peek: typeof peekSongCutoffData,
        private readonly refresh: typeof refreshSongCutoffData,
        private readonly tiers: readonly number[] = songCutoffTiers,
    ) {}

    async tick(events: readonly SongRankingWindow[], now: number): Promise<void> {
        const activeKeys = new Set(events.map(event => `${event.server}:${event.eventId}`));
        for (const key of this.rounds.keys()) {
            if (!activeKeys.has(key) && !this.running.has(key)) {
                this.rounds.delete(key);
            }
        }
        await Promise.all(events.map(async event => {
            const key = `${event.server}:${event.eventId}`;
            const slot = expectedSongCutoffSlot(event, now);
            if (slot === undefined || this.running.has(key)) return;
            let round = this.rounds.get(key);
            if (round?.slot !== slot) {
                round = {
                    slot, ready: false, nextAt: now,
                    tiers: new Set(this.tiers.filter(tier => tier !== 1)),
                    verifyPartial: new Set(),
                    confirmClosing: slot === closingMinute(event.endAt) + closingFollowUp ? new Set() : undefined,
                };
                this.rounds.set(key, round);
            }
            const confirm = round.confirmClosing?.size > 0 && now >= slot + closingConfirmation + delay;
            if (round.nextAt > now || (round.ready && !round.tiers.size && !confirm)) return;
            round.nextAt = Math.floor((now - delay) / minute + 1) * minute + delay;
            this.running.add(key);
            try {
                await this.refreshRound(event, round, key, confirm);
            } finally {
                this.running.delete(key);
            }
        }));
    }

    private async refreshRound(event: SongRankingWindow, round: Round, key: string, confirm: boolean): Promise<void> {
        const { server, eventId, songIds } = event;
        const { slot } = round;
        const update = async (tier: number) => {
            try {
                return await this.refresh(server, eventId, tier);
            } catch (error) {
                logger('songCutoffCache', `刷新 ${key} T${tier} 失败 (${error})`);
                return undefined;
            }
        };
        const needsProbe = !round.ready;
        if (needsProbe) {
            const cached = await this.peek(server, eventId, 1);
            const probe = reachedSlot(cached, slot, false) ? cached : (await update(1))?.data;
            if (!reachedSlot(probe, slot, false)) return;
            round.ready = true;
            logger('songCutoffCache', `${key} T1 已见 ${new Date(slot).toISOString()} 批次，刷新 ${round.tiers.size} 个档位`);
            if (reachedSlot(probe, slot, true, songIds)) round.confirmClosing?.add(1);
            else round.tiers.add(1);
        }
        // The last sample can still be revised at the same timestamp after settlement.
        const confirmation = confirm ? [...round.confirmClosing] : [];
        if (confirm) round.confirmClosing = undefined;
        await Promise.all([
            ...confirmation.map(update),
            ...[...round.tiers].filter(tier => tier !== 1 || !needsProbe).map(async tier => {
                const cached = await this.peek(server, eventId, tier);
                const required = tier === 1 ? songIds : undefined;
                const verifyPartial = round.verifyPartial.delete(tier);
                const refreshed = !verifyPartial && reachedSlot(cached, slot, true, required)
                    ? { data: cached, empty: false } : await update(tier);
                if (reachedSlot(refreshed?.data, slot, true, required)) {
                    // An uncached higher tier may legitimately lack a song. Confirm once without polling it every minute.
                    if (tier !== 1 && !cached?.cutoffs && !reachedSlot(refreshed.data, slot, true, songIds)) {
                        round.verifyPartial.add(tier);
                        return;
                    }
                    round.tiers.delete(tier);
                    round.confirmClosing?.add(tier);
                } else if (refreshed?.empty && !refreshed.data && tier !== 1) {
                    round.tiers.delete(tier);
                }
            }),
        ]);
    }
}

function activeSongWindows(now: number): SongRankingWindow[] {
    return serverList.flatMap(server => {
        const candidates = new Set([getCurrentOrLatestEndedEventId(server, now), getLatestEndedEventId(server, now)]);
        return [...candidates].flatMap(eventId => {
            if (eventId === undefined) return [];
            const event = new Event(eventId);
            if (!event.isExist || !hasSongRanking(event.eventType)) return [];
            const window = getResolvedEventTimeWindow(event, server);
            if (!window || window.isPredicted || window.startAt > now ||
                now >= closingMinute(window.endAt) + closingFollowUp + closingGrace + delay) return [];
            const songIds = event.eventType === 'challenge' ? event.getSongIds(server) : [];
            return [{ server, eventId, startAt: window.startAt, endAt: window.endAt,
                songIds: songIds.length > 1 ? songIds : undefined }];
        });
    });
}

let started = false;

export function startSongCutoffSchedule(): void {
    if (started || process.env.SONG_CUTOFF_CACHE === 'false') return;
    started = true;
    const scheduler = new SongCutoffSchedule(peekSongCutoffData, refreshSongCutoffData);
    function run() {
        const now = Date.now();
        const nextAt = Math.floor((now - delay) / minute + 1) * minute + delay;
        setTimeout(run, nextAt - now).unref();
        const windows = activeSongWindows(now);
        setScheduledSongCutoffEvents(new Set(windows.map(window => `${window.server}:${window.eventId}`)));
        void scheduler.tick(windows, now).catch(error => logger('songCutoffCache', error));
    }
    run();
}
