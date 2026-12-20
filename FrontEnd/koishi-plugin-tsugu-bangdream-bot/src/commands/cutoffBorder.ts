// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";

export async function commandCutoffBorder(
    config,
    mainServer,
    type = 'event',
    eventId = undefined,
    songId = undefined,
    tier = undefined,
    includeTop10 = false,
    songIndex = undefined,
) {
    return await (0, getReplyFromBackend_1.getReplyFromBackend)(`${config.backendUrl}/cutoffBorder`, {
        mainServer,
        type,
        eventId,
        songId,
        songIndex,
        tier,
        includeTop10,
        compress: config.compress,
    });
}
