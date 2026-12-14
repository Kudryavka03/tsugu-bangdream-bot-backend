// @ts-nocheck
import { queryTier } from './tierQuery';

interface CutoffDetailOptions {
    memorial?: boolean;
    latestPlayerData?: boolean;
}

export async function commandCutoffDetail(config, mainServer, tier, eventId, compare, options: CutoffDetailOptions = {}, session?) {
    return queryTier(config, session, 'cutoffDetail', {
        mainServer,
        tier,
        eventId,
        compress: config.compress,
        compare,
        memorial: options.memorial,
        latestPlayerData: options.latestPlayerData,
    });
}
