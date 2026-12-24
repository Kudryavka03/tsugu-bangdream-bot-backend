import * as path from 'path';
import { cacheRootPath } from '@/config';
import { getCacheDirectory, getFileNameFromUrl, resolveCachePath } from '@/api/utils';
import { download, fileExists, getPendingDownload } from '@/api/downloader';
import { Buffer } from 'buffer';
import { assetErrorImageBuffer } from '@/image/utils';
import { logger } from '@/logger';
import * as fs from 'fs';

import { LRUCacheNumber } from '@/LRUCache';

// 错误 URL 列表和错误缓存过期时间（定长防泄漏 + 持久化 HTML 404 负缓存避免重启后重复穿透 800ms+）
const errUrl = new LRUCacheNumber(1000);
const ERROR_CACHE_EXPIRY = 12 * 60 * 60 * 1000; // 半天
const htmlSignature = Buffer.from("<!DOCTYPE html>");
let negCacheLoaded = false;
let negCacheSaveTimer: ReturnType<typeof setTimeout> | null = null;
const persistedNegMap = new Map<string, number>();

function getNegCacheFilePath(): string {
  const root = cacheRootPath || path.resolve(process.cwd(), 'cache');
  return path.join(root, '_thumbs', 'neg_urls.json');
}

function ensureNegCacheLoaded(): void {
  if (negCacheLoaded) return;
  negCacheLoaded = true;
  try {
    const negCacheFilePath = getNegCacheFilePath();
    if (!fs.existsSync(negCacheFilePath)) return;
    const raw = JSON.parse(fs.readFileSync(negCacheFilePath, 'utf8'));
    const now = Date.now();
    if (raw && typeof raw === 'object') {
      for (const [u, ts] of Object.entries(raw)) {
        if (typeof ts === 'number' && now - ts < ERROR_CACHE_EXPIRY) {
          errUrl.set(u, ts);
          persistedNegMap.set(u, ts);
        }
      }
    }
  } catch {
    // ignore corrupt negative cache file
  }
}

function recordNegativeUrl(url: string, persistToDisk = false): void {
  const now = Date.now();
  errUrl.set(url, now);
  if (!persistToDisk) return;
  persistedNegMap.set(url, now);
  if (persistedNegMap.size > 1000) {
    const oldestKey = persistedNegMap.keys().next().value;
    if (oldestKey) persistedNegMap.delete(oldestKey);
  }
  if (!negCacheSaveTimer) {
    negCacheSaveTimer = setTimeout(() => {
      negCacheSaveTimer = null;
      const negCacheFilePath = getNegCacheFilePath();
      const nowFlush = Date.now();
      const obj: Record<string, number> = {};
      for (const [k, v] of persistedNegMap) {
        if (nowFlush - v < ERROR_CACHE_EXPIRY) obj[k] = v;
      }
      fs.promises
        .mkdir(path.dirname(negCacheFilePath), { recursive: true })
        .then(() => fs.promises.writeFile(negCacheFilePath, JSON.stringify(obj)))
        .catch(() => {});
    }, 200);
    negCacheSaveTimer.unref?.();
  }
}

export function isKnownNegativeUrl(url: string): boolean {
  ensureNegCacheLoaded();
  const lastErrAt = errUrl.get(url);
  return lastErrAt != null && Date.now() - lastErrAt < ERROR_CACHE_EXPIRY;
}

async function downloadFile(url: string, IgnoreErr: boolean = true, overwrite = false, retryCount = 1): Promise<Buffer> {
    ensureNegCacheLoaded();
    const currentTime = Date.now();
    if(url.includes('undefined')) {
      throw new Error("downloadFile: url.includes('undefined')");
    }

    const lastErrAt = errUrl.get(url);
    if (lastErrAt != null && currentTime - lastErrAt < ERROR_CACHE_EXPIRY) {
      if ((url.includes('.png') || url.includes('.svg')) && IgnoreErr) {
        return assetErrorImageBuffer;
      }
      throw new Error(`downloadFile: negative cache hit for "${url}"`);
    }

    const cacheTime = overwrite ? 0 : 1 / 0;
    const { dir: cacheDir, fileName, fullPath } = resolveCachePath(url);

    // 本地缓存直通快路径：省去多层 Promise 包装与重复 URL 解析
    if (!overwrite && fullPath && !getPendingDownload(url)) {
      try {
        const cachedData = await fs.promises.readFile(fullPath);
        if (cachedData.length >= htmlSignature.length && cachedData.subarray(0, htmlSignature.length).equals(htmlSignature)) {
          await fs.promises.unlink(fullPath).catch(() => {});
          recordNegativeUrl(url, true);
          if ((url.includes('.png') || url.includes('.svg')) && IgnoreErr) {
            return assetErrorImageBuffer;
          }
          throw new Error(`downloadFile: HTML response for "${url}"`);
        }
        return cachedData;
      } catch (err: any) {
        if (err?.code !== 'ENOENT') {
          if (err?.message?.startsWith('downloadFile: HTML response')) throw err;
        }
      }
    }

    var errInfo = null;
    for (let attempt = 0; attempt < retryCount; attempt++) {
      var data = null;
      
      if (attempt > 0) {
        logger(`downloader`, `Retrying download for "${url}" (attempt ${attempt + 1}/${retryCount})`);
      }
        try{
          data = await download(url, cacheDir, fileName, cacheTime);
        }
        catch(e){
          const isHtml = Boolean(e?.message?.includes('HTML'));
          const status = e?.response?.status;
          if (attempt === retryCount - 1 || isHtml) {
            if(isHtml) logger('downloadFile','HTML Detected. No need to download more for ' + url)
            data = null;
            errInfo = e;
            if (isHtml || status === 404) {
              recordNegativeUrl(url, true);
            } else if (url.includes('.png') || url.includes('.svg')) {
              recordNegativeUrl(url, false);
            }
            if ((url.includes('.png') || url.includes('.svg')) && IgnoreErr) {
              return assetErrorImageBuffer;
            }
            break;
          }
         continue;
        }

        if (data.length >= htmlSignature.length && data.subarray(0, htmlSignature.length).equals(htmlSignature)) {
          await fs.promises.unlink(path.join(cacheDir, fileName)).catch(() => {});
          logger("downloadFile","downloadFile: data.toString().startsWith(\"<!DOCTYPE html>\")");
          recordNegativeUrl(url, true);
          if ((url.includes('.png') || url.includes('.svg')) && IgnoreErr) {
            return assetErrorImageBuffer;
          }
          throw new Error(`downloadFile: HTML response for "${url}"`);
        }
        return data;
    }
    logger(`downloader`, `Failed to download file from "${url}".`);
    throw errInfo;
  
}
export async function tryReadLocalCache(url: string): Promise<Buffer | null> {
  ensureNegCacheLoaded();
  if (!url || url.includes('undefined') || getPendingDownload(url)) {
    return null;
  }
  const { fullPath } = resolveCachePath(url);
  if (!fullPath) {
    return null;
  }
  try {
    const cachedData = await fs.promises.readFile(fullPath);
    if (cachedData.length >= htmlSignature.length && cachedData.subarray(0, htmlSignature.length).equals(htmlSignature)) {
      await fs.promises.unlink(fullPath).catch(() => {});
      recordNegativeUrl(url, true);
      return null;
    }
    return cachedData;
  } catch {
    return null;
  }
}

export async function existLocalCache(url: string[]): Promise<string | null> {
  for (const u of url) {
    if (u.includes('undefined')) continue;
    const { fullPath } = resolveCachePath(u);
    if (fullPath && await fileExists(fullPath)) return u;
  }
  return null;
}
export { downloadFile };
