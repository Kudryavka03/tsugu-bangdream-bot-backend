import {
    peekSongCutoffData, refreshSongCutoffData, setScheduledSongCutoffEvents, songCutoffTiers, type SongCutoffData,
} from '@/api/songCutoffData';
import { songCutoffSampleTimes } from '@/api/songCutoffCache';
import { hasCompleteSongTopSample, latestSongTopTime, peekSongTopData, refreshSongTopData } from '@/api/trackerTopData';
import { Event, getCurrentOrLatestEndedEventId, getLatestEndedEventId, getResolvedEventTimeWindow, hasSongRanking } from '@/types/Event';
import { serverList, Server } from '@/types/Server';
import { logger } from '@/logger';

const minute = 60_000;
const delay = 30_000;
const closingFollowUp = 15 * minute;
const closingGrace = 15 * minute;
const closingConfirmation = 5 * minute;
const probeTier = 20;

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
    songs: Set<number | undefined>;
    verifiedPartialTiers: Set<number>;
    confirmTiers?: Set<number>;
    confirmSongs?: Set<number | undefined>;
};

export class SongCutoffSchedule {
    private readonly rounds = new Map<string, Round>();
    private readonly running = new Set<string>();

    constructor(
        private readonly peek: typeof peekSongCutoffData,
        private readonly refresh: typeof refreshSongCutoffData,
        private readonly tiers: readonly number[] = songCutoffTiers.filter(tier => tier >= probeTier),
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
                    slot, ready: false, nextAt: now,
                    tiers: new Set(this.tiers),
                    songs: new Set<number | undefined>(event.flatTop ? [undefined] : event.songIds),
                    verifiedPartialTiers: new Set(),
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
        const { server, eventId, songIds, flatTop } = event;
        const { slot } = round;
        const updateTier = async (tier: number, force = false) => {
            try {
                const cached = await this.peek(server, eventId, tier);
                const verifyPartial = round.verifiedPartialTiers.delete(tier);
                const refreshed = !force && !verifyPartial && reachedSlot(cached, slot, true)
                    ? { data: cached, empty: false } : await this.refresh(server, eventId, tier);
                const data = refreshed?.data;
                if (!force && reachedSlot(data, slot, true)) {
                    if (!cached?.cutoffs && songIds?.length > 1 && !reachedSlot(data, slot, true, songIds)) {
                        round.verifiedPartialTiers.add(tier);
                    } else {
                        round.tiers.delete(tier);
                        round.confirmTiers?.add(tier);
                    }
                } else if (refreshed?.empty && !data && (tier !== probeTier || round.ready)) {
                    round.tiers.delete(tier);
                }
                return data;
            } catch (error) {
                logger('songCutoffCache', '刷新 ' + server + ':' + eventId + ' T' + tier + ' 失败 (' + error + ')');
                return undefined;
            }
        };
        const updateTop = async (songId: number | undefined, force = false) => {
            try {
                const cached = await this.top.peekSongTopData(server, eventId, songId);
                const data = !force && hasCompleteSongTopSample(cached, slot) ? cached
                    : (await this.top.refreshSongTopData(server, eventId, songId))?.data;
                if (!force && hasCompleteSongTopSample(data, slot)) {
                    round.songs.delete(songId);
                    round.confirmSongs?.add(songId);
                }
                return latestSongTopTime(data) >= slot;
            } catch (error) {
                logger('songCutoffCache', '刷新 ' + server + ':' + eventId + ' topdata ' + (songId ?? '组曲') + ' 失败 (' + error + ')');
                return false;
            }
        };

        // T20 can publish even if a song's player snapshots are missing or late.
        const needsProbe = !round.ready && round.tiers.has(probeTier);
        const confirmations = confirm ? [
            ...[...(round.confirmTiers ?? [])].map(tier => updateTier(tier, true)),
            ...[...(round.confirmSongs ?? [])].map(songId => updateTop(songId, true)),
        ] : [];
        if (confirm) {
            round.confirmTiers = undefined;
            round.confirmSongs = undefined;
        }
        const scheduledSongs = [...round.songs];
        const requests = scheduledSongs.map(songId => updateTop(songId));
        const probe = needsProbe ? await updateTier(probeTier) : undefined;
        if (needsProbe && !flatTop && !songIds?.length && probe?.cutoffs && !Array.isArray(probe.cutoffs)) {
            for (const id of Object.keys(probe.cutoffs).map(Number)) {
                if (!scheduledSongs.includes(id)) {
                    round.songs.add(id);
                    requests.push(updateTop(id));
                }
            }
        }
        if (!round.ready) {
            if (!reachedSlot(probe, slot, false) && !(await Promise.all(requests)).some(Boolean)) return;
            round.ready = true;
            logger('songCutoffCache', `${server}:${eventId} 已见 ${new Date(slot).toISOString()} 批次，继续刷新 ${round.tiers.size} 个档位`);
        }
        await Promise.all([
            ...confirmations, ...requests,
            ...[...round.tiers].filter(tier => tier !== probeTier || !needsProbe).map(tier => updateTier(tier)),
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
            const flatTop = event.eventType === 'medley';
            const localSongs = event.getSongIds(server);
            const songIds = flatTop ? [] : localSongs.length ? localSongs : event.getSongIds(Server.jp);
            return [{ server, eventId, startAt: window.startAt, endAt: window.endAt, flatTop, songIds }];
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
