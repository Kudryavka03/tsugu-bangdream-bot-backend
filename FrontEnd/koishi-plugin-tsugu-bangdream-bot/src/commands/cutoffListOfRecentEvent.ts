import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'

export async function commandCutoffListOfRecentEvent(
    config: Config, mainServer: Server, tier: number, eventId?: number, session?: Session,
) {
    return queryTier(config, session, 'cutoffListOfRecentEvent', {
        mainServer, tier, eventId, compress: config.compress,
    })
}
