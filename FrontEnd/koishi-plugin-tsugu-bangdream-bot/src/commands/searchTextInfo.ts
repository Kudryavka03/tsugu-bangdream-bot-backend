import * as getReplyFromBackend_1 from '../api/getReplyFromBackend';
import type { Server } from '../types/Server';
import type { Config } from '../index';

export async function commandSearchSongName(
    config: Config,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    return getReplyFromBackend_1.getReplyFromBackend(`${config.backendUrl}/searchSongName`, {
        displayedServerList,
        mainServer,
        text,
        compress: config.compress,
    });
}

export async function commandSearchEventName(
    config: Config,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    return getReplyFromBackend_1.getReplyFromBackend(`${config.backendUrl}/searchEventName`, {
        displayedServerList,
        mainServer,
        text,
        compress: config.compress,
    });
}

export async function commandSearchCardName(
    config: Config,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    return getReplyFromBackend_1.getReplyFromBackend(`${config.backendUrl}/searchCardName`, {
        displayedServerList,
        mainServer,
        text,
        useEasyBG: config.useEasyBG,
        compress: config.compress,
    });
}

export async function commandSearchCharacterName(
    config: Config,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    return getReplyFromBackend_1.getReplyFromBackend(`${config.backendUrl}/searchCharacterName`, {
        displayedServerList,
        mainServer,
        text,
        compress: config.compress,
    });
}
