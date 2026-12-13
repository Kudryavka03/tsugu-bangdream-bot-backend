import { globalDefaultServer, statusName } from '@/config';
import type { Cutoff } from '@/types/Cutoff';
import { getPresentEvent } from '@/types/Event';
import { Server, getServerByName } from '@/types/Server';
import { drawListByServerList } from '@/components/list'
import { Canvas } from 'skia-canvas'
import { Event } from '@/types/Event'
import mainAPI from '@/types/_Main';

interface timeInListOptions {
    key?: string;
    content: Array<number | string | null>;
    eventId?: number;
    estimateCNTime?: boolean;
    predictedTimes?: Array<number | null>;
    calcLens?: boolean;
}
export function canEstimateEventStart(server: Server): boolean {
    return server === Server.cn || server === Server.tw || server === Server.en;
}

function toFiniteTimestamp(value: number | string | null | undefined): number | null {
    if (value == null) {
        return null;
    }
    if (typeof value === 'string' && value.trim() === '') {
        return null;
    }
    const ts = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(ts) ? ts : null;
}

export function formatPredictedDate(timeStamp: number | string | null, server: Server): string {
    const ts = toFiniteTimestamp(timeStamp);
    if (ts == null) {
        return '?';
    }
    const d = getDateByServerTimezone(ts, server);
    const weekMap = server == Server.jp ? ['日', '月', '火', '水', '木', '金', '土'] : ['日', '一', '二', '三', '四', '五', '六'];
    const week = weekMap[d.getUTCDay()];
    return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日(${week}) (预测)`;
}

export async function drawTimeInList({
    key,
    content,
    eventId,
    calcLens,
    estimateCNTime = false,
    predictedTimes,
}: timeInListOptions, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    var formatedTimeList: Array<string> = []
    let event:Event = null
    if(calcLens){
        event = new Event(eventId)
    }
    const len = Math.max(content.length, predictedTimes?.length ?? 0);
    for (let i = 0; i < len; i++) {
        const element = content[i];
        if (element == null) {
            if (estimateCNTime && eventId != null && canEstimateEventStart(i as Server)) {
                const currentEvent = getPresentEvent(i as Server);
                const estimated = currentEvent ? GetProbablyTimeDifference(eventId, currentEvent, i as Server) : NaN;
                if (Number.isFinite(estimated)) {
                    formatedTimeList.push(changeTimefomant(estimated, i as Server) + " (预计开放)");
                    continue;
                }
            }
            const predictedMs = predictedTimes?.[i];
            if (predictedMs != null && Number.isFinite(predictedMs)) {
                formatedTimeList.push(formatPredictedDate(predictedMs, i as Server));
                continue;
            }
            formatedTimeList.push(null)
            continue
        }
        if(calcLens){
            let lastDays = event.getDaysOfEvent(event.endAt[i],i)
            formatedTimeList.push(changeTimefomant(element,i) + '  Day'+ ++lastDays)
        }
        else{
            formatedTimeList.push(changeTimefomant(element,i))
        }
    }
    var canvas = await drawListByServerList(formatedTimeList, key, displayedServerList)
    return canvas
}


//获取当前活动与查询活动的大致时间差(国服/国际服/台服)
export function GetProbablyTimeDifference(eventId: number, currentEvent: Event, server: Server = Server.cn): number {
    if (!canEstimateEventStart(server) || !currentEvent) return NaN;
    if (currentEvent.startAt?.[server] == null || currentEvent.endAt?.[server] == null) return NaN;
    if (!Number.isSafeInteger(eventId) || eventId <= 0 || eventId >= 1000) return NaN;

    let eventsData = mainAPI['events'];
    if (!eventsData?.[eventId.toString()]?.startAt?.[Server.jp]) return NaN;

    let sureEndEvent = 298  // 确定已经结束的Event，减少循环量
    let blockEventIdList: number[] = []  // 涉及预估逻辑之内但当前服务器不会举办的活动
    let presentEventJP = getPresentEvent(Server.jp)?.eventId   // 取得日服最新一期的活动
    let maxJpEventId = presentEventJP ?? 0;
    for (const idKey of Object.keys(eventsData)) {
        const id = Number(idKey);
        if (Number.isSafeInteger(id) && id > maxJpEventId && id < 1000 && eventsData[idKey]?.startAt?.[Server.jp] != null) {
            maxJpEventId = id;
        }
    }
    if (!maxJpEventId) return NaN;

    let currentEventWithNoBanGDaysTotalOffset = 0
    let currentEventId = currentEvent.eventId
    if (currentEventId < 1000 && eventId <= currentEventId) return NaN;

    const currentJpStartAt = currentEvent.startAt?.[Server.jp] ?? eventsData[currentEventId.toString()]?.startAt?.[Server.jp];
    const currentJpEndAt = currentEvent.endAt?.[Server.jp] ?? eventsData[currentEventId.toString()]?.endAt?.[Server.jp];
    const hasCurrentJpWindow = currentJpStartAt != null && currentJpEndAt != null;
    // 计算当前活动日服与目标服务器的实际持续天数偏移
    let eventLenOffset = hasCurrentJpWindow
        ? occupiedDays(currentEvent.startAt[server], currentEvent.endAt[server], server)
            - occupiedDays(normalizeTimestamp(currentJpStartAt), normalizeTimestamp(currentJpEndAt), Server.jp)
        : 0;
    let defaultNoBanGDays = 1   // 对于没有推断无邦日的，默认一天无邦日。
    // 计算当前正在进行的活动含无邦日当天一共有多少天
    const nextAfterCurrentJpStartAt = eventsData[(currentEventId + 1).toString()]?.startAt?.[Server.jp];
    const prevBeforeCurrentJpEndAt = eventsData[(currentEventId - 1).toString()]?.endAt?.[Server.jp];
    if (currentEventId < maxJpEventId && hasCurrentJpWindow && nextAfterCurrentJpStartAt != null) {
        currentEventWithNoBanGDaysTotalOffset = (occupiedDays(normalizeTimestamp(currentJpStartAt), normalizeTimestamp(nextAfterCurrentJpStartAt), Server.jp) - 1 + eventLenOffset) * 24 * 3600 * 1000
    }
    else if (currentEventId == maxJpEventId && hasCurrentJpWindow && prevBeforeCurrentJpEndAt != null) {
        // 如果当前活动与日服并行，则计算无邦日就从上一个endAt到这一个endAt
        currentEventWithNoBanGDaysTotalOffset = (occupiedDays(normalizeTimestamp(prevBeforeCurrentJpEndAt), normalizeTimestamp(currentJpEndAt), Server.jp) - 1 + eventLenOffset) * 24 * 3600 * 1000
    }
    else {
        // 预防可能出现类似台服5001的自有活动或跨号情形
        currentEventWithNoBanGDaysTotalOffset = (occupiedDays(currentEvent.startAt[server], currentEvent.endAt[server], server) + defaultNoBanGDays) * 24 * 3600 * 1000
    }

    let ProbablyTimeOffset = currentEvent.startAt[server]    // 等于正在举办活动的StartAt
    const startIndex = currentEventId < 1000 ? Math.max(sureEndEvent, currentEventId) : sureEndEvent;
    for (var i = startIndex; i < maxJpEventId; i++) {
        if (eventsData[i.toString()]?.["startAt"]?.[server] == null) {   // 对目标服务器来说当前活动未举办
            const curJpStart = eventsData[i.toString()]?.startAt?.[Server.jp];
            const nextJpStart = eventsData[(i + 1).toString()]?.startAt?.[Server.jp];
            if (curJpStart != null && nextJpStart != null) {
                // 计算活动相对于日服（含无邦日）的时长。
                ProbablyTimeOffset += (occupiedDays(normalizeTimestamp(curJpStart), normalizeTimestamp(nextJpStart), Server.jp) - 1) * 24 * 3600 * 1000
            }
        }
        if (i + 1 == eventId) {
            if (blockEventIdList.includes(i + 1)) return NaN;
            return (ProbablyTimeOffset + currentEventWithNoBanGDaysTotalOffset) //如果下一个循环是要获取的时间
        }
        if (blockEventIdList.includes(i + 1)) continue    // 对于目标服务器而言不会举办的活动，跳过
    }
    if (eventId <= maxJpEventId) return NaN;
    const maxJpStart = eventsData[maxJpEventId.toString()]?.startAt?.[Server.jp];
    const maxJpEnd = eventsData[maxJpEventId.toString()]?.endAt?.[Server.jp];
    if (maxJpStart == null || maxJpEnd == null) return NaN;
    let presentEventJPLen = (occupiedDays(normalizeTimestamp(maxJpStart), normalizeTimestamp(maxJpEnd), Server.jp) + defaultNoBanGDays) * 24 * 3600 * 1000
    return ProbablyTimeOffset + currentEventWithNoBanGDaysTotalOffset + presentEventJPLen  // 日服321，预测322+
}
function occupiedDays(startTs: number, endTs: number, server?: Server): number {
    const start = server !== undefined ? getDateByServerTimezone(startTs, server) : new Date(startTs);
    const effectiveEnd = server !== undefined && endTs > startTs ? endTs - 1 : endTs;
    const end = server !== undefined ? getDateByServerTimezone(effectiveEnd, server) : new Date(endTs);

    // 取年月日，忽略时分秒
    const startDay = server !== undefined
        ? Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())
        : new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    const endDay = server !== undefined
        ? Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate())
        : new Date(end.getFullYear(), end.getMonth(), end.getDate()).getTime();

    const msPerDay = 1000 * 60 * 60 * 24;

    // 计算跨越的天数，再加1包含第一天
    return Math.floor((endDay - startDay) / msPerDay) + 1;
}
export function changeTimefomant(timeStamp: number | string | null,server?:Server, showSecond = false) {//时间戳到年月日，默认精确到分钟
    const ts = toFiniteTimestamp(timeStamp);
    if (ts == null) {
        return '?'
    }
    var date = new Date(Math.floor(ts / 1000) * 1000)
    var nMinutes: string
    var nHours: string
    if (date.getMinutes() < 10) {
        nMinutes = "0" + date.getMinutes().toString()
        if (date.getMinutes() == 0) { nMinutes = "00" }
    }
    

    else {
        nMinutes = date.getMinutes().toString()
    }
    if (date.getHours() < 10) {
        nHours = "0" + date.getHours().toString()
        if (date.getHours() == 0) { nHours = "00" }
    }
    else{
        nHours = date.getHours().toString()
    }
    const nSeconds = date.getSeconds().toString().padStart(2, '0')
    var temp = date.getFullYear().toString() + "年" + (date.getMonth() + 1).toString() + "月" + date.getDate().toString() + "日 " + nHours + ":" + nMinutes
    if (showSecond) temp += ":" + nSeconds
    if (server!== undefined){
        const weekMap = (server == Server.jp)?['日', '月', '火', '水', '木', '金', '土']:['日', '一', '二', '三', '四', '五', '六'];
        const week = weekMap[date.getDay()];
        temp +=`(${week})`
    }

    return temp
}

export function formatCutoffDailyIncrementTitle(cutoff: Pick<Cutoff, 'startAt' | 'endAt' | 'latestCutoff' | 'server' | 'getDaysOfEvent'>): string {
    const latest = cutoff.latestCutoff?.time;
    if (latest == null || cutoff.startAt == null || cutoff.endAt == null) return '日增速';

    const latestTime = normalizeTimestamp(latest);
    const startAt = normalizeTimestamp(cutoff.startAt);
    const endAt = normalizeTimestamp(cutoff.endAt);
    if (!Number.isFinite(latestTime) || !Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
        return '日增速';
    }

    const displayedTime = Math.min(latestTime, endAt);
    const day = cutoff.getDaysOfEvent(displayedTime) + 1;
    const completion = Math.min(99, Math.max(0, Math.round((displayedTime - startAt) / (endAt - startAt) * 100)));
    const progress = latestTime >= endAt ? statusName.ended : `完成率${completion}%`;
    return `日增速 / ${changeTimefomant(displayedTime, cutoff.server)}  Day${day}  ${progress}`;
}

export function changeTimefomantMonthDay(timeStamp: number | null) {//获取生日的月与日
    function toJapanTime(dateString) {
        // 创建一个新的Date实例，表示当前时间。
        let date = new Date(dateString);

        // 获取本地时间与UTC的时间差（分钟）。
        let offset = date.getTimezoneOffset() * 60000;

        // 将本地时间转换为UTC时间。
        let utcTime = date.getTime() + offset;

        // 日本时区的偏移量是UTC+9。
        let japanTimeOffset = 9 * 60 * 60 * 1000;

        // 将UTC时间转换为日本时间。
        let japanTime = new Date(utcTime + japanTimeOffset);

        // 返回日本时间的字符串表示。
        return japanTime;
    }

    if (timeStamp == null) {
        return '?'
    }
    var date = toJapanTime(timeStamp)
    var nMinutes: string
    if (date.getMinutes() < 10) {
        nMinutes = "0" + date.getMinutes().toString()
        if (date.getMinutes() == 0) { nMinutes = "00" }
    }
    else {
        nMinutes = date.getMinutes().toString()
    }
    var temp = (date.getMonth() + 1).toString() + "月" + date.getDate().toString() + "日 "
    return temp
}

export function changeTimePeriodFormat(period: number,showSecond = true): string {//时间戳的差值到年月日时分秒
    if (period == null) {
        return '?'
    }

    var centery = Math.floor(period / (1000 * 60 * 60 * 24 * 30 * 12 * 100));
    var years = Math.floor(period / (1000 * 60 * 60 * 24 * 30 * 12));
    var months = Math.floor(period / (1000 * 60 * 60 * 24 * 30));
    var days = Math.floor((period % (1000 * 60 * 60 * 24 * 30)) / (1000 * 60 * 60 * 24));
    var hours = Math.floor((period % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    var minutes = Math.floor((period % (1000 * 60 * 60)) / (1000 * 60));
    var seconds = Math.floor((period % (1000 * 60)) / 1000);

    var temp = "";

    if (centery != 0) {
        temp += centery.toString() + "世纪";
    }
    if (years != 0) {
        temp += years.toString() + "年";
    }
    if (months != 0) {
        temp += months.toString() + "月";
    }
    if (days != 0) {
        temp += days.toString() + "日";
    }
    if (hours != 0) {
        temp += hours.toString() + "小时";
    }
    if (minutes != 0) {
        temp += minutes.toString() + "分钟";
    }
    if(showSecond){
        temp += seconds.toString() + "秒";
    }

    return temp;
}

//时间长度转时分秒函数
export function formatSeconds(value: number) {
    var theTime = value;// 秒
    var theTime1 = 0;// 分
    var theTime2 = 0;// 小时
    if (theTime > 60) {
        theTime1 = parseInt((theTime / 60).toString());
        theTime = parseInt((theTime % 60).toString());
        if (theTime1 > 60) {
            theTime2 = parseInt((theTime1 / 60).toString());
            theTime1 = parseInt((theTime1 % 60).toString());
        }
    }
    var result = "" + parseInt(theTime.toString()) + "秒";
    if (theTime1 > 0) {
        result = "" + parseInt(theTime1.toString()) + "分" + result;
    }
    if (theTime2 > 0) {
        result = "" + parseInt(theTime2.toString()) + "小时" + result;
    }
    return result;
}

export function normalizeTimestamp(time: number | string): number {
    const t = Number(time)
    return t < 1e12 ? t * 1000 : t
}

export function getServerUtcOffset(server: Server): number {
    switch (server) {
        case Server.cn:
        case Server.tw:
            return 8

        case Server.jp:
        case Server.kr:
            return 9

        case Server.en:
        default:
            return 0
    }
}

export function getDateByServerTimezone(time: number | string, server: Server): Date {
    const timestamp = normalizeTimestamp(time)
    const offset = getServerUtcOffset(server)
    return new Date(timestamp + offset * 60 * 60 * 1000)
}

export function checkTsIfInRangeOrNot(ts_start:number,ts_end:number,ts_cur:number){
    return ((ts_cur>=ts_start) && (ts_cur <= ts_end))
}