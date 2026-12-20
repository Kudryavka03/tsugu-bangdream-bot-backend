import {
    peekSongCutoffData, refreshSongCutoffData, setScheduledSongCutoffEvents, songCutoffTiers, type SongCutoffData,
} from '@/api/songCutoffData';
import { songCutoffSampleTimes } from '@/api/songCutoffCache';
import { changedSongTopSample, hasCompleteSongTopSample, peekSongTopData, refreshSongTopData } from '@/api/trackerTopData';
import { isCutoffManagerServer } from '@/config';
import { Event, getCurrentOrLatestEndedEventId, getLatestEndedEventId, getResolvedEventTimeWindow, hasSongRanking } from '@/types/Event';
import { serverList, Server } from '@/types/Server';
import { logger } from '@/logger';

const minute = 60_000;
const delay = 30_000;
const closingFollowUp = 15 * minute;
const closingGrace = 15 * minute;
const closingConfirmation = 5 * minute;
const probeAttemptsPerSong = 2;

export interface SongRankingWindow {
    server: Server;
    eventId: number;
    startAt: number;
    endAt: number;
    songIds?: readonly number[];
    flatTop?: boolean;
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

function reachedSlot(data: SongCutoffData | undefined, slot: number): boolean {
    const times = songCutoffSampleTimes(data);
    return times.length > 0 && times.every(time => time >= slot);
}

type Round = {
    slot: number;
    ready: boolean;
    probeAttempts: number;
    nextAt: number;
    tiers: Set<number>;
    songs: Set<number | undefined>;
    songIds?: readonly number[];
    verifiedPartialTiers: Set<number>;
    waitingTiers: Map<number, Set<number>>;
    confirmTiers?: Set<number>;
    confirmSongs?: Set<number | undefined>;
};

export class SongCutoffSchedule {
    private readonly rounds = new Map<string, Round>();
    private readonly running = new Set<string>();

    constructor(
        private readonly peek: typeof peekSongCutoffData,
        private readonly refresh: typeof refreshSongCutoffData,
        private readonly tiers: readonly number[] = songCutoffTiers.filter(tier => tier > 10),
        private readonly top: Pick<typeof import('@/api/trackerTopData'), 'peekSongTopData' | 'refreshSongTopData'> = {
            peekSongTopData, refreshSongTopData,
        },
    ) {}

    async tick(events: readonly SongRankingWindow[], now: number): Promise<void> {
        const activeKeys = new Set(events.map(event => event.server + ':' + event.eventId));
        for (const key of this.rounds.keys()) {
            if (!activeKeys.has(key) && !this.running.has(key)) this.rounds.delete(key);
        }
        await Promise.all(events.map(async event => {
            const key = event.server + ':' + event.eventId;
            const slot = expectedSongCutoffSlot(event, now);
            if (slot === undefined || this.running.has(key)) return;
            let round = this.rounds.get(key);
            if (round?.slot !== slot) {
                const final = slot === closingMinute(event.endAt) + closingFollowUp;
                round = {
                    slot, ready: false, probeAttempts: 0, nextAt: now,
                    tiers: new Set(this.tiers),
                    songs: new Set<number | undefined>(event.flatTop ? [undefined] : event.songIds),
                    songIds: event.songIds,
                    verifiedPartialTiers: new Set(),
                    waitingTiers: new Map(),
                    confirmTiers: final ? new Set() : undefined,
                    confirmSongs: final ? new Set() : undefined,
                };
                this.rounds.set(key, round);
            }
            const confirm = (round.confirmTiers?.size || round.confirmSongs?.size) && now >= slot + closingConfirmation + delay;
            if (round.nextAt > now || (round.ready && !round.tiers.size && !round.songs.size && !confirm)) return;
            round.nextAt = Math.floor((now - delay) / minute + 1) * minute + delay;
            this.running.add(key);
            try {
                await this.refreshRound(event, round, Boolean(confirm));
            } finally {
                this.running.delete(key);
            }
        }));
    }

    private async refreshRound(event: SongRankingWindow, round: Round, confirm: boolean): Promise<void> {
        const { server, eventId } = event;
        const { slot } = round;
        if (!event.flatTop && !round.songIds?.length) {
            // Use the catalog or a previously downloaded keyed tier to discover IDs without probing a tier upstream.
            round.songIds = event.songIds;
            for (const tier of [20, 1]) {
                if (round.songIds?.length) break;
                const cutoffs = (await this.peek(server, eventId, tier))?.cutoffs;
                if (cutoffs && !Array.isArray(cutoffs)) round.songIds = Object.keys(cutoffs).map(Number);
            }
            if (!round.songIds?.length) return;
            for (const songId of round.songIds) round.songs.add(songId);
        }
        const songIds = round.songIds;
        const updateTier = async (tier: number, force = false) => {
            try {
                const cached = await this.peek(server, eventId, tier);
                const verifyPartial = round.verifiedPartialTiers.delete(tier);
                const refreshed = !force && !verifyPartial && reachedSlot(cached, slot)
                    ? { data: cached, empty: false } : await this.refresh(server, eventId, tier);
                const data = refreshed?.data;
                if (!force && reachedSlot(data, slot)) {
                    const cutoffs = data?.cutoffs;
                    const missing = songIds?.length > 1 && !Array.isArray(cutoffs)
                        ? songIds.filter(songId => !cutoffs?.[songId]?.length) : [];
                    if (!cached?.cutoffs && missing.length) {
                        round.verifiedPartialTiers.add(tier);
                    } else {
                        const waiting = missing.filter(songId => round.songs.has(songId));
                        if (waiting.length) round.waitingTiers.set(tier, new Set(waiting));
                        else round.waitingTiers.delete(tier);
                        round.tiers.delete(tier);
                        round.confirmTiers?.add(tier);
                    }
                } else if (refreshed?.empty && !data) {
                    round.tiers.delete(tier);
                }
            } catch (error) {
                logger('songCutoffCache', '刷新 ' + server + ':' + eventId + ' T' + tier + ' 失败 (' + error + ')');
            }
        };
        const updateTop = async (songId: number | undefined, mode: 'refresh' | 'cache-only' | 'confirm' = 'refresh') => {
            try {
                const cached = await this.top.peekSongTopData(server, eventId, songId);
                const useCache = mode === 'cache-only' || (mode === 'refresh' && hasCompleteSongTopSample(cached, slot));
                const data = useCache ? cached
                    : (await this.top.refreshSongTopData(server, eventId, songId))?.data;
                if (mode === 'confirm') return changedSongTopSample(cached, data, slot);
                if (!hasCompleteSongTopSample(data, slot)) return false;
                round.songs.delete(songId);
                round.confirmSongs?.add(songId);
                for (const [tier, waiting] of round.waitingTiers) {
                    if (!waiting.delete(songId)) continue;
                    round.tiers.add(tier);
                    round.verifiedPartialTiers.add(tier);
                    if (!waiting.size) round.waitingTiers.delete(tier);
                }
                return true;
            } catch (error) {
                logger('songCutoffCache', '刷新 ' + server + ':' + eventId + ' topdata ' + (songId ?? '组曲') + ' 失败 (' + error + ')');
                return false;
            }
        };

        if (!round.ready) {
            const songs = [...round.songs];
            const cached = await Promise.all(songs.map(songId => updateTop(songId, 'cache-only')));
            if (!cached.some(Boolean)) {
                // A missing song must not stall the event, but each minute gets just one upstream probe.
                const probeIndex = Math.floor(round.probeAttempts / probeAttemptsPerSong) % songs.length;
                if (!await updateTop(songs[probeIndex])) {
                    round.probeAttempts++;
                    return;
                }
            }
            round.ready = true;
            logger('songCutoffCache', `${server}:${eventId} 已见 ${new Date(slot).toISOString()} 批次，继续刷新 ${round.tiers.size} 个档位`);
        }
        const topUpdates = Promise.all([...round.songs].map(songId => updateTop(songId)));
        let confirmations: number[] = [];
        if (confirm) {
            await topUpdates;
            const recheck = await Promise.all([...(round.confirmSongs ?? [])].map(songId => updateTop(songId, 'confirm')));
            if (recheck.some(Boolean)) confirmations = [...(round.confirmTiers ?? [])].filter(tier => !round.tiers.has(tier));
            round.confirmTiers = undefined;
            round.confirmSongs = undefined;
        }
        const startedTiers = new Set(round.tiers);
        const tierUpdates = [...startedTiers].map(tier => updateTier(tier));
        await topUpdates;
        await Promise.all([
            ...tierUpdates,
            ...confirmations.map(tier => updateTier(tier, true)),
            ...[...round.tiers].filter(tier => !startedTiers.has(tier)).map(tier => updateTier(tier)),
        ]);
    }
}

function activeSongWindows(now: number): SongRankingWindow[] {
    return serverList.flatMap(server => {
        if (isCutoffManagerServer(server)) return [];
        const candidates = new Set([getCurrentOrLatestEndedEventId(server, now), getLatestEndedEventId(server, now)]);
        return [...candidates].flatMap(eventId => {
            if (eventId === undefined) return [];
            const event = new Event(eventId);
            if (!event.isExist || !hasSongRanking(event.eventType)) return [];
            const window = getResolvedEventTimeWindow(event, server);
            if (!window || window.isPredicted || window.startAt > now ||
                now >= closingMinute(window.endAt) + closingFollowUp + closingGrace + delay) return [];
            const flatTop = event.eventType === 'medley';
            const localSongs = event.getSongIds(server);
            const songIds = flatTop ? [] : localSongs.length ? localSongs : event.getSongIds(Server.jp);
            return [{ server, eventId, startAt: window.startAt, endAt: window.endAt, flatTop, songIds }];
        });
    });
}

let started = false;

export function startSongCutoffSchedule(): void {
    if (started || process.env.SONG_CUTOFF_CACHE !== 'true') return;
    started = true;
    const scheduler = new SongCutoffSchedule(peekSongCutoffData, refreshSongCutoffData);
    function run(now = Date.now()) {
        const nextAt = Math.floor((now - delay) / minute + 1) * minute + delay;
        setTimeout(() => run(Math.max(nextAt, Date.now())), nextAt - now).unref();
        const windows = activeSongWindows(now);
        setScheduledSongCutoffEvents(new Set(windows.map(window => `${window.server}:${window.eventId}`)));
        void scheduler.tick(windows, now).catch(error => logger('songCutoffCache', error));
    }
    run();
}
