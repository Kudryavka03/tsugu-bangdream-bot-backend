import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { isMainThread } from 'worker_threads';
import { configPath } from '@/config';
import { logger } from '@/logger';
import { parseExcelBuffer } from '@/types/utils';

export type ConfigValidationResult =
    | { valid: true }
    | { valid: false; reason: string };

export interface RemoteConfigTarget {
    name: string;
    url: string;
    targetPath: string;
    validate: (buffer: Buffer) => ConfigValidationResult;
    maxAttempts: number;
    retryDelaysMs: number[];
}

export interface SyncConfigResult {
    name: string;
    status: 'updated' | 'unchanged' | 'failed';
    error?: string;
}

export interface SyncSingleConfigOptions {
    timeoutMs?: number;
    retryDelaysMs?: number[];
    maxAttempts?: number;
    useConditionalHeaders?: boolean;
}

export interface SyncTargetsOptions extends SyncSingleConfigOptions {
    onUpdated?: () => Promise<void> | void;
}

export interface StartRemoteConfigSyncOptions {
    onUpdated?: () => Promise<void> | void;
    frequentIntervalMs?: number;
    initialDelayMs?: number;
    timeoutMs?: number;
}

const TEN_MINUTES_MS = 10 * 60 * 1000;
const INITIAL_SYNC_DELAY_MS = 15 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 1000;
const RETRYABLE_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

const inFlightTargets = new Set<string>();
const conditionalHeaderCache = new Map<string, { etag?: string; lastModified?: string }>();

let syncController: { stop: () => void } | null = null;

function normalizeTargetKey(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkNonEmptyNonHtmlBuffer(buffer: Buffer): ConfigValidationResult {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return { valid: false, reason: 'Downloaded buffer is empty' };
    }
    const prefix = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
    if (prefix.startsWith('<!doctype html') || prefix.startsWith('<html')) {
        return { valid: false, reason: 'Downloaded content appears to be an HTML page instead of a config file' };
    }
    return { valid: true };
}

function hasNonEmptyCell(value: unknown): boolean {
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (typeof value === 'number') return Number.isFinite(value);
    return true;
}

export function validateSongNicknameXlsxBuffer(buffer: Buffer): ConfigValidationResult {
    const baseCheck = checkNonEmptyNonHtmlBuffer(buffer);
    if (!baseCheck.valid) return baseCheck;

    try {
        const { rows } = parseExcelBuffer(buffer);
        if (rows.length === 0) {
            return { valid: false, reason: 'nickname_song.xlsx contains no data rows' };
        }
        const hasValidRow = rows.some(
            (row) =>
                isPlainObject(row) &&
                hasNonEmptyCell(row['Id']) &&
                (row['Nickname'] !== undefined || row['Title'] !== undefined)
        );
        if (!hasValidRow) {
            return { valid: false, reason: 'nickname_song.xlsx is missing expected columns (Id and Nickname/Title)' };
        }
        return { valid: true };
    } catch (error) {
        return { valid: false, reason: `Failed to parse nickname_song.xlsx: ${error instanceof Error ? error.message : String(error)}` };
    }
}

export function validatePlayerNumberXlsxBuffer(buffer: Buffer): ConfigValidationResult {
    const baseCheck = checkNonEmptyNonHtmlBuffer(buffer);
    if (!baseCheck.valid) return baseCheck;

    try {
        const { rows } = parseExcelBuffer(buffer);
        if (rows.length === 0) {
            return { valid: false, reason: 'playernumber.xlsx contains no data rows' };
        }
        const hasEventId = rows.some((row) => isPlainObject(row) && hasNonEmptyCell(row['活动编号']));
        const hasPlayerCount = rows.some((row) => isPlainObject(row) && hasNonEmptyCell(row['当期人数']));
        if (!hasEventId || !hasPlayerCount) {
            return { valid: false, reason: 'playernumber.xlsx is missing expected columns (活动编号 and 当期人数)' };
        }
        return { valid: true };
    } catch (error) {
        return { valid: false, reason: `Failed to parse playernumber.xlsx: ${error instanceof Error ? error.message : String(error)}` };
    }
}

const REQUIRED_FUZZY_SEARCH_KEYS = ['characterId', 'bandId', 'attribute', 'difficulty', 'server'];

export function validateFuzzySearchJsonBuffer(buffer: Buffer): ConfigValidationResult {
    const baseCheck = checkNonEmptyNonHtmlBuffer(buffer);
    if (!baseCheck.valid) return baseCheck;

    let parsed: unknown;
    try {
        parsed = JSON.parse(buffer.toString('utf8'));
    } catch (error) {
        return { valid: false, reason: `Invalid JSON in fuzzy_search_settings.json: ${error instanceof Error ? error.message : String(error)}` };
    }

    if (!isPlainObject(parsed)) {
        return { valid: false, reason: 'fuzzy_search_settings.json root must be a plain JSON object' };
    }

    for (const key of REQUIRED_FUZZY_SEARCH_KEYS) {
        if (!isPlainObject(parsed[key])) {
            return { valid: false, reason: `fuzzy_search_settings.json is missing required object section "${key}"` };
        }
    }

    for (const [sectionName, sectionValue] of Object.entries(parsed)) {
        if (!isPlainObject(sectionValue)) {
            return { valid: false, reason: `fuzzy_search_settings.json section "${sectionName}" must be an object` };
        }
        for (const [entryKey, entryValues] of Object.entries(sectionValue)) {
            if (!Array.isArray(entryValues)) {
                return { valid: false, reason: `fuzzy_search_settings.json "${sectionName}.${entryKey}" must be an array` };
            }
        }
    }

    return { valid: true };
}

export const DAILY_MIDNIGHT_CONFIG_TARGETS: RemoteConfigTarget[] = [
    {
        name: 'playernumber.xlsx',
        url: 'https://github.com/Yamamoto-2/tsugu-bangdream-bot/raw/refs/heads/master/backend/config/playernumber.xlsx',
        targetPath: path.join(configPath, 'playernumber.xlsx'),
        validate: validatePlayerNumberXlsxBuffer,
        maxAttempts: 6,
        retryDelaysMs: [5_000, 15_000, 30_000, 60_000, 120_000],
    },
];

export const FREQUENT_CONFIG_TARGETS: RemoteConfigTarget[] = [
    {
        name: 'nickname_song.xlsx',
        url: 'https://github.com/Kudryavka03/tsugu-bangdream-nickname/raw/refs/heads/main/nickname_song.xlsx',
        targetPath: path.join(configPath, 'nickname_song.xlsx'),
        validate: validateSongNicknameXlsxBuffer,
        maxAttempts: 3,
        retryDelaysMs: [3_000, 10_000],
    },
    {
        name: 'fuzzy_search_settings.json',
        url: 'https://github.com/Kudryavka03/tsugu-bangdream-nickname/raw/refs/heads/main/fuzzy_search_settings.json',
        targetPath: path.join(configPath, 'fuzzy_search_settings.json'),
        validate: validateFuzzySearchJsonBuffer,
        maxAttempts: 3,
        retryDelaysMs: [3_000, 10_000],
    },
];

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(filePath: string): Promise<boolean> {
    try {
        await fs.promises.access(filePath, fs.constants.F_OK);
        return true;
    } catch {
        return false;
    }
}

async function writeFileAtomically(targetPath: string, buffer: Buffer): Promise<void> {
    const dir = path.dirname(targetPath);
    await fs.promises.mkdir(dir, { recursive: true });
    const tempPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    try {
        await fs.promises.writeFile(tempPath, buffer);
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                await fs.promises.rename(tempPath, targetPath);
                return;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException)?.code;
                if (!code || !RETRYABLE_RENAME_ERROR_CODES.has(code) || attempt === 2) {
                    throw error;
                }
                await sleep(100);
            }
        }
    } finally {
        await fs.promises.unlink(tempPath).catch(() => {});
    }
}

function getRetryDelayMs(retryDelaysMs: number[], attemptIndex: number): number {
    if (retryDelaysMs.length === 0) return 0;
    const clampedIndex = Math.min(attemptIndex, retryDelaysMs.length - 1);
    return Math.max(0, retryDelaysMs[clampedIndex] ?? 0);
}

export async function syncSingleRemoteConfig(
    target: RemoteConfigTarget,
    options: SyncSingleConfigOptions = {}
): Promise<SyncConfigResult> {
    const targetKey = normalizeTargetKey(target.targetPath);
    if (inFlightTargets.has(targetKey)) {
        logger('configSync', `Skipping concurrent sync for ${target.name}; previous sync still in progress`);
        return { name: target.name, status: 'unchanged' };
    }

    inFlightTargets.add(targetKey);
    const maxAttempts = Math.max(1, options.maxAttempts ?? target.maxAttempts);
    const retryDelaysMs = options.retryDelaysMs ?? target.retryDelaysMs;
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const useConditionalHeaders = options.useConditionalHeaders ?? true;

    try {
        let lastErrorMessage = 'Unknown error';
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                const headers: Record<string, string> = {};
                if (useConditionalHeaders && (await fileExists(target.targetPath))) {
                    const cachedHeaders = conditionalHeaderCache.get(targetKey);
                    if (cachedHeaders?.etag) headers['If-None-Match'] = cachedHeaders.etag;
                    if (cachedHeaders?.lastModified) headers['If-Modified-Since'] = cachedHeaders.lastModified;
                }

                const response = await axios.get(target.url, {
                    responseType: 'arraybuffer',
                    timeout: timeoutMs,
                    maxRedirects: 5,
                    headers,
                    validateStatus: (status) => status === 200 || status === 304,
                });

                if (response.status === 304) {
                    return { name: target.name, status: 'unchanged' };
                }

                const buffer = Buffer.isBuffer(response.data)
                    ? response.data
                    : Buffer.from(response.data);
                const validation = target.validate(buffer);
                if (validation.valid === false) {
                    throw new Error(`Validation failed: ${'reason' in validation ? validation.reason : 'Invalid config'}`);
                }

                const newEtag = typeof response.headers?.etag === 'string' ? response.headers.etag : undefined;
                const newLastModified =
                    typeof response.headers?.['last-modified'] === 'string'
                        ? response.headers['last-modified']
                        : undefined;

                const existingBuffer = await fs.promises.readFile(target.targetPath).catch(() => null);
                if (existingBuffer && existingBuffer.equals(buffer)) {
                    if (newEtag || newLastModified) {
                        conditionalHeaderCache.set(targetKey, { etag: newEtag, lastModified: newLastModified });
                    }
                    return { name: target.name, status: 'unchanged' };
                }

                await writeFileAtomically(target.targetPath, buffer);
                if (newEtag || newLastModified) {
                    conditionalHeaderCache.set(targetKey, { etag: newEtag, lastModified: newLastModified });
                } else {
                    conditionalHeaderCache.delete(targetKey);
                }

                logger('configSync', `Updated ${target.name} from ${target.url} (${buffer.length} bytes)`);
                return { name: target.name, status: 'updated' };
            } catch (error) {
                lastErrorMessage = error instanceof Error ? error.message : String(error);
                logger(
                    'configSync',
                    `Failed to sync ${target.name} (attempt ${attempt}/${maxAttempts}): ${lastErrorMessage}`
                );
                if (attempt < maxAttempts) {
                    const delayMs = getRetryDelayMs(retryDelaysMs, attempt - 1);
                    if (delayMs > 0) {
                        await sleep(delayMs);
                    }
                }
            }
        }

        logger('configSync', `Giving up sync for ${target.name} after ${maxAttempts} attempts: ${lastErrorMessage}`);
        return { name: target.name, status: 'failed', error: lastErrorMessage };
    } finally {
        inFlightTargets.delete(targetKey);
    }
}

export async function syncRemoteConfigTargets(
    targets: RemoteConfigTarget[],
    options: SyncTargetsOptions = {}
): Promise<SyncConfigResult[]> {
    const settled = await Promise.allSettled(
        targets.map((target) => syncSingleRemoteConfig(target, options))
    );
    const results: SyncConfigResult[] = settled.map((entry, idx) =>
        entry.status === 'fulfilled'
            ? entry.value
            : {
                  name: targets[idx]?.name ?? 'unknown',
                  status: 'failed',
                  error: entry.reason instanceof Error ? entry.reason.message : String(entry.reason),
              }
    );

    if (results.some((result) => result.status === 'updated') && options.onUpdated) {
        try {
            await options.onUpdated();
        } catch (error) {
            logger(
                'configSync',
                `onUpdated hook failed after config sync: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }

    return results;
}

export function getMsUntilNextMidnight(now: Date = new Date()): number {
    const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        0,
        0
    );
    return Math.max(1, nextMidnight.getTime() - now.getTime());
}

export function startRemoteConfigSync(options: StartRemoteConfigSyncOptions = {}): { stop: () => void } {
    if (!isMainThread) {
        return { stop: () => {} };
    }
    if (syncController) {
        return syncController;
    }

    let stopped = false;
    const frequentIntervalMs = options.frequentIntervalMs ?? TEN_MINUTES_MS;
    const initialDelayMs = options.initialDelayMs ?? INITIAL_SYNC_DELAY_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    let initialTimer: NodeJS.Timeout | null = null;
    let frequentTimer: NodeJS.Timeout | null = null;
    let midnightTimer: NodeJS.Timeout | null = null;

    const runFrequentSync = () => {
        if (stopped) return;
        void syncRemoteConfigTargets(FREQUENT_CONFIG_TARGETS, {
            timeoutMs,
            onUpdated: options.onUpdated,
        }).catch((error) => {
            logger('configSync', `Unexpected frequent sync error: ${error instanceof Error ? error.message : String(error)}`);
        });
    };

    const runMidnightSync = () => {
        if (stopped) return;
        void syncRemoteConfigTargets(DAILY_MIDNIGHT_CONFIG_TARGETS, {
            timeoutMs,
            onUpdated: options.onUpdated,
        }).catch((error) => {
            logger('configSync', `Unexpected midnight sync error: ${error instanceof Error ? error.message : String(error)}`);
        });
    };

    const scheduleMidnightFrom = (referenceDate: Date) => {
        if (stopped) return;
        const targetTime = referenceDate.getTime() + getMsUntilNextMidnight(referenceDate);

        const waitUntilTarget = () => {
            if (stopped) return;
            const remaining = targetTime - Date.now();
            if (remaining > 50) {
                midnightTimer = setTimeout(waitUntilTarget, remaining);
                midnightTimer.unref?.();
                return;
            }
            scheduleMidnightFrom(new Date(targetTime + 60_000));
            runMidnightSync();
        };

        const initialWait = Math.max(1, targetTime - Date.now());
        midnightTimer = setTimeout(waitUntilTarget, initialWait);
        midnightTimer.unref?.();
    };

    initialTimer = setTimeout(() => {
        initialTimer = null;
        runFrequentSync();
    }, initialDelayMs);
    initialTimer.unref?.();

    frequentTimer = setInterval(runFrequentSync, frequentIntervalMs);
    frequentTimer.unref?.();

    scheduleMidnightFrom(new Date());

    logger(
        'configSync',
        `Remote config sync started (10min check for nickname_song.xlsx & fuzzy_search_settings.json; daily 00:00 check for playernumber.xlsx)`
    );

    const stop = () => {
        if (stopped) return;
        stopped = true;
        if (initialTimer) {
            clearTimeout(initialTimer);
            initialTimer = null;
        }
        if (frequentTimer) {
            clearInterval(frequentTimer);
            frequentTimer = null;
        }
        if (midnightTimer) {
            clearTimeout(midnightTimer);
            midnightTimer = null;
        }
        syncController = null;
    };

    syncController = { stop };
    return syncController;
}
