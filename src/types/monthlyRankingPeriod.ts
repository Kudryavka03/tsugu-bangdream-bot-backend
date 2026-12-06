import { Server } from '@/types/Server';
import { serverNameFullList } from '@/config';

export interface MonthlyRankingServerEpoch {
    anchorYear: number;
    anchorMonth: number; // 1-12
    anchorId: number;
    openHour: number;
    utcOffsetHours: number;
}

export const MONTHLY_RANKING_SUPPORTED_SERVERS: readonly Server[] = [
    Server.jp,
    Server.en,
    Server.tw,
    Server.cn,
];

/** HHWX monthly ranking tiers (identical across JP / EN / TW / CN) */
export const MONTHLY_TIER_LIST = [1, 10, 20, 30, 40, 50, 100, 200, 300, 500, 1000, 2000, 3000, 4000] as const;

export const MONTHLY_RANKING_EPOCH_BY_SERVER: Partial<Record<Server, MonthlyRankingServerEpoch>> = {
    [Server.jp]: { anchorYear: 2024, anchorMonth: 10, anchorId: 1, openHour: 15, utcOffsetHours: 9 },
    [Server.en]: { anchorYear: 2025, anchorMonth: 10, anchorId: 1, openHour: 0, utcOffsetHours: -8 },
    [Server.tw]: { anchorYear: 2025, anchorMonth: 6, anchorId: 1, openHour: 15, utcOffsetHours: 8 },
    [Server.cn]: { anchorYear: 2025, anchorMonth: 2, anchorId: 1, openHour: 13, utcOffsetHours: 8 },
};

export type MonthlyRankingMonthParseResult =
    | { kind: 'month'; year: number; month: number }
    | { kind: 'invalid_month'; error: string }
    | { kind: 'not_month' };

export function isMonthlyRankingServer(server: Server): boolean {
    return MONTHLY_RANKING_EPOCH_BY_SERVER[server] != null;
}

export function isMonthlyRankingEventId(eventId: number): boolean {
    return Number.isInteger(eventId) && eventId >= 1;
}

export function isMonthlyRankingTier(tier: number): boolean {
    return (MONTHLY_TIER_LIST as readonly number[]).includes(tier);
}

export function periodToOrdinal(year: number, month: number): number {
    return year * 12 + (month - 1);
}

export function ordinalToYearMonth(ordinal: number): { year: number; month: number } {
    const year = Math.floor(ordinal / 12);
    const month = (ordinal % 12) + 1;
    return { year, month };
}

export function yearMonthToMonthlyRankingId(
    server: Server,
    year: number,
    month: number,
): { ok: true; monthlyRankingId: number } | { ok: false; error: string } {
    const epoch = MONTHLY_RANKING_EPOCH_BY_SERVER[server];
    const serverLabel = serverNameFullList[server] ?? Server[server] ?? String(server);
    if (!epoch) {
        return { ok: false, error: `错误: ${serverLabel} 暂不支持月榜查询` };
    }
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        return { ok: false, error: `错误: 月份「${year}.${month}」无效，请输入 1-12 月` };
    }
    const diff = periodToOrdinal(year, month) - periodToOrdinal(epoch.anchorYear, epoch.anchorMonth);
    const monthlyRankingId = epoch.anchorId + diff;
    if (diff < 0 || monthlyRankingId < 1) {
        return {
            ok: false,
            error: `错误: ${serverLabel}月榜从 ${epoch.anchorYear}年${epoch.anchorMonth}月 开始，${year}年${month}月 无月榜数据`,
        };
    }
    return { ok: true, monthlyRankingId };
}

export function monthlyRankingIdToYearMonth(
    server: Server,
    monthlyRankingId: number,
): { year: number; month: number } | null {
    if (!Number.isSafeInteger(monthlyRankingId) || monthlyRankingId < 1) {
        return null;
    }
    const epoch = MONTHLY_RANKING_EPOCH_BY_SERVER[server];
    if (!epoch) {
        return null;
    }
    const ordinal = periodToOrdinal(epoch.anchorYear, epoch.anchorMonth) + monthlyRankingId - epoch.anchorId;
    if (ordinal < 0) {
        return null;
    }
    return ordinalToYearMonth(ordinal);
}

export function getMonthlyRankingDisplayName(server: Server, monthlyRankingId: number): string {
    const ym = monthlyRankingIdToYearMonth(server, monthlyRankingId);
    if (!ym) {
        return `月榜${monthlyRankingId}`;
    }
    return `${ym.year}年${ym.month}月榜`;
}

export function getMonthlyRankingTimeRange(
    server: Server,
    monthlyRankingId: number,
): { startAt: number; endAt: number } | null {
    const epoch = MONTHLY_RANKING_EPOCH_BY_SERVER[server];
    const ym = monthlyRankingIdToYearMonth(server, monthlyRankingId);
    if (!epoch || !ym) {
        return null;
    }
    const offsetMs = epoch.utcOffsetHours * 60 * 60 * 1000;
    const startAt = Date.UTC(ym.year, ym.month - 1, 1, epoch.openHour, 0, 0, 0) - offsetMs;
    const endAt = Date.UTC(ym.year, ym.month, 1, 0, 0, 0, 0) - offsetMs - 1;
    return { startAt, endAt };
}

export function getPresentMonthlyRankingId(server: Server, time: number = Date.now()): number | null {
    const epoch = MONTHLY_RANKING_EPOCH_BY_SERVER[server];
    if (!epoch) {
        return null;
    }
    const offsetMs = epoch.utcOffsetHours * 60 * 60 * 1000;
    const local = new Date(time + offsetMs);
    let year = local.getUTCFullYear();
    let month = local.getUTCMonth() + 1;

    const opensAt = Date.UTC(year, month - 1, 1, epoch.openHour, 0, 0, 0) - offsetMs;
    if (time < opensAt) {
        const prev = ordinalToYearMonth(periodToOrdinal(year, month) - 1);
        year = prev.year;
        month = prev.month;
    }

    const resolved = yearMonthToMonthlyRankingId(server, year, month);
    return resolved.ok ? resolved.monthlyRankingId : null;
}

export function getRecentMonthlyRankingIds(currentEventId: number, count: number): number[] {
    const result: number[] = [];
    const start = Math.max(1, currentEventId - count + 1);
    for (let id = start; id <= currentEventId; id++) {
        result.push(id);
    }
    return result;
}

export function buildMonthlyRankingNameArray(monthlyRankingId: number): Array<string | null> {
    const names: Array<string | null> = [null, null, null, null, null];
    for (const server of MONTHLY_RANKING_SUPPORTED_SERVERS) {
        if (monthlyRankingIdToYearMonth(server, monthlyRankingId)) {
            names[server] = getMonthlyRankingDisplayName(server, monthlyRankingId);
        }
    }
    return names;
}

export function buildMonthlyRankingTimeArray(monthlyRankingId: number): {
    startAt: Array<number | null>;
    endAt: Array<number | null>;
} {
    const startAt: Array<number | null> = [null, null, null, null, null];
    const endAt: Array<number | null> = [null, null, null, null, null];
    for (const server of MONTHLY_RANKING_SUPPORTED_SERVERS) {
        const range = getMonthlyRankingTimeRange(server, monthlyRankingId);
        if (range) {
            startAt[server] = range.startAt;
            endAt[server] = range.endAt;
        }
    }
    return { startAt, endAt };
}

export function parseMonthlyRankingMonthToken(raw: string): MonthlyRankingMonthParseResult {
    const text = raw.trim();
    if (!text) {
        return { kind: 'not_month' };
    }

    // 1. 4-digit year + separator (., ．, 。, -, /, 年) + 1-or-2-digit month + optional 月
    const fullSepMatch = /^(\d{4})\s*(?:[-./．。]|年)\s*(\d{1,2})\s*月?$/.exec(text);
    if (fullSepMatch) {
        const year = Number(fullSepMatch[1]);
        const month = Number(fullSepMatch[2]);
        if (year < 2000 || year > 2099 || month < 1 || month > 12) {
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入有效的年月（如 2026.9）` };
        }
        return { kind: 'month', year, month };
    }

    // 2. 2-digit year + separator (., ．, 。, /, 年 — NOT '-') + 1-or-2-digit month + optional 月
    const shortSepMatch = /^(\d{2})\s*(?:[./．。]|年)\s*(\d{1,2})\s*月?$/.exec(text);
    if (shortSepMatch) {
        const year = 2000 + Number(shortSepMatch[1]);
        const month = Number(shortSepMatch[2]);
        if (month < 1 || month > 12) {
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入 1-12 月` };
        }
        return { kind: 'month', year, month };
    }

    // 3. 6-digit compact YYYYMM
    const fullCompactMatch = /^(\d{4})(\d{2})$/.exec(text);
    if (fullCompactMatch) {
        const year = Number(fullCompactMatch[1]);
        const month = Number(fullCompactMatch[2]);
        if (year >= 2000 && year <= 2099) {
            if (month >= 1 && month <= 12) {
                return { kind: 'month', year, month };
            }
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入 1-12 月` };
        }
        return { kind: 'not_month' };
    }

    // 4. 4-digit compact YYMM (yy in 20..99)
    const shortCompactMatch = /^(\d{2})(\d{2})$/.exec(text);
    if (shortCompactMatch) {
        const yy = Number(shortCompactMatch[1]);
        const month = Number(shortCompactMatch[2]);
        if (yy >= 20 && yy <= 99) {
            if (month >= 1 && month <= 12) {
                return { kind: 'month', year: 2000 + yy, month };
            }
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入 1-12 月` };
        }
        return { kind: 'not_month' };
    }

    return { kind: 'not_month' };
}

export function isMonthlyRankingIdInput(value: unknown): boolean {
    return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

export function resolveMonthlyRankingIdInput(
    input: string | number | undefined | null,
    server: Server,
): { ok: true; monthlyRankingId?: number } | { ok: false; error: string } {
    if (input == null) {
        return { ok: true, monthlyRankingId: undefined };
    }
    const raw = String(input).trim();
    if (!raw) {
        return { ok: true, monthlyRankingId: undefined };
    }

    const monthParsed = parseMonthlyRankingMonthToken(raw);
    if (monthParsed.kind === 'invalid_month') {
        return { ok: false, error: monthParsed.error };
    }
    if (monthParsed.kind === 'month') {
        return yearMonthToMonthlyRankingId(server, monthParsed.year, monthParsed.month);
    }

    if (/^(0|[1-9]\d*)$/.test(raw)) {
        return { ok: true, monthlyRankingId: Number(raw) };
    }

    return { ok: false, error: `错误: 无法识别月榜ID或月份「${raw}」` };
}
