import type { Config } from '../index';
import type { Server } from '../types/Server';
import { serverNameFuzzySearchResult } from '../api/fuzzySearch';
import { getReplyFromBackend } from '../api/getReplyFromBackend';

const SIMPLE_CALENDAR_MONTH_TOKEN_PATTERN =
    /^(?:本月|当月|上个月|上月|下个月|下月|[+-]\d+|(?:0?[1-9]|1[0-2])|\d{1,2}\s*月|(?:\d{4}|\d{2})\s*[-./．。年]\s*\d{1,2}\s*月?)$/;
const COMPACT_YEAR_MONTH_PATTERN = /^(\d{4})(\d{2})$/;
const EXPLICIT_EVENT_ID_PATTERN = /^(?:#|ev?)(\d+)$/i;
const FLEXIBLE_EVENT_ID_PATTERN = /^(?:#|ev?)?(\d+)$/i;

export function isCalendarMonthToken(token: string): boolean {
    const raw = token.trim();
    if (SIMPLE_CALENDAR_MONTH_TOKEN_PATTERN.test(raw)) {
        return true;
    }
    const compactMatch = COMPACT_YEAR_MONTH_PATTERN.exec(raw);
    if (compactMatch) {
        const year = Number(compactMatch[1]);
        const month = Number(compactMatch[2]);
        return year >= 2015 && year <= 2100 && month >= 1 && month <= 12;
    }
    return false;
}

export function parseCalendarEventIdToken(token: string): number | null {
    const raw = token.trim();
    const explicitMatch = EXPLICIT_EVENT_ID_PATTERN.exec(raw);
    if (explicitMatch) {
        const id = Number(explicitMatch[1]);
        return Number.isSafeInteger(id) && id >= 0 ? id : null;
    }
    if (/^\d+$/.test(raw) && !isCalendarMonthToken(raw)) {
        const id = Number(raw);
        return Number.isSafeInteger(id) && id >= 0 ? id : null;
    }
    return null;
}

async function resolveOptionalServer(
    config: Config,
    serverText?: string,
): Promise<{ ok: true; server?: Server } | { ok: false; error: string }> {
    const clean = serverText?.trim();
    if (!clean) return { ok: true };
    const matched = await serverNameFuzzySearchResult(config, clean);
    if (matched === -1) {
        return { ok: false, error: `错误: 服务器名「${clean}」未能匹配任何服务器` };
    }
    return { ok: true, server: matched };
}

export type ParsedEventCalendarArgs =
    | { ok: true; month?: string; eventId?: number; eventQuery?: string; serverOverride?: Server }
    | { ok: false; error: string };

export async function parseEventCalendarCommandArgs(
    config: Config,
    args: string[],
    serverOption?: string,
    eventOption?: string,
): Promise<ParsedEventCalendarArgs> {
    const cleanArgs = args.map((item) => String(item ?? '').trim()).filter(Boolean);
    const hasServerOption = Boolean(serverOption?.trim());
    const cleanEventOption = eventOption?.trim() || undefined;

    const optionServer = await resolveOptionalServer(config, serverOption);
    if (optionServer.ok === false) return optionServer;
    let serverOverride = optionServer.server;

    // 1. Explicit -e <event> option
    if (cleanEventOption !== undefined) {
        if (cleanArgs.some(isCalendarMonthToken)) {
            return { ok: false, error: '错误: 月份参数与活动参数不能同时指定' };
        }

        const optIdMatch = FLEXIBLE_EVENT_ID_PATTERN.exec(cleanEventOption);
        let eventParts = [cleanEventOption];

        if (cleanArgs.length > 0) {
            if (optIdMatch) {
                if (hasServerOption) {
                    const matched = await serverNameFuzzySearchResult(config, cleanArgs[0]);
                    return {
                        ok: false,
                        error:
                            matched !== -1
                                ? '错误: 已通过 -s 指定服务器，请勿重复指定服务器参数'
                                : `错误: 无法识别参数「${cleanArgs[0]}」，请使用：活动日历 [月份|活动] [服务器]`,
                    };
                }
                if (cleanArgs.length > 1) {
                    return { ok: false, error: '错误: 参数过多，请使用：活动日历 [月份|活动] [服务器]' };
                }
                const serverRes = await resolveOptionalServer(config, cleanArgs[0]);
                if (serverRes.ok === false) return serverRes;
                serverOverride = serverRes.server;
            } else if (!hasServerOption) {
                const lastToken = cleanArgs[cleanArgs.length - 1];
                const lastServer = await serverNameFuzzySearchResult(config, lastToken);
                if (lastServer !== -1) {
                    serverOverride = lastServer;
                    eventParts = [cleanEventOption, ...cleanArgs.slice(0, -1)];
                } else {
                    eventParts = [cleanEventOption, ...cleanArgs];
                }
            } else {
                eventParts = [cleanEventOption, ...cleanArgs];
            }
        }

        const combinedEvent = eventParts.join(' ').trim();
        const combinedIdMatch = FLEXIBLE_EVENT_ID_PATTERN.exec(combinedEvent);
        if (combinedIdMatch) {
            return { ok: true, eventId: Number(combinedIdMatch[1]), serverOverride };
        }
        return { ok: true, eventQuery: combinedEvent, serverOverride };
    }

    // 2. Ordinary positional arguments
    if (cleanArgs.length === 0) {
        return { ok: true, serverOverride };
    }

    const monthIndices = cleanArgs
        .map((token, idx) => (isCalendarMonthToken(token) ? idx : -1))
        .filter((idx) => idx >= 0);

    if (monthIndices.length > 1) {
        return { ok: false, error: '错误: 只能指定一个月份参数' };
    }

    if (monthIndices.length === 1) {
        const month = cleanArgs[monthIndices[0]];
        const rest = cleanArgs.filter((_, idx) => idx !== monthIndices[0]);
        if (rest.some((token) => parseCalendarEventIdToken(token) !== null)) {
            return { ok: false, error: '错误: 月份参数与活动参数不能同时指定' };
        }
        if (rest.length === 0) {
            return { ok: true, month, serverOverride };
        }
        if (rest.length === 1) {
            if (hasServerOption) {
                return { ok: false, error: '错误: 已通过 -s 指定服务器，请勿重复指定服务器参数' };
            }
            const serverRes = await resolveOptionalServer(config, rest[0]);
            if (serverRes.ok === false) return serverRes;
            return { ok: true, month, serverOverride: serverRes.server };
        }
        return { ok: false, error: '错误: 参数过多，请使用：活动日历 [月份|活动] [服务器]' };
    }

    // 3. No month token -> single token (ID, server, or event name)
    if (cleanArgs.length === 1) {
        const token = cleanArgs[0];
        const eventId = parseCalendarEventIdToken(token);
        if (eventId !== null) {
            return { ok: true, eventId, serverOverride };
        }
        const matched = await serverNameFuzzySearchResult(config, token);
        if (matched !== -1) {
            if (hasServerOption) {
                return { ok: false, error: '错误: 已通过 -s 指定服务器，请勿重复指定服务器参数' };
            }
            return { ok: true, serverOverride: matched };
        }
        return { ok: true, eventQuery: token, serverOverride };
    }

    // 4. Multiple non-month tokens (e.g. `330 jp`, `jp 330`, `A Little Magical Me jp`)
    if (!hasServerOption) {
        let rest: string[] | undefined;
        const firstToken = cleanArgs[0];
        if (parseCalendarEventIdToken(firstToken) === null) {
            const firstServer = await serverNameFuzzySearchResult(config, firstToken);
            if (firstServer !== -1) {
                serverOverride = firstServer;
                rest = cleanArgs.slice(1);
            }
        }
        if (rest === undefined) {
            const lastToken = cleanArgs[cleanArgs.length - 1];
            if (parseCalendarEventIdToken(lastToken) === null) {
                const lastServer = await serverNameFuzzySearchResult(config, lastToken);
                if (lastServer !== -1) {
                    serverOverride = lastServer;
                    rest = cleanArgs.slice(0, -1);
                }
            }
        }

        if (rest !== undefined) {
            if (rest.length === 1) {
                const eventId = parseCalendarEventIdToken(rest[0]);
                if (eventId !== null) {
                    return { ok: true, eventId, serverOverride };
                }
            }
            return { ok: true, eventQuery: rest.join(' '), serverOverride };
        }

        if (cleanArgs.length === 2) {
            const id0 = parseCalendarEventIdToken(cleanArgs[0]);
            const id1 = parseCalendarEventIdToken(cleanArgs[1]);
            if (id0 !== null && id1 === null) {
                return { ok: false, error: `错误: 服务器名「${cleanArgs[1]}」未能匹配任何服务器` };
            }
            if (id1 !== null && id0 === null) {
                return { ok: false, error: `错误: 服务器名「${cleanArgs[0]}」未能匹配任何服务器` };
            }
            if (id0 !== null && id1 !== null) {
                return { ok: false, error: `错误: 无法识别参数「${cleanArgs[1]}」，请使用：活动日历 [月份|活动] [服务器]` };
            }
        }

        return { ok: true, eventQuery: cleanArgs.join(' '), serverOverride };
    }

    if (cleanArgs.length === 2) {
        const id0 = parseCalendarEventIdToken(cleanArgs[0]);
        const id1 = parseCalendarEventIdToken(cleanArgs[1]);
        const other = id0 !== null && id1 === null ? cleanArgs[1] : id1 !== null && id0 === null ? cleanArgs[0] : undefined;
        if (other !== undefined) {
            const matched = await serverNameFuzzySearchResult(config, other);
            return {
                ok: false,
                error:
                    matched !== -1
                        ? '错误: 已通过 -s 指定服务器，请勿重复指定服务器参数'
                        : `错误: 无法识别参数「${other}」，请使用：活动日历 [月份|活动] [服务器]`,
            };
        }
    }

    return { ok: true, eventQuery: cleanArgs.join(' '), serverOverride };
}

export async function commandEventCalendar(
    config: Config,
    mainServer: Server,
    displayedServerList: Server[],
    month?: string,
    year?: number,
    eventId?: number,
    eventQuery?: string,
) {
    return await getReplyFromBackend(`${config.backendUrl}/eventCalendar`, {
        mainServer,
        displayedServerList,
        ...(month !== undefined && { month }),
        ...(year !== undefined && { year }),
        ...(eventId !== undefined && { eventId }),
        ...(eventQuery !== undefined && { eventQuery }),
        useEasyBG: config.useEasyBG,
        compress: config.compress,
    });
}
