import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'

export async function commandMonthlyRankingTop10(
    config: Config, mainServer: Server, monthlyRankingId?: number | string, session?: Session,
) {
    return queryTier(config, session, 'monthlyRankingTop10', {
        mainServer, tier: 10, monthlyRankingId, compress: config.compress,
    })
}
