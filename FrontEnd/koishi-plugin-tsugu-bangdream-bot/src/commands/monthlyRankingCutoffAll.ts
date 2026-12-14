import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'

export async function commandMonthlyRankingCutoffAll(
    config: Config, mainServer: Server, monthlyRankingId?: number | string, session?: Session,
) {
    return queryTier(config, session, 'monthlyRankingCutoffAll', {
        mainServer, tier: 'all', monthlyRankingId, compress: config.compress,
    })
}
