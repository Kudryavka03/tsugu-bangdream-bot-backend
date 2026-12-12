import axios from 'axios';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { cacheRootPath } from '@/config';
import { Server } from '@/types/Server';

export type CalendarHolidayKind = 'cn_holiday' | 'cn_workday' | 'international';

export interface CalendarHolidayItem {
    /** Festival display name (e.g. '劳动节', '春节', '儿童节'); omitted on non-main consecutive off-days and pure makeup workdays */
    name?: string;
    /** CN statutory schedule badge: '休' for off-days, '班' for adjusted workdays; undefined for non-CN or plain international festivals */
    badge?: '休' | '班';
    /** Semantic category controlling cell background & date numeral styling */
    kind: CalendarHolidayKind;
    /** Raw statutory holiday group name from official CN schedule (e.g. '劳动节', '春节') */
    statutoryName?: string;
    isCnOffDay: boolean;
    isCnWorkday: boolean;
}

export interface CnHolidayRawDay {
    name: string;
    date: string; // YYYY-MM-DD
    isOffDay: boolean;
}

export type CnHolidayYearProvider = (year: number) => Promise<CnHolidayRawDay[] | null>;

/** International / widely recognized solar festivals displayed across all servers. */
export const INTERNATIONAL_FESTIVALS: Readonly<Record<string, string>> = {
    '01-01': '元旦',
    '02-14': '情人节',
    '03-08': '妇女节',
    '04-01': '愚人节',
    '05-01': '劳动节',
    '06-01': '儿童节',
    '10-31': '万圣节',
    '12-24': '平安夜',
    '12-25': '圣诞节',
};

const CN_STATUTORY_FIXED_FESTIVALS: Readonly<Record<string, string>> = {
    '01-01': '元旦',
    '05-01': '劳动节',
    '10-01': '国庆节',
};

interface CnLunarFestivalEntry {
    eve: string;
    spring: string;
    qingming: string;
    dragonBoat: string;
    midAutumn: string;
}

/**
 * Verified solar MM-DD dates for Chinese traditional festivals (2015..2035),
 * avoiding ICU calendar discrepancies (such as 2027-02-06 正月初一).
 */
const CN_LUNAR_FESTIVAL_DATES: Readonly<Record<number, CnLunarFestivalEntry>> = {
    2015: { eve: '02-18', spring: '02-19', qingming: '04-05', dragonBoat: '06-20', midAutumn: '09-27' },
    2016: { eve: '02-07', spring: '02-08', qingming: '04-04', dragonBoat: '06-09', midAutumn: '09-15' },
    2017: { eve: '01-27', spring: '01-28', qingming: '04-04', dragonBoat: '05-30', midAutumn: '10-04' },
    2018: { eve: '02-15', spring: '02-16', qingming: '04-05', dragonBoat: '06-18', midAutumn: '09-24' },
    2019: { eve: '02-04', spring: '02-05', qingming: '04-05', dragonBoat: '06-07', midAutumn: '09-13' },
    2020: { eve: '01-24', spring: '01-25', qingming: '04-04', dragonBoat: '06-25', midAutumn: '10-01' },
    2021: { eve: '02-11', spring: '02-12', qingming: '04-04', dragonBoat: '06-14', midAutumn: '09-21' },
    2022: { eve: '01-31', spring: '02-01', qingming: '04-05', dragonBoat: '06-03', midAutumn: '09-10' },
    2023: { eve: '01-21', spring: '01-22', qingming: '04-05', dragonBoat: '06-22', midAutumn: '09-29' },
    2024: { eve: '02-09', spring: '02-10', qingming: '04-04', dragonBoat: '06-10', midAutumn: '09-17' },
    2025: { eve: '01-28', spring: '01-29', qingming: '04-04', dragonBoat: '05-31', midAutumn: '10-06' },
    2026: { eve: '02-16', spring: '02-17', qingming: '04-05', dragonBoat: '06-19', midAutumn: '09-25' },
    2027: { eve: '02-05', spring: '02-06', qingming: '04-05', dragonBoat: '06-09', midAutumn: '09-15' },
    2028: { eve: '01-25', spring: '01-26', qingming: '04-04', dragonBoat: '05-28', midAutumn: '10-03' },
    2029: { eve: '02-12', spring: '02-13', qingming: '04-04', dragonBoat: '06-16', midAutumn: '09-22' },
    2030: { eve: '02-02', spring: '02-03', qingming: '04-05', dragonBoat: '06-05', midAutumn: '09-12' },
    2031: { eve: '01-22', spring: '01-23', qingming: '04-05', dragonBoat: '06-24', midAutumn: '10-01' },
    2032: { eve: '02-10', spring: '02-11', qingming: '04-04', dragonBoat: '06-12', midAutumn: '09-19' },
    2033: { eve: '01-30', spring: '01-31', qingming: '04-04', dragonBoat: '06-01', midAutumn: '09-08' },
    2034: { eve: '02-18', spring: '02-19', qingming: '04-04', dragonBoat: '06-20', midAutumn: '09-27' },
    2035: { eve: '02-07', spring: '02-08', qingming: '04-05', dragonBoat: '06-10', midAutumn: '09-16' },
};

/**
 * Built-in official State Council holiday & adjusted workday schedules (2024..2027).
 * Ensures deterministic offline accuracy and zero latency for active/upcoming years.
 */
export const BUILTIN_CN_HOLIDAY_SCHEDULE: Readonly<Record<number, readonly CnHolidayRawDay[]>> = {
    2024: [
        { name: '元旦', date: '2024-01-01', isOffDay: true },
        { name: '春节', date: '2024-02-04', isOffDay: false },
        { name: '春节', date: '2024-02-10', isOffDay: true },
        { name: '春节', date: '2024-02-11', isOffDay: true },
        { name: '春节', date: '2024-02-12', isOffDay: true },
        { name: '春节', date: '2024-02-13', isOffDay: true },
        { name: '春节', date: '2024-02-14', isOffDay: true },
        { name: '春节', date: '2024-02-15', isOffDay: true },
        { name: '春节', date: '2024-02-16', isOffDay: true },
        { name: '春节', date: '2024-02-17', isOffDay: true },
        { name: '春节', date: '2024-02-18', isOffDay: false },
        { name: '清明节', date: '2024-04-04', isOffDay: true },
        { name: '清明节', date: '2024-04-05', isOffDay: true },
        { name: '清明节', date: '2024-04-06', isOffDay: true },
        { name: '清明节', date: '2024-04-07', isOffDay: false },
        { name: '劳动节', date: '2024-04-28', isOffDay: false },
        { name: '劳动节', date: '2024-05-01', isOffDay: true },
        { name: '劳动节', date: '2024-05-02', isOffDay: true },
        { name: '劳动节', date: '2024-05-03', isOffDay: true },
        { name: '劳动节', date: '2024-05-04', isOffDay: true },
        { name: '劳动节', date: '2024-05-05', isOffDay: true },
        { name: '劳动节', date: '2024-05-11', isOffDay: false },
        { name: '端午节', date: '2024-06-10', isOffDay: true },
        { name: '中秋节', date: '2024-09-14', isOffDay: false },
        { name: '中秋节', date: '2024-09-15', isOffDay: true },
        { name: '中秋节', date: '2024-09-16', isOffDay: true },
        { name: '中秋节', date: '2024-09-17', isOffDay: true },
        { name: '国庆节', date: '2024-09-29', isOffDay: false },
        { name: '国庆节', date: '2024-10-01', isOffDay: true },
        { name: '国庆节', date: '2024-10-02', isOffDay: true },
        { name: '国庆节', date: '2024-10-03', isOffDay: true },
        { name: '国庆节', date: '2024-10-04', isOffDay: true },
        { name: '国庆节', date: '2024-10-05', isOffDay: true },
        { name: '国庆节', date: '2024-10-06', isOffDay: true },
        { name: '国庆节', date: '2024-10-07', isOffDay: true },
        { name: '国庆节', date: '2024-10-12', isOffDay: false },
    ],
    2025: [
        { name: '元旦', date: '2025-01-01', isOffDay: true },
        { name: '春节', date: '2025-01-26', isOffDay: false },
        { name: '春节', date: '2025-01-28', isOffDay: true },
        { name: '春节', date: '2025-01-29', isOffDay: true },
        { name: '春节', date: '2025-01-30', isOffDay: true },
        { name: '春节', date: '2025-01-31', isOffDay: true },
        { name: '春节', date: '2025-02-01', isOffDay: true },
        { name: '春节', date: '2025-02-02', isOffDay: true },
        { name: '春节', date: '2025-02-03', isOffDay: true },
        { name: '春节', date: '2025-02-04', isOffDay: true },
        { name: '春节', date: '2025-02-08', isOffDay: false },
        { name: '清明节', date: '2025-04-04', isOffDay: true },
        { name: '清明节', date: '2025-04-05', isOffDay: true },
        { name: '清明节', date: '2025-04-06', isOffDay: true },
        { name: '劳动节', date: '2025-04-27', isOffDay: false },
        { name: '劳动节', date: '2025-05-01', isOffDay: true },
        { name: '劳动节', date: '2025-05-02', isOffDay: true },
        { name: '劳动节', date: '2025-05-03', isOffDay: true },
        { name: '劳动节', date: '2025-05-04', isOffDay: true },
        { name: '劳动节', date: '2025-05-05', isOffDay: true },
        { name: '端午节', date: '2025-05-31', isOffDay: true },
        { name: '端午节', date: '2025-06-01', isOffDay: true },
        { name: '端午节', date: '2025-06-02', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-09-28', isOffDay: false },
        { name: '国庆节、中秋节', date: '2025-10-01', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-02', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-03', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-04', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-05', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-06', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-07', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-08', isOffDay: true },
        { name: '国庆节、中秋节', date: '2025-10-11', isOffDay: false },
    ],
    2026: [
        { name: '元旦', date: '2026-01-01', isOffDay: true },
        { name: '元旦', date: '2026-01-02', isOffDay: true },
        { name: '元旦', date: '2026-01-03', isOffDay: true },
        { name: '元旦', date: '2026-01-04', isOffDay: false },
        { name: '春节', date: '2026-02-14', isOffDay: false },
        { name: '春节', date: '2026-02-15', isOffDay: true },
        { name: '春节', date: '2026-02-16', isOffDay: true },
        { name: '春节', date: '2026-02-17', isOffDay: true },
        { name: '春节', date: '2026-02-18', isOffDay: true },
        { name: '春节', date: '2026-02-19', isOffDay: true },
        { name: '春节', date: '2026-02-20', isOffDay: true },
        { name: '春节', date: '2026-02-21', isOffDay: true },
        { name: '春节', date: '2026-02-22', isOffDay: true },
        { name: '春节', date: '2026-02-23', isOffDay: true },
        { name: '春节', date: '2026-02-28', isOffDay: false },
        { name: '清明节', date: '2026-04-04', isOffDay: true },
        { name: '清明节', date: '2026-04-05', isOffDay: true },
        { name: '清明节', date: '2026-04-06', isOffDay: true },
        { name: '劳动节', date: '2026-05-01', isOffDay: true },
        { name: '劳动节', date: '2026-05-02', isOffDay: true },
        { name: '劳动节', date: '2026-05-03', isOffDay: true },
        { name: '劳动节', date: '2026-05-04', isOffDay: true },
        { name: '劳动节', date: '2026-05-05', isOffDay: true },
        { name: '劳动节', date: '2026-05-09', isOffDay: false },
        { name: '端午节', date: '2026-06-19', isOffDay: true },
        { name: '端午节', date: '2026-06-20', isOffDay: true },
        { name: '端午节', date: '2026-06-21', isOffDay: true },
        { name: '国庆节', date: '2026-09-20', isOffDay: false },
        { name: '中秋节', date: '2026-09-25', isOffDay: true },
        { name: '中秋节', date: '2026-09-26', isOffDay: true },
        { name: '中秋节', date: '2026-09-27', isOffDay: true },
        { name: '国庆节', date: '2026-10-01', isOffDay: true },
        { name: '国庆节', date: '2026-10-02', isOffDay: true },
        { name: '国庆节', date: '2026-10-03', isOffDay: true },
        { name: '国庆节', date: '2026-10-04', isOffDay: true },
        { name: '国庆节', date: '2026-10-05', isOffDay: true },
        { name: '国庆节', date: '2026-10-06', isOffDay: true },
        { name: '国庆节', date: '2026-10-07', isOffDay: true },
        { name: '国庆节', date: '2026-10-10', isOffDay: false },
    ],
    2027: [
        { name: '元旦', date: '2027-01-01', isOffDay: true },
        { name: '元旦', date: '2027-01-02', isOffDay: true },
        { name: '元旦', date: '2027-01-03', isOffDay: true },
        { name: '春节', date: '2027-01-31', isOffDay: false },
        { name: '春节', date: '2027-02-05', isOffDay: true },
        { name: '春节', date: '2027-02-06', isOffDay: true },
        { name: '春节', date: '2027-02-07', isOffDay: true },
        { name: '春节', date: '2027-02-08', isOffDay: true },
        { name: '春节', date: '2027-02-09', isOffDay: true },
        { name: '春节', date: '2027-02-10', isOffDay: true },
        { name: '春节', date: '2027-02-11', isOffDay: true },
        { name: '春节', date: '2027-02-12', isOffDay: true },
        { name: '春节', date: '2027-02-13', isOffDay: true },
        { name: '春节', date: '2027-02-14', isOffDay: false },
        { name: '清明节', date: '2027-04-03', isOffDay: true },
        { name: '清明节', date: '2027-04-04', isOffDay: true },
        { name: '清明节', date: '2027-04-05', isOffDay: true },
        { name: '劳动节', date: '2027-05-01', isOffDay: true },
        { name: '劳动节', date: '2027-05-02', isOffDay: true },
        { name: '劳动节', date: '2027-05-03', isOffDay: true },
        { name: '劳动节', date: '2027-05-04', isOffDay: true },
        { name: '劳动节', date: '2027-05-05', isOffDay: true },
        { name: '劳动节', date: '2027-05-08', isOffDay: false },
        { name: '端午节', date: '2027-06-09', isOffDay: true },
        { name: '中秋节', date: '2027-09-15', isOffDay: true },
        { name: '国庆节', date: '2027-09-26', isOffDay: false },
        { name: '国庆节', date: '2027-10-01', isOffDay: true },
        { name: '国庆节', date: '2027-10-02', isOffDay: true },
        { name: '国庆节', date: '2027-10-03', isOffDay: true },
        { name: '国庆节', date: '2027-10-04', isOffDay: true },
        { name: '国庆节', date: '2027-10-05', isOffDay: true },
        { name: '国庆节', date: '2027-10-06', isOffDay: true },
        { name: '国庆节', date: '2027-10-07', isOffDay: true },
        { name: '国庆节', date: '2027-10-09', isOffDay: false },
    ],
};

const POSITIVE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const memoryHolidayCache = new Map<number, { days: CnHolidayRawDay[] | null; expiresAt: number }>();
const pendingHolidayFetches = new Map<number, Promise<CnHolidayRawDay[] | null>>();

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

function formatIsoDate(year: number, month: number, day: number): string {
    return `${year}-${pad2(month)}-${pad2(day)}`;
}

function formatMmDd(month: number, day: number): string {
    return `${pad2(month)}-${pad2(day)}`;
}

function sanitizeRawDays(raw: unknown): CnHolidayRawDay[] | null {
    if (!Array.isArray(raw)) return null;
    const result: CnHolidayRawDay[] = [];
    for (const entry of raw) {
        if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as CnHolidayRawDay).date === 'string' &&
            typeof (entry as CnHolidayRawDay).name === 'string' &&
            typeof (entry as CnHolidayRawDay).isOffDay === 'boolean'
        ) {
            result.push({
                name: (entry as CnHolidayRawDay).name,
                date: (entry as CnHolidayRawDay).date,
                isOffDay: (entry as CnHolidayRawDay).isOffDay,
            });
        }
    }
    return result;
}

/**
 * Default CN statutory holiday loader: uses built-in schedules for 2024..2027,
 * then checks disk cache and remote holiday-cn JSON mirrors for other years.
 */
export async function defaultCnHolidayProvider(year: number): Promise<CnHolidayRawDay[] | null> {
    const builtin = BUILTIN_CN_HOLIDAY_SCHEDULE[year];
    if (builtin) {
        return builtin.map((item) => ({ ...item }));
    }

    const now = Date.now();
    const cached = memoryHolidayCache.get(year);
    if (cached && cached.expiresAt > now) {
        return cached.days ? cached.days.map((item) => ({ ...item })) : null;
    }

    const diskPath = path.join(cacheRootPath, 'holiday-cn', `${year}.json`);
    try {
        const rawText = await fs.readFile(diskPath, 'utf8');
        const parsed = JSON.parse(rawText);
        const days = sanitizeRawDays(parsed?.days);
        if (days) {
            memoryHolidayCache.set(year, { days, expiresAt: now + POSITIVE_CACHE_TTL_MS });
            return days.map((item) => ({ ...item }));
        }
    } catch {
        // Cache miss or invalid JSON; proceed to remote lookup when within valid range.
    }

    const maxRemoteYear = new Date().getUTCFullYear() + 2;
    if (year < 2007 || year > maxRemoteYear) {
        return null;
    }

    const inflight = pendingHolidayFetches.get(year);
    if (inflight) {
        return inflight;
    }

    const task = (async (): Promise<CnHolidayRawDay[] | null> => {
        const urls = [
            `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
            `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
        ];

        for (const url of urls) {
            try {
                const res = await axios.get(url, { timeout: 4000 });
                const days = sanitizeRawDays(res.data?.days);
                if (!days) continue;

                try {
                    await fs.mkdir(path.dirname(diskPath), { recursive: true });
                    await fs.writeFile(diskPath, JSON.stringify(res.data), 'utf8');
                } catch {
                    // Disk cache write failures are non-fatal.
                }
                memoryHolidayCache.set(year, { days, expiresAt: Date.now() + POSITIVE_CACHE_TTL_MS });
                return days.map((item) => ({ ...item }));
            } catch {
                // Try next mirror.
            }
        }

        memoryHolidayCache.set(year, { days: null, expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS });
        return null;
    })().finally(() => {
        pendingHolidayFetches.delete(year);
    });

    pendingHolidayFetches.set(year, task);
    return task;
}

function addCnMainFestivalsForYear(year: number, target: Map<string, string>): void {
    for (const [mmdd, name] of Object.entries(CN_STATUTORY_FIXED_FESTIVALS)) {
        target.set(`${year}-${mmdd}`, name);
    }
    const lunar = CN_LUNAR_FESTIVAL_DATES[year];
    if (lunar) {
        target.set(`${year}-${lunar.eve}`, '除夕');
        target.set(`${year}-${lunar.spring}`, '春节');
        target.set(`${year}-${lunar.qingming}`, '清明节');
        target.set(`${year}-${lunar.dragonBoat}`, '端午节');
        target.set(`${year}-${lunar.midAutumn}`, '中秋节');
    }
}

function buildFallbackOffDayFirstNames(days: CnHolidayRawDay[]): Map<string, string> {
    const sorted = [...days]
        .filter((d) => d.isOffDay)
        .sort((a, b) => a.date.localeCompare(b.date));
    const map = new Map<string, string>();
    let prevOffDateMs: number | null = null;
    let prevName: string | null = null;
    const DAY_MS = 24 * 60 * 60 * 1000;

    for (const day of sorted) {
        const parsedMs = Date.parse(`${day.date}T00:00:00Z`);
        const isConsecutive =
            prevOffDateMs != null &&
            Number.isFinite(parsedMs) &&
            Math.round((parsedMs - prevOffDateMs) / DAY_MS) === 1 &&
            prevName === day.name;
        if (!isConsecutive) {
            const label = day.name.split('、')[0]?.trim();
            if (label) {
                map.set(day.date, label);
            }
        }
        prevOffDateMs = parsedMs;
        prevName = day.name;
    }

    return map;
}

/**
 * Resolve holidays/festivals for every cell in the calendar grid.
 * CN statutory holidays & makeup workdays ('休' / '班') apply exclusively on Server.cn;
 * all other servers display international festivals only.
 */
export async function collectCalendarHolidays(
    cells: ReadonlyArray<{ year: number; month: number; day: number; dayUtcMs: number }>,
    server: Server,
    cnHolidayProvider: CnHolidayYearProvider = defaultCnHolidayProvider,
): Promise<Map<number, CalendarHolidayItem>> {
    const result = new Map<number, CalendarHolidayItem>();

    if (server !== Server.cn) {
        for (const cell of cells) {
            const mmdd = formatMmDd(cell.month, cell.day);
            const intlName = INTERNATIONAL_FESTIVALS[mmdd];
            if (intlName) {
                result.set(cell.dayUtcMs, {
                    name: intlName,
                    kind: 'international',
                    isCnOffDay: false,
                    isCnWorkday: false,
                });
            }
        }
        return result;
    }

    const years = [...new Set(cells.map((cell) => cell.year))];
    const cnYearSchedules = await Promise.all(
        years.map(async (y) => ({
            year: y,
            days: await cnHolidayProvider(y).catch(() => null),
        })),
    );

    const cnByIsoDate = new Map<string, CnHolidayRawDay>();
    const cnMainFestivalByIsoDate = new Map<string, string>();
    const fallbackFirstOffDayName = new Map<string, string>();

    for (const { year, days } of cnYearSchedules) {
        addCnMainFestivalsForYear(year, cnMainFestivalByIsoDate);
        if (!days?.length) continue;

        for (const raw of days) {
            cnByIsoDate.set(raw.date, raw);
        }

        if (!CN_LUNAR_FESTIVAL_DATES[year]) {
            for (const [iso, label] of buildFallbackOffDayFirstNames(days)) {
                fallbackFirstOffDayName.set(iso, label);
            }
        }
    }

    for (const cell of cells) {
        const iso = formatIsoDate(cell.year, cell.month, cell.day);
        const mmdd = formatMmDd(cell.month, cell.day);
        const raw = cnByIsoDate.get(iso);

        if (raw) {
            if (raw.isOffDay) {
                const name =
                    cnMainFestivalByIsoDate.get(iso) ??
                    INTERNATIONAL_FESTIVALS[mmdd] ??
                    fallbackFirstOffDayName.get(iso);
                result.set(cell.dayUtcMs, {
                    ...(name ? { name } : {}),
                    badge: '休',
                    kind: 'cn_holiday',
                    statutoryName: raw.name,
                    isCnOffDay: true,
                    isCnWorkday: false,
                });
            } else {
                const name = INTERNATIONAL_FESTIVALS[mmdd];
                result.set(cell.dayUtcMs, {
                    ...(name ? { name } : {}),
                    badge: '班',
                    kind: 'cn_workday',
                    statutoryName: raw.name,
                    isCnOffDay: false,
                    isCnWorkday: true,
                });
            }
            continue;
        }

        const name = cnMainFestivalByIsoDate.get(iso) ?? INTERNATIONAL_FESTIVALS[mmdd];
        if (name) {
            result.set(cell.dayUtcMs, {
                name,
                kind: 'international',
                isCnOffDay: false,
                isCnWorkday: false,
            });
        }
    }

    return result;
}
