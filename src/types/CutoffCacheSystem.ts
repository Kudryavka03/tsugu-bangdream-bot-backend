// 档线缓存系统。

import { enableAutoTrackerDataSourceSwitch, setAutoTrackerDataSourceSwitch } from "@/config";
import { Cutoff } from "./Cutoff";
import { cutoffRefreshSeconds, pruneCutoffPoints } from "./CutoffPoints";
import { checkEventEndOrNot, Event } from "./Event";
import { Server } from "./Server";
import { promises as fs } from "fs";
import { isMainThread } from "node:worker_threads";
import path from "path";

const cacheListFile = path.resolve(process.cwd(), "subscript-cache-list.txt");
const cacheKeyPattern = /^S(\d+)E(\d+)T(\d+)D(\d+)$/;
export const subscriptCacheTtlSeconds = cutoffRefreshSeconds
export class CacheStatus {
    server: Server;
    eventId: number;
    tier: number;
    prevUpdate:number
    id: string
    constructor(server:Server,eventId:number,tier:number,ttl:number,prevUpdate:number = Date.now()){
        this.server = server
        this.eventId = eventId
        this.tier = tier
        this.prevUpdate = prevUpdate
        this.id = makeSubscriptCacheKey(server,eventId,tier,ttl)
    }
}
// 注册档线 缓存档线
export class CacheOptions {
    server: Server;             // 服务器
    eventId: number;            // 活动列表
    tier: number;               // 档线
    ttl: number;                // 过期时间，即更新时间单位s
    prevUpdate:number=0;          // 上一次更新的日期
    //cutoffData:any;             // 档线数据
    dataSourceName?: string;    // 缓存的source
    removeFlags:false           // 是否被移除
    id:number                   // 当前缓存id
    cutoffObj:Cutoff
    constructor(server:Server,eventId:number,tier:number,ttl:number){
        this.server = server
        this.eventId = eventId
        this.tier = tier
        this.ttl = ttl
        this.prevUpdate = new Date().getTime()
        this.cutoffObj = new Cutoff(this.eventId,this.server,this.tier)
    }
    async fetchNewData(){
        const cutoff = new Cutoff(this.eventId,this.server,this.tier)
        await cutoff.initFull()
        // 在相同的实时点基础上比较两个快照，避免刷新失败时丢掉已预热的历史。
        if (this.cutoffObj.isInitfull) this.cutoffObj.applyCachedPoints()
        if (cutoff.isInitfull && (!this.cutoffObj.isInitfull ||
            cutoff.latestCutoff.time > this.cutoffObj.latestCutoff.time ||
            (cutoff.latestCutoff.time === this.cutoffObj.latestCutoff.time &&
                cutoff.cutoffs.length >= this.cutoffObj.cutoffs.length))) {
            this.cutoffObj = cutoff
            this.prevUpdate = Date.now()
        }
    }
    getData(): Cutoff {
        // 复制一个
        const copy = structuredClone(this.cutoffObj);
        Object.setPrototypeOf(copy, Cutoff.prototype);
        if (copy.event) {
            Object.setPrototypeOf(copy.event, Event.prototype);
        }
        copy.applyCachedPoints();
        return copy;
    }
};

let subscriptCacheMap = new Map<string,CacheOptions>()
let ttl = subscriptCacheTtlSeconds
let runStatus = false
export async function addSubscriptCache(server:Server,eventId:number,tier:number,isLoad=false){
    const key = makeSubscriptCacheKey(server, eventId, tier, ttl);
    const cache = new CacheOptions(server, eventId, tier, ttl);
    subscriptCacheMap.set(key, cache);
    try {
        await cache.fetchNewData();
    } catch (error) {
        console.error(`加载档线缓存失败：${key}`, error);
    }
    if (!isLoad) await saveSubscriptCacheList();
}

export async function delSubscriptCache(server:Server,eventId:number,tier:number){
    const key = makeSubscriptCacheKey(server, eventId, tier, ttl);
    if (subscriptCacheMap.has(key)) subscriptCacheMap.delete(key)
    await saveSubscriptCacheList()
}
export async function delSubscriptCacheByKeyName(k){
    if (subscriptCacheMap.has(k)) subscriptCacheMap.delete(k)
    await saveSubscriptCacheList()
}
let saving = Promise.resolve();
export function saveSubscriptCacheList(): Promise<void> {
    // 并发增删时串行替换完整列表，避免多次 writeFile 把订阅 ID 拼在同一行。
    const task = saving.then(async () => {
        const temporary = `${cacheListFile}.${process.pid}.tmp`;
        await fs.writeFile(temporary, [...subscriptCacheMap.keys()].join("\n"), "utf8");
        await fs.rename(temporary, cacheListFile);
    });
    saving = task.catch(() => {});
    return task;
}

export async function loadSubscriptCacheList(){
    let content: string;

    try {
        content = await fs.readFile(cacheListFile, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }

    // 先检查完整个文件，避免格式错误时只恢复一部分。
    // 兼容旧版并发写入造成的相邻 ID。其它无效格式仍需报错。
    const entries = [...new Set(content.split(/\r?\n|(?<=\d)(?=S\d+E\d+T\d+D\d+)/).map(line => line.trim()).filter(Boolean))];
    const configs = entries.map((key) => {
        const match = cacheKeyPattern.exec(key);
        if (!match) throw new Error(`无效的档线缓存 key：${key}`);

        return {
            server: Number(match[1]) as Server,
            eventId: Number(match[2]),
            tier: Number(match[3]),
        };
    });

    subscriptCacheMap.clear();
    for (const config of configs) {
        if (checkEventEndOrNot(config.server, config.eventId)) continue;
        addSubscriptCache(
            config.server,
            config.eventId,
            config.tier,
            true    // 加载阶段
        );
    }
    if (content.trim() !== [...subscriptCacheMap.keys()].join("\n")) await saveSubscriptCacheList();
}


async function updateSubscriptCache(): Promise<void> {
    pruneCutoffPoints()
    let autoSwFlg = enableAutoTrackerDataSourceSwitch
    try{
        if (!autoSwFlg)setAutoTrackerDataSourceSwitch(false)
        const tasks: Promise<void>[] = [];
        let changed = false;
        subscriptCacheMap.forEach((item, key) => {
            if (item.removeFlags || checkEventEndOrNot(item.server,item.eventId)) {
                subscriptCacheMap.delete(key);
                changed = true;
                return;
            }
            tasks.push(item.fetchNewData());
        });
        if (changed) tasks.push(saveSubscriptCacheList());
        await Promise.all(tasks);
    }finally{
        setAutoTrackerDataSourceSwitch(autoSwFlg)
    }

}
export function hasSubscriptCache(server:Server,eventId:number,tier:number):boolean{
    const key = makeSubscriptCacheKey(server, eventId, tier, ttl);
    return subscriptCacheMap.has(key)
}
export function readSubscriptCache(server:Server,eventId:number,tier:number):Cutoff{
    const key = makeSubscriptCacheKey(server, eventId, tier, ttl);
    if (subscriptCacheMap.has(key)){
        return subscriptCacheMap.get(key).getData()
    }
    else{
        return null
    }
}
export function readSubscriptCacheStatusTotal(){
    let status:CacheStatus[] =[]
    subscriptCacheMap.forEach((cache)=>status.push(new CacheStatus(cache.server,cache.eventId,cache.tier,cache.ttl,cache.prevUpdate)))
    return status
}
export async function runSubscriptCache(){
    if (!isMainThread || runStatus) return;
    runStatus = true;
    await loadSubscriptCacheList()
    setInterval(async () => {
        try {
            await updateSubscriptCache();
        } catch (error) {
            console.error(error);
        }
    }, ttl * 1000);
}

export function makeSubscriptCacheKey(
    server: Server,
    eventId: number,
    tier: number,
    cacheTtl: number,
): string {
    return `S${server}E${eventId}T${tier}D${cacheTtl}`;
}

