import axios from 'axios'
import type { Config } from '../index'
import { base64ToList } from './getReplyFromBackend'
import { requestWithTiming } from './requestWithTiming'

export type TeamMode = 'maximize' | 'pt-maximize' | 'pt-evaluate' | 'score-range'
type TeamPath = '/teamBuildDetail' | `/teamBuildDetail/${'importPlayerData' | 'updateSong' | 'resetSong' | 'levelUp' | 'levelReset' | 'addCard' | 'delCard'}`
    | '/searchComposition' | '/calcResult' | `/calcResult/${'micro' | 'context' | 'team' | 'detail'}`

export class TeamError extends Error {}

async function post(config: Config, path: TeamPath | `/calcResult/${TeamMode}`, data: object, minimumWaitMs = 0) {
    const calculation = path.startsWith('/calcResult')
    const base = (calculation && config.calcBackendUrl?.trim()) || config.backendUrl
    const url = base.replace(/\/+$/, '') + path
    const token = config.teamBuilderToken?.trim()
    try {
        // Both Tsugu ports use JSON here. Keep player data and remarks out of the request log.
        const { status, data: result } = await requestWithTiming('POST', url, client => client.post(url, data, {
            timeout: calculation ? Math.max(config.teamBuilderTimeoutMs ?? 660000, minimumWaitMs) : 90000,
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            maxRedirects: 0,
            validateStatus: () => true,
        }))
        if (status === 200) return result
        if (status === 401 || status === 403) throw new TeamError('组队接口鉴权失败，请检查插件的 teamBuilderToken 配置。')
        if (status === 404 && !(calculation && result?.status === 'error' && typeof result.message === 'string')) {
            throw new TeamError('后端没有此组队接口，请检查 Tsugu 后端版本和地址。')
        }
        if (status === 429) throw new TeamError('组队计算服务正忙，请稍后再试。')
        if (status === 504) {
            throw new TeamError(result?.status === 'error' && typeof result.message === 'string' && result.message.trim()
                ? result.message : '等待组队计算超时，未收到计算结果。请稍后重试。')
        }
        if (typeof result?.message === 'string') throw new TeamError(result.message)
        throw new TeamError(status === 400 ? '组队参数有误，请查看「组队帮助」。' : `组队后端请求失败（HTTP ${status}）。`)
    } catch (error) {
        if (error instanceof TeamError) throw error
        if (axios.isAxiosError(error) && ['ETIMEDOUT', 'ECONNABORTED'].includes(error.code)) {
            throw new TeamError('等待组队后端超时，请先查看配置或已保存的方案，避免重复提交。')
        }
        throw new TeamError('无法连接 Tsugu 组队后端，请稍后再试。')
    }
}

export async function teamReply(config: Config, path: TeamPath, payload: object) {
    const reply = await post(config, path, {
        useEasyBG: config.useEasyBG, compress: config.compress, ...payload,
    })
    return decodeItems(reply)
}

function decodeItems(reply: unknown) {
    if (!Array.isArray(reply) || !reply.length || !reply.every(item =>
        (item?.type === 'string' || item?.type === 'base64') && typeof item.string === 'string')) {
        throw new TeamError('组队后端返回的图文格式不正确，请检查 Tsugu 后端版本。')
    }
    return base64ToList(reply)
}

export interface MicroChoice {
    songId: number
    name: string
    difficulty: number
    slot?: number
}

const teamEvents = ['challenge', 'versus', 'medley', 'live_try', 'mission_live', 'festival'] as const
export interface TeamContext {
    eventId: number
    eventType: typeof teamEvents[number]
}

export async function teamContext(config: Config, payload: object): Promise<TeamContext> {
    const reply = await post(config, '/calcResult/context', payload)
    const data = reply?.data
    if (reply?.status !== 'ok' || !Number.isSafeInteger(data?.eventId) || data.eventId < 1 ||
        !teamEvents.includes(data.eventType)) {
        throw new TeamError('无法确认组队活动类型，请检查后端版本。')
    }
    return { eventId: data.eventId, eventType: data.eventType }
}

// Only validated IDs and numbers are ever interpolated into QQ commands.
export function isCalculationId(value: unknown): value is string {
    return typeof value === 'string' && /^T[0-9a-f]{12}$/i.test(value)
}

export interface TeamRun {
    calculationId: string
    eventId: number
    songCount: 1 | 3
    hitTiming?: boolean
    timeoutStage?: 'selection' | 'timing'
}

function runMetadata(reply: any, requestedTiming?: boolean): TeamRun {
    const data = reply?.data
    if (reply?.status !== 'ok' || !Number.isSafeInteger(data?.eventId) || data.eventId < 1 ||
        !isCalculationId(data.calculationId) || ![1, 3].includes(data.songCount) ||
        (data.hitTiming !== undefined && typeof data.hitTiming !== 'boolean')) {
        throw new TeamError('组队计算记录不完整，请检查后端版本。')
    }
    // Older backends omit the flag. Only the original request knows the
    // mode in that case. Never guess when looking up a shared result.
    const hitTiming = data.hitTiming ?? requestedTiming
    const timeoutStage = data.timedOut === true ? data.timeoutStage === 'timing' ? 'timing' : 'selection' : undefined
    return { calculationId: data.calculationId, eventId: data.eventId, songCount: data.songCount, hitTiming, timeoutStage }
}

type TeamInput = { text: boolean, budgetSeconds: number, hitTiming?: boolean, [key: string]: unknown }

function postTeam(config: Config, payload: TeamInput) {
    return post(config, '/calcResult/team', {
        useEasyBG: config.useEasyBG, compress: config.compress, ...payload,
    }, payload.budgetSeconds * 1000 + 30_000)
}

export async function ptTeamCalculation(config: Config, payload: TeamInput) {
    const reply = await postTeam(config, { ...payload, mode: 'pt-maximize' })
    const data = reply?.data
    // Do not present an old server's high-score run as a PT recommendation.
    if (reply?.status !== 'ok' || data?.mode !== 'pt-maximize' || !Number.isSafeInteger(data.eventId) || data.eventId < 1 ||
        (payload.eventId !== undefined && data.eventId !== payload.eventId) || ![1, 3].includes(data.songCount) ||
        (payload.text && (data.result?.eventId !== data.eventId || data.result.songs?.length !== data.songCount))) {
        throw new TeamError('PT 最大化结果不完整，请检查组队后端版本。')
    }
    return payload.text ? { result: data.result as unknown } : { list: decodeItems(data.items) }
}

export async function teamCalculation(config: Config, payload: TeamInput) {
    const reply = await postTeam(config, payload)
    const run = runMetadata(reply, payload.hitTiming ?? false)
    if (payload.text) {
        const result = reply.data.result
        if (result?.eventId !== run.eventId || result?.songs?.length !== run.songCount ||
            !!result.hitTiming !== run.hitTiming) {
            throw new TeamError('组队计算结果与记录不一致，请检查后端版本。')
        }
        return { ...run, result: result as unknown }
    }
    return { ...run, list: decodeItems(reply.data.items) }
}

export async function teamDetail(config: Config, payload: { calculationId?: string, slot?: number, eventId?: number, [key: string]: unknown }) {
    const reply = await post(config, '/calcResult/detail', {
        useEasyBG: config.useEasyBG, compress: config.compress, ...payload,
    })
    const run = runMetadata(reply)
    const { choices, items, slot } = reply.data
    if ((payload.calculationId && payload.calculationId !== run.calculationId) ||
        (payload.eventId && payload.eventId !== run.eventId) || (payload.slot && payload.slot !== slot)) {
        throw new TeamError('击打详情与所选计算记录不一致，请重新选择。')
    }
    if (choices === undefined) return { ...run, list: decodeItems(items) }
    if (run.songCount !== 3 || !validChoices(choices) || choices.length !== 3 ||
        new Set(choices.map(c => c.slot)).size !== 3 || choices.some(c => !c.slot)) {
        throw new TeamError('组曲选曲信息不完整，请检查后端版本。')
    }
    return { ...run, choices: choices.sort((a, b) => a.slot - b.slot) }
}

function validChoices(value: unknown): value is MicroChoice[] {
    return Array.isArray(value) && value.length > 0 && value.every(choice =>
        Number.isSafeInteger(choice?.songId) && choice.songId > 0 && typeof choice.name === 'string' &&
        Number.isInteger(choice.difficulty) && choice.difficulty >= 0 && choice.difficulty <= 4 &&
        (choice.slot === undefined || [1, 2, 3].includes(choice.slot)))
}

export async function microCalculation(config: Config, payload: object) {
    const reply = await post(config, '/calcResult/micro', {
        useEasyBG: config.useEasyBG, compress: config.compress, ...payload,
    })
    const data = reply?.data
    if (reply?.status !== 'ok' || !data) throw new TeamError('击打计算结果不完整，请检查后端版本。')
    if (data.choices === undefined) return { list: decodeItems(data.items) }
    // Keep display names out of commands. Buttons only use numeric IDs and validated flags.
    if (!Number.isSafeInteger(data.eventId) || data.eventId < 1 || !validChoices(data.choices)) {
        throw new TeamError('微操选曲信息不完整，请检查后端版本。')
    }
    return { eventId: data.eventId as number, choices: data.choices }
}

export async function teamData(config: Config, mode: TeamMode, payload: object): Promise<unknown> {
    const reply = await post(config, `/calcResult/${mode}`, payload)
    if (reply?.status !== 'ok' || reply.data == null) {
        throw new TeamError('组队后端未返回有效的计算结果，请检查 Tsugu 后端版本。')
    }
    return reply.data
}

export async function ptCalculation(config: Config, mode: Exclude<TeamMode, 'maximize'>, payload: object, text = false) {
    const data = await teamData(config, mode, text ? payload : {
        ...payload, image: true, useEasyBG: config.useEasyBG, compress: config.compress,
    })
    // Older servers ignore image and return a distribution or an array of plans.
    if (!text && data && typeof data === 'object' && 'items' in data) return { list: decodeItems(data.items) }
    return { result: data }
}
