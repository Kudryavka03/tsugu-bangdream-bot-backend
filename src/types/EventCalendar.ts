import mainAPI from '@/types/_Main';
import { getDateByServerTimezone, normalizeTimestamp } from '@/components/list/time';
import { AVE_MUJICA_BAND_ID } from '@/types/Band';
import { Character, CharacterBirthday, getCharacterBirthdayList } from '@/types/Character';
import { Server } from '@/types/Server';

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
}

export interface CalendarBirthdayItem {
    characterId: number;
    character: Character;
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
    birthdaysByDayUtc: Map<number, CalendarBirthdayItem[]>;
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

    const ymSepMatch = /^(\d{4})\s*[-./年]\s*(\d{1,2})\s*月?$/.exec(raw);
    if (ymSepMatch) {
        const year = Number(ymSepMatch[1]);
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

    return { ok: false, error: `错误: 无法识别月份参数「${raw}」，支持 12、12月、2026-12、2026.12、+1、下月 等格式` };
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

/**
 * Collect both officially confirmed events and predicted future events (for servers following JP)
 * that overlap [gridStartUtc, gridEndUtc].
 */
export function collectCalendarEvents(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
): CalendarEventItem[] {
    const rawEvents = (mainAPI['events'] ?? {}) as Record<string, any>;
    const officialEvents: CalendarEventItem[] = [];

    let anchorEvent: {
        eventId: number;
        startAtMs: number;
        endAtMs: number;
        jpStartAtMs: number;
        jpEndAtMs: number;
    } | null = null;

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
                eventType: ev.eventType ?? 'story',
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

            if (eventId < 1000) {
                const jpStartAtMs = parseTimestampOrNull(ev.startAt?.[Server.jp]);
                const jpEndAtMs = parseTimestampOrNull(ev.endAt?.[Server.jp]);
                if (jpStartAtMs != null && jpEndAtMs != null && jpEndAtMs >= jpStartAtMs) {
                    if (
                        !anchorEvent ||
                        startAtMs > anchorEvent.startAtMs ||
                        (startAtMs === anchorEvent.startAtMs && eventId > anchorEvent.eventId)
                    ) {
                        anchorEvent = { eventId, startAtMs, endAtMs, jpStartAtMs, jpEndAtMs };
                    }
                }
            }
        }
    }

    const predictedEvents: CalendarEventItem[] = [];
    // JP has no upstream server to forecast from, and KR is discontinued.
    if (server !== Server.jp && server !== Server.kr && anchorEvent) {
        const candidates: Array<{
            eventId: number;
            ev: any;
            jpStartAtMs: number;
            jpEndAtMs: number;
        }> = [];

        for (const [idKey, ev] of Object.entries(rawEvents)) {
            const eventId = Number(idKey);
            if (!Number.isSafeInteger(eventId) || eventId >= 1000 || !ev) continue;
            if (parseTimestampOrNull(ev.startAt?.[server]) != null) continue;

            const jpStartAtMs = parseTimestampOrNull(ev.startAt?.[Server.jp]);
            const jpEndAtMs = parseTimestampOrNull(ev.endAt?.[Server.jp]);
            if (jpStartAtMs == null || jpEndAtMs == null || jpEndAtMs < jpStartAtMs) continue;

            if (
                jpStartAtMs > anchorEvent.jpStartAtMs ||
                (jpStartAtMs === anchorEvent.jpStartAtMs && eventId > anchorEvent.eventId)
            ) {
                candidates.push({ eventId, ev, jpStartAtMs, jpEndAtMs });
            }
        }

        candidates.sort((a, b) => a.jpStartAtMs - b.jpStartAtMs || a.eventId - b.eventId);

        let prevServerEndDayUtc = getInclusiveEndDayUtc(anchorEvent.startAtMs, anchorEvent.endAtMs, server);
        let prevJpEndDayUtc = getInclusiveEndDayUtc(anchorEvent.jpStartAtMs, anchorEvent.jpEndAtMs, Server.jp);
        const serverOffsetMs = anchorEvent.startAtMs - toServerDayUtc(anchorEvent.startAtMs, server);
        const endTimeOffsetMs = Math.max(0, (anchorEvent.endAtMs - toServerDayUtc(anchorEvent.endAtMs - 1, server)));

        for (const candidate of candidates) {
            const jpStartDayUtc = toServerDayUtc(candidate.jpStartAtMs, Server.jp);
            const jpEndDayUtc = getInclusiveEndDayUtc(candidate.jpStartAtMs, candidate.jpEndAtMs, Server.jp);
            const jpDurationDays = Math.max(1, Math.round((jpEndDayUtc - jpStartDayUtc) / DAY_MS) + 1);

            const rawGap = Math.round((jpStartDayUtc - prevJpEndDayUtc) / DAY_MS) - 1;
            const emptyGapDays = rawGap >= 1 && rawGap <= 5 ? rawGap : 1;

            const predStartDayUtc = prevServerEndDayUtc + (emptyGapDays + 1) * DAY_MS;
            const predEndDayUtc = predStartDayUtc + (jpDurationDays - 1) * DAY_MS;

            if (predStartDayUtc > gridEndUtc) {
                break;
            }

            predictedEvents.push({
                eventId: candidate.eventId,
                eventType: candidate.ev.eventType ?? 'story',
                eventName: Array.isArray(candidate.ev.eventName) ? candidate.ev.eventName : [],
                attributes: Array.isArray(candidate.ev.attributes) ? candidate.ev.attributes : [],
                characters: Array.isArray(candidate.ev.characters) ? candidate.ev.characters : [],
                startAtMs: predStartDayUtc + serverOffsetMs,
                endAtMs: predEndDayUtc + endTimeOffsetMs,
                startDayUtc: predStartDayUtc,
                endDayUtc: predEndDayUtc,
                durationDays: jpDurationDays,
                isPredicted: true,
            });

            prevServerEndDayUtc = predEndDayUtc;
            prevJpEndDayUtc = jpEndDayUtc;
        }
    }

    return [...officialEvents, ...predictedEvents]
        .filter((item) => item.endDayUtc >= gridStartUtc && item.startDayUtc <= gridEndUtc)
        .sort((a, b) => a.startDayUtc - b.startDayUtc || (a.isPredicted ? 1 : 0) - (b.isPredicted ? 1 : 0) || a.eventId - b.eventId);
}

/**
 * Assign a distinct color palette entry to every unique eventId present in the grid.
 */
export function assignDistinctEventColors(events: CalendarEventItem[]): Map<number, EventCalendarColor> {
    const colorMap = new Map<number, EventCalendarColor>();
    let index = 0;

    for (const event of events) {
        if (colorMap.has(event.eventId)) {
            event.color = colorMap.get(event.eventId);
            continue;
        }

        let color: EventCalendarColor;
        if (index < DISTINCT_EVENT_PALETTE.length) {
            color = DISTINCT_EVENT_PALETTE[index];
        } else {
            const extraIndex = index - DISTINCT_EVENT_PALETTE.length;
            const hue = Math.round(((extraIndex * 137.508 + 25) % 360));
            const lightness = 94 - (extraIndex % 3) * 2;
            color = {
                bg: `hsl(${hue}, 85%, ${lightness}%)`,
                border: `hsl(${hue}, 78%, 46%)`,
                text: `hsl(${hue}, 75%, 30%)`,
            };
        }

        colorMap.set(event.eventId, color);
        event.color = color;
        index++;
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

export function collectCalendarSongs(
    gridStartUtc: number,
    gridEndUtc: number,
    server: Server,
): Map<number, CalendarSongItem[]> {
    const rawSongs = (mainAPI['songs'] ?? {}) as Record<string, any>;
    const songsByDayUtc = new Map<number, CalendarSongItem[]>();

    for (const [idKey, rawSong] of Object.entries(rawSongs)) {
        const songId = Number(idKey);
        if (!Number.isSafeInteger(songId) || !rawSong) continue;

        const publishedAtMs = parseTimestampOrNull(rawSong.publishedAt?.[server]);
        if (publishedAtMs == null || publishedAtMs <= 0) continue;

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

    for (const list of songsByDayUtc.values()) {
        list.sort((a, b) => a.publishedAtMs - b.publishedAtMs || a.songId - b.songId);
    }

    return songsByDayUtc;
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

export async function buildCalendarMonthData(
    year: number,
    month: number,
    server: Server,
    now: number = Date.now(),
    birthdayProvider: () => Promise<CharacterBirthday[]> = getCharacterBirthdayList,
): Promise<CalendarMonthData> {
    const { gridStartUtc, gridEndUtc, cells } = buildCalendarGrid(year, month, server, now);
    const events = collectCalendarEvents(gridStartUtc, gridEndUtc, server);
    assignDistinctEventColors(events);
    const weekSegments = buildWeekEventSegments(events, gridStartUtc);
    const songsByDayUtc = collectCalendarSongs(gridStartUtc, gridEndUtc, server);
    const birthdaysByDayUtc = await collectCalendarBirthdays(cells, birthdayProvider);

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
        birthdaysByDayUtc,
    };
}
