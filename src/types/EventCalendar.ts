import mainAPI from '@/types/_Main';
import { serverNameFullList } from '@/config';
import {
    GetProbablyTimeDifference,
    canEstimateEventStart,
    getDateByServerTimezone,
    normalizeTimestamp,
} from '@/components/list/time';
import { createFullNameMatcher, fuzzySearch, match } from '@/fuzzySearch';
import { AVE_MUJICA_BAND_ID } from '@/types/Band';
import {
    BUILTIN_CN_HOLIDAY_SCHEDULE,
    CalendarHolidayItem,
    CalendarHolidayKind,
    CnHolidayRawDay,
    CnHolidayYearProvider,
    collectCalendarHolidays,
    INTERNATIONAL_FESTIVALS,
} from '@/types/CalendarHoliday';
import { Character, CharacterBirthday, getCharacterBirthdayList } from '@/types/Character';

export {
    BUILTIN_CN_HOLIDAY_SCHEDULE,
    CalendarHolidayItem,
    CalendarHolidayKind,
    CnHolidayRawDay,
    CnHolidayYearProvider,
    collectCalendarHolidays,
    INTERNATIONAL_FESTIVALS,
};
import { Event, getPresentEvent } from '@/types/Event';
import { Server, getServerByPriority } from '@/types/Server';

export const DAY_MS = 24 * 60 * 60 * 1000;

export interface EventCalendarColor {
    bg: string;
    border: string;
    text: string;
}

export interface CalendarGridCell {
    index: number;
    row: number;
    col: number;
    year: number;
    month: number;
    day: number;
    dayUtcMs: number;
    dayOfWeek: number;
    isCurrentMonth: boolean;
    isToday: boolean;
}

export interface CalendarEventItem {
    eventId: number;
    eventType: string;
    eventName: Array<string | null>;
    attributes: Array<{ attribute: 'happy' | 'cool' | 'powerful' | 'pure'; percent: number }>;
    characters: Array<{ characterId: number; percent: number }>;
    startAtMs: number;
    endAtMs: number;
    startDayUtc: number;
    endDayUtc: number;
    durationDays: number;
    isPredicted: boolean;
    color?: EventCalendarColor;
}

export interface CalendarWeekSegment {
    event: CalendarEventItem;
    row: number;
    colStart: number;
    colEnd: number;
    lane: number;
    continuesLeft: boolean;
    continuesRight: boolean;
}

export interface CalendarSongItem {
    songId: number;
    musicTitle: Array<string | null>;
    bandId: number;
    publishedAtMs: number;
    dayUtcMs: number;
    isPredicted?: boolean;
}

export interface CalendarSpecialSongItem {
    songId: number;
    musicTitle: Array<string | null>;
    bandId: number;
    playLevel: number | null;
    publishedAtMs: number;
    dayUtcMs: number;
}

export interface CalendarBirthdayItem {
    characterId: number;
    character: Character;
}

export interface CalendarCardItem {
    cardId: number;
    characterId: number;
    bandId: number;
    rarity: number;
    attribute: 'cool' | 'happy' | 'pure' | 'powerful';
    type: string;
    releasedAtMs: number;
    dayUtcMs: number;
    isPredicted?: boolean;
}

export interface CalendarMonthData {
    server: Server;
    year: number;
    month: number;
    gridStartUtc: number;
    gridEndUtc: number;
    cells: CalendarGridCell[];
    events: CalendarEventItem[];
    weekSegments: CalendarWeekSegment[][];
    songsByDayUtc: Map<number, CalendarSongItem[]>;
    specialSongsByDayUtc: Map<number, CalendarSpecialSongItem[]>;
    birthdaysByDayUtc: Map<number, CalendarBirthdayItem[]>;
    cardsByDayUtc: Map<number, CalendarCardItem[]>;
    holidaysByDayUtc?: Map<number, CalendarHolidayItem>;
}

const DISTINCT_EVENT_PALETTE: ReadonlyArray<EventCalendarColor> = [
    { bg: '#ebf5ff', border: '#1d6bff', text: '#0b46b8' },
    { bg: '#ffedf5', border: '#f03e84', text: '#b81858' },
    { bg: '#fff4e5', border: '#f08218', text: '#b35600' },
    { bg: '#e7faec', border: '#19a848', text: '#0d732f' },
    { bg: '#f4ebff', border: '#8e3df2', text: '#5e1ab5' },
    { bg: '#e4f8fb', border: '#119cb0', text: '#086b7a' },
    { bg: '#fff0eb', border: '#eb5628', text: '#ad310b' },
    { bg: '#f3f8e2', border: '#6c9c11', text: '#486b05' },
    { bg: '#eceeff', border: '#4c56e8', text: '#2b33ab' },
    { bg: '#fdf0f9', border: '#d435b0', text: '#941978' },
    { bg: '#e6f7f2', border: '#14967b', text: '#0a6653' },
    { bg: '#fff8e1', border: '#d99b00', text: '#8f6300' },
];

const RELATIVE_MONTH_MAP: Record<string, number> = {
    '本月': 0,
    '当月': 0,
    '上月': -1,
    '上个月': -1,
    '下月': 1,
    '下个月': 1,
};

function isValidYearMonth(year: number, month: number): boolean {
    return Number.isSafeInteger(year) && year >= 2015 && year <= 2100 && Number.isSafeInteger(month) && month >= 1 && month <= 12;
}

function addMonths(baseYear: number, baseMonth: number, offset: number): { year: number; month: number } {
    const totalMonths = baseYear * 12 + (baseMonth - 1) + offset;
    const year = Math.floor(totalMonths / 12);
    const month = ((totalMonths % 12) + 12) % 12 + 1;
    return { year, month };
}

/**
 * Parse optional calendar month/year input against the target server's current date.
 */
export function parseCalendarMonthInput(
    monthInput?: string | number | null,
    yearInput?: number | null,
    server: Server = Server.cn,
    now: number = Date.now(),
): { ok: true; year: number; month: number } | { ok: false; error: string } {
    const serverNow = getDateByServerTimezone(now, server);
    const currentYear = serverNow.getUTCFullYear();
    const currentMonth = serverNow.getUTCMonth() + 1;

    if (yearInput != null && (!Number.isSafeInteger(yearInput) || yearInput < 2015 || yearInput > 2100)) {
        return { ok: false, error: '错误: 年份须为 2015 到 2100 之间的整数' };
    }

    if (monthInput == null || (typeof monthInput === 'string' && !monthInput.trim())) {
        const year = yearInput ?? currentYear;
        return { ok: true, year, month: currentMonth };
    }

    if (typeof monthInput === 'number') {
        const year = yearInput ?? currentYear;
        if (!isValidYearMonth(year, monthInput)) {
            return { ok: false, error: '错误: 月份须为 1 到 12 之间的整数' };
        }
        return { ok: true, year, month: monthInput };
    }

    const raw = monthInput.trim();
    if (Object.prototype.hasOwnProperty.call(RELATIVE_MONTH_MAP, raw)) {
        const shifted = addMonths(currentYear, currentMonth, RELATIVE_MONTH_MAP[raw]);
        return isValidYearMonth(shifted.year, shifted.month)
            ? { ok: true, ...shifted }
            : { ok: false, error: '错误: 计算后的月份超出有效范围 (2015~2100)' };
    }

    const relMatch = /^([+-]\d+)$/.exec(raw);
    if (relMatch) {
        const offset = Number(relMatch[1]);
        if (!Number.isSafeInteger(offset) || Math.abs(offset) > 120) {
            return { ok: false, error: '错误: 相对月份偏移范围过大' };
        }
        const shifted = addMonths(currentYear, currentMonth, offset);
        return isValidYearMonth(shifted.year, shifted.month)
            ? { ok: true, ...shifted }
            : { ok: false, error: '错误: 计算后的月份超出有效范围 (2015~2100)' };
    }

    const ymSepMatch = /^(\d{4}|\d{2})\s*[-./．。年]\s*(\d{1,2})\s*月?$/.exec(raw);
    if (ymSepMatch) {
        const yearToken = ymSepMatch[1];
        const year = yearToken.length === 2 ? 2000 + Number(yearToken) : Number(yearToken);
        const month = Number(ymSepMatch[2]);
        if (!isValidYearMonth(year, month)) {
            return { ok: false, error: '错误: 月份格式无效，年份须在 2015~2100 且月份在 1~12 之间' };
        }
        return { ok: true, year, month };
    }

    const ymCompactMatch = /^(\d{4})(\d{2})$/.exec(raw);
    if (ymCompactMatch) {
        const year = Number(ymCompactMatch[1]);
        const month = Number(ymCompactMatch[2]);
        if (!isValidYearMonth(year, month)) {
            return { ok: false, error: '错误: 月份格式无效，年份须在 2015~2100 且月份在 1~12 之间' };
        }
        return { ok: true, year, month };
    }

    const monthOnlyMatch = /^(\d{1,2})\s*月?$/.exec(raw);
    if (monthOnlyMatch) {
        const year = yearInput ?? currentYear;
        const month = Number(monthOnlyMatch[1]);
        if (!isValidYearMonth(year, month)) {
            return { ok: false, error: '错误: 月份须为 1 到 12 之间的整数' };
        }
        return { ok: true, year, month };
    }

    return { ok: false, error: `错误: 无法识别月份参数「${raw}」，支持 12、12月、2026-12、2026.12、26.12、+1、下月 等格式` };
}

export const CALENDAR_EVENT_TYPE_LABELS: Readonly<Record<string, string>> = {
    story: '一般活动',
    versus: '对邦',
    live_try: '试炼EX',
    challenge: '挑战CP',
    mission_live: '任务LIVE',
    festival: '团队FES',
    medley: '组曲',
};

export function resolveCalendarEventTypeLabel(eventType?: string | null): string {
    const clean = typeof eventType === 'string' ? eventType.trim() : '';
    if (!clean) return '';
    if (Object.prototype.hasOwnProperty.call(CALENDAR_EVENT_TYPE_LABELS, clean)) {
        return CALENDAR_EVENT_TYPE_LABELS[clean];
    }
    return clean;
}

/** Convert a timestamp to the UTC midnight epoch representing that date in the target server's timezone. */
export function toServerDayUtc(timestampMs: number, server: Server): number {
    const d = getDateByServerTimezone(timestampMs, server);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Build a fixed 7x6 (42-cell) calendar grid starting on Sunday (col 0 = 日 .. col 6 = 六).
 * The 1st day of the target month is always placed in row 0.
 */
export function buildCalendarGrid(
    year: number,
    month: number,
    server: Server = Server.cn,
    now: number = Date.now(),
): { gridStartUtc: number; gridEndUtc: number; cells: CalendarGridCell[] } {
    const firstOfMonthUtc = Date.UTC(year, month - 1, 1);
    const firstDow = new Date(firstOfMonthUtc).getUTCDay(); // 0 (Sun) .. 6 (Sat)
    const gridStartUtc = Date.UTC(year, month - 1, 1 - firstDow);
    const todayUtc = toServerDayUtc(now, server);

    const cells: CalendarGridCell[] = [];
    for (let i = 0; i < 42; i++) {
        const dayUtcMs = gridStartUtc + i * DAY_MS;
        const d = new Date(dayUtcMs);
        const cellYear = d.getUTCFullYear();
        const cellMonth = d.getUTCMonth() + 1;
        const cellDay = d.getUTCDate();
        cells.push({
            index: i,
            row: Math.floor(i / 7),
            col: i % 7,
            year: cellYear,
            month: cellMonth,
            day: cellDay,
            dayUtcMs,
            dayOfWeek: d.getUTCDay(),
            isCurrentMonth: cellYear === year && cellMonth === month,
            isToday: dayUtcMs === todayUtc,
        });
    }

    return {
        gridStartUtc,
        gridEndUtc: gridStartUtc + 41 * DAY_MS,
        cells,
    };
}

function parseTimestampOrNull(raw: unknown): number | null {
    if (raw == null || raw === '') return null;
    const n = normalizeTimestamp(raw as number | string);
    return Number.isFinite(n) ? n : null;
}

function getInclusiveEndDayUtc(startMs: number, endMs: number, server: Server): number {
    const effectiveEnd = endMs > startMs ? endMs - 1 : startMs;
    return toServerDayUtc(effectiveEnd, server);
}

function getCalendarPredictionBaseEvent(rawEvents: Record<string, any>, server: Server): Event | null {
    if (!canEstimateEventStart(server)) return null;

    const present = getPresentEvent(server);
    if (
        present &&
        present.isExist &&
        present.eventId < 1000 &&
        present.startAt?.[server] != null &&
        present.endAt?.[server] != null
    ) {
        return present;
    }

    let bestId: number | null = null;
    let bestStartAt = -Infinity;
    for (const [idKey, ev] of Object.entries(rawEvents)) {
        const eventId = Number(idKey);
        if (!Number.isSafeInteger(eventId) || eventId >= 1000 || !ev) continue;
        const startAtMs = parseTimestampOrNull(ev.startAt?.[server]);
        const endAtMs = parseTimestampOrNull(ev.endAt?.[server]);
        if (startAtMs == null || endAtMs == null || endAtMs < startAtMs) continue;
        if (startAtMs > bestStartAt || (startAtMs === bestStartAt && eventId > (bestId ?? -1))) {
            bestId = eventId;
            bestStartAt = startAtMs;
        }
    }

    return bestId != null ? new Event(bestId) : null;
}

/**
 * Collect both officially confirmed events and predicted future events (using shared GetProbablyTimeDifference)
 * that overlap [gridStartUtc, gridEndUtc].
 */
export function collectCalendarEvents(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
): CalendarEventItem[] {
    const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
    const officialEvents: CalendarEventItem[] = [];
    const predictedEvents: CalendarEventItem[] = [];
    const baseEvent = getCalendarPredictionBaseEvent(rawEvents, server);

    for (const [idKey, ev] of Object.entries(rawEvents)) {
        const eventId = Number(idKey);
        if (!Number.isSafeInteger(eventId) || !ev) continue;

        const startAtMs = parseTimestampOrNull(ev.startAt?.[server]);
        const endAtMs = parseTimestampOrNull(ev.endAt?.[server]);
        if (startAtMs != null && endAtMs != null && endAtMs >= startAtMs) {
            const startDayUtc = toServerDayUtc(startAtMs, server);
            const endDayUtc = getInclusiveEndDayUtc(startAtMs, endAtMs, server);
            const durationDays = Math.max(1, Math.round((endDayUtc - startDayUtc) / DAY_MS) + 1);
            officialEvents.push({
                eventId,
                eventType: ev.eventType || 'story',
                eventName: Array.isArray(ev.eventName) ? ev.eventName : [],
                attributes: Array.isArray(ev.attributes) ? ev.attributes : [],
                characters: Array.isArray(ev.characters) ? ev.characters : [],
                startAtMs,
                endAtMs,
                startDayUtc,
                endDayUtc,
                durationDays,
                isPredicted: false,
            });
            continue;
        }

        if (!baseEvent || eventId >= 1000) continue;
        const jpStartAtMs = parseTimestampOrNull(ev.startAt?.[Server.jp]);
        const jpEndAtMs = parseTimestampOrNull(ev.endAt?.[Server.jp]);
        if (jpStartAtMs == null || jpEndAtMs == null || jpEndAtMs < jpStartAtMs) continue;

        const predStartAtMs = GetProbablyTimeDifference(eventId, baseEvent, server);
        if (!Number.isFinite(predStartAtMs)) continue;

        const jpStartDayUtc = toServerDayUtc(jpStartAtMs, Server.jp);
        const jpEndDayUtc = getInclusiveEndDayUtc(jpStartAtMs, jpEndAtMs, Server.jp);
        const jpDurationDays = Math.max(1, Math.round((jpEndDayUtc - jpStartDayUtc) / DAY_MS) + 1);

        const predStartDayUtc = toServerDayUtc(predStartAtMs, server);
        const predEndDayUtc = predStartDayUtc + (jpDurationDays - 1) * DAY_MS;

        predictedEvents.push({
            eventId,
            eventType: ev.eventType || 'story',
            eventName: Array.isArray(ev.eventName) ? ev.eventName : [],
            attributes: Array.isArray(ev.attributes) ? ev.attributes : [],
            characters: Array.isArray(ev.characters) ? ev.characters : [],
            startAtMs: predStartAtMs,
            endAtMs: predStartAtMs + (jpEndAtMs - jpStartAtMs),
            startDayUtc: predStartDayUtc,
            endDayUtc: predEndDayUtc,
            durationDays: jpDurationDays,
            isPredicted: true,
        });
    }

    return [...officialEvents, ...predictedEvents]
        .filter((item) => item.endDayUtc >= gridStartUtc && item.startDayUtc <= gridEndUtc)
        .sort((a, b) => a.startDayUtc - b.startDayUtc || (a.isPredicted ? 1 : 0) - (b.isPredicted ? 1 : 0) || a.eventId - b.eventId);
}

export type ResolveCalendarEventMonthResult =
    | { ok: true; year: number; month: number; eventId: number; isPredicted: boolean }
    | { ok: false; error: string };

function getLocalizedEventName(eventName: Array<string | null> | undefined, server: Server): string {
    if (!Array.isArray(eventName)) return '';
    const priorityOrder: Server[] = [server, Server.cn, Server.jp, Server.tw, Server.en, Server.kr].filter(
        (item, index, arr) => arr.indexOf(item) === index,
    );
    const idx = getServerByPriority(eventName.map((name) => name || null), priorityOrder);
    return (eventName[idx] ?? '').trim();
}

/**
 * Resolve the calendar year/month for an eventId by its official start time on `server`,
 * falling back to its predicted start date via GetProbablyTimeDifference when available.
 */
export function resolveCalendarMonthByEventId(
    eventId: number,
    server: Server = Server.cn,
): ResolveCalendarEventMonthResult {
    if (!Number.isSafeInteger(eventId) || eventId <= 0) {
        return { ok: false, error: '错误: 活动不存在' };
    }

    const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
    const ev = rawEvents[String(eventId)];
    if (!ev) {
        return { ok: false, error: '错误: 活动不存在' };
    }

    const startAtMs = parseTimestampOrNull(ev.startAt?.[server]);
    if (startAtMs != null) {
        const d = getDateByServerTimezone(startAtMs, server);
        const year = d.getUTCFullYear();
        const month = d.getUTCMonth() + 1;
        if (isValidYearMonth(year, month)) {
            return { ok: true, year, month, eventId, isPredicted: false };
        }
    }

    const baseEvent = getCalendarPredictionBaseEvent(rawEvents, server);
    if (baseEvent) {
        const predStartAtMs = GetProbablyTimeDifference(eventId, baseEvent, server);
        if (Number.isFinite(predStartAtMs)) {
            const d = getDateByServerTimezone(predStartAtMs, server);
            const year = d.getUTCFullYear();
            const month = d.getUTCMonth() + 1;
            if (isValidYearMonth(year, month)) {
                return { ok: true, year, month, eventId, isPredicted: true };
            }
        }
    }

    const name = getLocalizedEventName(ev.eventName, server);
    const nameSuffix = name ? `（${name}）` : '';
    const serverName = serverNameFullList[server] ?? Server[server];
    return {
        ok: false,
        error: `错误: 活动 ${eventId}${nameSuffix} 在${serverName}没有时间信息`,
    };
}

/**
 * Resolve an event ID or keyword/title query into its calendar month on `server`.
 */
export function resolveCalendarMonthByEventQuery(
    query: string,
    server: Server = Server.cn,
): ResolveCalendarEventMonthResult {
    const raw = String(query ?? '').trim();
    if (!raw) {
        return { ok: false, error: '错误: 活动不存在' };
    }

    const directIdMatch = /^(?:#|ev?)?(\d+)$/i.exec(raw);
    if (directIdMatch) {
        return resolveCalendarMonthByEventId(Number(directIdMatch[1]), server);
    }

    const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
    const matches = fuzzySearch(raw, 'event');
    if (Object.keys(matches).length === 0) {
        return { ok: false, error: '错误: 活动不存在' };
    }

    const matchesName = createFullNameMatcher(matches._all?.flatMap((term) =>
        typeof term === 'string' ? [term, term.trimStart().replace(/^(?:查活动\s+)+/, '')] : [],
    ));

    const matchedEvents: Array<{ eventId: number; eventName: Array<string | null> }> = [];
    const fullMatches: Array<{ eventId: number; eventName: Array<string | null> }> = [];

    for (const [idKey, ev] of Object.entries(rawEvents)) {
        const eventId = Number(idKey);
        if (!Number.isSafeInteger(eventId) || !ev) continue;

        const target: Record<string, any> =
            Array.isArray(ev.attributes) && Array.isArray(ev.characters)
                ? new Event(eventId)
                : {
                    eventId,
                    eventType: ev.eventType ?? 'story',
                    eventName: Array.isArray(ev.eventName) ? ev.eventName : [],
                    nickname: Array.isArray(ev.nickname) ? ev.nickname : [],
                    characterId: [],
                    attribute: [],
                    bandId: [],
                };

        const isFullMatch = matchesName(target.eventName, target.nickname);
        if (!isFullMatch && fullMatches.length > 0) continue;

        const isMatch = isFullMatch || match(matches, target, ['eventId']);
        if (isMatch) {
            (isFullMatch ? fullMatches : matchedEvents).push({
                eventId,
                eventName: Array.isArray(ev.eventName) ? ev.eventName : [],
            });
        }
    }

    const resolvedList = fullMatches.length > 0 ? fullMatches : matchedEvents;
    if (resolvedList.length === 0) {
        return { ok: false, error: '错误: 活动不存在' };
    }

    if (resolvedList.length === 1) {
        return resolveCalendarMonthByEventId(resolvedList[0].eventId, server);
    }

    const sorted = [...resolvedList].sort((a, b) => b.eventId - a.eventId);
    const preview = sorted
        .slice(0, 5)
        .map((item) => {
            const name = getLocalizedEventName(item.eventName, server);
            return `• ID:${item.eventId}${name ? ` ${name}` : ''}`;
        })
        .join('\n');

    return {
        ok: false,
        error: `错误: 匹配到多个活动（共 ${sorted.length} 个），请使用活动 ID 或更精确的名称查询：\n${preview}`,
    };
}

export const ATTRIBUTE_EVENT_COLORS: Readonly<Record<'happy' | 'cool' | 'pure' | 'powerful', EventCalendarColor>> = {
    happy: { bg: '#fff3e6', border: '#ff7a1a', text: '#b84700' },
    cool: { bg: '#eef2ff', border: '#4057e3', text: '#2438a8' },
    pure: { bg: '#ebfaea', border: '#38b522', text: '#1d7510' },
    powerful: { bg: '#ffedf1', border: '#ff345a', text: '#b81438' },
};

/**
 * Assign attribute-matched colors for single-attribute events (both official and predicted),
 * falling back to distinct palette colors when an event has no single attribute.
 */
export function assignDistinctEventColors(events: CalendarEventItem[]): Map<number, EventCalendarColor> {
    const colorMap = new Map<number, EventCalendarColor>();
    let fallbackIndex = 0;

    for (const event of events) {
        if (colorMap.has(event.eventId)) {
            event.color = colorMap.get(event.eventId);
            continue;
        }

        const singleAttr = event.attributes?.length === 1 ? event.attributes[0]?.attribute : undefined;
        let color: EventCalendarColor;
        if (singleAttr && Object.prototype.hasOwnProperty.call(ATTRIBUTE_EVENT_COLORS, singleAttr)) {
            color = ATTRIBUTE_EVENT_COLORS[singleAttr];
        } else if (fallbackIndex < DISTINCT_EVENT_PALETTE.length) {
            color = DISTINCT_EVENT_PALETTE[fallbackIndex];
            fallbackIndex++;
        } else {
            const extraIndex = fallbackIndex - DISTINCT_EVENT_PALETTE.length;
            const hue = Math.round(((extraIndex * 137.508 + 25) % 360));
            const lightness = 94 - (extraIndex % 3) * 2;
            color = {
                bg: `hsl(${hue}, 85%, ${lightness}%)`,
                border: `hsl(${hue}, 78%, 46%)`,
                text: `hsl(${hue}, 75%, 30%)`,
            };
            fallbackIndex++;
        }

        colorMap.set(event.eventId, color);
        event.color = color;
    }

    return colorMap;
}

/**
 * Split multi-day events into per-week segments across the 6 calendar rows and allocate non-overlapping lanes.
 */
export function buildWeekEventSegments(events: CalendarEventItem[], gridStartUtc: number): CalendarWeekSegment[][] {
    const rows: CalendarWeekSegment[][] = Array.from({ length: 6 }, () => []);

    for (let row = 0; row < 6; row++) {
        const rowStartUtc = gridStartUtc + row * 7 * DAY_MS;
        const rowEndUtc = rowStartUtc + 6 * DAY_MS;
        const rowSegments: Array<Omit<CalendarWeekSegment, 'lane'>> = [];

        for (const event of events) {
            if (event.endDayUtc < rowStartUtc || event.startDayUtc > rowEndUtc) continue;
            const clippedStart = Math.max(event.startDayUtc, rowStartUtc);
            const clippedEnd = Math.min(event.endDayUtc, rowEndUtc);
            const colStart = Math.max(0, Math.min(6, Math.round((clippedStart - rowStartUtc) / DAY_MS)));
            const colEnd = Math.max(colStart, Math.min(6, Math.round((clippedEnd - rowStartUtc) / DAY_MS)));

            rowSegments.push({
                event,
                row,
                colStart,
                colEnd,
                continuesLeft: event.startDayUtc < rowStartUtc,
                continuesRight: event.endDayUtc > rowEndUtc,
            });
        }

        rowSegments.sort((a, b) => a.colStart - b.colStart || (b.colEnd - b.colStart) - (a.colEnd - a.colStart) || a.event.eventId - b.event.eventId);

        const laneEndCols: number[] = [];
        for (const seg of rowSegments) {
            let lane = laneEndCols.findIndex((lastCol) => lastCol < seg.colStart);
            if (lane === -1) {
                lane = laneEndCols.length;
                laneEndCols.push(seg.colEnd);
            } else {
                laneEndCols[lane] = seg.colEnd;
            }
            rows[row].push({ ...seg, lane });
        }
    }

    return rows;
}

const ULTRA_HIGH_DIFFICULTY_TITLE_RE = /超高[難难][易]?度|\[New SPECIAL Difficulty\]/i;
const ULTRA_HIGH_DIFFICULTY_MAX_LEVEL = 30;

/**
 * Identify ultra-high-difficulty charts/specials (e.g. `[超高難易度 SPECIAL]` or playLevel > 30)
 * so they are excluded from predicted song schedules.
 */
export function isUltraHighDifficultySong(rawSong: any): boolean {
    if (!rawSong) return false;

    if (Array.isArray(rawSong.musicTitle)) {
        for (const title of rawSong.musicTitle) {
            if (typeof title === 'string' && ULTRA_HIGH_DIFFICULTY_TITLE_RE.test(title)) {
                return true;
            }
        }
    }

    if (rawSong.difficulty && typeof rawSong.difficulty === 'object') {
        for (const diff of Object.values(rawSong.difficulty as Record<string, any>)) {
            const level = Number(diff?.playLevel ?? 0);
            if (Number.isFinite(level) && level > ULTRA_HIGH_DIFFICULTY_MAX_LEVEL) {
                return true;
            }
        }
    }

    return false;
}

export function collectCalendarSongs(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
    events: CalendarEventItem[] = [],
): Map<number, CalendarSongItem[]> {
    const rawSongs = (mainAPI['songs'] ?? {}) as Record<string, any>;
    const songsByDayUtc = new Map<number, CalendarSongItem[]>();
    const predictedEvents = canEstimateEventStart(server) ? events.filter((ev) => ev.isPredicted) : [];
    const jpSongsByJpDayUtc = new Map<number, Array<{ songId: number; rawSong: any; jpPublishedAtMs: number }>>();

    for (const [idKey, rawSong] of Object.entries(rawSongs)) {
        const songId = Number(idKey);
        if (!Number.isSafeInteger(songId) || !rawSong) continue;

        const publishedAtMs = parseTimestampOrNull(rawSong.publishedAt?.[server]);
        if (publishedAtMs == null || publishedAtMs <= 0) {
            if (predictedEvents.length > 0 && !isUltraHighDifficultySong(rawSong)) {
                const jpPublishedAtMs = parseTimestampOrNull(rawSong.publishedAt?.[Server.jp]);
                if (jpPublishedAtMs != null && jpPublishedAtMs > 0) {
                    const jpDayUtc = toServerDayUtc(jpPublishedAtMs, Server.jp);
                    const bucket = jpSongsByJpDayUtc.get(jpDayUtc) ?? [];
                    bucket.push({ songId, rawSong, jpPublishedAtMs });
                    jpSongsByJpDayUtc.set(jpDayUtc, bucket);
                }
            }
            continue;
        }

        const dayUtcMs = toServerDayUtc(publishedAtMs, server);
        if (dayUtcMs < gridStartUtc || dayUtcMs > gridEndUtc) continue;

        const list = songsByDayUtc.get(dayUtcMs) ?? [];
        list.push({
            songId,
            musicTitle: Array.isArray(rawSong.musicTitle) ? rawSong.musicTitle : [],
            bandId: Number(rawSong.bandId ?? 0),
            publishedAtMs,
            dayUtcMs,
        });
        songsByDayUtc.set(dayUtcMs, list);
    }

    if (predictedEvents.length > 0 && jpSongsByJpDayUtc.size > 0) {
        for (const bucket of jpSongsByJpDayUtc.values()) {
            bucket.sort((a, b) => a.jpPublishedAtMs - b.jpPublishedAtMs || a.songId - b.songId);
        }

        const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
        const predictedSongIds = new Set<number>();

        const appendPredictedSongsForDay = (jpDayUtc: number, targetDayUtc: number, targetPublishedAtMs: number) => {
            if (targetDayUtc < gridStartUtc || targetDayUtc > gridEndUtc) return;
            const candidates = jpSongsByJpDayUtc.get(jpDayUtc);
            if (!candidates?.length) return;

            const list = songsByDayUtc.get(targetDayUtc) ?? [];
            for (const { songId, rawSong } of candidates) {
                if (predictedSongIds.has(songId) || list.some((item) => item.songId === songId)) continue;
                predictedSongIds.add(songId);
                list.push({
                    songId,
                    musicTitle: Array.isArray(rawSong.musicTitle) ? rawSong.musicTitle : [],
                    bandId: Number(rawSong.bandId ?? 0),
                    publishedAtMs: targetPublishedAtMs,
                    dayUtcMs: targetDayUtc,
                    isPredicted: true,
                });
            }
            if (list.length > 0) {
                songsByDayUtc.set(targetDayUtc, list);
            }
        };

        for (const ev of predictedEvents) {
            const rawEv = rawEvents[String(ev.eventId)];
            const jpStartAtMs = parseTimestampOrNull(rawEv?.startAt?.[Server.jp]);
            const jpEndAtMs = parseTimestampOrNull(rawEv?.endAt?.[Server.jp]);
            if (jpStartAtMs == null || jpEndAtMs == null || jpEndAtMs < jpStartAtMs) continue;

            const jpStartDayUtc = toServerDayUtc(jpStartAtMs, Server.jp);
            const jpEndDayUtc = getInclusiveEndDayUtc(jpStartAtMs, jpEndAtMs, Server.jp);
            const jpDurationDays = Math.max(1, Math.round((jpEndDayUtc - jpStartDayUtc) / DAY_MS) + 1);
            const maxIntermediateDayUtc = Math.max(ev.startDayUtc, ev.endDayUtc - DAY_MS);

            // Pin Day 1 songs to predicted event's first day
            appendPredictedSongsForDay(jpStartDayUtc, ev.startDayUtc, ev.startAtMs);

            // Map intermediate days (Day 2 through second-to-last day) sequentially without overflowing into Last Day
            for (let offset = 1; offset < jpDurationDays - 1; offset++) {
                const jpDayUtc = jpStartDayUtc + offset * DAY_MS;
                const targetDayUtc = Math.min(ev.startDayUtc + offset * DAY_MS, maxIntermediateDayUtc);
                appendPredictedSongsForDay(jpDayUtc, targetDayUtc, ev.startAtMs + offset * DAY_MS);
            }

            // Pin Last Day songs to predicted event's last day
            if (jpEndDayUtc !== jpStartDayUtc) {
                appendPredictedSongsForDay(jpEndDayUtc, ev.endDayUtc, ev.endAtMs);
            }
        }
    }

    for (const list of songsByDayUtc.values()) {
        list.sort(
            (a, b) =>
                (a.isPredicted ? 1 : 0) - (b.isPredicted ? 1 : 0) ||
                a.publishedAtMs - b.publishedAtMs ||
                a.songId - b.songId,
        );
    }

    return songsByDayUtc;
}

/**
 * Collect songs whose SPECIAL difficulty (`difficulty['4'].publishedAt[server]`) is scheduled inside [gridStartUtc, gridEndUtc].
 */
export function collectCalendarSpecialSongs(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
): Map<number, CalendarSpecialSongItem[]> {
    const rawSongs = (mainAPI['songs'] ?? {}) as Record<string, any>;
    const specialSongsByDayUtc = new Map<number, CalendarSpecialSongItem[]>();

    for (const [idKey, rawSong] of Object.entries(rawSongs)) {
        const songId = Number(idKey);
        if (!Number.isSafeInteger(songId) || !rawSong) continue;

        const rawDiff4 = rawSong.difficulty?.['4'] ?? rawSong.difficulty?.[4];
        if (!rawDiff4 || !Array.isArray(rawDiff4.publishedAt)) continue;

        const publishedAtMs = parseTimestampOrNull(rawDiff4.publishedAt[server]);
        if (publishedAtMs == null || publishedAtMs <= 0) continue;

        const dayUtcMs = toServerDayUtc(publishedAtMs, server);
        if (dayUtcMs < gridStartUtc || dayUtcMs > gridEndUtc) continue;

        const rawLevel = Number(rawDiff4.playLevel);
        const playLevel = Number.isFinite(rawLevel) && rawLevel > 0 ? rawLevel : null;

        const list = specialSongsByDayUtc.get(dayUtcMs) ?? [];
        list.push({
            songId,
            musicTitle: Array.isArray(rawSong.musicTitle) ? rawSong.musicTitle : [],
            bandId: Number(rawSong.bandId ?? 0),
            playLevel,
            publishedAtMs,
            dayUtcMs,
        });
        specialSongsByDayUtc.set(dayUtcMs, list);
    }

    for (const list of specialSongsByDayUtc.values()) {
        list.sort((a, b) => a.publishedAtMs - b.publishedAtMs || a.songId - b.songId);
    }

    return specialSongsByDayUtc;
}

export async function collectCalendarBirthdays(
    cells: CalendarGridCell[],
    birthdayProvider: () => Promise<CharacterBirthday[]> = getCharacterBirthdayList,
): Promise<Map<number, CalendarBirthdayItem[]>> {
    const birthdays = await birthdayProvider();
    const byMonthDay = new Map<string, number[]>();
    for (const group of birthdays) {
        byMonthDay.set(`${group.month}-${group.day}`, group.characterIds);
    }

    const result = new Map<number, CalendarBirthdayItem[]>();
    for (const cell of cells) {
        const ids = byMonthDay.get(`${cell.month}-${cell.day}`);
        if (!ids?.length) continue;
        const items: CalendarBirthdayItem[] = [];
        for (const characterId of ids) {
            const character = new Character(characterId);
            if (character.isExist) {
                items.push({ characterId, character });
            }
        }
        if (items.length > 0) {
            result.set(cell.dayUtcMs, items);
        }
    }

    return result;
}

export type SongBandDisplayInfo =
    | { type: 'icon'; bandId: number; iconBandId: number }
    | { type: 'mixed'; bandId: number; label: string };

/**
 * Classify a song's bandId into a band icon (main bands or built-in Ave Mujica) or mixed band label.
 */
export function resolveSongBandInfo(bandId: number): SongBandDisplayInfo {
    if (mainAPI['bands']?.[String(bandId)] != null) {
        return { type: 'icon', bandId, iconBandId: bandId };
    }

    const singerNames = mainAPI['singer']?.[String(bandId)]?.bandName;
    const isAveMujica =
        bandId === AVE_MUJICA_BAND_ID ||
        (Array.isArray(singerNames) &&
            singerNames.some((name) => typeof name === 'string' && name.trim().toLowerCase() === 'ave mujica'));
    if (isAveMujica) {
        return { type: 'icon', bandId, iconBandId: AVE_MUJICA_BAND_ID };
    }

    return { type: 'mixed', bandId, label: '混合乐队' };
}

/**
 * Resolve a single-band event's band icon ID when all bonus characters belong to one band;
 * returns null for mixed-band events or empty character lists.
 */
export function resolveEventSingleBandIconId(
    characters?: Array<{ characterId: number }>,
): number | null {
    if (!characters?.length) return null;

    const bandIds = new Set<number>();
    for (const entry of characters) {
        const rawBandId = mainAPI['characters']?.[String(entry.characterId)]?.bandId;
        const bandId = rawBandId != null ? Number(rawBandId) : new Character(entry.characterId).bandId;
        if (!Number.isSafeInteger(bandId) || bandId <= 0) {
            return null;
        }
        bandIds.add(bandId);
        if (bandIds.size > 1) return null;
    }

    const [singleBandId] = bandIds;
    const info = resolveSongBandInfo(singleBandId);
    return info.type === 'icon' ? info.iconBandId : null;
}

const CARD_TYPE_SORT_PRIORITY: Record<string, number> = {
    dreamfes: 6,
    kirafes: 5,
    birthday: 4,
    limited: 3,
    special: 2,
    campaign: 2,
    permanent: 1,
};

/**
 * Collect newly released 4★ and 5★ cards whose release date on the target server falls inside [gridStartUtc, gridEndUtc],
 * plus predicted event Day-1 JP 4★/5★ cards that do not yet exist on `server`.
 */
export function collectCalendarCards(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
    events: CalendarEventItem[] = [],
): Map<number, CalendarCardItem[]> {
    const rawCards = (mainAPI['cards'] ?? {}) as Record<string, any>;
    const cardsByDayUtc = new Map<number, CalendarCardItem[]>();
    const predictedEvents = canEstimateEventStart(server) ? events.filter((ev) => ev.isPredicted) : [];
    const jpCardsByJpDayUtc = new Map<number, Array<{ cardId: number; rawCard: any; jpReleasedAtMs: number }>>();

    const buildCardItem = (
        cardId: number,
        rawCard: any,
        releasedAtMs: number,
        dayUtcMs: number,
        isPredicted: boolean,
    ): CalendarCardItem => {
        const characterId = Number(rawCard.characterId ?? 0);
        const bandId = Number(mainAPI['characters']?.[String(characterId)]?.bandId ?? 0);
        return {
            cardId,
            characterId,
            bandId,
            rarity: Number(rawCard.rarity ?? 0),
            attribute: rawCard.attribute ?? 'pure',
            type: rawCard.type ?? 'permanent',
            releasedAtMs,
            dayUtcMs,
            ...(isPredicted ? { isPredicted: true } : {}),
        };
    };

    for (const [idKey, rawCard] of Object.entries(rawCards)) {
        const cardId = Number(idKey);
        if (!Number.isSafeInteger(cardId) || !rawCard) continue;

        const rarity = Number(rawCard.rarity ?? 0);
        if (rarity !== 4 && rarity !== 5) continue;

        const releasedAtMs = parseTimestampOrNull(rawCard.releasedAt?.[server]);
        if (releasedAtMs == null || releasedAtMs <= 0) {
            if (predictedEvents.length > 0 && rawCard.type !== 'birthday') {
                const jpReleasedAtMs = parseTimestampOrNull(rawCard.releasedAt?.[Server.jp]);
                if (jpReleasedAtMs != null && jpReleasedAtMs > 0) {
                    const jpDayUtc = toServerDayUtc(jpReleasedAtMs, Server.jp);
                    const bucket = jpCardsByJpDayUtc.get(jpDayUtc) ?? [];
                    bucket.push({ cardId, rawCard, jpReleasedAtMs });
                    jpCardsByJpDayUtc.set(jpDayUtc, bucket);
                }
            }
            continue;
        }

        const dayUtcMs = toServerDayUtc(releasedAtMs, server);
        if (dayUtcMs < gridStartUtc || dayUtcMs > gridEndUtc) continue;

        const list = cardsByDayUtc.get(dayUtcMs) ?? [];
        list.push(buildCardItem(cardId, rawCard, releasedAtMs, dayUtcMs, false));
        cardsByDayUtc.set(dayUtcMs, list);
    }

    if (predictedEvents.length > 0 && jpCardsByJpDayUtc.size > 0) {
        const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
        const predictedCardIds = new Set<number>();

        for (const ev of predictedEvents) {
            if (ev.startDayUtc < gridStartUtc || ev.startDayUtc > gridEndUtc) continue;
            const rawEv = rawEvents[String(ev.eventId)];
            const jpStartAtMs = parseTimestampOrNull(rawEv?.startAt?.[Server.jp]);
            if (jpStartAtMs == null) continue;

            const jpStartDayUtc = toServerDayUtc(jpStartAtMs, Server.jp);
            const candidates = jpCardsByJpDayUtc.get(jpStartDayUtc);
            if (!candidates?.length) continue;

            const list = cardsByDayUtc.get(ev.startDayUtc) ?? [];
            for (const { cardId, rawCard } of candidates) {
                if (predictedCardIds.has(cardId) || list.some((item) => item.cardId === cardId)) continue;
                predictedCardIds.add(cardId);
                list.push(buildCardItem(cardId, rawCard, ev.startAtMs, ev.startDayUtc, true));
            }
            if (list.length > 0) {
                cardsByDayUtc.set(ev.startDayUtc, list);
            }
        }
    }

    for (const list of cardsByDayUtc.values()) {
        list.sort((a, b) => {
            if (Boolean(a.isPredicted) !== Boolean(b.isPredicted)) return a.isPredicted ? 1 : -1;
            if (b.rarity !== a.rarity) return b.rarity - a.rarity;
            const pa = CARD_TYPE_SORT_PRIORITY[a.type] ?? 0;
            const pb = CARD_TYPE_SORT_PRIORITY[b.type] ?? 0;
            if (pb !== pa) return pb - pa;
            return a.releasedAtMs - b.releasedAtMs || a.cardId - b.cardId;
        });
    }

    return cardsByDayUtc;
}

function resolvePredictedEventForJpDay(
    jpDayUtc: number,
    server: Server,
    includeEntireEventWindow: boolean,
): { eventId: number; predStartAtMs: number; jpStartDayUtc: number; jpEndDayUtc: number } | null {
    if (!canEstimateEventStart(server)) return null;
    const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
    const baseEvent = getCalendarPredictionBaseEvent(rawEvents, server);
    if (!baseEvent) return null;

    const candidateEventIds = Object.keys(rawEvents)
        .map((idKey) => Number(idKey))
        .filter((eventId) => Number.isSafeInteger(eventId) && eventId > 0 && eventId < 1000)
        .sort((a, b) => a - b);

    for (const eventId of candidateEventIds) {
        const rawEv = rawEvents[String(eventId)];
        if (!rawEv) continue;
        // Only predict for events that have not started/scheduled on `server`
        if (parseTimestampOrNull(rawEv.startAt?.[server]) != null) continue;

        const jpStartAtMs = parseTimestampOrNull(rawEv.startAt?.[Server.jp]);
        const jpEndAtMs = parseTimestampOrNull(rawEv.endAt?.[Server.jp]);
        if (jpStartAtMs == null || jpEndAtMs == null || jpEndAtMs < jpStartAtMs) continue;

        const jpStartDayUtc = toServerDayUtc(jpStartAtMs, Server.jp);
        const jpEndDayUtc = getInclusiveEndDayUtc(jpStartAtMs, jpEndAtMs, Server.jp);
        const matches = includeEntireEventWindow
            ? jpDayUtc >= jpStartDayUtc && jpDayUtc <= jpEndDayUtc
            : jpDayUtc === jpStartDayUtc;
        if (!matches) continue;

        const predStartAtMs = GetProbablyTimeDifference(eventId, baseEvent, server);
        if (!Number.isFinite(predStartAtMs)) continue;

        return { eventId, predStartAtMs, jpStartDayUtc, jpEndDayUtc };
    }

    return null;
}

function collectPredictedServerArray(
    servers: Server[],
    resolver: (server: Server) => number | null,
): Array<number | null> {
    const result: Array<number | null> = [null, null, null, null, null];
    for (const server of servers) {
        if (server >= 0 && server < result.length) {
            result[server] = resolver(server);
        }
    }
    return result;
}

/**
 * Predict the release timestamp of a single card on `server` using the matching unstarted JP event's Day 1,
 * or null if already released / birthday / outside JP event prediction.
 */
export function predictCardReleaseTimestamp(cardId: number, server: Server): number | null {
    if (!canEstimateEventStart(server)) return null;
    const rawCard = mainAPI['cards']?.[String(cardId)];
    if (!rawCard || rawCard.type === 'birthday') return null;

    const existingMs = parseTimestampOrNull(rawCard.releasedAt?.[server]);
    if (existingMs != null && existingMs > 0) return null;

    const jpReleasedAtMs = parseTimestampOrNull(rawCard.releasedAt?.[Server.jp]);
    if (jpReleasedAtMs == null || jpReleasedAtMs <= 0) return null;

    const jpDayUtc = toServerDayUtc(jpReleasedAtMs, Server.jp);
    const matched = resolvePredictedEventForJpDay(jpDayUtc, server, false);
    return matched ? matched.predStartAtMs : null;
}

/**
 * Predict the release timestamp of a single song on `server` using its matching unstarted JP event schedule,
 * excluding ultra-high-difficulty songs and pinning Day 1 / intermediate days / Last Day consistently with the Event Calendar.
 */
export function predictSongReleaseTimestamp(songId: number, server: Server): number | null {
    if (!canEstimateEventStart(server)) return null;
    const rawSong = mainAPI['songs']?.[String(songId)];
    if (!rawSong || isUltraHighDifficultySong(rawSong)) return null;

    const existingMs = parseTimestampOrNull(rawSong.publishedAt?.[server]);
    if (existingMs != null && existingMs > 0) return null;

    const jpPublishedAtMs = parseTimestampOrNull(rawSong.publishedAt?.[Server.jp]);
    if (jpPublishedAtMs == null || jpPublishedAtMs <= 0) return null;

    const jpDayUtc = toServerDayUtc(jpPublishedAtMs, Server.jp);
    const matched = resolvePredictedEventForJpDay(jpDayUtc, server, true);
    if (!matched) return null;

    const { predStartAtMs, jpStartDayUtc, jpEndDayUtc } = matched;
    const jpDurationDays = Math.max(1, Math.round((jpEndDayUtc - jpStartDayUtc) / DAY_MS) + 1);
    if (jpDayUtc === jpStartDayUtc) return predStartAtMs;
    if (jpDayUtc === jpEndDayUtc) return predStartAtMs + (jpDurationDays - 1) * DAY_MS;

    const offset = Math.round((jpDayUtc - jpStartDayUtc) / DAY_MS);
    return predStartAtMs + offset * DAY_MS;
}

/**
 * Build a server-indexed array of predicted release timestamps for a card across `servers`.
 */
export function getPredictedCardReleaseTimes(
    cardId: number,
    servers: Server[] = [Server.jp, Server.en, Server.tw, Server.cn, Server.kr],
): Array<number | null> {
    return collectPredictedServerArray(servers, (server) => predictCardReleaseTimestamp(cardId, server));
}

/**
 * Build a server-indexed array of predicted release timestamps for a song across `servers`.
 */
export function getPredictedSongReleaseTimes(
    songId: number,
    servers: Server[] = [Server.jp, Server.en, Server.tw, Server.cn, Server.kr],
): Array<number | null> {
    return collectPredictedServerArray(servers, (server) => predictSongReleaseTimestamp(songId, server));
}

export async function buildCalendarMonthData(
    year: number,
    month: number,
    server: Server,
    now: number = Date.now(),
    birthdayProvider: () => Promise<CharacterBirthday[]> = getCharacterBirthdayList,
    cnHolidayProvider?: CnHolidayYearProvider,
): Promise<CalendarMonthData> {
    const { gridStartUtc, gridEndUtc, cells } = buildCalendarGrid(year, month, server, now);
    const events = collectCalendarEvents(gridStartUtc, gridEndUtc, server);
    assignDistinctEventColors(events);
    const weekSegments = buildWeekEventSegments(events, gridStartUtc);
    const songsByDayUtc = collectCalendarSongs(gridStartUtc, gridEndUtc, server, events);
    const specialSongsByDayUtc = collectCalendarSpecialSongs(gridStartUtc, gridEndUtc, server);
    const [birthdaysByDayUtc, holidaysByDayUtc] = await Promise.all([
        collectCalendarBirthdays(cells, birthdayProvider),
        collectCalendarHolidays(cells, server, cnHolidayProvider),
    ]);
    const cardsByDayUtc = collectCalendarCards(gridStartUtc, gridEndUtc, server, events);

    return {
        server,
        year,
        month,
        gridStartUtc,
        gridEndUtc,
        cells,
        events,
        weekSegments,
        songsByDayUtc,
        specialSongsByDayUtc,
        birthdaysByDayUtc,
        cardsByDayUtc,
        holidaysByDayUtc,
    };
}
