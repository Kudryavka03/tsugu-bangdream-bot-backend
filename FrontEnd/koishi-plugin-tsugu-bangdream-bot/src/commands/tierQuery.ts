import type { Session } from 'koishi'
import { getReplyFromBackend, type BackendReplyMetadata } from '../api/getReplyFromBackend'
import type { Config } from '../index'
import { qqButtonsEnabled, replyWithActions } from '../qqCards'
import { isServer, Server } from '../types/Server'
import { songRankingPanel, type SongQueryContext } from './songRankingActions'
import { parseMonthlyRankingMonthToken, resolveMonthlyRankingIdInput } from './monthlyRankingPeriod'
import type { QQAction, QQPanel } from './qqActions'

type Endpoint = 'cutoffDetail' | 'cutoffListOfRecentEvent' | 'cutoffSong' | 'songTop10'
    | 'monthlyRankingCutoffDetail' | 'monthlyRankingCutoffListOfRecent' | 'monthlyRankingTop10' | 'monthlyRankingCutoffAll'
interface TierQuery {
    mainServer: Server
    tier: number | 'all'
    compress: boolean
    eventId?: number
    monthlyRankingId?: number | string
    songId?: number
    compare?: string
    memorial?: boolean
    latestPlayerData?: boolean
}

export function nearestTier(input: number, choices: readonly number[]) {
    if (!Number.isSafeInteger(input) || !choices.length || choices.includes(input) ||
        !choices.every(tier => Number.isSafeInteger(tier) && tier > 0)) return
    return choices.reduce((best, tier) => {
        const delta = Math.abs(input - tier) - Math.abs(input - best)
        return delta < 0 || (delta === 0 && tier < best) ? tier : best
    })
}

function retryCommand(endpoint: Endpoint, query: TierQuery, tier: number) {
    const { mainServer, eventId, songId, monthlyRankingId, compare } = query
    if (!isServer(mainServer)) return
    const server = Server[mainServer]
    if (endpoint.startsWith('monthlyRanking')) {
        // The command parser has already resolved a month to the corresponding ranking ID.
        if (monthlyRankingId != null && !/^\d+$/.test(String(monthlyRankingId))) return
        const name = endpoint === 'monthlyRankingCutoffListOfRecent' ? 'mlsycx' : 'mycx'
        return `${name} ${tier}${monthlyRankingId == null ? '' : ' ' + monthlyRankingId} ${server}`
    }
    if ([eventId, songId].some(id => id != null && (!Number.isSafeInteger(id) || id < 1))) return
    if (endpoint === 'cutoffSong') {
        return `ycxsong ${tier} ${server}${songId ? ' -s ' + songId : ''}${eventId ? ' -e ' + eventId : ''}`
    }
    // Never echo arbitrary strings from the comparison option into a clickable command.
    if (compare && !/^\d+(?:t\d+)?(?: +\d+(?:t\d+)?){0,3}$/i.test(compare.trim())) return
    const name = endpoint === 'cutoffListOfRecentEvent' ? 'lsycx' : 'ycx'
    return `${name} ${tier}${eventId ? ' ' + eventId : ''} ${server}${compare ? ' -c ' + compare.trim().toLowerCase() : ''}`
}

function monthlyEmptyPanel(endpoint: Endpoint, query: TierQuery, text: string): QQPanel | undefined {
    const { mainServer, monthlyRankingId, tier } = query
    if (!isServer(mainServer) || (monthlyRankingId != null && !/^\d+$/.test(String(monthlyRankingId)))) return
    const server = Server[mainServer]
    const buttons: QQAction[] = []
    if (tier !== 'all' && monthlyRankingId !== 0) {
        buttons.push({ label: '查看全部档位', command: `mycxall ${monthlyRankingId == null ? '' : monthlyRankingId + ' '}${server}` })
    }
    if (monthlyRankingId != null) {
        const prefix = endpoint === 'monthlyRankingCutoffListOfRecent' ? 'mlsycx' : 'mycx'
        buttons.push({ label: '查询本月', command: tier === 'all' ? `mycxall ${server}` : `${prefix} ${tier} ${server}` })
    }
    if (!buttons.length) return
    return { title: '月榜查询', description: text, rows: [buttons] }
}

export async function queryTier(
    config: Config, session: Session | undefined, endpoint: Endpoint, query: TierQuery, context?: SongQueryContext,
) {
    const enabled = session && qqButtonsEnabled(session, config)
    const { tier, ...target } = query
    const withTier = endpoint !== 'songTop10' && endpoint !== 'monthlyRankingTop10' && endpoint !== 'monthlyRankingCutoffAll'
    const data = withTier ? query : target
    const meta: BackendReplyMetadata = {}
    const list = await getReplyFromBackend(`${config.backendUrl}/${endpoint}`, enabled ? {
        ...data,
        ...(withTier && tier !== 'all' && { suggestTier: true }),
        ...(endpoint !== 'cutoffDetail' && { suggestActions: true }),
    } : data, undefined, meta)
    if (meta.panel || !enabled || list.length !== 1 || typeof list[0] !== 'string') return list
    const text = list[0]

    if (endpoint === 'cutoffSong' || endpoint === 'songTop10') {
        const panel = songRankingPanel(query, text, meta.rankingHint, context)
        if (panel) return replyWithActions(session, config, [], panel)
    }
    if (endpoint.startsWith('monthlyRanking') && meta.rankingHint?.kind === 'monthly-empty') {
        const panel = monthlyEmptyPanel(endpoint, query, text)
        if (panel) return replyWithActions(session, config, [], panel)
    }
    if (!meta.validTiers || typeof tier !== 'number') return list
    const nearest = nearestTier(tier, meta.validTiers)
    if (!nearest) return list
    const command = retryCommand(endpoint, query, nearest)
    if (!command) return list
    const panel: QQPanel = {
        title: `没有 T${tier} 档线`,
        description: `最接近的可用档线是 T${nearest}。点击下方按钮查询。`,
        rows: [[{ label: `查询 T${nearest}`, command }]],
    }
    if (endpoint.startsWith('monthlyRanking')) {
        panel.description = text + '\n\n' + panel.description
        const period = parseMonthlyRankingMonthToken(String(tier))
        if (query.monthlyRankingId == null && period.kind === 'month' && resolveMonthlyRankingIdInput(tier, query.mainServer).ok) {
            const month = `${period.year}.${period.month}`
            panel.description += `\n您是不是想查 ${period.year} 年 ${period.month} 月的月榜？`
            panel.rows.unshift([{ label: `${month} 月榜`, command: `mycxall ${month} ${Server[query.mainServer]}` }])
        }
    }
    return replyWithActions(session, config, [], panel)
}
