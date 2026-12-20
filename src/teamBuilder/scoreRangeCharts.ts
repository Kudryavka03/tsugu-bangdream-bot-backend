import * as fs from 'fs'
import * as path from 'path'
import pLimit from 'p-limit'
import { cacheRootPath } from '@/config'
import { logger } from '@/logger'
import { Server, serverList } from '@/types/Server'
import { Song } from '@/types/Song'
import mainAPI from '@/types/_Main'
import {
    CalculationError,
    ChartMetaInput,
    compileScoreRangeChartMeta,
    isTeamServerHealthy,
} from './client'

export const SCORE_RANGE_CHART_META_SCHEMA_VERSION = 2
export const SCORE_RANGE_SKILL_DURATIONS_MILLIS = [
    3000, 3500, 4000, 4500, 5000, 5500, 5600, 5700, 6000, 6200, 6400, 6500, 6800, 7000, 7200, 7500,
    8000,
] as const
export const PERMANENT_CLOSE_SENTINEL_MIN_MILLIS = 4_070_908_800_000

const SYNC_CHUNK_SIZE = 40
const COMPILE_BATCH_MAX_BYTES = 4 * 1024 * 1024
const FLUSH_ENTRY_INTERVAL = 200
const FAILED_BACKOFF_MS = 10 * 60 * 1000
const STARTUP_SYNC_DELAY_MS = 15_000
const PERIODIC_SYNC_INTERVAL_MS = 30 * 60 * 1000

export interface ScoreRangeSelection {
    songId: number
    difficulty: number
    playLevel: number
}

interface ChartMetaStore {
    metaPath: string
    sidecarPath: string
    charts: Record<string, unknown>
    unsearchable: Record<string, number>
}

interface UnsearchableFile {
    schemaVersion: number
    keys: Record<string, number>
}

let cachedStore: ChartMetaStore | null = null
let activeSyncPromise: Promise<void> | null = null
let scheduleStarted = false
const failedBackoff = new Map<string, number>()

export function resetScoreRangeChartCache() {
    cachedStore = null
    failedBackoff.clear()
}

function metaFilePath() {
    return process.env.SCORE_RANGE_CHART_META_PATH?.trim() || path.join(cacheRootPath, 'scoreRangeChartMeta.2.json')
}

function unsearchableFilePath(metaPath: string) {
    return metaPath.toLowerCase().endsWith('.json')
        ? `${metaPath.slice(0, -5)}.unsearchable.json`
        : `${metaPath}.unsearchable.json`
}

function chartKey(songId: number, difficulty: number) {
    return `${songId}:${difficulty}`
}

function parseTimestamp(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 0 ? value : null
    }
    if (typeof value === 'string' && /^\d+$/.test(value)) {
        const parsed = Number(value)
        return Number.isSafeInteger(parsed) ? parsed : null
    }
    return null
}

function durationsMatch(value: unknown): boolean {
    return Array.isArray(value) &&
        value.length === SCORE_RANGE_SKILL_DURATIONS_MILLIS.length &&
        SCORE_RANGE_SKILL_DURATIONS_MILLIS.every((ms, index) => value[index] === ms)
}

async function atomicWriteJson(filePath: string, value: unknown) {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
    await fs.promises.writeFile(tempPath, JSON.stringify(value), 'utf-8')
    await fs.promises.rename(tempPath, filePath)
}

async function readJsonIfExists(filePath: string): Promise<unknown | undefined> {
    try {
        const raw = await fs.promises.readFile(filePath, 'utf-8')
        return JSON.parse(raw)
    } catch (error: any) {
        if (error?.code === 'ENOENT') return undefined
        logger('scoreRangeCharts', `读取缓存文件失败 ${filePath}: ${error?.message || error}`)
        return undefined
    }
}

async function ensureStore(): Promise<ChartMetaStore> {
    const metaPath = metaFilePath()
    if (cachedStore && cachedStore.metaPath === metaPath) {
        return cachedStore
    }
    const sidecarPath = unsearchableFilePath(metaPath)
    const [rawMeta, rawSidecar] = await Promise.all([
        readJsonIfExists(metaPath),
        readJsonIfExists(sidecarPath),
    ])

    let charts: Record<string, unknown> = {}
    if (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)) {
        const meta = rawMeta as Record<string, unknown>
        if (meta.schemaVersion === SCORE_RANGE_CHART_META_SCHEMA_VERSION &&
            durationsMatch(meta.durationsMillis) &&
            meta.charts && typeof meta.charts === 'object' && !Array.isArray(meta.charts)) {
            charts = { ...(meta.charts as Record<string, unknown>) }
        }
    }

    let unsearchable: Record<string, number> = {}
    if (rawSidecar && typeof rawSidecar === 'object' && !Array.isArray(rawSidecar)) {
        const sidecar = rawSidecar as Partial<UnsearchableFile>
        if (sidecar.schemaVersion === SCORE_RANGE_CHART_META_SCHEMA_VERSION &&
            sidecar.keys && typeof sidecar.keys === 'object' && !Array.isArray(sidecar.keys)) {
            for (const [key, level] of Object.entries(sidecar.keys)) {
                if (typeof level === 'number' && Number.isInteger(level)) {
                    unsearchable[key] = level
                }
            }
        }
    }

    cachedStore = { metaPath, sidecarPath, charts, unsearchable }
    return cachedStore
}

async function flushStore(store: ChartMetaStore, metaDirty: boolean, sidecarDirty: boolean) {
    const writes: Promise<void>[] = []
    if (metaDirty) {
        writes.push(atomicWriteJson(store.metaPath, {
            schemaVersion: SCORE_RANGE_CHART_META_SCHEMA_VERSION,
            durationsMillis: [...SCORE_RANGE_SKILL_DURATIONS_MILLIS],
            charts: store.charts,
        }))
    }
    if (sidecarDirty) {
        writes.push(atomicWriteJson(store.sidecarPath, {
            schemaVersion: SCORE_RANGE_CHART_META_SCHEMA_VERSION,
            keys: store.unsearchable,
        }))
    }
    await Promise.all(writes)
}

export function publishedScoreRangeSelections(server: Server, nowMillis = Date.now()): ScoreRangeSelection[] {
    const songs = (mainAPI['songs'] ?? {}) as Record<string, any>
    const selections: ScoreRangeSelection[] = []
    for (const [songIdKey, song] of Object.entries(songs)) {
        const songId = Number(songIdKey)
        if (!Number.isSafeInteger(songId) || songId <= 0 || !song || typeof song !== 'object') continue
        const publishedAt = parseTimestamp(song.publishedAt?.[server])
        const closedAt = parseTimestamp(song.closedAt?.[server])
        if (publishedAt === null || publishedAt > nowMillis) continue
        if (closedAt !== null && closedAt < PERMANENT_CLOSE_SENTINEL_MIN_MILLIS) continue

        const difficulties = song.difficulty
        if (!difficulties || typeof difficulties !== 'object') continue
        for (const [diffKey, def] of Object.entries(difficulties)) {
            const difficulty = Number(diffKey)
            if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 4) continue
            const playLevel = (def as any)?.playLevel
            if (!Number.isInteger(playLevel)) continue
            if (difficulty === 4 && (def as any).publishedAt !== undefined) {
                const diffPublishedAt = parseTimestamp((def as any).publishedAt?.[server])
                if (diffPublishedAt === null || diffPublishedAt > nowMillis) continue
            }
            selections.push({ songId, difficulty, playLevel })
        }
    }
    selections.sort((a, b) => (a.songId - b.songId) || (a.difficulty - b.difficulty))
    return selections
}

function findMissingTargets(store: ChartMetaStore, targets: ScoreRangeSelection[], now = Date.now()) {
    return targets.filter(({ songId, difficulty }) => {
        const key = chartKey(songId, difficulty)
        if (Object.prototype.hasOwnProperty.call(store.charts, key)) return false
        if (Object.prototype.hasOwnProperty.call(store.unsearchable, key)) return false
        const backoffUntil = failedBackoff.get(key)
        if (backoffUntil !== undefined && now < backoffUntil) return false
        return true
    })
}

function splitCompileBatches(inputs: ChartMetaInput[]): ChartMetaInput[][] {
    const batches: ChartMetaInput[][] = []
    let current: ChartMetaInput[] = []
    let currentBytes = 0
    for (const item of inputs) {
        const estimated = JSON.stringify(item).length + 2
        if (current.length > 0 && currentBytes + estimated > COMPILE_BATCH_MAX_BYTES) {
            batches.push(current)
            current = []
            currentBytes = 0
        }
        current.push(item)
        currentBytes += estimated
    }
    if (current.length > 0) batches.push(current)
    return batches
}

async function runSync(targets: ScoreRangeSelection[], background: boolean): Promise<void> {
    const store = await ensureStore()
    const missing = findMissingTargets(store, targets)
    if (!missing.length) return

    logger('scoreRangeCharts', `开始同步 ${missing.length} 张控分谱面模板 (background=${background})`)
    const fetchLimit = pLimit(12)
    let metaDirty = false
    let sidecarDirty = false
    let dirtySinceFlush = 0
    let processed = 0
    let completed = false

    try {
        for (let offset = 0; offset < missing.length; offset += SYNC_CHUNK_SIZE) {
            const chunk = missing.slice(offset, offset + SYNC_CHUNK_SIZE)
            const fetched = await Promise.all(chunk.map(item => fetchLimit(async () => {
                const data = await new Song(item.songId).getSongChart(item.difficulty)
                return { ...item, data }
            })))

            const validCharts: ChartMetaInput[] = []
            const retryUntil = Date.now() + FAILED_BACKOFF_MS
            for (const entry of fetched) {
                if (Array.isArray(entry.data) && entry.data.length > 0) {
                    validCharts.push({
                        songId: entry.songId,
                        difficulty: entry.difficulty,
                        playLevel: entry.playLevel,
                        data: entry.data,
                    })
                } else {
                    failedBackoff.set(chartKey(entry.songId, entry.difficulty), retryUntil)
                }
            }

            if (validCharts.length) {
                const batches = splitCompileBatches(validCharts)
                for (const batch of batches) {
                    const compiled = await compileScoreRangeChartMeta(batch)
                    const finishBackoff = Date.now() + FAILED_BACKOFF_MS
                    for (const [key, template] of Object.entries(compiled.charts ?? {})) {
                        store.charts[key] = template
                        failedBackoff.delete(key)
                        metaDirty = true
                        dirtySinceFlush++
                    }
                    const levelByKey = new Map(batch.map(item => [chartKey(item.songId, item.difficulty), item.playLevel]))
                    for (const key of compiled.unsearchable ?? []) {
                        store.unsearchable[key] = levelByKey.get(key) ?? 0
                        failedBackoff.delete(key)
                        sidecarDirty = true
                        dirtySinceFlush++
                    }
                    for (const err of compiled.errors ?? []) {
                        failedBackoff.set(err.key, finishBackoff)
                        logger('scoreRangeCharts', `谱面模板编译跳过 ${err.key}: ${err.message}`)
                    }
                }
            }
            processed += chunk.length

            if (dirtySinceFlush >= FLUSH_ENTRY_INTERVAL) {
                await flushStore(store, metaDirty, sidecarDirty)
                metaDirty = false
                sidecarDirty = false
                dirtySinceFlush = 0
                logger('scoreRangeCharts', `已同步 ${processed}/${missing.length} 张控分谱面模板（当前可用 ${Object.keys(store.charts).length} 张）`)
            }
        }
        completed = true
    } finally {
        if (metaDirty || sidecarDirty) {
            await flushStore(store, metaDirty, sidecarDirty).catch(err => {
                logger('scoreRangeCharts', `保存控分谱面缓存失败: ${err?.message || err}`)
            })
        }
        if (completed) {
            logger('scoreRangeCharts', `控分谱面模板同步完成，当前可用 ${Object.keys(store.charts).length} 张，跳过不可搜索 ${Object.keys(store.unsearchable).length} 张`)
        }
    }
}

export async function syncScoreRangeChartMeta(
    targets: ScoreRangeSelection[],
    { background = false }: { background?: boolean } = {},
): Promise<void> {
    while (activeSyncPromise) {
        await activeSyncPromise.catch(() => undefined)
    }
    const store = await ensureStore()
    if (!findMissingTargets(store, targets).length) return

    const task = runSync(targets, background)
    activeSyncPromise = task
    try {
        await task
    } finally {
        if (activeSyncPromise === task) activeSyncPromise = null
    }
}

export async function prepareScoreRangeCatalog(server: Server, nowMillis = Date.now()) {
    const selections = publishedScoreRangeSelections(server, nowMillis)
    await syncScoreRangeChartMeta(selections)
    const store = await ensureStore()

    const songs: Record<number, {
        publishedAt: unknown
        closedAt: unknown
        difficulty: Record<number, { playLevel: number, publishedAt?: unknown }>
    }> = {}
    const charts: Record<string, unknown> = {}
    let includedCount = 0

    for (const { songId, difficulty, playLevel } of selections) {
        const key = chartKey(songId, difficulty)
        if (!Object.prototype.hasOwnProperty.call(store.charts, key)) continue
        const record = mainAPI['songs']?.[songId]
        if (!record) continue
        charts[key] = store.charts[key]
        songs[songId] ??= {
            publishedAt: record.publishedAt,
            closedAt: record.closedAt,
            difficulty: {},
        }
        const def = record.difficulty?.[difficulty]
        songs[songId].difficulty[difficulty] = {
            playLevel,
            ...(Array.isArray(def?.publishedAt) && { publishedAt: def.publishedAt }),
        }
        includedCount++
    }

    if (includedCount === 0) {
        throw new CalculationError('当前服务器没有可用的控分谱面模板，请稍后重试。', 503)
    }

    return {
        songs,
        scoreRangeChartMeta: {
            schemaVersion: SCORE_RANGE_CHART_META_SCHEMA_VERSION,
            durationsMillis: [...SCORE_RANGE_SKILL_DURATIONS_MILLIS],
            charts,
        },
        nowMillis,
    }
}

function collectAllServerSelections(nowMillis = Date.now()): ScoreRangeSelection[] {
    const byKey = new Map<string, ScoreRangeSelection>()
    for (const server of serverList) {
        for (const item of publishedScoreRangeSelections(server, nowMillis)) {
            const key = chartKey(item.songId, item.difficulty)
            if (!byKey.has(key)) byKey.set(key, item)
        }
    }
    return [...byKey.values()].sort((a, b) => (a.songId - b.songId) || (a.difficulty - b.difficulty))
}

async function runBackgroundWarmup() {
    try {
        if (!mainAPI['songs']) return
        const targets = collectAllServerSelections()
        if (!targets.length) return
        const store = await ensureStore()
        if (!findMissingTargets(store, targets).length) return
        if (!(await isTeamServerHealthy())) return
        await syncScoreRangeChartMeta(targets, { background: true })
    } catch (error: any) {
        logger('scoreRangeCharts', `后台预热控分谱面模板失败: ${error?.message || error}`)
    }
}

export function startScoreRangeChartMetaSchedule() {
    if (scheduleStarted) return
    scheduleStarted = true
    const startupTimer = setTimeout(() => {
        void runBackgroundWarmup()
    }, STARTUP_SYNC_DELAY_MS)
    startupTimer.unref?.()
    const intervalTimer = setInterval(() => {
        void runBackgroundWarmup()
    }, PERIODIC_SYNC_INTERVAL_MS)
    intervalTimer.unref?.()
}
