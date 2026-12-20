import axios from 'axios'
import type { MainDeck, SkillQueueNotice, SongSelection, TeamOrder } from './types'
import type { PtResult } from './ptMaximize'
import type { ScoreRangeResult } from './scoreRange'

export type SolverPreference = 'auto' | 'strictExact' | 'fastApproximate'
export const calculationModes = ['maximize', 'pt-maximize', 'pt-evaluate', 'score-range'] as const
export type CalculationMode = typeof calculationModes[number]
export interface CalculationOptions {
    solverPreference?: SolverPreference
    hitTiming?: boolean
    normalMainDeck?: boolean
}

export interface OptimizerResult {
    eventId: number
    eventType: string
    totalScore: number
    totalStat: number
    mainDeck?: MainDeck
    items: { band: string | null, attribute: string | null, magazine: string | null }
    songs: Array<SongSelection & {
        score: number
        baselineScore?: number | null
        originalPlacement?: { score: number, maxScorePathCount: number, totalPathCount: number }
        stat: number
        teamCardIds: number[]
        captainCardId: number
        teamOrder?: TeamOrder
    }>
    skillQueueNotices?: SkillQueueNotice[]
    solver?: string
    placementRevision?: string
    baselineRevision?: string
    metrics?: { medley?: { solverQuality?: string } }
    scoringRevision?: string
    hitTiming?: { complete: boolean }
    timedOut?: boolean
    timeoutStage?: 'selection' | 'timing'
}

// The placement and timing replay can be current while their stored baseline
// still came from the old zero-offset replay.
export function hasStandardBaseline(result: OptimizerResult) {
    return result?.baselineRevision === 'standard-v1' && Array.isArray(result.songs) &&
        result.songs.length > 0 && result.songs.every(song =>
            Number.isSafeInteger(song?.baselineScore) && song.baselineScore >= 0)
}

export class CalculationError extends Error {
    constructor(message: string, public readonly status = 400) { super(message) }
}

function requestTimeout() {
    const timeout = Number(process.env.TEAM_SERVER_TIMEOUT_MS || 600_000)
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
        throw new CalculationError('组队计算服务超时配置无效', 500)
    }
    return timeout
}

export function validTeamBudget(seconds: unknown): seconds is number {
    return typeof seconds === 'number' && Number.isInteger(seconds) && seconds >= 20 && seconds <= 300
}

export function teamDeadline(seconds = 180) {
    if (!validTeamBudget(seconds)) throw new CalculationError('计算时限应为 20 至 300 之间的整数秒。')
    return performance.now() + Math.min(seconds * 1000, requestTimeout())
}

export const MAX_TEAM_PAYLOAD_BYTES = 32 * 1024 * 1024

export interface ChartMetaInput {
    songId: number
    difficulty: number
    playLevel: number
    data: unknown
}

export interface ChartMetaBatchResponse {
    schemaVersion: number
    durationsMillis: number[]
    charts: Record<string, unknown>
    unsearchable: string[]
    errors: Array<{ key: string, message: string }>
}

function teamServerConfig() {
    return {
        base: (process.env.TEAM_SERVER_URL?.trim() || 'http://127.0.0.1:3100').replace(/\/+$/, ''),
        token: process.env.TEAM_SERVER_TOKEN?.trim(),
    }
}

export async function isTeamServerHealthy(): Promise<boolean> {
    const { base } = teamServerConfig()
    try {
        const { status, data } = await axios.get(`${base}/health`, {
            signal: AbortSignal.timeout(3000),
            maxRedirects: 0,
            proxy: false,
            validateStatus: () => true,
        })
        return status === 200 && data?.status === 'ok'
    } catch {
        return false
    }
}

export async function compileScoreRangeChartMeta(charts: ChartMetaInput[]): Promise<ChartMetaBatchResponse> {
    const { base, token } = teamServerConfig()
    const signal = AbortSignal.timeout(Math.min(60_000, requestTimeout()))
    try {
        const { status, data } = await axios.post(`${base}/v1/score-range/chart-meta`, { charts }, {
            signal,
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            maxRedirects: 0,
            proxy: false,
            maxBodyLength: MAX_TEAM_PAYLOAD_BYTES,
            maxContentLength: MAX_TEAM_PAYLOAD_BYTES,
            validateStatus: () => true,
        })
        if (status === 404) {
            throw new CalculationError('组队计算服务版本过旧，缺少控分谱面模板接口，请更新并重启 tsugu-team-server。', 502)
        }
        if (status === 401 || status === 403) throw new CalculationError('组队计算服务鉴权失败，请检查服务配置', 502)
        if (status === 413) throw new CalculationError('谱面模板编译请求过大', 413)
        if (status === 400 || status === 422) {
            const message = typeof data?.message === 'string' ? data.message.slice(0, 240) : '谱面模板请求无效'
            throw new CalculationError(`谱面模板编译失败，${message}`, status)
        }
        if (status !== 200 || data?.status !== 'ok' || !data.data) {
            throw new CalculationError(`组队计算服务返回异常（HTTP ${status}）`, 502)
        }
        return data.data
    } catch (error) {
        if (error instanceof CalculationError) throw error
        if (signal.aborted) throw new CalculationError('编译控分谱面模板超时，请稍后再试', 504)
        throw new CalculationError('无法连接组队计算服务，请稍后再试', 503)
    }
}

export function requestCalculation(payload: object, mode?: 'maximize', deadline?: number): Promise<OptimizerResult>
export function requestCalculation(payload: object, mode: 'pt-maximize' | 'pt-evaluate', deadline?: number): Promise<PtResult>
export function requestCalculation(payload: object, mode: 'score-range', deadline?: number): Promise<ScoreRangeResult[]>
export function requestCalculation(payload: object, mode: CalculationMode, deadline?: number): Promise<unknown>
export async function requestCalculation(payload: object, mode: CalculationMode = 'maximize', deadline?: number): Promise<unknown> {
    const { base, token } = teamServerConfig()
    let timeout = requestTimeout()
    const input = payload as { event?: { eventType?: string }, mainDeck?: MainDeck }
    if ((mode === 'maximize' && !input.mainDeck && (deadline !== undefined || input.event?.eventType === 'medley')) ||
        ((mode === 'pt-maximize' || mode === 'score-range') && deadline !== undefined)) {
        timeout = Math.floor((deadline ?? teamDeadline()) - performance.now())
        // The native deadline must fire before the transport gives up, so we
        // can receive the best completed lineup and release the worker slot.
        if (timeout <= 0) throw new CalculationError('组队计算超时。', 504)
        const margin = Math.min(1000, Math.ceil(timeout / 5))
        payload = { ...payload, timeLimitMs: timeout - margin }
    }
    const signal = AbortSignal.timeout(timeout)
    try {
        const { status, data } = await axios.post(`${base}/v1/${mode}/from-data`, payload, {
            signal,
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            maxRedirects: 0,
            proxy: false,
            maxBodyLength: MAX_TEAM_PAYLOAD_BYTES,
            maxContentLength: MAX_TEAM_PAYLOAD_BYTES,
            validateStatus: () => true,
        })
        if (status === 429) throw new CalculationError('组队计算服务正在处理其他任务，请稍后再试', 429)
        if (status === 401 || status === 403) throw new CalculationError('组队计算服务鉴权失败，请检查服务配置', 502)
        if (status === 413) throw new CalculationError('组队计算数据过大，请减少卡牌数量', 413)
        if (status === 504) {
            const message = data?.status === 'error' && typeof data.message === 'string' && data.message.trim()
            throw new CalculationError(message ? message.slice(0, 240) : '组队计算超时，未收到完整方案。', 504)
        }
        if (status === 400 || status === 422) {
            const message = typeof data?.message === 'string' ? data.message.slice(0, 240) : '请检查组队配置'
            throw new CalculationError(`组队计算失败，${message}`)
        }
        if (status !== 200 || data?.status !== 'ok' || !data.data) {
            throw new CalculationError(`组队计算服务返回异常（HTTP ${status}）`, 502)
        }
        return data.data
    } catch (error) {
        if (error instanceof CalculationError) throw error
        // Axios errors include the Authorization header and player payload. Never log them.
        if (signal.aborted) throw new CalculationError('组队计算超时，请缩小卡池后重试', 504)
        throw new CalculationError('无法连接组队计算服务，请稍后再试', 503)
    }
}
