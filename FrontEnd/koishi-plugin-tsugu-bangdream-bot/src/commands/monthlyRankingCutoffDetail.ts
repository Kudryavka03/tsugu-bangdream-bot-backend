import { Server } from "../types/Server"
import type { Session } from 'koishi'
import type { Config } from '../index'
import { queryTier } from './tierQuery'

export async function commandMonthlyRankingCutoffDetail(config: Config, mainServer: Server, tier: number, monthlyRankingId?: number | string, session?: Session): Promise<Array<Buffer | string>> {
    return queryTier(config, session, 'monthlyRankingCutoffDetail', {
        mainServer,
        tier,
        monthlyRankingId,
        compress: config.compress
    })
}
