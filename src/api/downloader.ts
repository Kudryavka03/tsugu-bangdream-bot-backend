import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import { logger } from '@/logger';
import { LRUCacheAny } from '@/LRUCache';

export const sharedHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 20_000,
  timeout: 55_000,
  maxSockets: 64,
  maxFreeSockets: 16,
});

export const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 20_000,
  timeout: 55_000,
  maxSockets: 64,
  maxFreeSockets: 16,
});

export function isStaleKeepAliveSocketError(err: any): boolean {
  if (!err || err.response) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ERR_SOCKET_CLOSED' || code === 'ECONNABORTED') {
    // Do not auto-retry explicit axios request timeouts (ECONNABORTED with "timeout of ...")
    if (code === 'ECONNABORTED' && /timeout/i.test(String(err.message || ''))) return false;
    return true;
  }
  return /socket hang up|ECONNRESET|EPIPE|connection reset/i.test(String(err.message || ''));
}

/**
 * Executes an idempotent GET with pooled keep-alive agents and performs one immediate
 * retry on stale pooled-socket disconnects (`ECONNRESET` / `socket hang up` / `EPIPE`).
 */
export async function axiosGetWithKeepAliveRetry<T = any>(
  url: string,
  config: AxiosRequestConfig = {},
): Promise<AxiosResponse<T>> {
  try {
    return await axios.get<T>(url, config);
  } catch (err) {
    if (!isStaleKeepAliveSocketError(err)) throw err;
    return await axios.get<T>(url, config);
  }
}

const pendingDownloads = new Map<string, Promise<Buffer>>();
const pendingApiRequests = new Map<string, Promise<any>>();
const pendingLocalJsonReads = new Map<string, Promise<{ exists: boolean; data: any | null }>>();
const knownDirectories = new Set<string>();
const diskWriteQueues = new Map<string, Promise<void>>();
const fullSyncTimestamps = new Map<string, number>();
const incrementalWrittenPaths = new Set<string>();
let cnCutoffForceFullAfterMs = 0;
const htmlSignature = Buffer.from("<!DOCTYPE html>");

const CN_CUTOFF_PATH_REGEX = /^\/api\/(?:(?:bandori\/)?tracker\/(?:data|topdata)|eventtop\/data)$/i;
const CN_CUTOFF_CACHE_PATH_REGEX = /(?:^|[\\/])api[\\/](?:(?:bandori[\\/])?tracker[\\/](?:data|topdata)|eventtop[\\/]data)[\\/][^\\/]*(?:_|&)server=3(?:&|[\\/]|$)/i;

export function isCnCutoffApiUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('server') === '3' && CN_CUTOFF_PATH_REGEX.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isCnCutoffCacheFilePath(cacheFilePath: string): boolean {
  return CN_CUTOFF_CACHE_PATH_REGEX.test(cacheFilePath);
}

export function getCnCutoffForceFullAfterMs(): number {
  return cnCutoffForceFullAfterMs;
}

export function markCnCutoffFullRefresh(timestampMs: number = Date.now()): {
  evictedMemoryEntries: number;
  clearedFullSyncEntries: number;
  floorMs: number;
} {
  cnCutoffForceFullAfterMs = Math.max(cnCutoffForceFullAfterMs, timestampMs);
  const evictedMemoryEntries = memoryCache.deleteWhere(
    key => typeof key === 'string' && isCnCutoffCacheFilePath(key),
  );
  let clearedFullSyncEntries = 0;
  for (const key of Array.from(fullSyncTimestamps.keys())) {
    if (isCnCutoffCacheFilePath(key)) {
      // Keep the key mapped to 0 so an in-flight incremental disk write cannot fall back to stat.mtimeMs.
      fullSyncTimestamps.set(key, 0);
      clearedFullSyncEntries++;
    }
  }
  return {
    evictedMemoryEntries,
    clearedFullSyncEntries,
    floorMs: cnCutoffForceFullAfterMs,
  };
}

export function needsCnFullRefreshForUrl(url: string, cacheFilePath?: string): boolean {
  if (cnCutoffForceFullAfterMs <= 0 || !isCnCutoffApiUrl(url)) {
    return false;
  }
  if (cacheFilePath) {
    return (fullSyncTimestamps.get(cacheFilePath) ?? 0) < cnCutoffForceFullAfterMs;
  }
  return true;
}

export function resetCnCutoffForceFullForTest(): void {
  cnCutoffForceFullAfterMs = 0;
  incrementalWrittenPaths.clear();
  fullSyncTimestamps.clear();
  memoryCache.clear();
}
const resDebug = false
const apiDebug = false
export const showDownloadLog = false
export function getPD_Size(){
  return 'pendingDownloads Size: '+ `${pendingDownloads.size}`
}
export function getPendingDownload(url: string): Promise<Buffer> | undefined {
  return pendingDownloads.get(url);
}
export function getPendingApiRequest(url: string): Promise<any> | undefined {
  return pendingApiRequests.get(url);
}
export function getPendingApiSize(): number {
  return pendingApiRequests.size;
}
export function getPendingLocalJsonReadSize(): number {
  return pendingLocalJsonReads.size;
}
export function getApiDataCacheSize(){
    return memoryCache.getCacheSize()
}

export async function download(   // GPT写的
  url: string,
  directory?: string,
  fileName?: string,
  cacheTime = 0,
  isApiRequest = false
): Promise<Buffer> {
  //
  if (pendingDownloads.has(url)) {
    if (showDownloadLog)
      logger("download", `Duplicate request detected, waiting: ${url}`);
    return pendingDownloads.get(url)!;
  }

  const task = (async () => {
    await Promise.resolve(); // 保持 async tick 展开

    // ========== 1. 本地缓存直接读取（省去同步 fs.existsSync 系统调用） ==========
    const cachePath = directory && fileName ? path.join(directory, fileName) : null;

    if (cachePath) {
      try {
        const cachedBuffer = await fs.promises.readFile(cachePath);
        if (showDownloadLog) logger("download", `Match Cache! ${url}`);
        return cachedBuffer;
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
      }
    }

    if (directory && fileName) {
      await createDirIfNonExist(directory);
    }

    // ========== 2. 发请求（最小 catch 单元） ==========
    logger("download", `Start download for ${url}.`);
    const response = await axiosGetWithKeepAliveRetry(url, {
        responseType: "arraybuffer",
        httpAgent: sharedHttpAgent,
        httpsAgent: sharedHttpsAgent,
      })
      .catch(async (err) => {
        // 只处理 304，其他错误让外层 catch
        if (err?.response?.status === 304 && cachePath) {
          return { data: await loadFile(cachePath) };
        }
        throw err; // 交给最外层 catch
      });

    const fileBuffer = Buffer.from(response.data);

    // ========== 3. 写入缓存（最小 catch 单元） ==========
    if (cachePath) {
      if (resDebug) console.trace()
      if (fileBuffer.length < htmlSignature.length || !fileBuffer.subarray(0, htmlSignature.length).equals(htmlSignature)) {
        await fs.promises
          .writeFile(cachePath, fileBuffer)
          .catch(() => {}); // 写失败不影响主流程
        logger("download", `Download finish and cache for ${url}.`);
        return fileBuffer;
      }
    }
    throw new Error('IS HTML!!!')
  })()
    .catch((e) => {
      // ========= 最外层 catch，收拢全部错误 ==========
      if (url.endsWith(".png")) {
        throw e;
      } else {
        throw new Error(
          `Failed to download file from "${url}". Error: ${e.message}`
        );
      }
    })
    .finally(() => {
      const ok = pendingDownloads.delete(url);
      if (!ok)
        logger("download", `Delete Task Failed for ${url}? ${ok}!!!`);
    });

  pendingDownloads.set(url, task);
  return task;
}


export async function download2(url: string, directory?: string, fileName?: string, cacheTime = 0, isApiRequest = false): Promise<Buffer> {
  if (resDebug) console.trace()
  if (pendingDownloads.has(url)) {
    if(showDownloadLog) logger('download', `Duplicate request detected, waiting for ongoing download: ${url}`);// 重复的文件下载缓存
    return pendingDownloads.get(url)!;
  }
  const task = (async () => {
    await Promise.resolve();
  if (directory != undefined && fileName != undefined) {
    createDirIfNonExist(directory);
  }
  if (resDebug)console.trace()
  try {
    let eTag: string | undefined;
    const cacheFilePath = path.join(directory || '', `${fileName || ''}`);
    if (fileName && directory) {
        //var ts1 = Date.now()
        //const exists = await callWorker<boolean>('exist',cacheFilePath);
        const exists = await fileExists(cacheFilePath);
        //var ts2 = Date.now()
        //console.log("存在读取用时：" + (ts2-ts1))
        if (exists){
          if(showDownloadLog) logger('download',`Match Cache! ${url}`)
          if(resDebug) console.trace()
          var r = await loadFile(cacheFilePath)
          return  r
        }
      
    }
    const headers = eTag ? { 'If-None-Match': eTag } : {};
    let response;
    try {
      logger('download',`Start download: ${url}`)
  //console.trace()
      response = await axios.get(url, { headers, responseType: 'arraybuffer' });
    } catch (error) {
      if (error.response && error.response.status === 304) {
        //console.log(`ETag matches for "${url}". Using cached file.`);
        const cachedData = await loadFile(cacheFilePath);
        return cachedData;
      } else {
        throw error;
      }
    }

    const fileBuffer = Buffer.from(response.data, 'binary');
    /*
    const newETag = response.headers.etag;
    if (newETag && directory && fileName) {
      fs.writeFileSync(path.join(directory, `${fileName}.etag`), newETag);
    }
    */

    if (directory && fileName) {
      await fs.promises.writeFile(path.join(directory, fileName), fileBuffer);
      // fs.writeFileSync(path.join(directory, fileName), fileBuffer); // 写入文件
    }
    //if(showDownloadLog) logger('download',`Download finish and cache for ${url}.`)
    logger('download',`Download finish and cache for ${url}.`)
    //console.log(`Downloaded file from "${url}"`);
    return fileBuffer;
  } catch (e) {
    if (url.includes('.png')) {
      throw e;
    } else {
      throw new Error(`Failed to download file from "${url}". Error: ${e.message}`);
    }
  }
  finally{
    const wasDeleted = pendingDownloads.delete(url); // 捕获返回值
    if (!wasDeleted) logger('download', `Delete Task Faild for ${url}? ${wasDeleted}!!!`); // 打印结果
  }
})();
pendingDownloads.set(url, task);
return task;
}


const memoryCache = new LRUCacheAny(800);

function readLocalCachedJson(cacheFilePath: string): Promise<{ exists: boolean; data: any | null }> {
  if (memoryCache.has(cacheFilePath)) {
    return Promise.resolve({ exists: true, data: memoryCache.get(cacheFilePath) });
  }
  const existing = pendingLocalJsonReads.get(cacheFilePath);
  if (existing) {
    return existing;
  }
  let task: Promise<{ exists: boolean; data: any | null }>;
  task = (async () => {
    let raw: string;
    try {
      raw = await fs.promises.readFile(cacheFilePath, 'utf-8');
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { exists: false, data: null };
      }
      throw err;
    }
    if (raw.length === 0) {
      return { exists: true, data: null };
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed) {
        memoryCache.set(cacheFilePath, parsed);
        return { exists: true, data: parsed };
      }
      return { exists: true, data: null };
    } catch {
      return { exists: true, data: null };
    }
  })().finally(() => {
    if (pendingLocalJsonReads.get(cacheFilePath) === task) {
      pendingLocalJsonReads.delete(cacheFilePath);
    }
  });
  pendingLocalJsonReads.set(cacheFilePath, task);
  return task;
}


export async function getJsonAndSave(
  url: string,
  directory?: string,
  fileName?: string,
  cacheTime = 0,
  isForceUseCache = true,
  rateLimitFn?: <T>(fn: () => Promise<T>) => Promise<T>,
  timeoutMs?: number,
): Promise<any> { // 在调用档线，基础等API数据的时候检查缓存是否过期才使用缓存
  // if (url.includes('312')) throw new Error("模拟错误返回")
  var invaildCacheData = false
  if (showDownloadLog) logger('getJsonAndSave', 'Start Get API: ' + url + ' isForceUseCache ' + isForceUseCache + ' cacheTime:' + cacheTime)
  if (apiDebug) console.trace()
  var existFiles = false

  const cacheFilePath = path.join(directory || '', `${fileName || ''}`);
  if (fileName && directory && isForceUseCache) {
    if (memoryCache.has(cacheFilePath)) {
      return memoryCache.get(cacheFilePath);
    }
    const local = await readLocalCachedJson(cacheFilePath);
    if (local.exists) {
      if (local.data) {
        if (showDownloadLog) logger('getJsonAndSave', 'API: ' + url + ` is Using Cache. Reason: isUnExpired: false isForceUseCache ${isForceUseCache} isReadCache true`)
        return local.data;
      }
      existFiles = true;
      invaildCacheData = true;
      logger('getJsonAndSave', 'Local cache API is invaild. Need to Force update.');
    }
  }

  const existingPending = pendingApiRequests.get(url);
  if (existingPending) {
    if (showDownloadLog) {
      logger('getJsonAndSave', `Duplicate API request detected, waiting: ${url}`);
    }
    return existingPending;
  }

  if (fileName && directory && !isForceUseCache) {
    if (cacheTime > 0) {
      let stat: fs.Stats | null = null;
      try {
        stat = await fs.promises.stat(cacheFilePath);
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
      }
      if (stat) {
        existFiles = true;
        const now = Date.now();
        if (now - stat.mtimeMs < cacheTime * 1000) { // 如果不是强制读取，且缓存没过期，则读取缓存
          const local = await readLocalCachedJson(cacheFilePath);
          if (local.data) {
            if (showDownloadLog) logger('getJsonAndSave', 'API: ' + url + ` is Using Cache. Reason: isUnExpired: true isForceUseCache ${isForceUseCache} isReadCache true`)
            return local.data;
          }
          invaildCacheData = true;
          logger('getJsonAndSave', 'Local cache API is invaild. Need to Force update.');
        }
      }
    } else {
      existFiles = await fileExists(cacheFilePath);
    }
  }

  const inFlightAfterCacheCheck = pendingApiRequests.get(url);
  if (inFlightAfterCacheCheck) {
    if (showDownloadLog) {
      logger('getJsonAndSave', `Duplicate API request detected, waiting: ${url}`);
    }
    return inFlightAfterCacheCheck;
  }

  let task: Promise<any>;
  task = (async () => {
    await Promise.resolve(); // 让同步后续调用（如 rtLevel=2 删 .etag）与 pendingApiRequests.set 先完成

    if (directory && fileName) {
      await createDirIfNonExist(directory);
    }

    let eTag: string | undefined;
    if (directory && fileName && existFiles && !invaildCacheData) {
      const eTagFilePath = path.join(directory, `${fileName}.etag`);
      try {
        eTag = await fs.promises.readFile(eTagFilePath, 'utf-8');
      } catch {
        // .etag 不存在或被并发的 rtLevel=2 强制刷新删除
      }
    }

    const headers = eTag ? { 'If-None-Match': eTag } : {};
    const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url);
    let response;
    var tempJsonObj = undefined;
    logger('getJsonAndSave', `Start download: ${url}`)
    const doFetch = () => axiosGetWithKeepAliveRetry(url, {
      headers,
      responseType: 'arraybuffer',
      timeout: timeoutMs,
      httpAgent: sharedHttpAgent,
      httpsAgent: sharedHttpsAgent,
      ...(isLoopback ? { proxy: false as const } : {}),
    });
    response = await (rateLimitFn ? rateLimitFn(doFetch) : doFetch()).catch(async (error) => {
      if (error.response && error.response.status === 304) {
        logger('getJsonAndSave', 'API: ' + url + ' Bestdori is require client to using Cached data.')
        //console.log(`ETag matches for "${url}". Using cached JSON data.`);
        if (directory && fileName && memoryCache.has(cacheFilePath)) {
          const cached = memoryCache.get(cacheFilePath);
          if (cached == undefined) console.log('undefined detected!')
          tempJsonObj = cached
        }
        //const cachedData = await fs.promises.readFile(cacheFilePath, 'utf-8');
        //const cachedJson = callWorker<any>('readJson',cacheFilePath); //因为上一级函数就是await，因此这里不再需要await
        else {
          const local = directory && fileName
            ? await readLocalCachedJson(cacheFilePath)
            : { exists: true, data: await loadJson(cacheFilePath) };
          tempJsonObj = local.data;
        }

      } else {
        throw error;
      }
    })
    if (tempJsonObj !== undefined) return tempJsonObj
    const fileBuffer = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
    const fileContent = fileBuffer.toString('utf-8');
    const jsonObject = JSON.parse(fileContent);

    if (directory && fileName) {
      const pendingDiskWrite = diskWriteQueues.get(cacheFilePath);
      if (pendingDiskWrite) await pendingDiskWrite.catch(() => {});
      const writes: Promise<unknown>[] = [
        fs.promises.writeFile(path.join(directory, fileName), fileContent),
      ];
      const newETag = response.headers.etag;
      if (newETag) {
        writes.push(fs.promises.writeFile(path.join(directory, `${fileName}.etag`), newETag));
      }
      await Promise.all(writes);
      fullSyncTimestamps.set(cacheFilePath, Date.now());
      incrementalWrittenPaths.delete(cacheFilePath);
    }

    //console.log(`Downloaded JSON data from "${url}"`);
    //if(showDownloadLog) logger('getJsonAndSave','API: '+url + ' is Downloaded.')
    logger('getJsonAndSave', 'API: ' + url + ' is Downloaded and cached.')
    if (directory && fileName) {
      memoryCache.set(cacheFilePath, jsonObject);
    }
    return jsonObject;
  })().finally(() => {
    if (pendingApiRequests.get(url) === task) {
      pendingApiRequests.delete(url);
    }
  });

  pendingApiRequests.set(url, task);
  return task;
}

export interface IncrementalMergeHooks<T = any> {
  getSinceTimestamp: (cached: T) => number | null;
  mergeDelta: (cached: T, delta: any) => { merged: T; changed: boolean } | null;
  maxIncrementalAgeMs?: number;
}

const DEFAULT_MAX_INCREMENTAL_AGE_MS = 6 * 60 * 60 * 1000;

function enqueueCachePersist(cacheFilePath: string, content: string): void {
  incrementalWrittenPaths.add(cacheFilePath);
  const prev = diskWriteQueues.get(cacheFilePath) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const etagPath = `${cacheFilePath}.etag`;
      await Promise.all([
        fs.promises.writeFile(cacheFilePath, content),
        fs.promises.rm(etagPath, { force: true }).catch(() => {}),
      ]);
    })
    .catch((err) => {
      logger('getJsonAndSaveIncremental', `Failed to persist incremental cache ${cacheFilePath}: ${err?.message || err}`);
    })
    .finally(() => {
      if (diskWriteQueues.get(cacheFilePath) === next) {
        diskWriteQueues.delete(cacheFilePath);
      }
    });
  diskWriteQueues.set(cacheFilePath, next);
}

/**
 * Incremental `?since=` fetcher for CutoffManager endpoints.
 * Falls back transparently to full `getJsonAndSave` whenever local cache is absent,
 * stale beyond `maxIncrementalAgeMs`, or the delta payload cannot be merged cleanly.
 */
export async function getJsonAndSaveIncremental<T = any>(
  url: string,
  directory: string | undefined,
  fileName: string | undefined,
  hooks: IncrementalMergeHooks<T>,
  opts: {
    rateLimitFn?: <R>(fn: () => Promise<R>) => Promise<R>;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  if (!directory || !fileName) {
    return await getJsonAndSave(url, directory, fileName, 0, false, opts.rateLimitFn, opts.timeoutMs);
  }

  const existingPending = pendingApiRequests.get(url);
  if (existingPending) {
    return existingPending;
  }

  const cacheFilePath = path.join(directory, fileName);
  const maxAgeMs = hooks.maxIncrementalAgeMs ?? DEFAULT_MAX_INCREMENTAL_AGE_MS;
  const isCnCutoff = isCnCutoffApiUrl(url);
  const forceFloor = isCnCutoff ? cnCutoffForceFullAfterMs : 0;

  let cached: T | null = null;
  let forcedByWatermark = false;
  if (await fileExists(cacheFilePath)) {
    const hasTrackedFull = fullSyncTimestamps.has(cacheFilePath);
    const lastFull = fullSyncTimestamps.get(cacheFilePath) ?? 0;
    let isFreshEnough = false;
    if (hasTrackedFull) {
      isFreshEnough = lastFull > 0 && lastFull >= forceFloor && Date.now() - lastFull <= maxAgeMs;
      forcedByWatermark = forceFloor > 0 && lastFull < forceFloor;
    } else if (!incrementalWrittenPaths.has(cacheFilePath)) {
      try {
        const stat = await fs.promises.stat(cacheFilePath);
        if (stat.mtimeMs >= forceFloor && Date.now() - stat.mtimeMs <= maxAgeMs) {
          isFreshEnough = true;
          fullSyncTimestamps.set(cacheFilePath, stat.mtimeMs);
        } else if (forceFloor > 0 && stat.mtimeMs < forceFloor) {
          forcedByWatermark = true;
        }
      } catch {
        isFreshEnough = false;
      }
    } else {
      forcedByWatermark = forceFloor > 0;
    }
    if (isFreshEnough) {
      if (memoryCache.has(cacheFilePath)) {
        cached = memoryCache.get(cacheFilePath) as T;
      } else {
        try {
          const local = await readLocalCachedJson(cacheFilePath);
          cached = (local.data as T | null) ?? null;
        } catch {
          cached = null;
        }
      }
    }
  }

  const sinceTs = cached ? hooks.getSinceTimestamp(cached) : null;
  if (!cached || !sinceTs || !Number.isFinite(sinceTs) || sinceTs <= 0) {
    if (forcedByWatermark) {
      await fs.promises.rm(`${cacheFilePath}.etag`, { force: true }).catch(() => {});
    }
    return await getJsonAndSave(url, directory, fileName, 0, false, opts.rateLimitFn, opts.timeoutMs);
  }

  const inFlightAfterCheck = pendingApiRequests.get(url);
  if (inFlightAfterCheck) {
    return inFlightAfterCheck;
  }

  let fallbackToFull = false;
  let task: Promise<T>;
  task = (async () => {
    await Promise.resolve();
    const sep = url.includes('?') ? '&' : '?';
    const incUrl = `${url}${sep}since=${Math.floor(sinceTs)}`;
    const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(incUrl);
    logger('getJsonAndSave', `Start download: ${incUrl}`);
    const doFetch = () => axiosGetWithKeepAliveRetry(incUrl, {
      responseType: 'arraybuffer',
      timeout: opts.timeoutMs,
      httpAgent: sharedHttpAgent,
      httpsAgent: sharedHttpsAgent,
      ...(isLoopback ? { proxy: false as const } : {}),
    });

    const response = await (opts.rateLimitFn ? opts.rateLimitFn(doFetch) : doFetch());
    const fileBuffer = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data);
    const delta = JSON.parse(fileBuffer.toString('utf-8'));
    const mergeRes = hooks.mergeDelta(cached as T, delta);
    if (!mergeRes) {
      logger('getJsonAndSave', `API: ${incUrl} incremental merge fallback to full download.`);
      fallbackToFull = true;
      return cached as T;
    }

    memoryCache.set(cacheFilePath, mergeRes.merged);
    if (mergeRes.changed) {
      await createDirIfNonExist(directory);
      enqueueCachePersist(cacheFilePath, JSON.stringify(mergeRes.merged));
      logger('getJsonAndSave', `API: ${incUrl} is Downloaded and merged (${fileBuffer.length}B).`);
    } else {
      logger('getJsonAndSave', `API: ${incUrl} has no new data (${fileBuffer.length}B, using cached data).`);
    }
    return mergeRes.merged;
  })().finally(() => {
    if (pendingApiRequests.get(url) === task) {
      pendingApiRequests.delete(url);
    }
  });

  pendingApiRequests.set(url, task);
  const res = await task;
  if (fallbackToFull) {
    return await getJsonAndSave(url, directory, fileName, 0, false, opts.rateLimitFn, opts.timeoutMs);
  }
  return res;
}


// 综合考虑还是用回之前的方案，1kb文件创建worker本身就是不小的开销了
// IO使用池
async function loadJson(path) {
  const str = await fs.promises.readFile(path,'utf-8')
  if (str.length == 0) return null  // 如果长度是0则返回null，告知需要强制更新数据
  var body = JSON.parse(str)
  return body
}

async function loadFile(p: string): Promise<Buffer> {
  return await fs.promises.readFile(p)
}

export async function fileExists(filepath: string) {
   try {
       await fs.promises.access(filepath, fs.constants.F_OK);
       return true;
   } catch {
       return false;
   }
}



async function createDirIfNonExist(filepath: string) {
  if (knownDirectories.has(filepath)) return;
  await fs.promises.mkdir(filepath, { recursive: true });
  knownDirectories.add(filepath);
}
