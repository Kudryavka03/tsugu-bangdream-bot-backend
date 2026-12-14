import axios from 'axios'
import type { Config } from '../index'
import { base64ToList } from './getReplyFromBackend'
import { requestWithTiming } from './requestWithTiming'

export type TeamMode = 'maximize' | 'pt-maximize' | 'pt-evaluate' | 'score-range'
type TeamPath = '/teamBuildDetail' | `/teamBuildDetail/${'importPlayerData' | 'updateSong' | 'resetSong' | 'levelUp' | 'levelReset' | 'addCard' | 'delCard'}`
    | '/searchComposition' | '/calcResult'

export class TeamError extends Error {}

async function post(config: Config, path: TeamPath | `/calcResult/${TeamMode}`, data: object) {
    const calculation = path.startsWith('/calcResult')
    const base = (calculation && config.calcBackendUrl?.trim()) || config.backendUrl
    const url = base.replace(/\/+$/, '') + path
    const token = config.teamBuilderToken?.trim()
    try {
        // Both Tsugu ports use JSON here. Keep player data and remarks out of the request log.
        const { status, data: result } = await requestWithTiming('POST', url, client => client.post(url, data, {
            timeout: calculation ? config.teamBuilderTimeoutMs ?? 660000 : 90000,
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            maxRedirects: 0,
            validateStatus: () => true,
        }))
        if (status === 200) return result
        if (status === 401 || status === 403) throw new TeamError('组队接口鉴权失败，请检查插件的 teamBuilderToken 配置。')
        if (status === 404) throw new TeamError('后端没有此组队接口，请检查 Tsugu 后端版本和地址。')
        if (status === 429) throw new TeamError('组队计算服务正忙，请稍后再试。')
        if (status === 504) throw new TeamError('组队计算超时，请缩小卡池或关闭击打优化。')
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
    if (!Array.isArray(reply) || !reply.length || !reply.every(item =>
        (item?.type === 'string' || item?.type === 'base64') && typeof item.string === 'string')) {
        throw new TeamError('组队后端返回的图文格式不正确，请检查 Tsugu 后端版本。')
    }
    return base64ToList(reply)
}

export async function teamData(config: Config, mode: TeamMode, payload: object): Promise<unknown> {
    const reply = await post(config, `/calcResult/${mode}`, payload)
    if (reply?.status !== 'ok' || reply.data == null) {
        throw new TeamError('组队后端未返回有效的计算结果，请检查 Tsugu 后端版本。')
    }
    return reply.data
}
