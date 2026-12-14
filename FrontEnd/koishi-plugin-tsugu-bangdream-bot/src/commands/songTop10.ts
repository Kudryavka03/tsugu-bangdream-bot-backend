import type { Session } from 'koishi'
import type { Config } from '../index'
import type { Server } from '../types/Server'
import { queryTier } from './tierQuery'
import type { SongQueryContext } from './songRankingActions'

export async function commandSongTop10(
    config: Config, mainServer: Server, eventId?: number, songId?: number, session?: Session, context?: SongQueryContext,
) {
    return queryTier(config, session, 'songTop10', {
        mainServer, eventId, songId, tier: 10, compress: config.compress,
    }, context)
}
