import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'

export async function commandMonthlyRankingCutoffListOfRecent(
    config: Config, mainServer: Server, tier: number, monthlyRankingId?: number | string, session?: Session,
) {
    return queryTier(config, session, 'monthlyRankingCutoffListOfRecent', {
        mainServer, tier, monthlyRankingId, compress: config.compress,
    })
}
