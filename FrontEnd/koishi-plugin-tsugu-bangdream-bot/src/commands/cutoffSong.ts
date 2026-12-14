import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'
import type { SongQueryContext } from './songRankingActions'

export async function commandCutoffSong(
    config: Config, mainServer: Server, tier: number | 'all', eventId?: number, songId?: number,
    session?: Session, context?: SongQueryContext,
) {
    return queryTier(config, session, 'cutoffSong', {
        mainServer, tier, eventId, songId, compress: config.compress,
    }, context)
}
