// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";
import { parseFeverSearch, type FeverSkill } from './feverSearch';

const serverOptionPattern = /(?:^|\s)(?:"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|(?:-s|--server-?name)(?:\s+|=)("[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|[^-\s]\S*))(?=\s|$)/gi;

export function parseSongMetaSearch(text = '', options: { serverName?: string, fever?: string } = {}) {
    let serverName = options.serverName;
    // Koishi leaves options after a greedy argument inside that argument.
    const stripServerOption = (value: string) => value.replace(serverOptionPattern, (match, alias?: string) => {
        if (alias === undefined) return match;
        serverName = /^["'“‘]/.test(alias) ? alias.slice(1, -1) : alias;
        return '';
    }).trim();
    const query = parseFeverSearch(stripServerOption(text), options.fever === undefined ? undefined : stripServerOption(options.fever));
    return query.ok ? { ...query, serverName } : query;
}

export async function commandSongMeta(config, displayedServerList, mainServer, searchCondition, feverSkill?: FeverSkill) {
       return await (0, getReplyFromBackend_1.getReplyFromBackend)(`${config.backendUrl}/songMeta`, {
            displayedServerList,
            mainServer,
            compress: config.compress,
            searchCondition,
            ...(feverSkill === undefined ? {} : { feverSkill })
        });
}
