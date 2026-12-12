import { cacheRootPath } from '@/config';
import * as path from 'path';

export interface ResolvedCachePath {
    dir: string;
    fileName: string;
    fullPath: string;
}

const MAX_URL_PATH_CACHE = 4000;
const urlPathCache = new Map<string, ResolvedCachePath>();
const illegalCharsRegex = /[/?<>:*|"]/g;

export function resolveCachePath(url: string): ResolvedCachePath {
    const root = cacheRootPath || '';
    const cacheKey = `${root}|${url}`;
    const hit = urlPathCache.get(cacheKey);
    if (hit) return hit;

    const urlObj = new URL(url);
    let pathname = urlObj.pathname;
    let fileName = path.win32.basename(pathname);

    if (fileName.indexOf('.') !== -1) {
        pathname = path.win32.dirname(pathname);
    }

    const queryStringIndex = fileName.indexOf('?');
    if (queryStringIndex !== -1) {
        fileName = fileName.slice(0, queryStringIndex);
    }
    if (path.win32.extname(fileName) === '') {
        fileName += '.json';
    }

    // Keep the Windows directory layout so existing caches work on every platform.
    const cacheDir = path.win32.join(urlObj.host, pathname, urlObj.search)
        .replace(illegalCharsRegex, '_')
        .replace(/\\/g, path.sep);
    const dir = path.join(root, cacheDir);
    const resolved: ResolvedCachePath = {
        dir,
        fileName,
        fullPath: path.join(dir, fileName),
    };

    if (urlPathCache.size >= MAX_URL_PATH_CACHE) {
        const oldestKey = urlPathCache.keys().next().value;
        if (oldestKey !== undefined) urlPathCache.delete(oldestKey);
    }
    urlPathCache.set(cacheKey, resolved);
    return resolved;
}

export function getCacheDirectory(url: string): string {
    return resolveCachePath(url).dir;
}

export function getFileNameFromUrl(url: string): string {
    return resolveCachePath(url).fileName;
}
export function arraysEqual(a, b) {
    if (a === b) return true;
    if (a == null || b == null) return false;
    if (a.length !== b.length) return false;

    for (let i = 0; i < a.length; ++i) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}
