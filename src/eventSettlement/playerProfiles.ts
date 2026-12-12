import pLimit from 'p-limit';
import { existLocalCache } from '@/api/getApi';
import { Bestdoriurl, HHWX_Url } from '@/config';
import type { EventSettlementPlayerSnapshot } from '@/eventSettlement/store';
import { Player } from '@/types/Player';
import { Server } from '@/types/Server';

const limitProfileRequests = pLimit(6);
const cacheModes = [3, 2, 1, 0] as const;
const profileTimeout = 6000;
const refreshTimeout = 25000;

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function getIllustration(player: Player): Player['profile']['userIllust'] | undefined {
    try {
        return player.profile.userIllust ?? player.getUserIllust();
    } catch {
        // A partial profile may have neither a chosen illustration nor a deck leader.
        return undefined;
    }
}

async function loadSnapshot(
    playerId: number,
    mode: typeof cacheModes[number],
    localOnly: boolean,
    requireFresh = false,
): Promise<EventSettlementPlayerSnapshot | undefined> {
    const player = new Player(playerId, Server.cn);
    // Optional card/stat data can fail to load after Player has received the profile.
    await player.initFull(localOnly, mode, localOnly).catch(() => undefined);
    const { profile } = player;
    if (!profile || (requireFresh && player.cache === true)) return undefined;

    const name = typeof profile.userName === 'string' && profile.userName.trim() ? profile.userName : undefined;
    const introduction = typeof profile.introduction === 'string' ? profile.introduction : undefined;
    const rank = isPositiveInteger(profile.rank) ? profile.rank : undefined;
    const illustration = getIllustration(player);
    const sid = isPositiveInteger(illustration?.cardId) ? illustration.cardId : undefined;
    const trained = illustration?.trainingStatus;
    const profileDegrees = profile.userProfileDegreeMap?.entries;
    const firstDegree = profileDegrees?.first?.degreeId;
    const degrees = [...new Set([
        isPositiveInteger(firstDegree) ? firstDegree : profile.degree,
        profileDegrees?.second?.degreeId,
    ].filter(isPositiveInteger))];
    const publishUserId = typeof profile.publishUserIdFlg === 'boolean' ? profile.publishUserIdFlg : undefined;
    if (!name && introduction === undefined && !rank && !sid && !degrees.length && publishUserId === undefined) return undefined;

    return {
        name,
        introduction,
        rank,
        sid,
        strained: sid && typeof trained === 'boolean' ? (trained ? 1 : 0) : undefined,
        degrees,
        publishUserId,
        capturedAt: isPositiveInteger(player.time) ? player.time : Date.now(),
    };
}

async function loadCachedSnapshot(playerId: number): Promise<EventSettlementPlayerSnapshot | undefined> {
    if (await existLocalCache(`${HHWX_Url}/api/bandori/player/cn/${playerId}`)) {
        const snapshot = await loadSnapshot(playerId, 2, true);
        if (snapshot) return snapshot;
    }
    const url = `${Bestdoriurl}/api/player/cn/${playerId}`;
    for (const mode of cacheModes) {
        if (!await existLocalCache(`${url}?mode=${mode}`)) continue;
        const snapshot = await loadSnapshot(playerId, mode, true);
        if (snapshot) return snapshot;
    }
}

export async function fetchSettlementPlayerProfile(
    playerId: string, force = false,
): Promise<EventSettlementPlayerSnapshot | undefined> {
    if (!/^\d+$/.test(playerId)) return undefined;
    const id = Number(playerId);
    if (!isPositiveInteger(id)) return undefined;

    return limitProfileRequests(async () => {
        let cached: EventSettlementPlayerSnapshot | undefined;
        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), force ? refreshTimeout : profileTimeout);
        });
        const request = async () => {
            if (force) return loadSnapshot(id, 3, false, true);

            cached = await loadCachedSnapshot(id);
            if (cached?.publishUserId !== undefined) return cached;
            return loadSnapshot(id, 2, false);
        };
        try {
            return await Promise.race([request(), timeout]) ?? cached;
        } catch {
            return cached;
        } finally {
            clearTimeout(timer);
        }
    });
}
