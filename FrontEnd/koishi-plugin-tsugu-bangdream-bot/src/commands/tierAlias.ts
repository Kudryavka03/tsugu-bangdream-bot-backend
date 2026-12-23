import { tierListOfServer } from '../config';
import { getStrictServerByName, isServer, Server, strictServerAliases } from '../types/Server';

const UNIT_DIGITS: Record<string, number> = {
    s: 1,
    b: 2,
    k: 3,
    w: 4,
};

const MAX_NOSPACE_EVENT_ID = 9999;

export interface ParseTierOptions {
    allowTPrefix?: boolean;
    requireTPrefix?: boolean;
    allowNonPositive?: boolean;
    requireUnit?: boolean;
    rejectLeadingZero?: boolean;
}

export interface NoSpaceCutoffShortcut {
    tier: number;
    eventId?: number;
    server?: Server;
    compare?: string;
    compareTiers: number[];
    memorial?: boolean;
    latestPlayerData?: boolean;
}

const serverNames = Object.keys(tierListOfServer) as Array<keyof typeof tierListOfServer>;

const validTiersByServer = new Map<Server, ReadonlySet<number>>(
    serverNames.map(name => [Server[name], new Set<number>([10, ...tierListOfServer[name]])]),
);

const compareTiersByServer = new Map<Server, ReadonlySet<number>>(
    serverNames.map(name => [Server[name], new Set<number>(tierListOfServer[name])]),
);

const allValidTiers = new Set<number>();
for (const tiers of validTiersByServer.values()) {
    for (const tier of tiers) allValidTiers.add(tier);
}

const universalValidTiers = new Set<number>(
    [...allValidTiers].filter(tier => [...validTiersByServer.values()].every(tiers => tiers.has(tier))),
);

function parseScaledInteger(integerPart: string, fractionPart: string, unit: string): number | undefined {
    const digits = UNIT_DIGITS[unit.toLowerCase()];
    if (!digits) return undefined;
    const fraction = fractionPart.replace(/0+$/, '');
    if (fraction.length > digits) return undefined;
    const value = Number(integerPart + fraction.padEnd(digits, '0'));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * 解析档位输入，支持纯数字（如 100、1000）、可选 t/T 前缀（如 t100、T1b）
 * 以及 s（十）/ b（百）/ k（千）/ w（万）简写（如 1s、1b、1k、1.5k、1k5、1w）。
 */
export function parseTierInput(raw: string | number | undefined, options: ParseTierOptions = {}): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    const text = String(raw).trim();
    if (!text) return undefined;

    const {
        allowTPrefix = true,
        requireTPrefix = false,
        allowNonPositive = false,
        requireUnit = false,
        rejectLeadingZero = false,
    } = options;

    const hasTPrefix = /^t/i.test(text);
    if (requireTPrefix && !hasTPrefix) return undefined;
    if (hasTPrefix && !allowTPrefix && !requireTPrefix) return undefined;

    const body = hasTPrefix ? text.slice(1) : text;
    if (!body) return undefined;

    if (!requireUnit && /^-?\d+$/.test(body)) {
        if (rejectLeadingZero && /^-?0\d/.test(body)) return undefined;
        const value = Number(body);
        if (!Number.isSafeInteger(value)) return undefined;
        if (!allowNonPositive && value <= 0) return undefined;
        return value;
    }

    const suffixMatch = /^(\d+)(?:\.(\d+))?([sbkw])$/i.exec(body);
    if (suffixMatch) {
        if (rejectLeadingZero && /^0\d/.test(suffixMatch[1])) return undefined;
        return parseScaledInteger(suffixMatch[1], suffixMatch[2] ?? '', suffixMatch[3]);
    }

    const infixMatch = /^(\d+)([sbkw])(\d+)$/i.exec(body);
    if (infixMatch) {
        if (rejectLeadingZero && /^0\d/.test(infixMatch[1])) return undefined;
        return parseScaledInteger(infixMatch[1], infixMatch[3], infixMatch[2]);
    }

    return undefined;
}

/**
 * 将 ycx -c 对比参数中的简写档位（如 305t1k、307T5B）归一化为后端支持的纯数字格式（305t1000、307t500）。
 */
export function normalizeCompareTiers(compare: string | undefined): string | undefined {
    if (typeof compare !== 'string' || !compare.trim()) return compare;
    return compare.replace(/(^|[\s'"])(\d+)t([^\s'"]+)/gi, (full, prefix, eventId, rawTier) => {
        const tier = parseTierInput(rawTier, { allowTPrefix: false });
        return tier === undefined ? full : `${prefix}${eventId}t${tier}`;
    });
}

export function isKnownCutoffTier(tier: number): boolean {
    return allValidTiers.has(tier);
}

export function isTierSupportedByAllServers(tier: number): boolean {
    return universalValidTiers.has(tier);
}

export function isTierSupportedByServer(tier: number, server: Server): boolean {
    if (!isServer(server)) return false;
    return validTiersByServer.get(server)?.has(tier) ?? false;
}

export function isCompareTierSupportedByServer(tier: number, server: Server): boolean {
    if (!isServer(server)) return false;
    return compareTiersByServer.get(server)?.has(tier) ?? false;
}

// 不带“线/榜”后缀也可直接触发的历史别名
const bareDirectTierAliases: Record<string, number> = {
    前十: 10,
    前二十: 20,
    千五: 1500,
    k: 1000,
    k5: 1500,
};

// 仅带“线/榜”后缀时才触发的别名，避免群聊中单独发“十”“百”“w”等误触发
const lineSuffixTierAliases: Record<string, number> = {
    十: 10,
    s: 10,
    二十: 20,
    三十: 30,
    四十: 40,
    五十: 50,
    百: 100,
    一百: 100,
    b: 100,
    二百: 200,
    两百: 200,
    三百: 300,
    四百: 400,
    五百: 500,
    千: 1000,
    干: 1000,
    一千: 1000,
    一千五: 1500,
    一千五百: 1500,
    千五百: 1500,
    二千: 2000,
    两千: 2000,
    '2千': 2000,
    三千: 3000,
    '3千': 3000,
    四千: 4000,
    '4千': 4000,
    五千: 5000,
    '5千': 5000,
    万: 10000,
    一万: 10000,
    '1万': 10000,
    w: 10000,
    二万: 20000,
    两万: 20000,
    '2万': 20000,
    三万: 30000,
    '3万': 30000,
    四万: 40000,
    '4万': 40000,
    五万: 50000,
    '5万': 50000,
};

function parseDirectTierToken(token: string): number | undefined {
    if (!token) return undefined;
    const hasLineSuffix = token.length > 1 && (token.endsWith('线') || token.endsWith('榜'));
    const core = hasLineSuffix ? token.slice(0, -1) : token;
    if (!core) return undefined;
    const lower = core.toLowerCase();

    if (Object.prototype.hasOwnProperty.call(bareDirectTierAliases, lower)) {
        return bareDirectTierAliases[lower];
    }
    if (hasLineSuffix && Object.prototype.hasOwnProperty.call(lineSuffixTierAliases, lower)) {
        return lineSuffixTierAliases[lower];
    }

    const parsed = parseTierInput(core, {
        allowTPrefix: true,
        allowNonPositive: false,
        rejectLeadingZero: true,
    });
    if (parsed !== undefined && isKnownCutoffTier(parsed)) {
        return parsed;
    }
    return undefined;
}

function splitGluedTierAndServer(token: string): { tier: number; server: Server } | undefined {
    const lower = token.toLowerCase();
    for (const alias of strictServerAliases) {
        if (lower.length <= alias.length) continue;
        if (lower.startsWith(alias)) {
            const tier = parseDirectTierToken(token.slice(alias.length));
            const server = getStrictServerByName(alias);
            if (tier !== undefined && server !== undefined) return { tier, server };
        }
        if (lower.endsWith(alias)) {
            const tier = parseDirectTierToken(token.slice(0, token.length - alias.length));
            const server = getStrictServerByName(alias);
            if (tier !== undefined && server !== undefined) return { tier, server };
        }
    }
    return undefined;
}

function parseNoSpaceEventId(token: string): number | undefined {
    if (!/^[1-9]\d{0,3}$/.test(token)) return undefined;
    const id = Number(token);
    return id >= 1 && id <= MAX_NOSPACE_EVENT_ID ? id : undefined;
}

function parseCompareItem(token: string): { normalized: string; tier?: number } | undefined {
    if (parseNoSpaceEventId(token) !== undefined) {
        return { normalized: token };
    }
    const match = /^([1-9]\d{0,3})t(.+)$/i.exec(token);
    if (!match) return undefined;
    const tier = parseTierInput(match[2], {
        allowTPrefix: false,
        allowNonPositive: false,
        rejectLeadingZero: true,
    });
    if (tier === undefined || tier === 10 || !isKnownCutoffTier(tier)) return undefined;
    return { normalized: `${match[1]}t${tier}`, tier };
}

interface Token {
    value: string;
    quoted: boolean;
}

function tokenize(input: string): Token[] | undefined {
    const tokens: Token[] = [];
    let i = 0;
    const len = input.length;
    while (i < len) {
        while (i < len && /\s/.test(input[i])) i++;
        if (i >= len) break;
        const ch = input[i];
        if (ch === '\'' || ch === '"') {
            const quote = ch;
            i++;
            const start = i;
            while (i < len && input[i] !== quote) i++;
            if (i >= len) return undefined;
            const value = input.slice(start, i);
            i++;
            if (i < len && !/\s/.test(input[i])) return undefined;
            tokens.push({ value, quoted: true });
        } else {
            const start = i;
            while (i < len && !/\s/.test(input[i])) {
                if (input[i] === '\'' || input[i] === '"') return undefined;
                i++;
            }
            tokens.push({ value: input.slice(start, i), quoted: false });
        }
    }
    return tokens;
}

/**
 * 解析 noSpace 模式下的免前缀查档线消息（如 `1b`、`100 jp`、`1b 332 jp`、`1k -c 305t1k 302`）。
 * 只要档线不存在或包含任何无法识别/非法的参数，均返回 undefined，由调用方静默放行。
 */
export function parseNoSpaceCutoffShortcut(rawContent: string): NoSpaceCutoffShortcut | undefined {
    if (typeof rawContent !== 'string') return undefined;
    const trimmed = rawContent.trim();
    if (!trimmed || /[\r\n<>]/.test(trimmed)) return undefined;

    const tokens = tokenize(trimmed);
    if (!tokens || !tokens.length) return undefined;

    let tier: number | undefined;
    let eventId: number | undefined;
    let server: Server | undefined;
    let compareItems: string[] | undefined;
    const compareTiers: number[] = [];
    let memorial: boolean | undefined;
    let latestPlayerData: boolean | undefined;

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.quoted) return undefined;
        const val = token.value;
        const low = val.toLowerCase();

        if (low === '-m' || low === '--memorial') {
            if (memorial) return undefined;
            memorial = true;
            continue;
        }
        if (low === '-u' || low === '--latest-player-data') {
            if (latestPlayerData) return undefined;
            latestPlayerData = true;
            continue;
        }
        if (low === '-c') {
            if (compareItems !== undefined || i + 1 >= tokens.length) return undefined;
            compareItems = [];
            const nextToken = tokens[i + 1];
            if (nextToken.quoted) {
                i++;
                const parts = nextToken.value.trim().split(/\s+/).filter(Boolean);
                if (!parts.length) return undefined;
                for (const part of parts) {
                    const parsed = parseCompareItem(part);
                    if (!parsed) return undefined;
                    compareItems.push(parsed.normalized);
                    if (parsed.tier !== undefined) compareTiers.push(parsed.tier);
                }
                continue;
            }
            while (i + 1 < tokens.length) {
                const candidate = tokens[i + 1];
                if (candidate.quoted) return undefined;
                const parsed = parseCompareItem(candidate.value);
                if (!parsed) break;
                compareItems.push(parsed.normalized);
                if (parsed.tier !== undefined) compareTiers.push(parsed.tier);
                i++;
            }
            if (!compareItems.length) return undefined;
            continue;
        }
        if (val.startsWith('-')) return undefined;

        const strictServer = getStrictServerByName(val);
        if (strictServer !== undefined) {
            if (server !== undefined) return undefined;
            server = strictServer;
            continue;
        }

        if (tier === undefined) {
            const directTier = parseDirectTierToken(val);
            if (directTier !== undefined) {
                tier = directTier;
                continue;
            }
            if (server === undefined) {
                const glued = splitGluedTierAndServer(val);
                if (glued) {
                    tier = glued.tier;
                    server = glued.server;
                    continue;
                }
            }
            return undefined;
        }

        if (eventId === undefined && compareItems === undefined) {
            const parsedEventId = parseNoSpaceEventId(val);
            if (parsedEventId !== undefined) {
                eventId = parsedEventId;
                continue;
            }
        }

        return undefined;
    }

    if (tier === undefined) return undefined;
    if ((memorial || latestPlayerData) && tier !== 10) return undefined;
    if (compareItems !== undefined && tier === 10) return undefined;

    return {
        tier,
        ...(eventId !== undefined ? { eventId } : {}),
        ...(server !== undefined ? { server } : {}),
        ...(compareItems !== undefined ? { compare: compareItems.join(' ') } : {}),
        compareTiers,
        ...(memorial ? { memorial: true } : {}),
        ...(latestPlayerData ? { latestPlayerData: true } : {}),
    };
}

export function formatNoSpaceCutoffCommand(shortcut: NoSpaceCutoffShortcut): string {
    const parts = ['ycx', String(shortcut.tier)];
    if (shortcut.eventId !== undefined) parts.push(String(shortcut.eventId));
    if (shortcut.server !== undefined) parts.push(Server[shortcut.server]);
    if (shortcut.memorial) parts.push('--memorial');
    if (shortcut.latestPlayerData) parts.push('--latest-player-data');
    if (shortcut.compare) parts.push('-c', shortcut.compare);
    return parts.join(' ');
}
