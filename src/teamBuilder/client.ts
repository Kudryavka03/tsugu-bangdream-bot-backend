import axios from 'axios'
import type { MainDeck, SkillQueueNotice, SongSelection, TeamOrder } from './types'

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
    metrics?: { medley?: { solverQuality?: string } }
    scoringRevision?: string
    hitTiming?: { complete: boolean }
}

export class CalculationError extends Error {
    constructor(message: string, public readonly status = 400) { super(message) }
}

export function requestCalculation(payload: object): Promise<OptimizerResult>
export function requestCalculation(payload: object, mode: CalculationMode): Promise<unknown>
export async function requestCalculation(payload: object, mode: CalculationMode = 'maximize'): Promise<unknown> {
    const base = (process.env.TEAM_SERVER_URL?.trim() || 'http://127.0.0.1:3100').replace(/\/+$/, '')
    const token = process.env.TEAM_SERVER_TOKEN?.trim()
    const timeout = Number(process.env.TEAM_SERVER_TIMEOUT_MS || 600_000)
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) {
        throw new CalculationError('组队计算服务超时配置无效', 500)
    }
    const signal = AbortSignal.timeout(timeout)
    try {
        const { status, data } = await axios.post(`${base}/v1/${mode}/from-data`, payload, {
            signal,
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            maxRedirects: 0,
            proxy: false,
            maxContentLength: 16 * 1024 * 1024,
            validateStatus: () => true,
        })
        if (status === 429) throw new CalculationError('组队计算服务正在处理其他任务，请稍后再试', 429)
        if (status === 401 || status === 403) throw new CalculationError('组队计算服务鉴权失败，请检查服务配置', 502)
        if (status === 413) throw new CalculationError('组队计算数据过大，请减少卡牌数量', 413)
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
