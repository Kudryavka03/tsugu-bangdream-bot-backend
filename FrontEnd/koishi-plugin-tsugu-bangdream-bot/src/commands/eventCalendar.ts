import type { Config } from '../index';
import type { Server } from '../types/Server';
import { serverNameFuzzySearchResult } from '../api/fuzzySearch';
import { getReplyFromBackend } from '../api/getReplyFromBackend';

const CALENDAR_MONTH_TOKEN_PATTERN =
    /^(?:本月|当月|上个月|上月|下个月|下月|[+-]\d+|\d{1,2}\s*月?|\d{4}\s*[-./年]\s*\d{1,2}\s*月?|\d{6})$/;

export function isCalendarMonthToken(token: string): boolean {
    return CALENDAR_MONTH_TOKEN_PATTERN.test(token.trim());
}

export async function parseEventCalendarCommandArgs(
    config: Config,
    args: string[],
    serverOption?: string,
): Promise<{ ok: true; month?: string; serverOverride?: Server } | { ok: false; error: string }> {
    const cleanArgs = args.map((item) => String(item ?? '').trim()).filter(Boolean);
    if (cleanArgs.length > 2) {
        return { ok: false, error: '错误: 参数过多，请使用：活动日历 [月份] [服务器]' };
    }

    let month: string | undefined;
    let serverText: string | undefined = serverOption?.trim() || undefined;

    for (const token of cleanArgs) {
        if (isCalendarMonthToken(token)) {
            if (month !== undefined) {
                return { ok: false, error: '错误: 只能指定一个月份参数' };
            }
            month = token;
        } else {
            if (serverText !== undefined) {
                return {
                    ok: false,
                    error: serverOption?.trim()
                        ? '错误: 已通过 -s 指定服务器，请勿重复指定服务器参数'
                        : `错误: 无法识别参数「${token}」，请使用：活动日历 [月份] [服务器]`,
                };
            }
            serverText = token;
        }
    }

    let serverOverride: Server | undefined;
    if (serverText !== undefined) {
        const matched = await serverNameFuzzySearchResult(config, serverText);
        if (matched === -1) {
            return { ok: false, error: `错误: 服务器名「${serverText}」未能匹配任何服务器` };
        }
        serverOverride = matched;
    }

    return { ok: true, month, serverOverride };
}

export async function commandEventCalendar(
    config: Config,
    mainServer: Server,
    displayedServerList: Server[],
    month?: string,
    year?: number,
) {
    return await getReplyFromBackend(`${config.backendUrl}/eventCalendar`, {
        mainServer,
        displayedServerList,
        ...(month !== undefined && { month }),
        ...(year !== undefined && { year }),
        useEasyBG: config.useEasyBG,
        compress: config.compress,
    });
}
