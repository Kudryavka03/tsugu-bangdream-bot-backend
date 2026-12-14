import * as fs from 'fs';
import * as path from 'path';
import pLimit from 'p-limit';
import { Bestdoriurl, cacheRootPath, globalDefaultServer, globalServerPriority, serverNameFullList, stampCharacterMapPath } from '@/config';
import { callAPIAndCacheResponse } from '@/api/getApi';
import { downloadFileCache } from '@/api/downloadFileCache';
import { config as fuzzySearchConfig, insertSpaceBeforeLastCondition } from '@/fuzzySearch';
import { assetErrorImageBuffer } from '@/image/utils';
import { Ani2Gif } from '@/image/ani2gif';
import { isInteger, parseSearchDate, ReplyItem } from '@/routers/utils';
import { getRequireCommand, getRequireOffset, hasCurrentEventReference, requireStatus } from '@/routers/eventSearchInput';
import { AVE_MUJICA_BAND_ID } from '@/types/Band';
import { Event } from '@/types/Event';
import { getServerByName, isServer, Server, serverList } from '@/types/Server';
import mainAPI from '@/types/_Main';

export type StampApiEntry = {
    imageName?: Array<string | null>;
};

export type ResolvedStamp = {
    stampId: number;
    imageName: string;
    assetServer: Server;
    availableServers: Server[];
};

export type StampCategory = 'character' | 'npc' | 'item' | 'collab' | 'unclassified';

export type StampSpecialGroup = 'marina' | 'shifune' | 'item' | 'hololive';

export type StampClassification = {
    category: StampCategory;
    characterId?: number;
    characterIds?: number[];
    bandId?: number;
    specialGroup?: StampSpecialGroup;
    label: string;
    isTwSpecial?: boolean;
    isEnExtra?: boolean;
};

export type StampCharacterMapRawEntry =
    | number
    | number[]
    | {
        characterId?: number;
        characterIds?: number[];
        category?: StampCategory;
        specialGroup?: StampSpecialGroup;
        label?: string;
        note?: string;
    };

export type StampCatalogEntry = {
    imageName: string;
    shortName: string;
    stampId: number;
    stampIdsByServer: Partial<Record<Server, number>>;
    assetServer: Server;
    availableServers: Server[];
    classification: StampClassification;
    hasVoice: boolean;
    hasAnimation?: boolean;
    eventId?: number;
};

export type StampListFilter = {
    characterIds: number[];
    bandIds: number[];
    specialGroups: StampSpecialGroup[];
    includeUnclassified?: boolean;
    hasVoice?: boolean;
    hasAnimation?: boolean;
};

export type ParsedStampQuery =
    | { ok: true; query: string; serverOverride?: Server }
    | { ok: false; error: string };

export type ParsedEventStampQuery =
    | { ok: true; mode: 'id'; eventId: number; serverOverride?: Server }
    | { ok: true; mode: 'schedule'; serverOverride?: Server }
    | { ok: true; mode: 'relative'; offset: number; serverOverride?: Server }
    | { ok: false; error: string };

export type ResolveStampResult =
    | { ok: true; stamp: ResolvedStamp }
    | { ok: false; error: string };

export interface StampFetchDeps {
    allStamps?: Record<string, StampApiEntry>;
    allEvents?: Record<string, any>;
    eventStampIndex?: Record<string, number>;
    getEventDetail?: (eventId: number, useCache?: boolean) => Promise<any>;
    downloadFileCache?: (url: string, ignoreErr?: boolean) => Promise<Buffer>;
    callAPIAndCacheResponse?: (
        url: string,
        cacheTime?: number,
        retryCount?: number,
        isForceUseCache?: boolean,
        rtLevel?: number,
    ) => Promise<any>;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const VOICE_INDEX_TTL_MS = 10 * 60 * 1000;
const ANIMATED_INDEX_TTL_MS = 10 * 60 * 1000;

const REAL_BAND_IDS = [1, 2, 3, 4, 5, 18, 21, 45, AVE_MUJICA_BAND_ID] as const;

const STATIC_CHARACTER_FALLBACK: Record<number, { name: string; bandId: number; colorCode: string }> = {
    1: { name: '户山 香澄', bandId: 1, colorCode: '#FF5522' },
    2: { name: '花园 多惠', bandId: 1, colorCode: '#0077DD' },
    3: { name: '牛込 里美', bandId: 1, colorCode: '#FF55BB' },
    4: { name: '山吹 沙绫', bandId: 1, colorCode: '#FFCC11' },
    5: { name: '市谷 有咲', bandId: 1, colorCode: '#AA66DD' },
    6: { name: '美竹 兰', bandId: 2, colorCode: '#EE0022' },
    7: { name: '青叶 摩卡', bandId: 2, colorCode: '#00CCAA' },
    8: { name: '上原 绯玛丽', bandId: 2, colorCode: '#FF9999' },
    9: { name: '宇田川 巴', bandId: 2, colorCode: '#BB0033' },
    10: { name: '羽泽 鸫', bandId: 2, colorCode: '#FFEE88' },
    11: { name: '弦卷 心', bandId: 3, colorCode: '#FFEE22' },
    12: { name: '濑田 薰', bandId: 3, colorCode: '#AA33CC' },
    13: { name: '北泽 育美', bandId: 3, colorCode: '#FF9922' },
    14: { name: '松原 花音', bandId: 3, colorCode: '#44DDFF' },
    15: { name: '米歇尔', bandId: 3, colorCode: '#FF3399' },
    16: { name: '丸山 彩', bandId: 4, colorCode: '#FF88BB' },
    17: { name: '冰川 日菜', bandId: 4, colorCode: '#55DDEE' },
    18: { name: '白鹭 千圣', bandId: 4, colorCode: '#FFEEAA' },
    19: { name: '大和 麻弥', bandId: 4, colorCode: '#99DD88' },
    20: { name: '若宫 伊芙', bandId: 4, colorCode: '#DDBBFF' },
    21: { name: '凑 友希那', bandId: 5, colorCode: '#881188' },
    22: { name: '冰川 纱夜', bandId: 5, colorCode: '#00AABB' },
    23: { name: '今井 莉莎', bandId: 5, colorCode: '#DD2200' },
    24: { name: '宇田川 亚子', bandId: 5, colorCode: '#DD0088' },
    25: { name: '白金 燐子', bandId: 5, colorCode: '#BBBBBB' },
    26: { name: '仓田 真白', bandId: 21, colorCode: '#6677CC' },
    27: { name: '桐谷 透子', bandId: 21, colorCode: '#EE6666' },
    28: { name: '广町 七深', bandId: 21, colorCode: '#EE7788' },
    29: { name: '二叶 筑紫', bandId: 21, colorCode: '#EE77AA' },
    30: { name: '八潮 瑠唯', bandId: 21, colorCode: '#669988' },
    31: { name: '和奏 瑞依', bandId: 18, colorCode: '#CC0000' },
    32: { name: '朝日 六花', bandId: 18, colorCode: '#77EE22' },
    33: { name: '佐藤 益木', bandId: 18, colorCode: '#EEBB44' },
    34: { name: '鳰原 令王那', bandId: 18, colorCode: '#EE4488' },
    35: { name: '珠手 知由', bandId: 18, colorCode: '#33CCFF' },
    36: { name: '高松 灯', bandId: 45, colorCode: '#77BBDD' },
    37: { name: '千早 爱音', bandId: 45, colorCode: '#FF8899' },
    38: { name: '要 乐奈', bandId: 45, colorCode: '#77DD77' },
    39: { name: '长崎 爽世', bandId: 45, colorCode: '#FFDD88' },
    40: { name: '椎名 立希', bandId: 45, colorCode: '#7777AA' },
    41: { name: '三角 初华', bandId: AVE_MUJICA_BAND_ID, colorCode: '#BB9955' },
    42: { name: '若叶 睦', bandId: AVE_MUJICA_BAND_ID, colorCode: '#779977' },
    43: { name: '八幡 海铃', bandId: AVE_MUJICA_BAND_ID, colorCode: '#335566' },
    44: { name: '祐天寺 若麦', bandId: AVE_MUJICA_BAND_ID, colorCode: '#AA4477' },
    45: { name: '丰川 祥子', bandId: AVE_MUJICA_BAND_ID, colorCode: '#7799CC' },
};

const AVE_MUJICA_ALIASES: Record<number, string[]> = {
    41: ['三角 初华', '三角初华', '三角 初華', '三角初華', '初华', '初華', '三角初音', '三角 初音', '初音', 'uika', 'doloris'],
    42: ['若叶 睦', '若叶睦', '若葉 睦', '若葉睦', '睦', '小睦', 'mutsumi', 'mortis', 'mtr'],
    43: ['八幡 海铃', '八幡海铃', '八幡 海鈴', '八幡海鈴', '海铃', '海鈴', 'umiri', 'timoris'],
    44: ['祐天寺 若麦', '祐天寺若麦', '祐天寺 若麥', '祐天寺若麥', '若麦', '若麥', '喵梦', 'nyamu', 'amoris'],
    45: ['丰川 祥子', '丰川祥子', '豐川 祥子', '豐川祥子', '祥子', '大祥', '大祥老师', 'sakiko', 'oblivionis'],
};

const SPECIAL_GROUP_ALIASES: Array<{ aliases: string[]; outcome: Partial<StampAliasOutcome> }> = [
    {
        aliases: ['月岛麻里奈', '月岛 麻里奈', '月島まりな', '月島 まりな', '月岛', '麻里奈', '麻里奈姐姐', '麻里奈小姐', 'marina', 'tsukishima marina', 'marina tsukishima', 'marinai', 'mrn', 'mln'],
        outcome: { specialGroups: ['marina'] },
    },
    {
        aliases: ['都筑诗船', '都筑 诗船', '都築詩船', '都築 詩船', '诗船', '詩船', '老板娘', 'space老板娘', 'shifune', 'tsuzuki shifune'],
        outcome: { specialGroups: ['shifune'] },
    },
    {
        aliases: ['npc'],
        outcome: { specialGroups: ['marina', 'shifune'] },
    },
    {
        aliases: ['道具', '物品', '米歇尔最中', '最中'],
        outcome: { specialGroups: ['item'] },
    },
    {
        aliases: ['联动', 'hololive', 'holo', '全息', '木口'],
        outcome: { specialGroups: ['hololive'] },
    },
    {
        aliases: ['未分类', '未分類', '国服独占', 'bilibili', 'b站', '哔哩哔哩'],
        outcome: { includeUnclassified: true },
    },
    {
        aliases: ['其他', '其它'],
        outcome: { specialGroups: ['marina', 'shifune', 'item', 'hololive'], includeUnclassified: true },
    },
];

const STAMP_GROUP_OUTCOME_MAP: Record<string, Partial<StampAliasOutcome>> = {
    hololive: { specialGroups: ['hololive'] },
    marina: { specialGroups: ['marina'] },
    shifune: { specialGroups: ['shifune'] },
    npc: { specialGroups: ['marina', 'shifune'] },
    item: { specialGroups: ['item'] },
    unclassified: { includeUnclassified: true },
    other: { specialGroups: ['marina', 'shifune', 'item', 'hololive'], includeUnclassified: true },
};

const VOICE_POSITIVE_ALIASES = ['语音', '有语音', '带语音', '含语音', 'voice', 'voiced'];
const VOICE_NEGATIVE_ALIASES = ['无语音', '没有语音', '纯图', 'novoice', 'unvoiced'];
const ANIMATION_POSITIVE_ALIASES = ['动态', '动图', '动态表情', 'gif', 'animated'];
const ANIMATION_NEGATIVE_ALIASES = ['静态', '静图', '静态表情', 'static'];

// Verified CN upstream naming error: stampId=560 is stamp_013015 on JP/EN/TW, misnamed stamp_015014 on CN (actual character is 13 Hagumi).
const STAMP_IMAGE_OVERRIDE_CHAR_ID: Record<string, number> = {
    stamp_015014: 13,
};

let cachedStampMapMtimeMs: number | null = null;
let cachedStampMapEntries: Map<string, StampCharacterMapRawEntry> = new Map();
let stampMapTestOverride: Map<string, StampCharacterMapRawEntry> | null = null;

function normalizeStampMapKey(rawKey: string): string[] {
    const lower = rawKey.trim().toLowerCase().replace(/\.(?:png|mp3)$/i, '');
    if (!lower) return [];
    return lower.startsWith('stamp_')
        ? [lower, lower.slice('stamp_'.length)]
        : [`stamp_${lower}`, lower];
}

export function clearStampCharacterMapCache(): void {
    cachedStampMapMtimeMs = null;
    cachedStampMapEntries = new Map();
}

export function setStampCharacterMapOverrideForTest(map: Record<string, StampCharacterMapRawEntry> | null): void {
    if (map === null) {
        stampMapTestOverride = null;
        return;
    }
    const next = new Map<string, StampCharacterMapRawEntry>();
    for (const [key, val] of Object.entries(map)) {
        for (const norm of normalizeStampMapKey(key)) {
            next.set(norm, val);
        }
    }
    stampMapTestOverride = next;
}

function loadStampCharacterMap(): Map<string, StampCharacterMapRawEntry> {
    if (stampMapTestOverride !== null) {
        return stampMapTestOverride;
    }
    try {
        const stat = fs.statSync(stampCharacterMapPath);
        if (cachedStampMapMtimeMs === stat.mtimeMs) {
            return cachedStampMapEntries;
        }
        const parsed = JSON.parse(fs.readFileSync(stampCharacterMapPath, 'utf8'));
        const next = new Map<string, StampCharacterMapRawEntry>();
        const mappings = parsed?.mappings;
        if (mappings && typeof mappings === 'object' && !Array.isArray(mappings)) {
            for (const [key, val] of Object.entries<StampCharacterMapRawEntry>(mappings)) {
                for (const norm of normalizeStampMapKey(key)) {
                    next.set(norm, val);
                }
            }
        }
        cachedStampMapMtimeMs = stat.mtimeMs;
        cachedStampMapEntries = next;
        return next;
    } catch {
        cachedStampMapMtimeMs = null;
        cachedStampMapEntries = new Map();
        return cachedStampMapEntries;
    }
}

function resolveMappedClassification(rawEntry: StampCharacterMapRawEntry): StampClassification | null {
    if (typeof rawEntry === 'number') {
        if (!Number.isSafeInteger(rawEntry) || rawEntry <= 0) return null;
        return {
            category: 'character',
            characterId: rawEntry,
            characterIds: [rawEntry],
            bandId: getCharacterBandId(rawEntry),
            label: getCharacterDisplayName(rawEntry),
        };
    }
    if (Array.isArray(rawEntry)) {
        const ids = [...new Set(rawEntry.filter(id => Number.isSafeInteger(id) && id > 0))];
        if (ids.length === 0) return null;
        return {
            category: 'character',
            characterId: ids[0],
            characterIds: ids,
            bandId: getCharacterBandId(ids[0]),
            label: ids.map(getCharacterDisplayName).join(' / '),
        };
    }
    if (!rawEntry || typeof rawEntry !== 'object') {
        return null;
    }
    const ids = [
        ...(Array.isArray(rawEntry.characterIds) ? rawEntry.characterIds : []),
        ...(rawEntry.characterId !== undefined ? [rawEntry.characterId] : []),
    ].filter((id): id is number => Number.isSafeInteger(id) && id > 0);
    const uniqueIds = [...new Set(ids)];

    if (uniqueIds.length > 0) {
        return {
            category: rawEntry.category ?? 'character',
            characterId: uniqueIds[0],
            characterIds: uniqueIds,
            bandId: getCharacterBandId(uniqueIds[0]),
            specialGroup: rawEntry.specialGroup,
            label: rawEntry.label?.trim() || uniqueIds.map(getCharacterDisplayName).join(' / '),
        };
    }

    const category: StampCategory = rawEntry.category ?? (rawEntry.specialGroup ? (rawEntry.specialGroup === 'hololive' ? 'collab' : rawEntry.specialGroup === 'item' ? 'item' : 'npc') : 'unclassified');
    const defaultLabel = rawEntry.specialGroup === 'marina'
        ? '月岛 麻里奈'
        : rawEntry.specialGroup === 'shifune'
            ? '都筑 诗船'
            : rawEntry.specialGroup === 'item'
                ? '道具/物品'
                : rawEntry.specialGroup === 'hololive'
                    ? 'Hololive 联动'
                    : '未分类';
    return {
        category,
        specialGroup: rawEntry.specialGroup,
        label: rawEntry.label?.trim() || defaultLabel,
    };
}

const voiceIndexCache = new Map<Server, { files: Set<string>; expiresAt: number }>();
const voiceIndexPending = new Map<Server, Promise<Set<string> | null>>();
const animatedIndexCache = new Map<Server, { dirs: Map<string, string>; expiresAt: number }>();
const animatedIndexPending = new Map<Server, Promise<Map<string, string> | null>>();

export function clearVoiceStampIndexCache(): void {
    voiceIndexCache.clear();
    voiceIndexPending.clear();
}

export function clearAnimatedStampIndexCache(): void {
    animatedIndexCache.clear();
    animatedIndexPending.clear();
}

function dedupeServers(servers: Array<Server | undefined>): Server[] {
    const seen = new Set<Server>();
    const result: Server[] = [];
    for (const server of servers) {
        if (server !== undefined && isServer(server) && !seen.has(server)) {
            seen.add(server);
            result.push(server);
        }
    }
    return result;
}

function buildServerPriority(mainServer?: Server, displayedServerList?: Server[]): Server[] {
    const primary = mainServer ?? displayedServerList?.[0] ?? globalDefaultServer[0];
    return dedupeServers([primary, ...(displayedServerList ?? []), ...globalServerPriority]);
}

function formatServerNames(servers: Server[]): string {
    return servers.map(server => serverNameFullList[server] ?? Server[server]).join('、');
}

export function resolveServerToken(token: string): Server | undefined {
    const lower = token.trim().toLowerCase();
    if (!lower) return undefined;

    const serverMap = fuzzySearchConfig?.server;
    if (serverMap && typeof serverMap === 'object') {
        for (const [serverKey, aliases] of Object.entries(serverMap)) {
            const numericServer = Number(serverKey);
            if (!isServer(numericServer) || !Array.isArray(aliases)) continue;
            for (const alias of aliases) {
                if (typeof alias === 'string' && alias.trim().toLowerCase() === lower) {
                    return numericServer as Server;
                }
            }
        }
    }

    const fallback = getServerByName(lower);
    return typeof fallback === 'number' && isServer(fallback) ? fallback : undefined;
}

export function extractServerOverride(
    rawText: string,
    explicitServer?: Server,
): { ok: true; text: string; tokens: string[]; serverOverride?: Server } | { ok: false; error: string } {
    let text = (rawText ?? '').trim();
    let serverOverride = explicitServer;

    const parenMatch = text.match(/^(.*?)\s*[（(]\s*([^）)]+)\s*[）)]\s*$/);
    if (parenMatch) {
        const innerServer = resolveServerToken(parenMatch[2]);
        if (innerServer !== undefined) {
            if (serverOverride !== undefined && serverOverride !== innerServer) {
                return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
            }
            serverOverride = innerServer;
            text = parenMatch[1].trim();
        }
    }

    const tokens = text.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return { ok: true, text: '', tokens: [], serverOverride };
    }

    if (tokens.length === 1) {
        const onlyServer = resolveServerToken(tokens[0]);
        if (onlyServer !== undefined) {
            if (serverOverride !== undefined && serverOverride !== onlyServer) {
                return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
            }
            return { ok: true, text: '', tokens: [], serverOverride: onlyServer };
        }
        return { ok: true, text: tokens[0], tokens, serverOverride };
    }

    const firstServer = resolveServerToken(tokens[0]);
    const lastServer = resolveServerToken(tokens[tokens.length - 1]);
    if (firstServer !== undefined && lastServer !== undefined) {
        if (firstServer !== lastServer || tokens.length === 2) {
            return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
        }
    }
    if (lastServer !== undefined) {
        if (serverOverride !== undefined && serverOverride !== lastServer) {
            return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
        }
        const remaining = tokens.slice(0, -1);
        return { ok: true, text: remaining.join(' '), tokens: remaining, serverOverride: lastServer };
    }
    if (firstServer !== undefined) {
        if (serverOverride !== undefined && serverOverride !== firstServer) {
            return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
        }
        const remaining = tokens.slice(1);
        return { ok: true, text: remaining.join(' '), tokens: remaining, serverOverride: firstServer };
    }

    return { ok: true, text: tokens.join(' '), tokens, serverOverride };
}

export function parseStampQueryInput(rawText: string, explicitServer?: Server): ParsedStampQuery {
    const emptyError = '错误: 请输入要查询的表情 ID 或名称，例如：查表情 bilibili35';
    const extracted = extractServerOverride(rawText, explicitServer);
    if (extracted.ok === false) {
        return extracted;
    }
    if (extracted.tokens.length === 0) {
        return { ok: false, error: emptyError };
    }
    if (extracted.tokens.length === 1) {
        return { ok: true, query: extracted.tokens[0], serverOverride: extracted.serverOverride };
    }
    if (extracted.tokens.length === 2) {
        return { ok: false, error: '错误: 参数过多或服务器名无法识别，请使用：查表情 <表情ID或名称> [服务器]' };
    }
    return { ok: false, error: '错误: 参数过多，请使用：查表情 <表情ID或名称> [服务器]' };
}

function getCharacterDisplayName(characterId: number): string {
    const charData = (mainAPI['characters'] as Record<string, any> | undefined)?.[String(characterId)];
    const names = Array.isArray(charData?.characterName) ? charData.characterName : undefined;
    const fromApi = names?.[3] || names?.[0] || names?.[2] || names?.[1];
    if (typeof fromApi === 'string' && fromApi.trim()) {
        return fromApi.trim();
    }
    return STATIC_CHARACTER_FALLBACK[characterId]?.name ?? `角色 ${characterId}`;
}

function getCharacterBandId(characterId: number): number | undefined {
    const charData = (mainAPI['characters'] as Record<string, any> | undefined)?.[String(characterId)];
    if (typeof charData?.bandId === 'number') {
        return charData.bandId;
    }
    return STATIC_CHARACTER_FALLBACK[characterId]?.bandId;
}

export function getStampCharacterColor(characterId: number): string {
    const charData = (mainAPI['characters'] as Record<string, any> | undefined)?.[String(characterId)];
    if (typeof charData?.colorCode === 'string' && /^#[0-9a-f]{6}$/i.test(charData.colorCode)) {
        return charData.colorCode;
    }
    return STATIC_CHARACTER_FALLBACK[characterId]?.colorCode ?? '#ff3b72';
}

export function classifyStampImageName(imageName: string): StampClassification {
    const clean = (imageName ?? '').trim();
    const lower = clean.toLowerCase();

    const customMap = loadStampCharacterMap();
    const customRaw = customMap.get(lower) ?? (lower.startsWith('stamp_') ? customMap.get(lower.slice('stamp_'.length)) : undefined);
    if (customRaw !== undefined) {
        const mapped = resolveMappedClassification(customRaw);
        if (mapped) return mapped;
    }

    const overrideCharId = STAMP_IMAGE_OVERRIDE_CHAR_ID[lower];
    if (overrideCharId !== undefined) {
        return {
            category: 'character',
            characterId: overrideCharId,
            characterIds: [overrideCharId],
            bandId: getCharacterBandId(overrideCharId),
            label: getCharacterDisplayName(overrideCharId),
            isTwSpecial: false,
            isEnExtra: false,
        };
    }

    const match = clean.match(/^stamp_(\d{3})(?:(\d{3})|(S\d+))$/i);
    if (match) {
        const prefix = Number(match[1]);
        const seqStr = match[2];
        const sSuffix = match[3];
        if (prefix >= 1 && prefix <= 45) {
            return {
                category: 'character',
                characterId: prefix,
                characterIds: [prefix],
                bandId: getCharacterBandId(prefix),
                label: getCharacterDisplayName(prefix),
                isTwSpecial: Boolean(sSuffix),
                isEnExtra: Boolean(seqStr && Number(seqStr) >= 500),
            };
        }
        if (prefix === 201) {
            return { category: 'npc', specialGroup: 'marina', label: '月岛 麻里奈' };
        }
        if (prefix === 202) {
            return { category: 'npc', specialGroup: 'shifune', label: '都筑 诗船' };
        }
        if (prefix === 100) {
            return { category: 'item', specialGroup: 'item', label: '道具/物品' };
        }
        if (prefix === 700) {
            return { category: 'collab', specialGroup: 'hololive', label: 'Hololive 联动' };
        }
    }

    return { category: 'unclassified', label: '未分类' };
}

function getVoiceCandidateServers(imageName: string, assetServer: Server, availableServers: Server[]): Server[] {
    const isBilibili = imageName.toLowerCase().includes('bilibili');
    return dedupeServers([
        assetServer,
        ...(isBilibili ? [] : [Server.jp]),
        ...availableServers,
    ]).filter(server => server !== Server.kr);
}

export function buildStampCatalog(
    options: { mainServer?: Server; displayedServerList?: Server[]; serverOverride?: Server } = {},
    allStamps?: Record<string, StampApiEntry>,
): StampCatalogEntry[] {
    const stamps = allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined) ?? {};
    if (!stamps || typeof stamps !== 'object') return [];

    const serverPriority = buildServerPriority(options.mainServer, options.displayedServerList);
    const sortedStampKeys = Object.keys(stamps).sort((a, b) => Number(a) - Number(b));

    type Aggregated = {
        canonicalName: string;
        stampIdsByServer: Partial<Record<Server, number>>;
    };
    const byImageName = new Map<string, Aggregated>();

    for (const idKey of sortedStampKeys) {
        const numericId = Number(idKey);
        if (!Number.isSafeInteger(numericId)) continue;
        const imageNames = stamps[idKey]?.imageName;
        if (!Array.isArray(imageNames)) continue;
        for (const server of serverList) {
            const rawName = imageNames[server];
            if (typeof rawName !== 'string') continue;
            const trimmed = rawName.trim();
            if (!trimmed) continue;
            const key = trimmed.toLowerCase();
            let agg = byImageName.get(key);
            if (!agg) {
                agg = { canonicalName: trimmed, stampIdsByServer: {} };
                byImageName.set(key, agg);
            }
            if (agg.stampIdsByServer[server] === undefined) {
                agg.stampIdsByServer[server] = numericId;
            }
        }
    }

    const entries: StampCatalogEntry[] = [];
    for (const agg of byImageName.values()) {
        const availableServers = serverList.filter(server => agg.stampIdsByServer[server] !== undefined);
        if (availableServers.length === 0) continue;

        let assetServer: Server | undefined;
        if (options.serverOverride !== undefined) {
            if (agg.stampIdsByServer[options.serverOverride] === undefined) continue;
            assetServer = options.serverOverride;
        } else {
            assetServer = serverPriority.find(server => agg.stampIdsByServer[server] !== undefined);
        }
        if (assetServer === undefined) continue;

        const stampId = agg.stampIdsByServer[assetServer]!;
        entries.push({
            imageName: agg.canonicalName,
            shortName: agg.canonicalName.replace(/^stamp_/i, ''),
            stampId,
            stampIdsByServer: agg.stampIdsByServer,
            assetServer,
            availableServers,
            classification: classifyStampImageName(agg.canonicalName),
            hasVoice: false,
        });
    }

    return entries;
}

export async function resolveStampVoiceAvailability(
    entries: StampCatalogEntry[],
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']> = callAPIAndCacheResponse,
): Promise<StampCatalogEntry[]> {
    const serversNeeded = new Set<Server>();
    for (const entry of entries) {
        for (const server of getVoiceCandidateServers(entry.imageName, entry.assetServer, entry.availableServers)) {
            serversNeeded.add(server);
        }
    }

    const indexByServer = new Map<Server, Set<string> | null>();
    await Promise.all(
        [...serversNeeded].map(async server => {
            const index = await getVoiceStampIndex(server, fetchApi);
            indexByServer.set(server, index);
        }),
    );

    for (const entry of entries) {
        const fileName = `${entry.imageName}.mp3`;
        const candidates = getVoiceCandidateServers(entry.imageName, entry.assetServer, entry.availableServers);
        entry.hasVoice = candidates.some(server => {
            const index = indexByServer.get(server);
            return index !== null && index !== undefined && index.has(fileName);
        });
    }

    return entries;
}

type StampAliasOutcome = {
    characterIds: number[];
    bandIds: number[];
    specialGroups: StampSpecialGroup[];
    includeUnclassified?: boolean;
    hasVoice?: boolean;
    hasAnimation?: boolean;
};

let cachedAliasSource: unknown = null;
let cachedAliasMap: Map<string, StampAliasOutcome> | null = null;

function mergeAliasOutcome(target: StampAliasOutcome, addition: Partial<StampAliasOutcome>): void {
    if (addition.characterIds) {
        for (const id of addition.characterIds) {
            if (!target.characterIds.includes(id)) target.characterIds.push(id);
        }
    }
    if (addition.bandIds) {
        for (const id of addition.bandIds) {
            if (!target.bandIds.includes(id)) target.bandIds.push(id);
        }
    }
    if (addition.specialGroups) {
        for (const group of addition.specialGroups) {
            if (!target.specialGroups.includes(group)) target.specialGroups.push(group);
        }
    }
    if (addition.includeUnclassified) {
        target.includeUnclassified = true;
    }
    if (addition.hasVoice !== undefined) {
        target.hasVoice = addition.hasVoice;
    }
    if (addition.hasAnimation !== undefined) {
        target.hasAnimation = addition.hasAnimation;
    }
}

function getStampAliasMap(): Map<string, StampAliasOutcome> {
    if (cachedAliasMap && cachedAliasSource === fuzzySearchConfig) {
        return cachedAliasMap;
    }

    const map = new Map<string, StampAliasOutcome>();
    const addAlias = (rawAlias: unknown, outcome: Partial<StampAliasOutcome>) => {
        if (typeof rawAlias !== 'string') return;
        const normalized = rawAlias.trim().toLowerCase().replace(/\s+/g, ' ');
        if (!normalized) return;
        for (const key of new Set([normalized, normalized.replace(/\s+/g, '')])) {
            let entry = map.get(key);
            if (!entry) {
                entry = { characterIds: [], bandIds: [], specialGroups: [] };
                map.set(key, entry);
            }
            mergeAliasOutcome(entry, outcome);
        }
    };

    const charConfig = fuzzySearchConfig?.characterId;
    if (charConfig && typeof charConfig === 'object') {
        for (const [idStr, aliases] of Object.entries(charConfig)) {
            const charId = Number(idStr);
            if (!Number.isSafeInteger(charId) || !Array.isArray(aliases)) continue;
            if (charId >= 1 && charId <= 45) {
                for (const alias of aliases) {
                    addAlias(alias, { characterIds: [charId] });
                }
            } else if (charId === 201) {
                for (const alias of aliases) {
                    addAlias(alias, { specialGroups: ['marina'] });
                }
            }
        }
    }

    for (const [idStr, aliases] of Object.entries(AVE_MUJICA_ALIASES)) {
        const charId = Number(idStr);
        for (const alias of aliases) {
            addAlias(alias, { characterIds: [charId] });
        }
    }

    const bandConfig = fuzzySearchConfig?.bandId;
    if (bandConfig && typeof bandConfig === 'object') {
        for (const bandId of REAL_BAND_IDS) {
            const aliases = bandConfig[String(bandId)];
            if (!Array.isArray(aliases)) continue;
            for (const alias of aliases) {
                addAlias(alias, { bandIds: [bandId] });
            }
        }
    }
    addAlias('ave mujica', { bandIds: [AVE_MUJICA_BAND_ID] });

    const stampGroupConfig = fuzzySearchConfig?.stampGroup;
    if (stampGroupConfig && typeof stampGroupConfig === 'object') {
        for (const [groupKey, aliases] of Object.entries(stampGroupConfig)) {
            const outcome = STAMP_GROUP_OUTCOME_MAP[groupKey];
            if (!outcome || !Array.isArray(aliases)) continue;
            for (const alias of aliases) {
                addAlias(alias, outcome);
            }
        }
    }

    for (const item of SPECIAL_GROUP_ALIASES) {
        for (const alias of item.aliases) {
            addAlias(alias, item.outcome);
        }
    }

    for (const alias of VOICE_POSITIVE_ALIASES) {
        addAlias(alias, { hasVoice: true });
    }
    for (const alias of VOICE_NEGATIVE_ALIASES) {
        addAlias(alias, { hasVoice: false });
    }
    for (const alias of ANIMATION_POSITIVE_ALIASES) {
        addAlias(alias, { hasAnimation: true });
    }
    for (const alias of ANIMATION_NEGATIVE_ALIASES) {
        addAlias(alias, { hasAnimation: false });
    }

    cachedAliasSource = fuzzySearchConfig;
    cachedAliasMap = map;
    return map;
}

export function parseStampListFilter(tokens: string[]): StampListFilter | null {
    if (!Array.isArray(tokens) || tokens.length === 0) return null;

    const aliasMap = getStampAliasMap();
    const result: StampListFilter = {
        characterIds: [],
        bandIds: [],
        specialGroups: [],
    };

    let idx = 0;
    while (idx < tokens.length) {
        let matchedEnd = -1;
        let matchedOutcome: StampAliasOutcome | undefined;

        for (let end = tokens.length; end > idx; end--) {
            const slice = tokens.slice(idx, end);
            const spaced = slice.join(' ').trim().toLowerCase();
            const compact = slice.join('').trim().toLowerCase();
            const hit = aliasMap.get(spaced) ?? aliasMap.get(compact);
            if (hit) {
                matchedEnd = end;
                matchedOutcome = hit;
                break;
            }
        }

        if (!matchedOutcome || matchedEnd <= idx) {
            return null;
        }

        for (const charId of matchedOutcome.characterIds) {
            if (!result.characterIds.includes(charId)) result.characterIds.push(charId);
        }
        for (const bandId of matchedOutcome.bandIds) {
            if (!result.bandIds.includes(bandId)) result.bandIds.push(bandId);
        }
        for (const group of matchedOutcome.specialGroups) {
            if (!result.specialGroups.includes(group)) result.specialGroups.push(group);
        }
        if (matchedOutcome.includeUnclassified) {
            result.includeUnclassified = true;
        }
        if (matchedOutcome.hasVoice !== undefined) {
            if (result.hasVoice !== undefined && result.hasVoice !== matchedOutcome.hasVoice) {
                return null;
            }
            result.hasVoice = matchedOutcome.hasVoice;
        }
        if (matchedOutcome.hasAnimation !== undefined) {
            if (result.hasAnimation !== undefined && result.hasAnimation !== matchedOutcome.hasAnimation) {
                return null;
            }
            result.hasAnimation = matchedOutcome.hasAnimation;
        }

        idx = matchedEnd;
    }

    if (
        result.characterIds.length === 0
        && result.bandIds.length === 0
        && result.specialGroups.length === 0
        && !result.includeUnclassified
        && result.hasVoice === undefined
        && result.hasAnimation === undefined
    ) {
        return null;
    }

    return result;
}

function getCatalogSortGroupRank(c: StampClassification): number {
    switch (c.category) {
        case 'character':
            return c.characterId ?? 999;
        case 'npc':
            return c.specialGroup === 'marina' ? 1001 : 1002;
        case 'item':
            return 1003;
        case 'collab':
            return 1004;
        case 'unclassified':
        default:
            return 2000;
    }
}

function getCatalogVariantOrder(entry: StampCatalogEntry): [number, number] {
    const match = entry.imageName.match(/^stamp_\d{3}(?:(\d{3})|S(\d+))$/i);
    if (match) {
        if (match[1]) {
            const seq = Number(match[1]);
            if (seq < 500) return [0, seq];
            return [2, seq];
        }
        if (match[2]) {
            return [1, Number(match[2])];
        }
    }
    return [3, entry.stampId];
}

export function matchesStampClassification(c: StampClassification, filter: StampListFilter): boolean {
    const charSet = new Set(filter.characterIds);
    const bandSet = new Set(filter.bandIds);
    const specialSet = new Set(filter.specialGroups);
    const hasEntityFilter = charSet.size > 0 || bandSet.size > 0 || specialSet.size > 0 || Boolean(filter.includeUnclassified);

    if (!hasEntityFilter) {
        return true;
    }
    if (c.category === 'unclassified') {
        return Boolean(filter.includeUnclassified);
    }
    const entryCharIds = c.characterIds ?? (c.characterId !== undefined ? [c.characterId] : []);
    const entryBandIds = entryCharIds.length > 0
        ? entryCharIds.map(id => getCharacterBandId(id)).filter((b): b is number => b !== undefined)
        : (c.bandId !== undefined ? [c.bandId] : []);

    if (charSet.size > 0 && bandSet.size > 0) {
        const charBandHit = entryCharIds.some(charId => {
            const bandId = getCharacterBandId(charId) ?? c.bandId;
            return charSet.has(charId) && bandId !== undefined && bandSet.has(bandId);
        });
        const specialHit = c.specialGroup !== undefined && specialSet.has(c.specialGroup);
        return charBandHit || specialHit;
    }
    return (
        entryCharIds.some(charId => charSet.has(charId))
        || entryBandIds.some(bandId => bandSet.has(bandId))
        || (c.specialGroup !== undefined && specialSet.has(c.specialGroup))
    );
}

export function filterStampCatalog(entries: StampCatalogEntry[], filter: StampListFilter): StampCatalogEntry[] {
    const matched = entries.filter(entry => {
        if (filter.hasVoice !== undefined && entry.hasVoice !== filter.hasVoice) {
            return false;
        }
        if (filter.hasAnimation !== undefined && Boolean(entry.hasAnimation) !== filter.hasAnimation) {
            return false;
        }
        return matchesStampClassification(entry.classification, filter);
    });

    matched.sort((a, b) => {
        const groupDiff = getCatalogSortGroupRank(a.classification) - getCatalogSortGroupRank(b.classification);
        if (groupDiff !== 0) return groupDiff;
        const [varRankA, varSeqA] = getCatalogVariantOrder(a);
        const [varRankB, varSeqB] = getCatalogVariantOrder(b);
        if (varRankA !== varRankB) return varRankA - varRankB;
        if (varSeqA !== varSeqB) return varSeqA - varSeqB;
        if (a.stampId !== b.stampId) return a.stampId - b.stampId;
        return a.imageName.localeCompare(b.imageName);
    });

    return matched;
}

export function parseEventStampQueryInput(rawText: string, explicitServer?: Server): ParsedEventStampQuery {
    const extracted = extractServerOverride(rawText, explicitServer);
    if (extracted.ok === false) {
        return extracted;
    }

    const { text, tokens, serverOverride } = extracted;
    if (tokens.length === 0) {
        return { ok: true, mode: 'schedule', serverOverride };
    }

    if (tokens.length === 1) {
        const command = getRequireCommand(tokens[0]);
        const offset = getRequireOffset(tokens[0]);
        if (command !== null || offset !== null) {
            const resolvedOffset = offset ?? (command === requireStatus.prev ? -1 : command === requireStatus.next ? 1 : 0);
            return { ok: true, mode: 'relative', offset: resolvedOffset, serverOverride };
        }
        if (hasCurrentEventReference(tokens[0])) {
            return { ok: true, mode: 'relative', offset: 0, serverOverride };
        }
        if (/^[1-9]\d*$/.test(tokens[0])) {
            const eventId = Number(tokens[0]);
            if (Number.isSafeInteger(eventId)) {
                return { ok: true, mode: 'id', eventId, serverOverride };
            }
        }
    }

    return { ok: false, error: `错误: 请输入有效的活动 ID（例如：查活动表情 310），无法识别「${text}」` };
}

export function resolveStamp(
    query: string,
    options: { mainServer?: Server; displayedServerList?: Server[]; serverOverride?: Server } = {},
    allStamps?: Record<string, StampApiEntry>,
): ResolveStampResult {
    const stamps = allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined);
    if (!stamps || typeof stamps !== 'object' || Object.keys(stamps).length === 0) {
        return { ok: false, error: '错误: 表情数据尚未加载，请稍后重试' };
    }

    const raw = query.trim();
    const cleaned = raw.replace(/\.(?:png|mp3)$/i, '');
    if (!cleaned) {
        return { ok: false, error: `错误: 未找到表情「${raw}」` };
    }

    const serverPriority = buildServerPriority(options.mainServer, options.displayedServerList);

    // Path 1: numeric stamp ID (leading-zero strings like 001001 or 031010 are image names, not IDs)
    if (/^#?(?:0|[1-9]\d*)$/.test(cleaned)) {
        const hasHash = cleaned.startsWith('#');
        const idStr = hasHash ? cleaned.slice(1) : cleaned;
        const entry = Object.prototype.hasOwnProperty.call(stamps, idStr) ? stamps[idStr] : undefined;
        if (entry) {
            const imageNames = Array.isArray(entry.imageName) ? entry.imageName : [];
            const availableServers = serverList.filter(
                server => typeof imageNames[server] === 'string' && imageNames[server]!.trim() !== '',
            );
            if (availableServers.length === 0) {
                return { ok: false, error: `错误: 表情 ${idStr} 暂无可用图片` };
            }
            if (options.serverOverride !== undefined) {
                const name = imageNames[options.serverOverride];
                if (typeof name === 'string' && name.trim() !== '') {
                    return {
                        ok: true,
                        stamp: {
                            stampId: Number(idStr),
                            imageName: name.trim(),
                            assetServer: options.serverOverride,
                            availableServers,
                        },
                    };
                }
                return {
                    ok: false,
                    error: `错误: 表情 ${idStr} 在${serverNameFullList[options.serverOverride]}不存在（可用服务器：${formatServerNames(availableServers)}）`,
                };
            }
            const assetServer = serverPriority.find(
                server => typeof imageNames[server] === 'string' && imageNames[server]!.trim() !== '',
            )!;
            return {
                ok: true,
                stamp: {
                    stampId: Number(idStr),
                    imageName: imageNames[assetServer]!.trim(),
                    assetServer,
                    availableServers,
                },
            };
        }
        if (hasHash) {
            return { ok: false, error: `错误: 表情 ${idStr} 不存在` };
        }
    }

    // Path 2: imageName (case-insensitive matching, preserving canonical casing for asset URLs)
    const lower = cleaned.toLowerCase();
    const candidates: string[] = [];
    if (lower.startsWith('stamp_')) {
        candidates.push(lower);
    } else if (lower.startsWith('animestamp_')) {
        candidates.push(`stamp_${lower.slice('animestamp_'.length)}`);
    } else {
        candidates.push(`stamp_${lower}`);
        if (/^[1-9]\d{3,4}$/.test(lower)) {
            candidates.push(`stamp_${lower.padStart(6, '0')}`);
        }
        const twShort = lower.match(/^(\d{1,2})(s\d+)$/i);
        if (twShort) {
            const twCandidate = `stamp_${twShort[1].padStart(3, '0')}${twShort[2].toLowerCase()}`;
            if (!candidates.includes(twCandidate)) {
                candidates.push(twCandidate);
            }
        }
    }
    const bilibiliSingleDigit = candidates[0].match(/^stamp_bilibili(\d)$/);
    if (bilibiliSingleDigit) {
        candidates.push(`stamp_bilibili0${bilibiliSingleDigit[1]}`);
    }

    const sortedStampKeys = Object.keys(stamps).sort((a, b) => Number(a) - Number(b));
    for (const candidate of candidates) {
        const matchesByServer = new Map<Server, { stampId: number; imageName: string }>();
        for (const idKey of sortedStampKeys) {
            const imageNames = stamps[idKey]?.imageName;
            if (!Array.isArray(imageNames)) continue;
            for (const server of serverList) {
                if (matchesByServer.has(server)) continue;
                const name = imageNames[server];
                if (typeof name === 'string' && name.trim().toLowerCase() === candidate) {
                    matchesByServer.set(server, { stampId: Number(idKey), imageName: name.trim() });
                }
            }
        }
        if (matchesByServer.size > 0) {
            const availableServers = serverList.filter(server => matchesByServer.has(server));
            const canonicalName = matchesByServer.values().next().value!.imageName;
            if (options.serverOverride !== undefined) {
                const hit = matchesByServer.get(options.serverOverride);
                if (hit) {
                    return {
                        ok: true,
                        stamp: {
                            stampId: hit.stampId,
                            imageName: hit.imageName,
                            assetServer: options.serverOverride,
                            availableServers,
                        },
                    };
                }
                return {
                    ok: false,
                    error: `错误: 表情 ${canonicalName} 在${serverNameFullList[options.serverOverride]}不存在（可用服务器：${formatServerNames(availableServers)}）`,
                };
            }
            const assetServer = serverPriority.find(server => matchesByServer.has(server))!;
            const hit = matchesByServer.get(assetServer)!;
            return {
                ok: true,
                stamp: {
                    stampId: hit.stampId,
                    imageName: hit.imageName,
                    assetServer,
                    availableServers,
                },
            };
        }
    }

    return { ok: false, error: `错误: 未找到表情「${raw}」` };
}

function isValidImageBuffer(buffer: unknown): buffer is Buffer {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    if (assetErrorImageBuffer && buffer.equals(assetErrorImageBuffer)) return false;
    return buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
        || buffer.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE);
}

function isValidAudioBuffer(buffer: unknown): buffer is Buffer {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    if (assetErrorImageBuffer && buffer.equals(assetErrorImageBuffer)) return false;
    const head = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
    return true;
}

function getServersForImageName(allStamps: Record<string, StampApiEntry>, imageName: string): Server[] {
    const targetLower = imageName.toLowerCase();
    const matched = new Set<Server>();
    for (const entry of Object.values(allStamps)) {
        const imageNames = entry?.imageName;
        if (!Array.isArray(imageNames)) continue;
        for (const server of serverList) {
            const name = imageNames[server];
            if (typeof name === 'string' && name.trim().toLowerCase() === targetLower) {
                matched.add(server);
            }
        }
    }
    return serverList.filter(server => matched.has(server));
}

async function getVoiceStampIndex(
    server: Server,
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']>,
): Promise<Set<string> | null> {
    if (server === Server.kr) return new Set();

    const now = Date.now();
    const cached = voiceIndexCache.get(server);
    if (cached && cached.expiresAt > now) {
        return cached.files;
    }

    const pending = voiceIndexPending.get(server);
    if (pending) {
        return pending;
    }

    const url = `${Bestdoriurl}/api/explorer/${Server[server]}/assets/sound/voice_stamp.json`;
    const task = (async () => {
        try {
            const data = await fetchApi(url, 600, 1, false, 1);
            if (!Array.isArray(data)) return null;
            const files = new Set<string>(
                data.filter((item): item is string => typeof item === 'string' && item.endsWith('.mp3')),
            );
            voiceIndexCache.set(server, { files, expiresAt: Date.now() + VOICE_INDEX_TTL_MS });
            return files;
        } catch {
            return null;
        } finally {
            if (voiceIndexPending.get(server) === task) {
                voiceIndexPending.delete(server);
            }
        }
    })();

    voiceIndexPending.set(server, task);
    return task;
}

async function getAnimatedStampIndex(
    server: Server,
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']>,
): Promise<Map<string, string> | null> {
    const now = Date.now();
    const cached = animatedIndexCache.get(server);
    if (cached && cached.expiresAt > now) {
        return cached.dirs;
    }

    const pending = animatedIndexPending.get(server);
    if (pending) {
        return pending;
    }

    const url = `${Bestdoriurl}/api/explorer/${Server[server]}/assets/_info.json`;
    const task = (async () => {
        try {
            const data = await fetchApi(url, 600, 1, false, 1);
            if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
            const dirs = new Map<string, string>();
            for (const key of Object.keys(data)) {
                if (/^animestamp_/i.test(key)) {
                    dirs.set(key.toLowerCase(), key);
                }
            }
            animatedIndexCache.set(server, { dirs, expiresAt: Date.now() + ANIMATED_INDEX_TTL_MS });
            return dirs;
        } catch {
            return null;
        } finally {
            if (animatedIndexPending.get(server) === task) {
                animatedIndexPending.delete(server);
            }
        }
    })();

    animatedIndexPending.set(server, task);
    return task;
}

function toAnimatedStampDirKey(imageName: string): string {
    const trimmed = (imageName ?? '').trim();
    if (/^animestamp_/i.test(trimmed)) {
        return trimmed.toLowerCase();
    }
    return `animestamp_${trimmed.replace(/^stamp_/i, '')}`.toLowerCase();
}

export async function resolveStampAnimationAvailability(
    entries: StampCatalogEntry[],
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']> = callAPIAndCacheResponse,
    strictServer = false,
): Promise<StampCatalogEntry[]> {
    const serversNeeded = new Set<Server>();
    for (const entry of entries) {
        const candidates = strictServer
            ? [entry.assetServer]
            : dedupeServers([entry.assetServer, ...entry.availableServers]);
        for (const server of candidates) {
            serversNeeded.add(server);
        }
    }

    const indexByServer = new Map<Server, Map<string, string> | null>();
    await Promise.all(
        [...serversNeeded].map(async server => {
            indexByServer.set(server, await getAnimatedStampIndex(server, fetchApi));
        }),
    );

    for (const entry of entries) {
        const dirKey = toAnimatedStampDirKey(entry.imageName);
        const candidates = strictServer
            ? [entry.assetServer]
            : dedupeServers([entry.assetServer, ...entry.availableServers]);
        entry.hasAnimation = candidates.some(server => {
            const index = indexByServer.get(server);
            return index !== null && index !== undefined && index.has(dirKey);
        });
    }

    return entries;
}

function buildImageAndVoiceTryServers(
    allStamps: Record<string, StampApiEntry>,
    stamp: Pick<ResolvedStamp, 'imageName' | 'assetServer'>,
    serverPriority: Server[],
    strictServer: boolean,
): { imageTryServers: Server[]; voiceCandidateServers: Server[] } {
    const priorityRank = new Map<Server, number>(serverPriority.map((s, idx) => [s, idx]));
    const imageServersForName = getServersForImageName(allStamps, stamp.imageName).sort(
        (a, b) => (priorityRank.get(a) ?? 99) - (priorityRank.get(b) ?? 99),
    );
    const imageTryServers = strictServer
        ? [stamp.assetServer]
        : dedupeServers([stamp.assetServer, ...imageServersForName]);
    const voiceCandidateServers = getVoiceCandidateServers(stamp.imageName, stamp.assetServer, imageServersForName);
    return { imageTryServers, voiceCandidateServers };
}

async function fetchStampImageBuffer(
    imageName: string,
    imageTryServers: Server[],
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
): Promise<Buffer | null> {
    for (const server of imageTryServers) {
        const url = `${Bestdoriurl}/assets/${Server[server]}/stamp/01_rip/${imageName}.png`;
        try {
            const buffer = await fetchFile(url, false);
            if (isValidImageBuffer(buffer)) {
                return buffer;
            }
        } catch {
            // Retry next server if available.
        }
    }
    return null;
}

function isValidPngBuffer(buffer: unknown): buffer is Buffer {
    return Buffer.isBuffer(buffer)
        && buffer.length > PNG_SIGNATURE.length
        && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
        && (!assetErrorImageBuffer || !buffer.equals(assetErrorImageBuffer));
}

function isValidJsonAssetBuffer(buffer: unknown): buffer is Buffer {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    if (assetErrorImageBuffer && buffer.equals(assetErrorImageBuffer)) return false;
    const head = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
    return true;
}

async function fetchAnimatedStampGifBuffer(
    imageName: string,
    imageTryServers: Server[],
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']>,
    useDiskCache: boolean,
): Promise<Buffer | null> {
    const dirKey = toAnimatedStampDirKey(imageName);
    for (const server of imageTryServers) {
        const index = await getAnimatedStampIndex(server, fetchApi);
        const dirName = index?.get(dirKey);
        if (!dirName) continue;

        const serverName = Server[server];
        const baseDirUrl = `${Bestdoriurl}/assets/${serverName}/${dirName}_rip`;
        const loadAssets = async () => {
            const defaultBase = `assets-star-forassetbundle-startapp-stampanime-${dirName}-${dirName}`;
            let [atlasBuf, textureBuf, configBuf] = await Promise.all([
                fetchFile(`${baseDirUrl}/${defaultBase}.asset`, false).catch(() => null),
                fetchFile(`${baseDirUrl}/${defaultBase}.png`, false).catch(() => null),
                fetchFile(`${baseDirUrl}/config.asset`, false).catch(() => null),
            ]);

            if (!isValidJsonAssetBuffer(atlasBuf) || !isValidPngBuffer(textureBuf)) {
                const dirFiles = await fetchApi(`${Bestdoriurl}/api/explorer/${serverName}/assets/${dirName}.json`, 600, 1, false, 1);
                if (!Array.isArray(dirFiles)) {
                    throw new Error(`Animated stamp ${dirName} explorer listing unavailable`);
                }
                const atlasFile = dirFiles.find((f): f is string => typeof f === 'string' && f.endsWith('.asset') && f !== 'config.asset');
                const pngFile = dirFiles.find((f): f is string => typeof f === 'string' && f.endsWith('.png'));
                const configFile = dirFiles.find((f): f is string => typeof f === 'string' && f === 'config.asset');
                if (!atlasFile || !pngFile) {
                    throw new Error(`Animated stamp ${dirName} missing atlas or texture`);
                }
                [atlasBuf, textureBuf, configBuf] = await Promise.all([
                    isValidJsonAssetBuffer(atlasBuf) ? Promise.resolve(atlasBuf) : fetchFile(`${baseDirUrl}/${atlasFile}`, false),
                    isValidPngBuffer(textureBuf) ? Promise.resolve(textureBuf) : fetchFile(`${baseDirUrl}/${pngFile}`, false),
                    isValidJsonAssetBuffer(configBuf)
                        ? Promise.resolve(configBuf)
                        : (configFile ? fetchFile(`${baseDirUrl}/${configFile}`, false).catch(() => null) : Promise.resolve(null)),
                ]);
            }

            if (!isValidJsonAssetBuffer(atlasBuf) || !isValidPngBuffer(textureBuf)) {
                throw new Error(`Animated stamp ${dirName} downloaded invalid asset or texture`);
            }

            return {
                atlas: atlasBuf,
                texture: textureBuf,
                config: isValidJsonAssetBuffer(configBuf) ? configBuf : null,
            };
        };

        try {
            const gifBuffer = useDiskCache
                ? await Ani2Gif.convertAtlasCached(`v1_${serverName}_${dirName}`, loadAssets)
                : await new Ani2Gif().convertAtlas(await loadAssets());
            if (Ani2Gif.isGifBuffer(gifBuffer)) {
                return gifBuffer;
            }
        } catch {
            // Fall through to next server or static PNG fallback.
        }
    }
    return null;
}

async function fetchStampBestImageBuffer(
    imageName: string,
    imageTryServers: Server[],
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']>,
    useDiskCache: boolean,
): Promise<Buffer | null> {
    const gifBuffer = await fetchAnimatedStampGifBuffer(imageName, imageTryServers, fetchFile, fetchApi, useDiskCache);
    if (gifBuffer) {
        return gifBuffer;
    }
    return fetchStampImageBuffer(imageName, imageTryServers, fetchFile);
}

async function fetchStampVoiceBuffer(
    imageName: string,
    voiceCandidateServers: Server[],
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
    fetchApi: NonNullable<StampFetchDeps['callAPIAndCacheResponse']>,
): Promise<Buffer | null> {
    const fileName = `${imageName}.mp3`;
    for (const voiceServer of voiceCandidateServers) {
        const index = await getVoiceStampIndex(voiceServer, fetchApi);
        if (index !== null && !index.has(fileName)) {
            continue;
        }
        const url = `${Bestdoriurl}/assets/${Server[voiceServer]}/sound/voice_stamp_rip/${fileName}`;
        try {
            const buffer = await fetchFile(url, false);
            if (isValidAudioBuffer(buffer)) {
                return buffer;
            }
        } catch {
            // Retry next candidate server if available.
        }
    }
    return null;
}

export async function getStampMedia(
    stamp: ResolvedStamp,
    options: { strictServer?: boolean; mainServer?: Server; displayedServerList?: Server[] } = {},
    deps?: StampFetchDeps,
): Promise<ReplyItem[]> {
    const allStamps = deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined) ?? {};
    const fetchFile = deps?.downloadFileCache ?? downloadFileCache;
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const useDiskCache = !deps?.downloadFileCache && !deps?.callAPIAndCacheResponse;

    const serverPriority = buildServerPriority(options.mainServer, options.displayedServerList);
    const { imageTryServers, voiceCandidateServers } = buildImageAndVoiceTryServers(
        allStamps,
        stamp,
        serverPriority,
        Boolean(options.strictServer),
    );

    const [imageBuffer, voiceBuffer] = await Promise.all([
        fetchStampBestImageBuffer(stamp.imageName, imageTryServers, fetchFile, fetchApi, useDiskCache),
        fetchStampVoiceBuffer(stamp.imageName, voiceCandidateServers, fetchFile, fetchApi),
    ]);
    if (!imageBuffer) {
        return ['错误: 表情图片下载失败'];
    }
    return voiceBuffer
        ? [imageBuffer, { type: 'audio', mime: 'audio/mpeg', data: voiceBuffer }]
        : [imageBuffer];
}

type EventRewardRecord = {
    rewardType?: string;
    rewardId?: number | string | null;
};

function collectServerRewardStampIds(
    eventDetail: { pointRewards?: Array<Array<EventRewardRecord | null> | null>; rankingRewards?: Array<Array<EventRewardRecord | null> | null> },
    server: Server,
): { stampIds: number[]; voiceRewardIds: Set<number> } {
    const stampIds: number[] = [];
    const seen = new Set<number>();
    const voiceRewardIds = new Set<number>();
    const rewards = [
        ...(eventDetail?.pointRewards?.[server] ?? []),
        ...(eventDetail?.rankingRewards?.[server] ?? []),
    ];
    for (const reward of rewards) {
        if (!reward || reward.rewardId == null || reward.rewardId === '') continue;
        if (reward.rewardType !== 'stamp' && reward.rewardType !== 'voice_stamp') continue;
        const id = Number(reward.rewardId);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        if (!seen.has(id)) {
            seen.add(id);
            stampIds.push(id);
        }
        if (reward.rewardType === 'voice_stamp') {
            voiceRewardIds.add(id);
        }
    }
    return { stampIds, voiceRewardIds };
}

function resolveEventRewardStampAsset(
    stampId: number,
    rewardServer: Server,
    serverPriority: Server[],
    allStamps: Record<string, StampApiEntry>,
): { stampId: number; imageName: string; assetServer: Server } | null {
    const entry = allStamps[String(stampId)];
    const imageNames = entry?.imageName;
    if (!Array.isArray(imageNames)) return null;

    const directName = imageNames[rewardServer]?.trim();
    if (directName) {
        return { stampId, imageName: directName, assetServer: rewardServer };
    }

    // Do not cross-server fallback when stampId collides across servers (TW S 501-523 or >= 10000 EN/CN).
    if (stampId >= 10000 || (rewardServer === Server.tw && stampId >= 501 && stampId <= 523)) {
        return null;
    }

    const fallbackServers = dedupeServers([Server.jp, ...serverPriority]);
    for (const server of fallbackServers) {
        if (server === rewardServer) continue;
        if (server === Server.tw && stampId >= 501 && stampId <= 523) continue;
        const candidate = imageNames[server]?.trim();
        if (candidate && !candidate.toLowerCase().includes('bilibili')) {
            return { stampId, imageName: candidate, assetServer: server };
        }
    }
    return null;
}

export async function getEventRewardStamps(
    eventId: number,
    options: { mainServer?: Server; displayedServerList?: Server[]; serverOverride?: Server; strictServer?: boolean } = {},
    deps?: StampFetchDeps,
): Promise<ReplyItem[]> {
    const allStamps = deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined);
    if (!allStamps || typeof allStamps !== 'object' || Object.keys(allStamps).length === 0) {
        return ['错误: 表情数据尚未加载，请稍后重试'];
    }

    const allEvents = deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined);
    const summary = allEvents?.[String(eventId)];
    if (!summary) {
        return ['错误: 活动不存在'];
    }

    const summaryEndAt: Array<number | string | null> | undefined = Array.isArray(summary.endAt) ? summary.endAt : undefined;
    const nowMs = Date.now();
    const hasAnySchedule = Boolean(summaryEndAt?.some(t => t != null && Number.isFinite(Number(t))));
    const isAllEnded = Boolean(hasAnySchedule && summaryEndAt!.every(t => t == null || Number(t) < nowMs));

    let eventDetail: any;
    if (deps?.getEventDetail) {
        eventDetail = await deps.getEventDetail(eventId, !isAllEnded);
    } else {
        const event = new Event(eventId);
        if (!event.isExist) {
            return ['错误: 活动不存在'];
        }
        await event.initFull(!isAllEnded);
        eventDetail = event;
    }
    if (!eventDetail) {
        return ['错误: 活动不存在'];
    }

    const serverPriority = buildServerPriority(options.mainServer, options.displayedServerList);
    let rewardServer: Server | undefined;
    let collected: { stampIds: number[]; voiceRewardIds: Set<number> } | undefined;

    if (options.serverOverride !== undefined) {
        const direct = collectServerRewardStampIds(eventDetail, options.serverOverride);
        if (direct.stampIds.length === 0) {
            const availableRewardServers = serverList.filter(
                server => collectServerRewardStampIds(eventDetail, server).stampIds.length > 0,
            );
            if (availableRewardServers.length > 0) {
                return [`活动 ${eventId} 在${serverNameFullList[options.serverOverride]}暂无奖励表情（可用服务器：${formatServerNames(availableRewardServers)}）`];
            }
            return [`活动 ${eventId} 暂无奖励表情`];
        }
        rewardServer = options.serverOverride;
        collected = direct;
    } else {
        for (const server of dedupeServers([...serverPriority, Server.jp, ...serverList])) {
            const candidate = collectServerRewardStampIds(eventDetail, server);
            if (candidate.stampIds.length > 0) {
                rewardServer = server;
                collected = candidate;
                break;
            }
        }
        if (rewardServer === undefined || !collected) {
            return [`活动 ${eventId} 暂无奖励表情`];
        }
    }

    const resolvedStamps = collected.stampIds
        .map(id => resolveEventRewardStampAsset(id, rewardServer!, serverPriority, allStamps))
        .filter((item): item is NonNullable<typeof item> => item !== null);
    if (resolvedStamps.length === 0) {
        return [`活动 ${eventId} 暂无可用奖励表情`];
    }

    const fetchFile = deps?.downloadFileCache ?? downloadFileCache;
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const strictServer = Boolean(options.strictServer);
    const useDiskCache = !deps?.downloadFileCache && !deps?.callAPIAndCacheResponse;

    const imageResults = await Promise.all(
        resolvedStamps.map(async stamp => {
            const { imageTryServers } = buildImageAndVoiceTryServers(allStamps, stamp, serverPriority, strictServer);
            const buffer = await fetchStampBestImageBuffer(stamp.imageName, imageTryServers, fetchFile, fetchApi, useDiskCache);
            return { stamp, buffer };
        }),
    );

    const validImages = imageResults.filter((item): item is { stamp: typeof item.stamp; buffer: Buffer } => item.buffer !== null);
    if (validImages.length === 0) {
        return ['错误: 活动奖励表情图片下载失败'];
    }

    // Prioritize stamps explicitly flagged as voice_stamp, then stop after the first valid voice buffer.
    const voiceOrder = [
        ...resolvedStamps.filter(stamp => collected!.voiceRewardIds.has(stamp.stampId)),
        ...resolvedStamps.filter(stamp => !collected!.voiceRewardIds.has(stamp.stampId)),
    ];
    let firstVoiceBuffer: Buffer | null = null;
    for (const stamp of voiceOrder) {
        const { voiceCandidateServers } = buildImageAndVoiceTryServers(allStamps, stamp, serverPriority, strictServer);
        const voiceBuffer = await fetchStampVoiceBuffer(stamp.imageName, voiceCandidateServers, fetchFile, fetchApi);
        if (voiceBuffer) {
            firstVoiceBuffer = voiceBuffer;
            break;
        }
    }

    const reply: ReplyItem[] = validImages.map(item => item.buffer);
    if (firstVoiceBuffer) {
        reply.push({ type: 'audio', mime: 'audio/mpeg', data: firstVoiceBuffer });
    }
    return reply;
}

type PersistedStampEventIndex = {
    version: number;
    events: Record<string, { ended: boolean; imageNames: string[] }>;
};

const STAMP_EVENT_INDEX_PATH = path.join(cacheRootPath, 'stamp_event_index.json');
const EVENT_CACHE_DIR = path.join(cacheRootPath, 'bestdori.com', 'api', 'events');

let stampEventIndexState: PersistedStampEventIndex | null = null;
let imageToEventIdMap: Map<string, number> = new Map();
let stampEventWarmPromise: Promise<void> | null = null;

export function clearStampEventIndexCache(): void {
    stampEventIndexState = null;
    imageToEventIdMap = new Map();
}

function isEventAllEnded(summary: any, nowMs = Date.now()): boolean {
    const endAt = Array.isArray(summary?.endAt) ? summary.endAt : undefined;
    if (!endAt) return false;
    const hasSchedule = endAt.some((t: unknown) => t != null && Number.isFinite(Number(t)));
    return Boolean(hasSchedule && endAt.every((t: unknown) => t == null || Number(t) < nowMs));
}

function extractEventStampImageNames(
    eventDetail: { pointRewards?: Array<Array<EventRewardRecord | null> | null>; rankingRewards?: Array<Array<EventRewardRecord | null> | null> },
    allStamps: Record<string, StampApiEntry>,
): string[] {
    const names = new Set<string>();
    for (const server of serverList) {
        const rewards = [
            ...(eventDetail?.pointRewards?.[server] ?? []),
            ...(eventDetail?.rankingRewards?.[server] ?? []),
        ];
        for (const reward of rewards) {
            if (!reward || reward.rewardId == null || reward.rewardId === '') continue;
            if (reward.rewardType !== 'stamp' && reward.rewardType !== 'voice_stamp') continue;
            const stampId = Number(reward.rewardId);
            if (!Number.isSafeInteger(stampId) || stampId <= 0) continue;

            const entry = allStamps[String(stampId)];
            const directName = entry?.imageName?.[server]?.trim();
            if (directName) {
                names.add(directName.toLowerCase());
                continue;
            }
            // Match resolveEventRewardStampAsset collision guard: never pull colliding JP/EN/CN IDs across servers.
            if (stampId >= 10000 || (server === Server.tw && stampId >= 501 && stampId <= 523)) {
                continue;
            }
            const jpFallback = server !== Server.tw ? entry?.imageName?.[Server.jp]?.trim() : undefined;
            if (jpFallback && !jpFallback.toLowerCase().includes('bilibili')) {
                names.add(jpFallback.toLowerCase());
            }
        }
    }
    return [...names];
}

function rebuildImageToEventIdMap(state: PersistedStampEventIndex): Map<string, number> {
    const map = new Map<string, number>();
    const sortedIds = Object.keys(state.events).sort((a, b) => Number(a) - Number(b));
    for (const idStr of sortedIds) {
        const eventId = Number(idStr);
        if (!Number.isSafeInteger(eventId)) continue;
        const record = state.events[idStr];
        if (!record || !Array.isArray(record.imageNames)) continue;
        for (const imageName of record.imageNames) {
            const key = imageName.toLowerCase();
            if (!map.has(key)) {
                map.set(key, eventId);
            }
        }
    }
    return map;
}

async function loadPersistedStampEventIndex(): Promise<PersistedStampEventIndex> {
    if (stampEventIndexState) {
        return stampEventIndexState;
    }
    try {
        const raw = await fs.promises.readFile(STAMP_EVENT_INDEX_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 1 && parsed.events && typeof parsed.events === 'object') {
            stampEventIndexState = parsed as PersistedStampEventIndex;
            imageToEventIdMap = rebuildImageToEventIdMap(stampEventIndexState);
            return stampEventIndexState;
        }
    } catch {
        // Ignore missing or corrupt index file; it will be rebuilt from cached event files.
    }
    stampEventIndexState = { version: 1, events: {} };
    imageToEventIdMap = new Map();
    return stampEventIndexState;
}

async function savePersistedStampEventIndex(state: PersistedStampEventIndex): Promise<void> {
    try {
        await fs.promises.mkdir(cacheRootPath, { recursive: true });
        const tmpPath = `${STAMP_EVENT_INDEX_PATH}.tmp.${process.pid}.${Date.now()}`;
        await fs.promises.writeFile(tmpPath, JSON.stringify(state), 'utf8');
        await fs.promises.rename(tmpPath, STAMP_EVENT_INDEX_PATH);
    } catch {
        // Non-fatal persistence failure.
    }
}

async function scanLocalEventCacheFiles(
    state: PersistedStampEventIndex,
    allStamps: Record<string, StampApiEntry>,
    allEvents: Record<string, any>,
): Promise<boolean> {
    let files: string[];
    try {
        files = await fs.promises.readdir(EVENT_CACHE_DIR);
    } catch {
        return false;
    }

    const nowMs = Date.now();
    let changed = false;
    for (const file of files) {
        const match = file.match(/^(\d+)\.json$/);
        if (!match) continue;
        const idStr = match[1];
        const existing = state.events[idStr];
        const ended = isEventAllEnded(allEvents[idStr], nowMs);
        if (existing && (existing.ended || !ended)) continue;

        try {
            const detail = JSON.parse(await fs.promises.readFile(path.join(EVENT_CACHE_DIR, file), 'utf8'));
            const imageNames = extractEventStampImageNames(detail, allStamps);
            state.events[idStr] = { ended, imageNames };
            changed = true;
        } catch {
            // Skip unreadable or partial cache files.
        }
    }

    if (changed) {
        imageToEventIdMap = rebuildImageToEventIdMap(state);
    }
    return changed;
}

export async function warmStampEventIndex(deps?: StampFetchDeps): Promise<void> {
    if (stampEventWarmPromise) {
        return stampEventWarmPromise;
    }

    stampEventWarmPromise = (async () => {
        try {
            const allStamps = deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined);
            const allEvents = deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined);
            if (!allStamps || !allEvents || Object.keys(allEvents).length === 0) {
                return;
            }

            const state = await loadPersistedStampEventIndex();
            let changed = await scanLocalEventCacheFiles(state, allStamps, allEvents);
            if (changed) {
                await savePersistedStampEventIndex(state);
            }

            const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
            const nowMs = Date.now();
            const missingIds = Object.keys(allEvents)
                .sort((a, b) => Number(a) - Number(b))
                .filter(idStr => {
                    const existing = state.events[idStr];
                    return !existing || (!existing.ended && isEventAllEnded(allEvents[idStr], nowMs));
                });

            if (missingIds.length === 0) {
                return;
            }

            const limit = pLimit(2);
            let processedSinceFlush = 0;
            await Promise.all(
                missingIds.map(idStr =>
                    limit(async () => {
                        const ended = isEventAllEnded(allEvents[idStr], nowMs);
                        try {
                            const detail = deps?.getEventDetail
                                ? await deps.getEventDetail(Number(idStr), !ended)
                                : await fetchApi(`${Bestdoriurl}/api/events/${idStr}.json`, ended ? 1 / 0 : 0, 2, false, 0);
                            if (detail && typeof detail === 'object') {
                                state.events[idStr] = {
                                    ended,
                                    imageNames: extractEventStampImageNames(detail, allStamps),
                                };
                                changed = true;
                                processedSinceFlush++;
                                if (processedSinceFlush >= 20) {
                                    processedSinceFlush = 0;
                                    imageToEventIdMap = rebuildImageToEventIdMap(state);
                                    await savePersistedStampEventIndex(state);
                                }
                            }
                        } catch {
                            // Ignore individual event fetch errors during background warmup.
                        }
                    }),
                ),
            );

            if (changed) {
                imageToEventIdMap = rebuildImageToEventIdMap(state);
                await savePersistedStampEventIndex(state);
            }
        } finally {
            stampEventWarmPromise = null;
        }
    })();

    return stampEventWarmPromise;
}

export async function resolveStampEventIds(
    entries: StampCatalogEntry[],
    options: { allStamps?: Record<string, StampApiEntry>; allEvents?: Record<string, any> } = {},
    deps?: StampFetchDeps,
): Promise<StampCatalogEntry[]> {
    if (entries.length === 0) return entries;

    if (deps?.eventStampIndex) {
        for (const entry of entries) {
            const mapped = deps.eventStampIndex[entry.imageName.toLowerCase()];
            if (mapped !== undefined) {
                entry.eventId = mapped;
            }
        }
        return entries;
    }

    const allStamps = options.allStamps ?? deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined) ?? {};
    const allEvents = options.allEvents ?? deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined) ?? {};

    if (deps?.getEventDetail) {
        const tempMap = new Map<string, number>();
        const sortedIds = Object.keys(allEvents).sort((a, b) => Number(a) - Number(b));
        await Promise.all(
            sortedIds.map(async idStr => {
                const eventId = Number(idStr);
                if (!Number.isSafeInteger(eventId)) return;
                const detail = await deps.getEventDetail!(eventId, true);
                if (!detail) return;
                for (const imageName of extractEventStampImageNames(detail, allStamps)) {
                    const existing = tempMap.get(imageName);
                    if (existing === undefined || eventId < existing) {
                        tempMap.set(imageName, eventId);
                    }
                }
            }),
        );
        for (const entry of entries) {
            const hit = tempMap.get(entry.imageName.toLowerCase());
            if (hit !== undefined) entry.eventId = hit;
        }
        return entries;
    }

    const state = await loadPersistedStampEventIndex();
    const changed = await scanLocalEventCacheFiles(state, allStamps, allEvents);
    if (changed) {
        await savePersistedStampEventIndex(state);
    }

    const hasMissing = Object.keys(allEvents).some(idStr => !state.events[idStr]);
    if (hasMissing && Object.keys(allStamps).length > 0) {
        void warmStampEventIndex({ allStamps, allEvents, callAPIAndCacheResponse: deps?.callAPIAndCacheResponse });
    }

    for (const entry of entries) {
        const hit = imageToEventIdMap.get(entry.imageName.toLowerCase());
        if (hit !== undefined) {
            entry.eventId = hit;
        }
    }
    return entries;
}

export interface ParsedEventStampSearch {
    stampFilter: StampListFilter;
    stampImageNames: string[];
    eventText: string;
    dateRanges: Array<{ rangeStart?: number; rangeEnd?: number }>;
    eventRelations: string[];
}

export function hasEventStampKeyword(input: string): boolean {
    return typeof input === 'string' && input.includes('表情');
}

export function stripEventStampKeyword(input: string): string {
    return input.replace(/表情包?/g, ' ').trim();
}

let cachedEventStampDictSource: unknown = null;
let cachedEventStampDict: { aliases: Set<string>; lengths: number[] } | null = null;

function getEventStampSplitDictionary(): { aliases: Set<string>; lengths: number[] } {
    if (cachedEventStampDict && cachedEventStampDictSource === fuzzySearchConfig) {
        return cachedEventStampDict;
    }

    const aliases = new Set<string>();
    const addToken = (value: string) => {
        const lower = value.trim().toLowerCase();
        if (lower && !/\s/.test(lower)) {
            aliases.add(lower);
        }
    };

    for (const key of getStampAliasMap().keys()) {
        addToken(key);
    }

    for (const type of ['attribute', 'characterId', 'bandId', 'eventType']) {
        const typeConfig = fuzzySearchConfig?.[type];
        if (!typeConfig || typeof typeConfig !== 'object') continue;
        for (const values of Object.values(typeConfig)) {
            if (!Array.isArray(values)) continue;
            for (const value of values) {
                const entries = typeof value === 'string' ? [value]
                    : Array.isArray(value) ? value
                    : typeof value === 'object' && value !== null ? Object.keys(value) : [];
                for (const alias of entries) {
                    if (typeof alias === 'string') {
                        addToken(alias);
                    }
                }
            }
        }
    }

    const lengths = [...new Set([...aliases].map(a => a.length))].sort((a, b) => b - a);
    cachedEventStampDictSource = fuzzySearchConfig;
    cachedEventStampDict = { aliases, lengths };
    return cachedEventStampDict;
}

function normalizeEventRelationToken(token: string): string {
    return token
        .replace(/&gt;|＞/gi, '>')
        .replace(/&lt;|＜/gi, '<')
        .replace(/＝/g, '=')
        .replace(/≥/g, '>=')
        .replace(/≤/g, '<=');
}

function isEventRelationToken(token: string): boolean {
    return /^(?:<=|>=|==|=|<|>)\d+$/.test(token) || /^\d+-\d+$/.test(token);
}

function splitConcatenatedEventStampToken(token: string): string[] {
    const keyword = token.toLowerCase();
    const { aliases, lengths } = getEventStampSplitDictionary();
    const normalizedRelation = normalizeEventRelationToken(keyword);
    if (
        aliases.has(keyword)
        || isInteger(keyword)
        || isEventRelationToken(normalizedRelation)
        || parseSearchDate(normalizedRelation) !== null
        || /^(?:anime)?stamp_/i.test(keyword)
    ) {
        return [token];
    }

    const next = new Array<number>(keyword.length + 1);
    next[keyword.length] = keyword.length;
    for (let start = keyword.length - 1; start >= 0; start--) {
        for (const length of lengths) {
            const end = start + length;
            if (next[end] !== undefined && aliases.has(keyword.slice(start, end))) {
                next[start] = end;
                break;
            }
        }
    }
    if (next[0] === undefined) {
        return [token];
    }

    const parts: string[] = [];
    for (let start = 0; start < keyword.length; start = next[start]) {
        parts.push(keyword.slice(start, next[start]));
    }
    return parts;
}

/** Parse a `查活动 ... 表情` query (with `表情` already stripped) into stamp filters and remaining event filters. */
export function parseEventStampSearchQuery(
    textWithoutStampKeyword: string,
    options: {
        mainServer?: Server;
        displayedServerList?: Server[];
        allStamps?: Record<string, StampApiEntry>;
    } = {},
): { ok: true; parsed: ParsedEventStampSearch } | { ok: false; error: string } {
    const normalizedInput = insertSpaceBeforeLastCondition(textWithoutStampKeyword ?? '').trim();
    const rawTokens = Array.from(
        normalizedInput.matchAll(/["“”『』「」]([^"“”『』「」]+)["“”『』「」]|\S+/g),
        ([raw, quoted]) => ({
            text: quoted ?? raw.replace(/^["“”『』「」]|["“”『』「」]$/g, ''),
            quoted: quoted !== undefined,
        }),
    );

    const expandedTokens = rawTokens.flatMap(({ text, quoted }) =>
        quoted
            ? [{ text, quoted: true }]
            : splitConcatenatedEventStampToken(text).map(part => ({ text: part, quoted: false })),
    );

    const aliasMap = getStampAliasMap();
    const stamps = options.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined);
    const hasStamps = Boolean(stamps && typeof stamps === 'object' && Object.keys(stamps).length > 0);

    const stampFilter: StampListFilter = {
        characterIds: [],
        bandIds: [],
        specialGroups: [],
    };
    const stampImageNames: string[] = [];
    const dateRanges: Array<{ rangeStart?: number; rangeEnd?: number }> = [];
    const eventRelations: string[] = [];
    const eventTokens: string[] = [];

    let idx = 0;
    while (idx < expandedTokens.length) {
        const cur = expandedTokens[idx];

        if (!cur.quoted) {
            let dateSpan = 0;
            let parsedDate: { rangeStart?: number; rangeEnd?: number } | null = null;
            for (const span of [3, 2, 1]) {
                if (idx + span > expandedTokens.length) continue;
                const slice = expandedTokens.slice(idx, idx + span);
                if (slice.some(t => t.quoted)) continue;
                const hit = parseSearchDate(slice.map(t => t.text).join(' '));
                if (hit) {
                    dateSpan = span;
                    parsedDate = hit;
                    break;
                }
            }
            if (parsedDate && dateSpan > 0) {
                dateRanges.push(parsedDate);
                idx += dateSpan;
                continue;
            }

            const relToken = normalizeEventRelationToken(cur.text);
            if (isEventRelationToken(relToken)) {
                eventRelations.push(relToken);
                idx++;
                continue;
            }

            let matchedEnd = -1;
            let matchedOutcome: StampAliasOutcome | undefined;
            for (let end = expandedTokens.length; end > idx; end--) {
                const slice = expandedTokens.slice(idx, end);
                if (slice.some(t => t.quoted)) continue;
                const spaced = slice.map(t => t.text).join(' ').trim().toLowerCase();
                const compact = slice.map(t => t.text).join('').trim().toLowerCase();
                const hit = aliasMap.get(spaced) ?? aliasMap.get(compact);
                if (hit) {
                    matchedEnd = end;
                    matchedOutcome = hit;
                    break;
                }
            }

            if (matchedOutcome && matchedEnd > idx) {
                for (const charId of matchedOutcome.characterIds) {
                    if (!stampFilter.characterIds.includes(charId)) stampFilter.characterIds.push(charId);
                }
                for (const bandId of matchedOutcome.bandIds) {
                    if (!stampFilter.bandIds.includes(bandId)) stampFilter.bandIds.push(bandId);
                }
                for (const group of matchedOutcome.specialGroups) {
                    if (!stampFilter.specialGroups.includes(group)) stampFilter.specialGroups.push(group);
                }
                if (matchedOutcome.includeUnclassified) {
                    stampFilter.includeUnclassified = true;
                }
                if (matchedOutcome.hasVoice !== undefined) {
                    if (stampFilter.hasVoice !== undefined && stampFilter.hasVoice !== matchedOutcome.hasVoice) {
                        return { ok: false, error: '错误: 不能同时筛选有语音和无语音表情' };
                    }
                    stampFilter.hasVoice = matchedOutcome.hasVoice;
                }
                if (matchedOutcome.hasAnimation !== undefined) {
                    if (stampFilter.hasAnimation !== undefined && stampFilter.hasAnimation !== matchedOutcome.hasAnimation) {
                        return { ok: false, error: '错误: 不能同时筛选动态和静态表情' };
                    }
                    stampFilter.hasAnimation = matchedOutcome.hasAnimation;
                }
                idx = matchedEnd;
                continue;
            }

            if (hasStamps) {
                const resolved = resolveStamp(
                    cur.text,
                    { mainServer: options.mainServer, displayedServerList: options.displayedServerList },
                    stamps,
                );
                if (resolved.ok) {
                    const lowerName = resolved.stamp.imageName.toLowerCase();
                    if (!stampImageNames.includes(lowerName)) {
                        stampImageNames.push(lowerName);
                    }
                    idx++;
                    continue;
                }
            }
        }

        eventTokens.push(cur.quoted ? `"${cur.text}"` : cur.text);
        idx++;
    }

    return {
        ok: true,
        parsed: {
            stampFilter,
            stampImageNames,
            eventText: eventTokens.join(' '),
            dateRanges,
            eventRelations,
        },
    };
}

/** Resolve reward stamp image names (lowercase) for each specified event ID, hydrating missing cache entries. */
export async function resolveEventRewardStampImageNames(
    eventIds: readonly number[],
    options: { allStamps?: Record<string, StampApiEntry>; allEvents?: Record<string, any> } = {},
    deps?: StampFetchDeps,
): Promise<Map<number, string[]>> {
    const result = new Map<number, string[]>();
    if (eventIds.length === 0) return result;

    if (deps?.eventStampIndex) {
        const byEvent = new Map<number, string[]>();
        for (const [imageName, eventId] of Object.entries(deps.eventStampIndex)) {
            const list = byEvent.get(eventId) ?? [];
            const lower = imageName.toLowerCase();
            if (!list.includes(lower)) list.push(lower);
            byEvent.set(eventId, list);
        }
        for (const eventId of eventIds) {
            result.set(eventId, byEvent.get(eventId) ?? []);
        }
        return result;
    }

    const allStamps = options.allStamps ?? deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined) ?? {};
    const allEvents = options.allEvents ?? deps?.allEvents ?? (mainAPI['events'] as Record<string, any> | undefined) ?? {};
    if (Object.keys(allStamps).length === 0 || Object.keys(allEvents).length === 0) {
        for (const eventId of eventIds) result.set(eventId, []);
        return result;
    }

    if (deps?.getEventDetail) {
        const limit = pLimit(6);
        await Promise.all(
            [...new Set(eventIds)].map(eventId =>
                limit(async () => {
                    const detail = await deps.getEventDetail!(eventId, true);
                    result.set(eventId, detail ? extractEventStampImageNames(detail, allStamps) : []);
                }),
            ),
        );
        return result;
    }

    const state = await loadPersistedStampEventIndex();
    let changed = await scanLocalEventCacheFiles(state, allStamps, allEvents);

    const nowMs = Date.now();
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const uniqueIds = [...new Set(eventIds)].filter(id => Number.isSafeInteger(id) && allEvents[String(id)]);
    const missingIds = uniqueIds.filter(id => {
        const idStr = String(id);
        const existing = state.events[idStr];
        return !existing || (!existing.ended && isEventAllEnded(allEvents[idStr], nowMs));
    });

    if (missingIds.length > 0) {
        const limit = pLimit(6);
        let processedSinceFlush = 0;
        await Promise.all(
            missingIds.map(eventId =>
                limit(async () => {
                    const idStr = String(eventId);
                    const ended = isEventAllEnded(allEvents[idStr], nowMs);
                    try {
                        const detail = await fetchApi(`${Bestdoriurl}/api/events/${idStr}.json`, ended ? 1 / 0 : 0, 2, false, 0);
                        if (detail && typeof detail === 'object') {
                            state.events[idStr] = {
                                ended,
                                imageNames: extractEventStampImageNames(detail, allStamps),
                            };
                            changed = true;
                            processedSinceFlush++;
                            if (processedSinceFlush >= 20) {
                                processedSinceFlush = 0;
                                imageToEventIdMap = rebuildImageToEventIdMap(state);
                                await savePersistedStampEventIndex(state);
                            }
                        }
                    } catch {
                        // Ignore transient upstream failures for single event details.
                    }
                }),
            ),
        );
    }

    if (changed) {
        imageToEventIdMap = rebuildImageToEventIdMap(state);
        await savePersistedStampEventIndex(state);
    }

    for (const eventId of eventIds) {
        result.set(eventId, state.events[String(eventId)]?.imageNames ?? []);
    }
    return result;
}

/** Filter candidate event IDs so only events awarding at least one matching reward stamp remain. */
export async function filterEventIdsByRewardStamps(
    eventIds: readonly number[],
    query: Pick<ParsedEventStampSearch, 'stampFilter' | 'stampImageNames'>,
    options: {
        allStamps?: Record<string, StampApiEntry>;
        allEvents?: Record<string, any>;
        mainServer?: Server;
        displayedServerList?: Server[];
    } = {},
    deps?: StampFetchDeps,
): Promise<number[]> {
    if (eventIds.length === 0) return [];

    const rewardMap = await resolveEventRewardStampImageNames(eventIds, options, deps);
    const specificSet = new Set(query.stampImageNames.map(n => n.toLowerCase()));
    const voiceFilter = query.stampFilter.hasVoice;
    const animationFilter = query.stampFilter.hasAnimation;

    let imageServersMap: Map<string, Server[]> | undefined;
    let voiceIndexByServer: Map<Server, Set<string> | null> | undefined;
    let animatedIndexByServer: Map<Server, Map<string, string> | null> | undefined;

    if (voiceFilter !== undefined || animationFilter !== undefined) {
        const allStamps = options.allStamps ?? deps?.allStamps ?? (mainAPI['stamps'] as Record<string, StampApiEntry> | undefined) ?? {};
        imageServersMap = new Map();
        for (const entry of Object.values(allStamps)) {
            if (!Array.isArray(entry?.imageName)) continue;
            for (const server of serverList) {
                const name = entry.imageName[server]?.trim().toLowerCase();
                if (!name) continue;
                const list = imageServersMap.get(name) ?? [];
                if (!list.includes(server)) list.push(server);
                imageServersMap.set(name, list);
            }
        }

        const primaryServer = options.mainServer ?? options.displayedServerList?.[0] ?? globalDefaultServer[0];
        const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;

        if (voiceFilter !== undefined) {
            const voiceServersNeeded = new Set<Server>();
            for (const imageNames of rewardMap.values()) {
                for (const imageName of imageNames) {
                    const avail = imageServersMap.get(imageName.toLowerCase()) ?? [primaryServer];
                    for (const s of getVoiceCandidateServers(imageName, avail[0] ?? primaryServer, avail)) {
                        voiceServersNeeded.add(s);
                    }
                }
            }
            voiceIndexByServer = new Map();
            await Promise.all(
                [...voiceServersNeeded].map(async server => {
                    voiceIndexByServer!.set(server, await getVoiceStampIndex(server, fetchApi));
                }),
            );
        }

        if (animationFilter !== undefined) {
            const animServersNeeded = new Set<Server>();
            for (const imageNames of rewardMap.values()) {
                for (const imageName of imageNames) {
                    const avail = imageServersMap.get(imageName.toLowerCase()) ?? [primaryServer];
                    for (const s of avail) {
                        animServersNeeded.add(s);
                    }
                }
            }
            animatedIndexByServer = new Map();
            await Promise.all(
                [...animServersNeeded].map(async server => {
                    animatedIndexByServer!.set(server, await getAnimatedStampIndex(server, fetchApi));
                }),
            );
        }
    }

    const matched: number[] = [];
    const primaryServer = options.mainServer ?? options.displayedServerList?.[0] ?? globalDefaultServer[0];

    for (const eventId of eventIds) {
        const rewardNames = rewardMap.get(eventId) ?? [];
        if (rewardNames.length === 0) continue;

        const hit = rewardNames.some(imageName => {
            const lower = imageName.toLowerCase();
            if (specificSet.size > 0 && !specificSet.has(lower)) {
                return false;
            }
            if (!matchesStampClassification(classifyStampImageName(imageName), query.stampFilter)) {
                return false;
            }
            if (voiceFilter !== undefined && voiceIndexByServer) {
                const avail = imageServersMap?.get(lower) ?? [primaryServer];
                const candidates = getVoiceCandidateServers(imageName, avail[0] ?? primaryServer, avail);
                const hasVoice = candidates.some(s => voiceIndexByServer!.get(s)?.has(`${imageName}.mp3`) ?? false);
                if (hasVoice !== voiceFilter) {
                    return false;
                }
            }
            if (animationFilter !== undefined && animatedIndexByServer) {
                const avail = imageServersMap?.get(lower) ?? [primaryServer];
                const dirKey = toAnimatedStampDirKey(imageName);
                const hasAnimation = avail.some(s => animatedIndexByServer!.get(s)?.has(dirKey) ?? false);
                if (hasAnimation !== animationFilter) {
                    return false;
                }
            }
            return true;
        });

        if (hit) {
            matched.push(eventId);
        }
    }

    return matched;
}
