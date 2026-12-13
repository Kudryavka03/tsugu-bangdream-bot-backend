// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";

interface CutoffDetailOptions {
    memorial?: boolean;
    latestPlayerData?: boolean;
}

export async function commandCutoffDetail(config, mainServer, tier, eventId, compare, options: CutoffDetailOptions = {}) {
    return await (0, getReplyFromBackend_1.getReplyFromBackend)(`${config.backendUrl}/cutoffDetail`, {
        mainServer,
        tier,
        eventId,
        compress: config.compress,
        compare,
        memorial: options.memorial,
        latestPlayerData: options.latestPlayerData,
    });
}
