import { parseMonthlyRankingMonthToken } from './monthlyRankingPeriod';

export const DEFAULT_SLEEP_MINUTES = 25;
export const MIN_SLEEP_MINUTES = 1;
export const MAX_SLEEP_MINUTES = 7 * 24 * 60;

const RANGE_ERROR = `错误: 睡眠时间须在 ${MIN_SLEEP_MINUTES} 分钟到 ${MAX_SLEEP_MINUTES} 分钟（7天）之间`;
const INTEGER_MINUTE_ERROR = '错误: 睡眠时间换算后须为整数分钟（例如 30、45m、1h、1.5h）';

function normalizeDurationText(raw: string): string {
    return raw
        .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/．/g, '.')
        .trim();
}

function validateMinutesRange(minutes: number): { ok: true; minutes: number; error?: undefined } | { ok: false; error: string; minutes?: undefined } {
    if (!Number.isSafeInteger(minutes) || minutes < MIN_SLEEP_MINUTES || minutes > MAX_SLEEP_MINUTES) {
        return { ok: false, error: RANGE_ERROR };
    }
    return { ok: true, minutes };
}

export type ExplicitSleepMinutesResult =
    | { kind: 'duration'; minutes: number }
    | { kind: 'invalid'; error: string }
    | { kind: 'not_duration' };

/**
 * Parse only tokens carrying explicit duration units so they never collide
 * with server names, month tokens, or bare event/monthly IDs.
 */
export function parseExplicitSleepMinutes(raw: string): ExplicitSleepMinutesResult {
    const text = normalizeDurationText(raw);
    if (!text) return { kind: 'not_duration' };

    const negativeWithUnit = /^-\d+(?:\.\d+)?\s*(?:h|hr|hrs|hour|hours|小时|时|m|min|mins|minute|minutes|分钟|分)$/i;
    if (negativeWithUnit.test(text)) {
        return { kind: 'invalid', error: RANGE_ERROR };
    }

    const hmMatch = /^(\d+)\s*(?:h|hr|hrs|hour|hours|小时|时)\s*(\d+)\s*(?:m|min|mins|minute|minutes|分钟|分)?$/i.exec(text);
    if (hmMatch) {
        const hours = Number(hmMatch[1]);
        const mins = Number(hmMatch[2]);
        const checked = validateMinutesRange(hours * 60 + mins);
        return checked.ok ? { kind: 'duration', minutes: checked.minutes } : { kind: 'invalid', error: checked.error };
    }

    const hourMatch = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)$/i.exec(text);
    if (hourMatch) {
        const rawMinutes = Number(hourMatch[1]) * 60;
        if (!Number.isFinite(rawMinutes) || Math.abs(rawMinutes - Math.round(rawMinutes)) > 1e-6) {
            return { kind: 'invalid', error: INTEGER_MINUTE_ERROR };
        }
        const checked = validateMinutesRange(Math.round(rawMinutes));
        return checked.ok ? { kind: 'duration', minutes: checked.minutes } : { kind: 'invalid', error: checked.error };
    }

    const minMatch = /^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)$/i.exec(text);
    if (minMatch) {
        const value = Number(minMatch[1]);
        if (!Number.isInteger(value)) {
            return { kind: 'invalid', error: INTEGER_MINUTE_ERROR };
        }
        const checked = validateMinutesRange(value);
        return checked.ok ? { kind: 'duration', minutes: checked.minutes } : { kind: 'invalid', error: checked.error };
    }

    return { kind: 'not_duration' };
}

/**
 * Parse a sleep threshold passed via `-t`/`--time` or resolved from a bare integer positional.
 */
export function parseSleepTimeValue(
    raw: string | number,
): { ok: true; minutes: number; error?: undefined } | { ok: false; error: string; minutes?: undefined } {
    const text = normalizeDurationText(String(raw ?? ''));
    if (!text) {
        return { ok: false, error: '错误: 请指定有效的睡眠时间（默认 25 分钟，如 30、30m、1.5h）' };
    }

    const explicit = parseExplicitSleepMinutes(text);
    if (explicit.kind === 'duration') return { ok: true, minutes: explicit.minutes };
    if (explicit.kind === 'invalid') return { ok: false, error: explicit.error };

    if (/^\d+$/.test(text)) {
        return validateMinutesRange(Number(text));
    }

    return { ok: false, error: '错误: 睡眠时间格式无效，请填整数分钟或带单位时长（默认 25 分钟，如 30、30m、1.5h）' };
}

export type ParsedEventSleepArgs =
    | { ok: true; sleepMinutes?: number; eventId?: number; serverName?: string }
    | { ok: false; error: string };

export function parseEventSleepArgs(
    options: { time?: string | number; cgEventId?: number },
    args: Array<string | number>,
): ParsedEventSleepArgs {
    let sleepMinutes: number | undefined;
    if (options.time !== undefined) {
        const parsedTime = parseSleepTimeValue(options.time);
        if (!parsedTime.ok) return { ok: false, error: parsedTime.error };
        sleepMinutes = parsedTime.minutes;
    }

    let eventId: number | undefined;
    if (options.cgEventId !== undefined) {
        if (!Number.isSafeInteger(options.cgEventId) || options.cgEventId < 1) {
            return { ok: false, error: '错误: 活动 ID 必须为正整数' };
        }
        eventId = options.cgEventId;
    }

    const bareIntegers: string[] = [];
    const serverNames: string[] = [];

    for (const rawArg of args) {
        const text = normalizeDurationText(String(rawArg ?? ''));
        if (!text) continue;

        const explicit = parseExplicitSleepMinutes(text);
        if (explicit.kind === 'invalid') return { ok: false, error: explicit.error };
        if (explicit.kind === 'duration') {
            if (sleepMinutes !== undefined) {
                return { ok: false, error: '错误: 只能指定一个睡眠时间' };
            }
            sleepMinutes = explicit.minutes;
            continue;
        }

        if (/^\d+$/.test(text)) {
            bareIntegers.push(text);
            continue;
        }

        if (/^\d+\.\d+$/.test(text)) {
            return { ok: false, error: '错误: 睡眠时间须为整数分钟（如 30、30m、1.5h）' };
        }

        serverNames.push(String(rawArg).trim());
    }

    if (bareIntegers.length > 1) {
        return { ok: false, error: '错误: 存在多个数字参数，请用 -t 指定睡眠时间（如 -t 30 或 30m）并用 -e 指定活动 ID' };
    }
    if (bareIntegers.length === 1) {
        if (sleepMinutes === undefined) {
            const parsedTime = parseSleepTimeValue(bareIntegers[0]);
            if (!parsedTime.ok) return { ok: false, error: parsedTime.error };
            sleepMinutes = parsedTime.minutes;
        } else if (options.cgEventId !== undefined) {
            return { ok: false, error: '错误: 不能同时通过位置参数和 -e 选项指定活动 ID' };
        } else {
            const candidateEventId = Number(bareIntegers[0]);
            if (!Number.isSafeInteger(candidateEventId) || candidateEventId < 1) {
                return { ok: false, error: '错误: 活动 ID 必须为正整数' };
            }
            eventId = candidateEventId;
        }
    }

    if (serverNames.length > 1) {
        return { ok: false, error: '错误: 参数过多，最多可指定一个睡眠时间、一个活动 ID 和一个服务器' };
    }

    return { ok: true, sleepMinutes, eventId, serverName: serverNames[0] };
}

export type ParsedMonthlySleepArgs =
    | { ok: true; sleepMinutes?: number; targetToken?: string; serverName?: string }
    | { ok: false; error: string };

export function parseMonthlySleepArgs(
    options: { time?: string | number; monthlyRankingId?: string | number },
    args: Array<string | number>,
): ParsedMonthlySleepArgs {
    let sleepMinutes: number | undefined;
    if (options.time !== undefined) {
        const parsedTime = parseSleepTimeValue(options.time);
        if (!parsedTime.ok) return { ok: false, error: parsedTime.error };
        sleepMinutes = parsedTime.minutes;
    }

    const optionTarget = options.monthlyRankingId != null && String(options.monthlyRankingId).trim() !== ''
        ? String(options.monthlyRankingId).trim()
        : undefined;

    let monthToken: string | undefined;
    const bareIntegers: string[] = [];
    const serverNames: string[] = [];

    for (const rawArg of args) {
        const text = normalizeDurationText(String(rawArg ?? ''));
        if (!text) continue;

        const explicit = parseExplicitSleepMinutes(text);
        if (explicit.kind === 'invalid') return { ok: false, error: explicit.error };
        if (explicit.kind === 'duration') {
            if (sleepMinutes !== undefined) {
                return { ok: false, error: '错误: 只能指定一个睡眠时间' };
            }
            sleepMinutes = explicit.minutes;
            continue;
        }

        const monthParsed = parseMonthlyRankingMonthToken(text);
        if (monthParsed.kind === 'invalid_month') {
            return { ok: false, error: monthParsed.error };
        }
        if (monthParsed.kind === 'month') {
            if (monthToken !== undefined || optionTarget !== undefined) {
                return { ok: false, error: '错误: 只能指定一个月榜ID或月份参数' };
            }
            monthToken = text;
            continue;
        }

        if (/^\d+$/.test(text)) {
            bareIntegers.push(text);
            continue;
        }

        if (/^\d+\.\d+$/.test(text)) {
            return { ok: false, error: `错误: 无法识别参数「${text}」，睡眠时间请填整数分钟（如 30、30m、1.5h），月份请填如 2026.12` };
        }

        serverNames.push(String(rawArg).trim());
    }

    if (bareIntegers.length > 1) {
        return { ok: false, error: '错误: 存在多个数字参数，请用 -t 指定睡眠时间（如 -t 30 或 30m）并用月份或 -e 指定月榜' };
    }
    if (bareIntegers.length === 1) {
        if (sleepMinutes === undefined) {
            const parsedTime = parseSleepTimeValue(bareIntegers[0]);
            if (!parsedTime.ok) return { ok: false, error: parsedTime.error };
            sleepMinutes = parsedTime.minutes;
        } else if (monthToken !== undefined || optionTarget !== undefined) {
            return { ok: false, error: '错误: 只能指定一个月榜ID或月份参数' };
        } else {
            monthToken = bareIntegers[0];
        }
    }

    if (serverNames.length > 1) {
        return { ok: false, error: '错误: 参数过多，最多可指定一个睡眠时间、一个月榜ID/月份和一个服务器' };
    }

    return {
        ok: true,
        sleepMinutes,
        targetToken: monthToken ?? optionTarget,
        serverName: serverNames[0],
    };
}
