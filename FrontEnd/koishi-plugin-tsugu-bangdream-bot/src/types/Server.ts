// @ts-nocheck
import * as config_1 from "../config";
//服务器列表，因为有TW而不适用country
export const serverList = [0, 1, 2, 3, 4];
import * as config_2 from "../config";
export enum Server {
    jp = 0,
    en = 1,
    tw = 2,
    cn = 3,
    kr = 4,
}
const strictServerAliasMap: Record<string, Server> = {
    jp: Server.jp,
    日服: Server.jp,
    日本服: Server.jp,
    日文服: Server.jp,
    日语服: Server.jp,
    en: Server.en,
    国际服: Server.en,
    英文服: Server.en,
    英语服: Server.en,
    tw: Server.tw,
    台服: Server.tw,
    台湾服: Server.tw,
    繁中服: Server.tw,
    cn: Server.cn,
    国服: Server.cn,
    国内服: Server.cn,
    简中服: Server.cn,
    kr: Server.kr,
    韩服: Server.kr,
    韩国服: Server.kr,
    韩文服: Server.kr,
};

const serverAliasMap: Record<string, Server> = {
    ...strictServerAliasMap,
    日: Server.jp,
    日本: Server.jp,
    国际: Server.en,
    英: Server.en,
    英语: Server.en,
    台: Server.tw,
    台湾: Server.tw,
    国: Server.cn,
    中国: Server.cn,
    韩: Server.kr,
    韩国: Server.kr,
};

export const strictServerAliases: readonly string[] = Object.keys(strictServerAliasMap)
    .sort((a, b) => b.length - a.length);

export function getStrictServerByName(name: string): Server | undefined {
    if (typeof name !== 'string') return undefined;
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    return Object.prototype.hasOwnProperty.call(strictServerAliasMap, key)
        ? strictServerAliasMap[key]
        : undefined;
}

export function getServerByName(name: string): Server | undefined {
    // 本地识别常见服务器别名，避免对后端 /fuzzySearch 产生额外 RTT
    if (typeof name !== 'string') return undefined;
    const key = name.trim().toLowerCase();
    if (!key) return undefined;
    return Object.prototype.hasOwnProperty.call(serverAliasMap, key)
        ? serverAliasMap[key]
        : undefined;
}
export function getServerByPriority(content, displayedServerList = config_1.globalDefaultServer) {
    const serverPriority = [...new Set([...displayedServerList, ...config_2.globalServerPriority])];
    for (let i = 0; i < serverPriority.length; i++) {
        const tempServer = serverPriority[i];
        if (content[tempServer] != null) {
            return tempServer;
        }
    }
    return undefined;
}
export function isServer(server) {
    if (typeof server == 'number') {
        server = Server[server];
    }
    else {
        return false;
    }
    return Object.keys(Server).includes(server);
}
export function isServerList(serverList) {
    let result = true;
    for (let i = 0; i < serverList.length; i++) {
        const element = serverList[i];
        if (!isServer(element)) {
            result = false;
            break;
        }
    }
    return result;
}
