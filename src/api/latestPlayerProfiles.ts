import axios from 'axios';
import pLimit from 'p-limit';
import { requestHhwxPlayer } from '@/api/hhwxPlayerRateLimit';
import { Bestdoriurl } from '@/config';
import { buildHhwxPlayerUrl, normalizePlayerApiResponse, Player } from '@/types/Player';
import { Server } from '@/types/Server';

export interface LatestPlayerProfile {
    name?: string;
    introduction?: string;
    rank?: number;
    sid?: number;
    strained?: number;
    degrees: number[];
    publishUserId?: boolean;
}

const limitProfileRequests = pLimit(3);
const pendingProfiles = new Map<string, Promise<LatestPlayerProfile | undefined>>();
const profileRequestTimeout = 8_000;

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function toLatestPlayerProfile(player: Player): LatestPlayerProfile | undefined {
    const { profile } = player;
    let illustration = profile.userIllust;
    if (!isPositiveInteger(illustration?.cardId)) {
        try {
            illustration = player.getUserIllust();
        } catch {
            illustration = undefined;
        }
    }

    const profileDegrees = profile.userProfileDegreeMap?.entries;
    const firstDegree = profileDegrees?.first?.degreeId;
    const degrees = [...new Set([
        isPositiveInteger(firstDegree) ? firstDegree : profile.degree,
        profileDegrees?.second?.degreeId,
    ].filter(isPositiveInteger))];
    const name = typeof profile.userName === 'string' && profile.userName.trim() ? profile.userName : undefined;
    const introduction = typeof profile.introduction === 'string' ? profile.introduction : undefined;
    const rank = isPositiveInteger(profile.rank) ? profile.rank : undefined;
    const sid = isPositiveInteger(illustration?.cardId) ? illustration.cardId : undefined;
    const strained = sid !== undefined && typeof illustration?.trainingStatus === 'boolean'
        ? Number(illustration.trainingStatus)
        : undefined;
    const publishUserId = typeof profile.publishUserIdFlg === 'boolean' ? profile.publishUserIdFlg : undefined;
    if (!name && introduction === undefined && !rank && !sid && !degrees.length && publishUserId === undefined) return;
    return { name, introduction, rank, sid, strained, degrees, publishUserId };
}

async function fetchLatestPlayerProfile(server: Server, playerId: number): Promise<LatestPlayerProfile | undefined> {
    const player = new Player(playerId, server);
    const sources = [
        { url: buildHhwxPlayerUrl(server, playerId), hhwx: true },
        { url: `${Bestdoriurl}/api/player/${Server[server]}/${playerId}?mode=3`, hhwx: false },
    ];
    for (const { url, hhwx } of sources) {
        try {
            const request = () => axios.get(url, {
                timeout: profileRequestTimeout,
                headers: { 'Cache-Control': 'no-cache' },
            });
            const { data } = await (hhwx ? requestHhwxPlayer(request) : request());
            const response = normalizePlayerApiResponse(data);
            if (!response || response.cache || data?.data?.cache === true) continue;
            if (response.profile.userId != null && String(response.profile.userId) !== String(playerId)) continue;

            player.profile = response.profile;
            const profile = toLatestPlayerProfile(player);
            if (profile) return profile;
        } catch {
            // Try the other player API when this source is unavailable.
        }
    }
}

function loadLatestPlayerProfile(server: Server, playerId: number): Promise<LatestPlayerProfile | undefined> {
    const key = `${server}:${playerId}`;
    const existing = pendingProfiles.get(key);
    if (existing) return existing;

    const pending = limitProfileRequests(() => fetchLatestPlayerProfile(server, playerId))
        .finally(() => pendingProfiles.delete(key));
    pendingProfiles.set(key, pending);
    return pending;
}

/** Fetch current player details separately from the scoring snapshot. */
export async function fetchLatestPlayerProfiles(server: Server, playerIds: readonly number[]): Promise<Map<number, LatestPlayerProfile>> {
    const profiles = new Map<number, LatestPlayerProfile>();
    await Promise.all([...new Set(playerIds)].filter(isPositiveInteger).map(async playerId => {
        const profile = await loadLatestPlayerProfile(server, playerId);
        if (profile) profiles.set(playerId, profile);
    }));
    return profiles;
}
