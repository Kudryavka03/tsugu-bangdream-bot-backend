import { fileExists, getJsonAndSave, getJsonAndSaveIncremental, type IncrementalMergeHooks } from '@/api/downloader';
import { getCacheDirectory, getFileNameFromUrl } from '@/api/utils';
import { HhwxPlayerRateLimitError, requestHhwxPlayer } from '@/api/hhwxPlayerRateLimit';
import { getCutoffManagerUrl } from '@/config';
import { logger } from '@/logger';
import * as path from 'path';
import * as fs from 'fs';
import { json } from 'stream/consumers';


class ConcurrencyLimiter {
  private maxConcurrent: number;
  private activeCount = 0;
  private queue: Array<() => void> = [];

  constructor(maxConcurrent: number) {
    this.maxConcurrent = maxConcurrent;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    // 如果当前并发数已达到上限，则等待队列中的任务释放
    if (this.activeCount >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }

    // 增加活跃计数，执行任务
    this.activeCount++;
    try {
      return await fn();
    } finally {
      // 保持上游并发与间隔限制不变，但不阻塞当前已完成请求的返回
      const releaseSlot = () => {
        this.activeCount--;
        if (this.queue.length > 0) {
          const next = this.queue.shift();
          next?.();
        }
      };
      if (this.queue.length > 0) {
        const timer = setTimeout(releaseSlot, 1000);
        timer.unref?.();
      } else {
        releaseSlot();
      }
    }
  }
}

const limiter = new ConcurrencyLimiter(8); // 限制8个并发真实网络请求
const debugFlags = false
function normalizeApiUrl(url: string): string {
  if (url.includes('hhwx.org/api/tracker/data')) {
    return url.replace('hhwx.org/api/tracker/data', 'hhwx.org/api/bandori/tracker/data');  // HHWX数据源修复
  }
  return url;
}

async function callAPIAndCacheResponse(
  url: string,
  cacheTime: number = 0,
  retryCount: number = 3,
  isForceUseCache = true,
  rtLevel = 1,
  timeoutMs?: number,
  incrementalHooks?: IncrementalMergeHooks<any>,
): Promise<object> {
  url = normalizeApiUrl(url);
  const cmUrl = getCutoffManagerUrl();
  const isCutoffManagerUrl = Boolean(cmUrl && url.startsWith(`${cmUrl}/`));
  const rateLimitFn = /^https?:\/\/(?:www\.)?hhwx\.org\/api\/bandori\/player\//i.test(url)
    ? requestHhwxPlayer
    : !isCutoffManagerUrl && (url.includes('api/tracker/data') || url.includes('mode='))
      ? <T>(fn: () => Promise<T>) => limiter.run(fn)
      : undefined;
  if (debugFlags && url.includes('/api/events/all.6.json')){
    console.log('Debug Flags is set to TRUE and read part json from local')
    var path = "all.6.json"
    var jsonstr = fs.readFileSync(path,'utf-8')
    return JSON.parse(jsonstr)
  }
  return callAPIAndCacheResponseF(url, cacheTime, retryCount, isForceUseCache, rtLevel, rateLimitFn, timeoutMs, incrementalHooks);
};

async function callAPIAndCacheResponseF(
  url: string,
  cacheTime: number = 0,
  retryCount: number = 3,
  isForceUseCache = true,
  rtLevel = 1,
  rateLimitFn?: <T>(fn: () => Promise<T>) => Promise<T>,
  timeoutMs?: number,
  incrementalHooks?: IncrementalMergeHooks<any>,
): Promise<object> {
  
  const cacheDir = getCacheDirectory(url);
  const fileName = getFileNameFromUrl(url);
  // rtLevel：规定API的实时性。不同的等级将会被赋予不同的实时性。
  // 0级：可以返回缓存数据，但是必须得在后台进行更新，确保下一次返回的数据是最新的 | 1级：要求返回服务器上的最新数据。例如个人信息，tracker数据等，默认为1. 0级可以加快event/歌曲的出图速度
  // 2级：无视etag强制更新API缓存
  // 当isForceUseCache为true的时候，rtLevel将会被无视
  if (rtLevel == 2) {
    let pathName = path.join(cacheDir, `${fileName}.etag`)
    try {
      fs.rmSync(pathName, { force: true }) // 删除eTag强制更新缓存（同步执行以先于并发的 rtLevel=0 后台刷新读取 .etag）
    }
    catch {
      logger('callAPIAndCacheResponseF',`删除eTag ${pathName} 失败！`)
    }
    rtLevel = 1
  }
  for (let attempt = 0; attempt < retryCount; attempt++) {
    
    try {
      //const cacheFilePath = path.join(cacheDir || '', `${fileName || ''}`);
      if (isForceUseCache){
        //console.log('isForceUseCache:',isForceUseCache)
        const data = await getJsonAndSave(url, cacheDir, fileName, cacheTime, isForceUseCache, rateLimitFn, timeoutMs);
        return data
      }
      var apiData = null;
      if (rtLevel == 0 || rtLevel){
        if(rtLevel == 0){
          logger('callAPIAndCacheResponse','rtLevel is 0. Return Cache Data First then update data on background to Speed Up')
          apiData = await getJsonAndSave(url, cacheDir, fileName, 0, true, rateLimitFn, timeoutMs);
          if (isFinite(cacheTime)) getJsonAndSave(url, cacheDir, fileName, 300, false, rateLimitFn, timeoutMs)
            .catch(err => {
              logger(
                'callAPIAndCacheResponse',
                `Background cache update failed for ${url}: ${err?.stack || err}`
              );
            });   // 设置5分钟的缓冲区，防止新文件在短时间内重新获取。如果是读取缓存的则不再重新获取
          return apiData
        }
        if(rtLevel == 1){
          if (incrementalHooks && cacheTime <= 0) {
            apiData = await getJsonAndSaveIncremental(url, cacheDir, fileName, incrementalHooks, { rateLimitFn, timeoutMs });
            return apiData
          }
          apiData = await getJsonAndSave(url, cacheDir, fileName, cacheTime, false, rateLimitFn, timeoutMs);
          return apiData
        }
      }
      const data = await getJsonAndSave(url, cacheDir, fileName, cacheTime, isForceUseCache, rateLimitFn, timeoutMs);  // 如果不强制读取缓存但又没有规定实时性。虽然不太可能发生，但是保底。
      return data;
    } catch (e) {
      if (e instanceof HhwxPlayerRateLimitError) throw e;
      
      //console.log(e.response.status )
      if (e?.response && (e.response.status === 404 || e.response.status === 422)){ // 找不到就是找不到，不需要重试了。如果是访问上限，错误码不会是404/422
        logger(`API`, `Failed to get JSON from "${url}". Server returned ${e.response.status} err code. No more retries will be made.`);
        throw e;
      }
      
      logger(`API`, `Failed to get JSON from "${url}" on attempt ${attempt + 1}. Error: ${e.message}`);
      if (attempt === retryCount - 1) {
        logger(`API`,`Failed to get JSON from "${url}" after ${retryCount} attempts`);
        throw e; // Rethrow the error if all retries fail
      }
      //等待3秒后重试
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
  throw new Error(`Failed to get JSON from "${url}" after ${retryCount} attempts`);
}
export async function existLocalCache(url:string){
    url = normalizeApiUrl(url);
    const cacheDir = getCacheDirectory(url);
    const fileName = getFileNameFromUrl(url);
    const cacheFilePath = path.join(cacheDir || '', `${fileName || ''}`);
    return fileExists(cacheFilePath)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
export { callAPIAndCacheResponse };

