import type { CacheOptions } from './CutoffCacheSystem';
import type { Server } from './Server';

// 查询和预热共用同一份订阅表，不让底层的档线读取依赖 Cutoff 的初始化流程。
export const subscriptCacheTtlSeconds = 300;
export const subscriptCacheMap = new Map<string, CacheOptions>();

export function makeSubscriptCacheKey(server: Server, eventId: number, tier: number, ttl: number): string {
    return `S${server}E${eventId}T${tier}D${ttl}`;
}

export function getSubscription(server: Server, eventId: number, tier: number) {
    return subscriptCacheMap.get(makeSubscriptCacheKey(server, eventId, tier, subscriptCacheTtlSeconds));
}
