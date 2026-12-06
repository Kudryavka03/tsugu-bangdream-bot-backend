import { serverNameFullList, Server } from "../config";
import type { Config } from "../index";
import { serverNameFuzzySearchResult } from "../api/fuzzySearch";

export interface MonthlyRankingServerEpoch {
    anchorYear: number;
    anchorMonth: number; // 1-12
    anchorId: number;
    openHour: number;
    utcOffsetHours: number;
}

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

export function parseMonthlyRankingMonthToken(raw: string): MonthlyRankingMonthParseResult {
    const text = raw.trim();
    if (!text) {
        return { kind: 'not_month' };
    }

    const fullSepMatch = /^(\d{4})\s*(?:[-./．。]|年)\s*(\d{1,2})\s*月?$/.exec(text);
    if (fullSepMatch) {
        const year = Number(fullSepMatch[1]);
        const month = Number(fullSepMatch[2]);
        if (year < 2000 || year > 2099 || month < 1 || month > 12) {
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入有效的年月（如 2026.9）` };
        }
        return { kind: 'month', year, month };
    }

    const shortSepMatch = /^(\d{2})\s*(?:[./．。]|年)\s*(\d{1,2})\s*月?$/.exec(text);
    if (shortSepMatch) {
        const year = 2000 + Number(shortSepMatch[1]);
        const month = Number(shortSepMatch[2]);
        if (month < 1 || month > 12) {
            return { kind: 'invalid_month', error: `错误: 月份「${text}」无效，请输入 1-12 月` };
        }
        return { kind: 'month', year, month };
    }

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

export function isMonthlyTargetToken(token: string): boolean {
    const clean = token.trim();
    if (!clean) return false;
    return parseMonthlyRankingMonthToken(clean).kind !== 'not_month' || /^(0|[1-9]\d*)$/.test(clean);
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

export async function parseMonthlyRankingTargetArgs(
    config: Config,
    defaultServer: Server,
    arg1?: string | number,
    arg2?: string | number,
): Promise<
    | { ok: true; mainServer: Server; monthlyRankingId?: number }
    | { ok: false; error: string }
> {
    const token1 = arg1 == null ? undefined : String(arg1).trim() || undefined;
    const token2 = arg2 == null ? undefined : String(arg2).trim() || undefined;

    let targetToken: string | undefined;
    let serverToken: string | undefined;

    if (token1 !== undefined && token2 !== undefined) {
        const isTarget1 = isMonthlyTargetToken(token1);
        const isTarget2 = isMonthlyTargetToken(token2);
        if (isTarget1 && !isTarget2) {
            targetToken = token1;
            serverToken = token2;
        } else if (!isTarget1 && isTarget2) {
            serverToken = token1;
            targetToken = token2;
        } else if (isTarget1 && isTarget2) {
            return { ok: false, error: '错误: 只能指定一个月榜ID或月份参数' };
        } else {
            serverToken = token1;
        }
    } else if (token1 !== undefined) {
        if (isMonthlyTargetToken(token1)) {
            targetToken = token1;
        } else {
            serverToken = token1;
        }
    } else if (token2 !== undefined) {
        if (isMonthlyTargetToken(token2)) {
            targetToken = token2;
        } else {
            serverToken = token2;
        }
    }

    let mainServer = defaultServer;
    if (serverToken !== undefined) {
        const matched = await serverNameFuzzySearchResult(config, serverToken);
        if (matched === -1) {
            return { ok: false, error: '错误: 服务器名未能匹配任何服务器' };
        }
        mainServer = matched;
    }

    const resolved = resolveMonthlyRankingIdInput(targetToken, mainServer);
    if (resolved.ok === false) {
        return { ok: false, error: resolved.error };
    }

    return {
        ok: true,
        mainServer,
        monthlyRankingId: resolved.monthlyRankingId,
    };
}
