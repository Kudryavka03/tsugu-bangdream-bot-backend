import { Canvas, loadImage } from 'skia-canvas';
import svg2img from 'svg2img';
import { Bestdoriurl } from '@/config';
import { callAPIAndCacheResponse } from '@/api/getApi';
import { downloadFileCache } from '@/api/downloadFileCache';
import { assetErrorImageBuffer } from '@/image/utils';
import { Server, serverList } from '@/types/Server';

export interface ResourceMainAPIOverride {
    songs?: Record<string, any>;
    degrees?: Record<string, any>;
    deco?: Record<string, any>;
    items?: Record<string, any>;
    areaItems?: Record<string, any>;
    comics?: Record<string, any>;
    cards?: Record<string, any>;
    costumes?: Record<string, any>;
    characters?: Record<string, any>;
    bands?: Record<string, any>;
    singer?: Record<string, any>;
    events?: Record<string, any>;
    gacha?: Record<string, any>;
    loginCampaigns?: Record<string, any>;
}

export interface ResourceFetchDeps {
    downloadFileCache?: (url: string, ignoreErr?: boolean) => Promise<Buffer>;
    downloadFile?: (url: string, ignoreErr?: boolean, overwrite?: boolean, retryCount?: number) => Promise<Buffer>;
    callAPIAndCacheResponse?: (
        url: string,
        cacheTime?: number,
        retryCount?: number,
        isForceUseCache?: boolean,
        rtLevel?: number,
    ) => Promise<any>;
    mainAPI?: ResourceMainAPIOverride;
    getEventDetail?: (eventId: number, useCache?: boolean) => Promise<any>;
    getCostumeDetail?: (costumeId: number) => Promise<any>;
}

export type ExclusionReason = 'stamp' | 'audio' | 'video';

export type ExplorerExclusionResult =
    | { excluded: true; reason: ExclusionReason }
    | { excluded: false };

export type SanitizedExplorerPath =
    | { ok: true; path: string; serverFromUrl?: Server; fileName?: string; dirPath: string }
    | { ok: false; error: string };

export interface ExplorerChildEntry {
    name: string;
    path: string;
    kind: 'dir' | 'leaf';
    leafCount: number;
    fileCount?: number;
}

export type ExplorerInspectResult =
    | { kind: 'dir'; path: string; children: ExplorerChildEntry[]; totalLeaves: number }
    | { kind: 'leaf'; path: string; files: string[] }
    | { kind: 'missing'; path: string };

export interface ExplorerLeafMatch {
    path: string;
    fileCount: number;
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const GIF87A_SIGNATURE = Buffer.from('GIF87a', 'ascii');
const GIF89A_SIGNATURE = Buffer.from('GIF89a', 'ascii');
const RIFF_SIGNATURE = Buffer.from('RIFF', 'ascii');
const WEBP_SIGNATURE = Buffer.from('WEBP', 'ascii');

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.acb', '.awb', '.flac', '.aac'];
const VIDEO_EXTENSIONS = ['.mp4', '.usm', '.webm', '.mov'];

const EXCLUDED_STAMP_TOP_DIRS = new Set(['stamp', 'changedstamp']);
const EXCLUDED_AUDIO_TOP_DIRS = new Set(['sound', 'april2020sound']);
const EXCLUDED_VIDEO_TOP_DIRS = new Set(['movie']);

export const NON_PNG_TOP_DIRS = new Set([
    'musicscore',
    'scenario',
    'live2d',
    'star3d',
    'actionset',
    'genericanimation',
    'nfomasterdata',
    'character_profile_data',
    'specialtraining',
    'april2020',
    'birthdayintroduction2021',
    'newsituationintroduction',
]);

const VALID_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const SERVER_NAME_MAP: Record<string, Server> = {
    jp: Server.jp,
    en: Server.en,
    tw: Server.tw,
    cn: Server.cn,
    kr: Server.kr,
};

const EXPLORER_CACHE_TTL_MS = 10 * 60 * 1000;
const explorerInfoCache = new Map<Server, { data: Record<string, any>; expiresAt: number }>();
const explorerInfoPending = new Map<Server, Promise<Record<string, any> | null>>();
const explorerDirCache = new Map<string, { files: string[]; expiresAt: number }>();
const explorerDirPending = new Map<string, Promise<string[] | null>>();

export function clearResourceExplorerCache(): void {
    explorerInfoCache.clear();
    explorerInfoPending.clear();
    explorerDirCache.clear();
    explorerDirPending.clear();
}

export function isExcludedExplorerPath(normalizedPath: string): ExplorerExclusionResult {
    const clean = (normalizedPath ?? '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!clean) return { excluded: false };

    const segments = clean.split('/').filter(Boolean);
    const first = segments[0] ?? '';

    if (EXCLUDED_STAMP_TOP_DIRS.has(first) || /^animestamp_/i.test(first)) {
        return { excluded: true, reason: 'stamp' };
    }
    if (EXCLUDED_AUDIO_TOP_DIRS.has(first)) {
        return { excluded: true, reason: 'audio' };
    }
    if (EXCLUDED_VIDEO_TOP_DIRS.has(first)) {
        return { excluded: true, reason: 'video' };
    }

    const last = segments[segments.length - 1] ?? '';
    for (const ext of AUDIO_EXTENSIONS) {
        if (last.endsWith(ext)) {
            return { excluded: true, reason: 'audio' };
        }
    }
    for (const ext of VIDEO_EXTENSIONS) {
        if (last.endsWith(ext)) {
            return { excluded: true, reason: 'video' };
        }
    }

    return { excluded: false };
}

export function isNonPngExplorerPath(normalizedPath: string): boolean {
    const clean = (normalizedPath ?? '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!clean) return false;
    const segments = clean.split('/').filter(Boolean);
    const first = segments[0] ?? '';
    if (NON_PNG_TOP_DIRS.has(first)) return true;
    if (segments[0] === 'sdchara' && segments[1] === 'builddata') return true;
    return false;
}

export function sanitizeExplorerPath(rawPath: string): SanitizedExplorerPath {
    let input = (rawPath ?? '').trim();
    if (!input) {
        return { ok: true, path: '', dirPath: '' };
    }

    if (input.includes('\\') || input.includes('?') || input.includes('#') || input.includes('%')) {
        return { ok: false, error: '错误: 非法的资源路径' };
    }
    if (/[\x00-\x1f\x7f]/.test(input)) {
        return { ok: false, error: '错误: 非法的资源路径' };
    }

    // Strip optional bestdori URL prefix
    input = input.replace(/^https?:\/\/(?:www\.)?bestdori\.com\//i, '');
    input = input.replace(/^bestdori\.com\//i, '');
    input = input.replace(/^\/+|\/+$/g, '');

    let serverFromUrl: Server | undefined;
    const assetsMatch = input.match(/^assets\/(jp|en|tw|cn|kr)(?:\/(.*))?$/i);
    if (assetsMatch) {
        serverFromUrl = SERVER_NAME_MAP[assetsMatch[1].toLowerCase()];
        input = (assetsMatch[2] ?? '').replace(/^\/+|\/+$/g, '');
    }

    if (!input) {
        return { ok: true, path: '', serverFromUrl, dirPath: '' };
    }

    const rawSegments = input.split('/');
    const segments: string[] = [];
    for (const seg of rawSegments) {
        if (!seg || seg === '.' || seg === '..') {
            return { ok: false, error: '错误: 非法的资源路径' };
        }
        if (!VALID_SEGMENT_RE.test(seg)) {
            return { ok: false, error: '错误: 非法的资源路径' };
        }
        segments.push(seg);
    }

    const last = segments[segments.length - 1];
    const hasExtension = /\.[a-z0-9]{1,8}$/i.test(last);

    if (hasExtension) {
        if (segments.length < 2) {
            return { ok: false, error: '错误: 非法的资源路径' };
        }
        const dirSegments = segments.slice(0, -1);
        const parentIdx = dirSegments.length - 1;
        if (/_rip$/i.test(dirSegments[parentIdx])) {
            dirSegments[parentIdx] = dirSegments[parentIdx].slice(0, -4);
            if (!dirSegments[parentIdx]) {
                return { ok: false, error: '错误: 非法的资源路径' };
            }
        }
        const dirPath = dirSegments.join('/');
        return {
            ok: true,
            path: `${dirPath}/${last}`,
            dirPath,
            fileName: last,
            serverFromUrl,
        };
    }

    // Directory path: strip trailing _rip if pasted directly
    const lastIdx = segments.length - 1;
    if (/_rip$/i.test(segments[lastIdx])) {
        segments[lastIdx] = segments[lastIdx].slice(0, -4);
        if (!segments[lastIdx]) {
            return { ok: false, error: '错误: 非法的资源路径' };
        }
    }
    const dirPath = segments.join('/');
    return {
        ok: true,
        path: dirPath,
        dirPath,
        serverFromUrl,
    };
}

export async function getExplorerInfo(
    server: Server,
    deps?: ResourceFetchDeps,
): Promise<Record<string, any> | null> {
    const useCache = !deps?.callAPIAndCacheResponse;
    const now = Date.now();
    if (useCache) {
        const cached = explorerInfoCache.get(server);
        if (cached && cached.expiresAt > now) {
            return cached.data;
        }
        const pending = explorerInfoPending.get(server);
        if (pending) {
            return pending;
        }
    }

    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const url = `${Bestdoriurl}/api/explorer/${Server[server]}/assets/_info.json`;
    const task = (async () => {
        try {
            const data = await fetchApi(url, 600, 1, false, 1);
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                return null;
            }
            if (useCache) {
                explorerInfoCache.set(server, {
                    data: data as Record<string, any>,
                    expiresAt: Date.now() + EXPLORER_CACHE_TTL_MS,
                });
            }
            return data as Record<string, any>;
        } catch {
            return null;
        } finally {
            if (useCache && explorerInfoPending.get(server) === task) {
                explorerInfoPending.delete(server);
            }
        }
    })();

    if (useCache) {
        explorerInfoPending.set(server, task);
    }
    return task;
}

export async function getExplorerDirFiles(
    server: Server,
    dirPath: string,
    deps?: ResourceFetchDeps,
): Promise<string[] | null> {
    const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
    if (!cleanDir) return null;
    if (isExcludedExplorerPath(cleanDir).excluded) return null;

    const useCache = !deps?.callAPIAndCacheResponse;
    const cacheKey = `${Server[server]}:${cleanDir}`;
    const now = Date.now();
    if (useCache) {
        const cached = explorerDirCache.get(cacheKey);
        if (cached && cached.expiresAt > now) {
            return cached.files;
        }
        const pending = explorerDirPending.get(cacheKey);
        if (pending) {
            return pending;
        }
    }

    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const url = `${Bestdoriurl}/api/explorer/${Server[server]}/assets/${cleanDir}.json`;
    const task = (async () => {
        try {
            const data = await fetchApi(url, 600, 1, false, 1);
            if (!Array.isArray(data)) {
                return null;
            }
            const files = data
                .filter((item): item is string => typeof item === 'string' && /\.png$/i.test(item))
                .sort((a, b) => a.localeCompare(b, 'en'));
            if (useCache) {
                explorerDirCache.set(cacheKey, {
                    files,
                    expiresAt: Date.now() + EXPLORER_CACHE_TTL_MS,
                });
            }
            return files;
        } catch {
            return null;
        } finally {
            if (useCache && explorerDirPending.get(cacheKey) === task) {
                explorerDirPending.delete(cacheKey);
            }
        }
    })();

    if (useCache) {
        explorerDirPending.set(cacheKey, task);
    }
    return task;
}

function countValidLeaves(node: any, currentPath: string): number {
    if (isExcludedExplorerPath(currentPath).excluded || isNonPngExplorerPath(currentPath)) {
        return 0;
    }
    if (typeof node === 'number') {
        return node > 0 ? 1 : 0;
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
        return 0;
    }
    let total = 0;
    for (const [key, val] of Object.entries(node)) {
        const childPath = currentPath ? `${currentPath}/${key}` : key;
        total += countValidLeaves(val, childPath);
    }
    return total;
}

function findNodeCaseInsensitive(tree: Record<string, any>, segments: string[]): { node: any; actualPath: string } | null {
    let current: any = tree;
    const actualSegments: string[] = [];
    for (const seg of segments) {
        if (!current || typeof current !== 'object' || Array.isArray(current)) {
            return null;
        }
        if (Object.prototype.hasOwnProperty.call(current, seg)) {
            current = current[seg];
            actualSegments.push(seg);
            continue;
        }
        const lower = seg.toLowerCase();
        const foundKey = Object.keys(current).find(k => k.toLowerCase() === lower);
        if (!foundKey) {
            return null;
        }
        current = current[foundKey];
        actualSegments.push(foundKey);
    }
    return { node: current, actualPath: actualSegments.join('/') };
}

export async function inspectExplorerNode(
    server: Server,
    dirPath: string,
    deps?: ResourceFetchDeps,
): Promise<ExplorerInspectResult> {
    const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
    const info = await getExplorerInfo(server, deps);
    if (!info) {
        return { kind: 'missing', path: cleanDir };
    }

    let targetNode: any = info;
    let actualPath = '';
    if (cleanDir) {
        const found = findNodeCaseInsensitive(info, cleanDir.split('/'));
        if (!found) {
            return { kind: 'missing', path: cleanDir };
        }
        targetNode = found.node;
        actualPath = found.actualPath;
    }

    if (typeof targetNode === 'number') {
        if (targetNode <= 0) {
            return { kind: 'leaf', path: actualPath, files: [] };
        }
        const files = await getExplorerDirFiles(server, actualPath, deps);
        return { kind: 'leaf', path: actualPath, files: files ?? [] };
    }

    if (!targetNode || typeof targetNode !== 'object' || Array.isArray(targetNode)) {
        return { kind: 'missing', path: actualPath || cleanDir };
    }

    const children: ExplorerChildEntry[] = [];
    let totalLeaves = 0;
    for (const [key, val] of Object.entries(targetNode)) {
        const childPath = actualPath ? `${actualPath}/${key}` : key;
        if (isExcludedExplorerPath(childPath).excluded || isNonPngExplorerPath(childPath)) {
            continue;
        }
        if (typeof val === 'number') {
            if (val <= 0) continue;
            children.push({
                name: key,
                path: childPath,
                kind: 'leaf',
                leafCount: 1,
                fileCount: val,
            });
            totalLeaves += 1;
        } else if (val && typeof val === 'object' && !Array.isArray(val)) {
            const leafCount = countValidLeaves(val, childPath);
            if (leafCount <= 0) continue;
            children.push({
                name: key,
                path: childPath,
                kind: 'dir',
                leafCount,
            });
            totalLeaves += leafCount;
        }
    }

    children.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return { kind: 'dir', path: actualPath, children, totalLeaves };
}

function collectLeaves(node: any, currentPath: string, out: ExplorerLeafMatch[]): void {
    if (isExcludedExplorerPath(currentPath).excluded || isNonPngExplorerPath(currentPath)) {
        return;
    }
    if (typeof node === 'number') {
        if (node > 0) {
            out.push({ path: currentPath, fileCount: node });
        }
        return;
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
        return;
    }
    for (const [key, val] of Object.entries(node)) {
        const childPath = currentPath ? `${currentPath}/${key}` : key;
        collectLeaves(val, childPath, out);
    }
}

export async function searchExplorerLeaves(
    server: Server,
    keyword: string,
    prefixFilters?: string[],
    deps?: ResourceFetchDeps,
    maxResults = 200,
): Promise<ExplorerLeafMatch[]> {
    const info = await getExplorerInfo(server, deps);
    if (!info) return [];

    const allLeaves: ExplorerLeafMatch[] = [];
    if (prefixFilters && prefixFilters.length > 0) {
        for (const prefix of prefixFilters) {
            const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
            if (!cleanPrefix) continue;
            if (cleanPrefix.endsWith('_')) {
                const lowerPrefix = cleanPrefix.toLowerCase();
                for (const [key, val] of Object.entries(info)) {
                    if (key.toLowerCase().startsWith(lowerPrefix)) {
                        collectLeaves(val, key, allLeaves);
                    }
                }
            } else {
                const found = findNodeCaseInsensitive(info, cleanPrefix.split('/'));
                if (found) {
                    collectLeaves(found.node, found.actualPath, allLeaves);
                }
            }
        }
    } else {
        collectLeaves(info, '', allLeaves);
    }

    const deduped = new Map<string, ExplorerLeafMatch>();
    for (const leaf of allLeaves) {
        if (!deduped.has(leaf.path)) {
            deduped.set(leaf.path, leaf);
        }
    }

    const tokens = (keyword ?? '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);

    const matches: ExplorerLeafMatch[] = [];
    for (const leaf of deduped.values()) {
        if (tokens.length === 0) {
            matches.push(leaf);
            continue;
        }
        const lowerPath = leaf.path.toLowerCase();
        if (tokens.every(tok => lowerPath.includes(tok))) {
            matches.push(leaf);
        }
    }

    matches.sort((a, b) => {
        const aBase = a.path.split('/').pop()!.toLowerCase();
        const bBase = b.path.split('/').pop()!.toLowerCase();
        if (tokens.length === 1) {
            const t = tokens[0];
            const aExact = aBase === t ? 0 : (aBase.startsWith(t) ? 1 : (aBase.includes(t) ? 2 : 3));
            const bExact = bBase === t ? 0 : (bBase.startsWith(t) ? 1 : (bBase.includes(t) ? 2 : 3));
            if (aExact !== bExact) return aExact - bExact;
        }
        if (a.path.length !== b.path.length) return a.path.length - b.path.length;
        return a.path.localeCompare(b.path, 'en');
    });

    return matches.slice(0, maxResults);
}

export function buildExplorerAssetUrl(server: Server, dirPath: string, fileName: string): string {
    const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
    const cleanFile = fileName.replace(/^\/+/, '');
    return `${Bestdoriurl}/assets/${Server[server]}/${cleanDir}_rip/${cleanFile}`;
}

export function isPngBuffer(buffer: unknown): boolean {
    return Buffer.isBuffer(buffer)
        && buffer.length > PNG_SIGNATURE.length
        && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
        && (!assetErrorImageBuffer || !buffer.equals(assetErrorImageBuffer));
}

function isHtmlBuffer(buffer: Buffer): boolean {
    const head = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
    return head.startsWith('<!doctype') || head.startsWith('<html');
}

function isSvgBuffer(buffer: Buffer): boolean {
    const head = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
    return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

function isRasterNonPngBuffer(buffer: Buffer): boolean {
    if (buffer.length >= JPEG_SIGNATURE.length && buffer.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) {
        return true;
    }
    if (
        buffer.length >= 6
        && (buffer.subarray(0, 6).equals(GIF87A_SIGNATURE) || buffer.subarray(0, 6).equals(GIF89A_SIGNATURE))
    ) {
        return true;
    }
    if (
        buffer.length >= 12
        && buffer.subarray(0, 4).equals(RIFF_SIGNATURE)
        && buffer.subarray(8, 12).equals(WEBP_SIGNATURE)
    ) {
        return true;
    }
    return false;
}

function convertSvgToPng(svg: string, width = 512): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        svg2img(
            svg,
            { resvg: { fitTo: { mode: 'width', value: width } } },
            (error, buffer) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
            },
        );
    });
}

export async function ensurePngBuffer(raw: unknown): Promise<Buffer | null> {
    if (!Buffer.isBuffer(raw) || raw.length === 0) return null;
    const input = raw as Buffer;
    if (assetErrorImageBuffer && input.equals(assetErrorImageBuffer)) return null;
    if (isHtmlBuffer(input)) return null;

    if (isPngBuffer(input)) {
        return input;
    }

    if (isSvgBuffer(input)) {
        try {
            const converted = await convertSvgToPng(input.toString('utf8'), 512);
            return isPngBuffer(converted) ? converted : null;
        } catch {
            try {
                const img = await loadImage(input);
                if (img.width <= 0 || img.height <= 0) return null;
                const targetW = 512;
                const targetH = Math.max(1, Math.round((img.height * targetW) / img.width));
                const canvas = new Canvas(targetW, targetH);
                canvas.gpu = false;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, targetW, targetH);
                const buf = await canvas.toBuffer('png');
                return isPngBuffer(buf) ? buf : null;
            } catch {
                return null;
            }
        }
    }

    if (isRasterNonPngBuffer(input)) {
        try {
            const img = await loadImage(input);
            if (img.width <= 0 || img.height <= 0) return null;
            const canvas = new Canvas(img.width, img.height);
            canvas.gpu = false;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, img.width, img.height);
            const buf = await canvas.toBuffer('png');
            return isPngBuffer(buf) ? buf : null;
        } catch {
            return null;
        }
    }

    return null;
}

export async function fetchPngFromUrls(
    urls: string[],
    deps?: ResourceFetchDeps,
): Promise<Buffer | null> {
    const fetchFile = deps?.downloadFileCache ?? downloadFileCache;
    for (const url of urls) {
        if (!url || url.includes('undefined')) continue;
        try {
            const raw = await fetchFile(url, false);
            const png = await ensurePngBuffer(raw);
            if (png) {
                return png;
            }
        } catch {
            // Try next candidate URL.
        }
    }
    return null;
}

export function getAvailableExplorerServers(preferred?: Server, extraServers: Server[] = []): Server[] {
    const result: Server[] = [];
    const seen = new Set<Server>();
    for (const s of [...(preferred !== undefined ? [preferred] : []), ...extraServers, Server.jp, Server.cn, ...serverList]) {
        if (!seen.has(s)) {
            seen.add(s);
            result.push(s);
        }
    }
    return result;
}
