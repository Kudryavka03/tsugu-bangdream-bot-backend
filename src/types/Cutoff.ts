import { mergeCutoffPoints, readCutoffData, ReadCutoffDataOptions } from './CutoffPoints';
import mainAPI from '@/types/_Main';
import { USE_HHWX_SOURCE_PREFER, tierListOfServer } from '@/config';
import { Server } from '@/types/Server';
import { Event, getDefaultCutoffEvent, getResolvedEventTimeWindow } from '@/types/Event';
import { predict } from '@/api/cutoff.cjs'
import { CutoffForecast, fetchCutoffForecast, forecastDelay, forecastMaxAge } from '@/api/cutoffForecast';
import { getDateByServerTimezone, getServerUtcOffset, normalizeTimestamp } from '@/components/list/time';
import { hasSubscriptCache, readSubscriptCache } from './CutoffCacheSystem';
import { computeCutoffSpeedByTime, HourlySpeedPoint, sampleCutoffHourlySpeed } from './cutoffCompareHelper';

const LOCAL_TZ_OFFSET_MINUTES = new Date().getTimezoneOffset();

export type ManualCutoffOptions = {
    startAt: number;
    endAt: number;
    eventType?: string;
    dataSourceName?: string;
};

export type ManualCutoffData = {
    cutoffs: { time: number, ep: number }[];
    startAt?: number;
    endAt?: number;
    dataSourceName?: string;
    dailyIncrementDivisor?: number;
};

export type CutoffTrackerReader = (
    key: Parameters<typeof readCutoffData>[0],
    forceReadCache: boolean,
) => ReturnType<typeof readCutoffData>;

export class Cutoff {
    eventId: number;
    server: Server;
    tier: number;
    isExist = false;
    cutoffs: { time: number, ep: number }[];
    private forecast?: CutoffForecast;
    comparisonScale = 1;
    eventType: string;
    latestCutoff: { time: number, ep: number };
    rate: number | null;
    predictEP = 0;
    startAt: number;
    startAtAll: number[];
    endAt: number;
    endAtAll: number[];
    status: 'not_start' | 'in_progress' | 'ended';
    isInitfull: boolean = false;
    event:Event;
    dailyIncrement = []
    dailyIncrementOriginData = []
    currentGetDataTime
    //useHHWX = USE_HHWX_SOURCE_PREFER
    dataSourceName = USE_HHWX_SOURCE_PREFER ? 'HHWX' : 'Bestdori'
    constructor(eventId: number, server: Server, tier: number, manualOptions?: ManualCutoffOptions) {
        if (manualOptions != undefined) {
            this.eventId = eventId;
            this.server = server;
            this.tier = tier;
            this.eventType = manualOptions.eventType ?? 'event';
            this.startAt = manualOptions.startAt;
            this.endAt = manualOptions.endAt;
            this.startAtAll = [this.startAt];
            this.endAtAll = [this.endAt];
            this.currentGetDataTime = new Date().getTime();
            this.dataSourceName = manualOptions.dataSourceName ?? this.dataSourceName;
            if (this.currentGetDataTime < this.startAt) {
                this.status = 'not_start';
            }
            else if (this.currentGetDataTime > this.endAt) {
                this.status = 'ended';
            }
            else {
                this.status = 'in_progress';
            }
            this.isExist = true;
            return;
        }
        const tempEventData = new Event(eventId)
        //如果活动不存在，直接返回
        if (!tempEventData.isExist) {
            this.isExist = false;
            return
        }
        this.eventType = tempEventData.eventType
        this.eventId = eventId
        this.server = server
        this.event = tempEventData
        //如果该档线不在该服的档线列表中，直接返回
        if (!tierListOfServer[Server[server]].includes(tier)) {
            this.isExist = false;
            return
        }
        this.tier = tier
        this.isExist = true;
        this.startAtAll = this.event.startAt
        this.endAtAll = this.event.endAt
        const resolvedWindow = getResolvedEventTimeWindow(this.event, server);
        this.startAt = resolvedWindow ? resolvedWindow.startAt : this.event.startAt[server];
        this.endAt = resolvedWindow ? resolvedWindow.endAt : this.event.endAt[server];
        //const tempEvent = new Event(this.eventId)
        this.currentGetDataTime = Date.now()
        //状态
        var time = this.currentGetDataTime
        if (this.startAt == null || !Number.isFinite(this.startAt) || time < this.startAt) {
            this.status = 'not_start'
        }
        else if (this.endAt != null && Number.isFinite(this.endAt) && time > this.endAt) {
            this.status = 'ended'
        }
        else {
            this.status = 'in_progress'
        }
    }
    async getFinalCutoffsData(
        forceReadCache = false,
        readTracker: CutoffTrackerReader = readCutoffData,
        options?: ReadCutoffDataOptions,
    ) {
        const key = {
            server: this.server,
            eventId: this.eventId,
            tier: this.tier,
            endAt: this.endAt,
        };
        const result = options !== undefined
            ? await (readTracker as typeof readCutoffData)(key, forceReadCache, options)
            : await readTracker(key, forceReadCache);
        if (!result) return null
        this.dataSourceName = result.sourceName
        //this.useHHWX = result.sourceName == 'HHWX'
        return result.data
    }
    get predictionStartAt(): number {
        return this.eventType === 'monthly' ? this.startAt : this.startAt + forecastDelay;
    }
    get canPredict(): boolean {
        const now = Date.now();
        return this.status === 'in_progress' && this.predictionStartAt <= now && now < this.endAt;
    }
    private async refreshForecast(requestedServer: Server) {
        // A warmed snapshot may carry an earlier forecast, including after a server fallback.
        this.forecast = undefined;
        const now = Date.now();
        // 构造时已按服务器校验档位。模型能否覆盖该档位由本期的预测结果决定。
        if (!this.event || this.server !== requestedServer || this.server !== Server.cn || !this.canPredict) return;
        const current = getDefaultCutoffEvent(this.server, now);
        if (current?.eventId !== Number(this.eventId)) return;
        const window = getResolvedEventTimeWindow(current, this.server);
        if (!window || !(window.startAt <= now && now < window.endAt)) return;
        const estimated = window.isPredicted || current.endAt[this.server] == null;
        const forecast = await fetchCutoffForecast({
            server: this.server, eventId: current.eventId, tier: this.tier,
            startAt: window.startAt, endAt: window.endAt, estimated,
        });
        if (!forecast) return;
        // The local Bestdori catalogue can lag behind the official CN schedule.
        this.startAt = forecast.startAt;
        this.endAt = forecast.endAt;
        this.forecast = forecast;
    }
    async initFull(
        manualData?: ManualCutoffData,
        requestedServer: Server = this.server,
        readTracker: CutoffTrackerReader = readCutoffData,
        options?: ReadCutoffDataOptions,
    ) {
        if (manualData != undefined) {
            if (this.isInitfull || this.isExist == false) {
                return;
            }
            if (manualData.startAt != undefined) this.startAt = manualData.startAt;
            if (manualData.endAt != undefined) this.endAt = manualData.endAt;
            if (manualData.dataSourceName != undefined) this.dataSourceName = manualData.dataSourceName;
            this.cutoffs = (manualData.cutoffs ?? [])
                .map(cutoff => ({ time: normalizeTimestamp(cutoff.time), ep: Number(cutoff.ep) }))
                .sort((a, b) => a.time - b.time);
            if (this.cutoffs.length == 0) {
                this.latestCutoff = { time: this.startAt, ep: 0 };
            }
            else {
                this.latestCutoff = this.cutoffs[this.cutoffs.length - 1];
            }
            this.currentGetDataTime = new Date().getTime();
            if (this.currentGetDataTime < this.startAt) {
                this.status = 'not_start';
            }
            else if (this.currentGetDataTime > this.endAt) {
                this.status = 'ended';
            }
            else {
                this.status = 'in_progress';
            }
            this.getDailyIncrement(manualData.dailyIncrementDivisor);
            this.isExist = true;
            this.isInitfull = true;
            return;
        }
        if (this.isExist == false) {
            return
        }
        const now = Date.now();
        const ended = Number.isFinite(this.endAt) && now >= this.endAt;
        const justStarted = this.status === 'not_start' && this.startAt <= now;
        if (this.isInitfull && !justStarted && !(ended && this.status === 'in_progress')) {
            // A prewarmed cutoff may cross the 24-hour mark before the next tracker update.
            if (this.canPredict && !this.predictEP && this.cutoffs?.length) this.predict();
            return this.refreshForecast(requestedServer)
        }
        if (justStarted) this.status = 'in_progress';
        const [cutoffData] = await Promise.all([
            this.getFinalCutoffsData(ended, readTracker, options),
            this.refreshForecast(requestedServer),
        ]);
        if (!cutoffData || cutoffData.result === false) {
            this.isExist = false;
            return
        }
        if (Date.now() >= this.endAt) this.status = 'ended';
        this.applyCutoffs(cutoffData.cutoffs ?? [])
    }
    applyCachedPoints() {
        const previous = this.cutoffs ?? []
        const merged = mergeCutoffPoints(this, previous)
        if (merged === previous || merged.at(-1)?.time === previous.at(-1)?.time) return
        if (!this.dataSourceName.includes('实时')) {
            this.dataSourceName = previous.length ? `${this.dataSourceName} + 实时` : '实时'
        }
        this.currentGetDataTime = Date.now()
        this.status = this.currentGetDataTime > this.endAt ? 'ended' : 'in_progress'
        this.applyCutoffs(merged)
    }
    private applyCutoffs(points: { time: number, ep: number }[]) {
        this.isExist = true;
        this.cutoffs = points.map(point => ({ ...point }))
        if (this.cutoffs.length == 0) {
            const event = new Event(this.eventId)
            this.latestCutoff = { time: Number.isFinite(this.startAt) ? this.startAt : event.startAt[this.server], ep: 0 }
            return
        }
        else {
            this.latestCutoff = this.cutoffs[this.cutoffs.length - 1]
        }
        //rate
        let rateDataList = (mainAPI['rates'] ?? []) as [{ server: number, type: string, tier: number, rate: number }]
        let rateData = rateDataList.find((element) => {
            return element.server == this.server && element.type == this.eventType && element.tier == this.tier
        }
        )
        if (rateData == undefined) {
            this.rate = null
        }
        else {
            this.rate = rateData.rate
        }
        this.getDailyIncrement()
        //console.log(this.dailyIncrement)
        if (this.canPredict) this.predict()
        this.isInitfull = true
    }
    predict(points: readonly { time: number, ep: number }[] = this.cutoffs): number {
        if (!this.isExist || !this.canPredict) return 0;
        const event = this.event ?? (!Number.isFinite(this.startAt) || !Number.isFinite(this.endAt) ? new Event(this.eventId) : null)
        const startMs = Number.isFinite(this.startAt) ? this.startAt : event?.startAt?.[this.server]
        const endMs = Number.isFinite(this.endAt) ? this.endAt : event?.endAt?.[this.server]
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
            this.predictEP = 0
            return this.predictEP
        }
        let start_ts = Math.floor(startMs / 1000)
        let end_ts = Math.floor(endMs / 1000)
        let cutoff_ts: { time: number, ep: number }[] = []
        let maxEP = 0
        for (const element of points) {
            if (element.ep>=maxEP){
                cutoff_ts.push({ time: Math.floor(element.time / 1000), ep: element.ep })
                maxEP = element.ep
            }
           
        }
        try {
            var result = predict(cutoff_ts, start_ts, end_ts, this.rate ?? 0)
        } catch (e) {
            console.log(e)
            this.predictEP = 0
            return this.predictEP
        }
        this.predictEP = Math.floor(result.ep)
        return this.predictEP
    }
    private get activeForecast(): CutoffForecast | undefined {
        const now = Date.now();
        if (!this.isExist || !this.forecast || !this.cutoffs?.length || !this.canPredict ||
            this.forecast.asOf < this.predictionStartAt || now - this.forecast.asOf > forecastMaxAge ||
            this.latestCutoff.time >= this.endAt) return;
        return this.forecast;
    }
    get predictEP2(): number {
        const forecast = this.activeForecast;
        return forecast && this.latestCutoff.ep <= forecast.prediction ? forecast.prediction : 0;
    }
    getForecastHistory(): CutoffForecast['history'] {
        // Subsequent observations clip the projected path but never erase a former estimate.
        return this.activeForecast?.history ?? [];
    }
    checkCanBeReduce(timestamp:number){   // 只允许15/45分的数据被用于预测。
        const tempDateMin = ((Math.floor(timestamp / 60000) - LOCAL_TZ_OFFSET_MINUTES) % 60 + 60) % 60;
        return tempDateMin === 15 || tempDateMin === 45;
    }
    reduceAcc(useMillSecond:boolean = false,addLastestRecord:boolean=true,changeOrigin:boolean = false){
        var rate = 1000
        if (useMillSecond) rate = 1
        const cutoff_ts: { time: number, ep: number }[] = []
        //let cutoff_ori:Cutoff["cutoffs"]
        for (let i = 0; i < this.cutoffs.length-1; i++) {
            if (this.checkCanBeReduce(this.cutoffs[i].time) || i==0){
                const element = this.cutoffs[i]
                cutoff_ts.push({ time: Math.floor(element.time / rate), ep: element.ep })
                //if (changeOrigin) cutoff_ori.push({ time: Math.floor(element.time / rate), ep: element.ep})
            }
        }
        if (addLastestRecord) cutoff_ts.push({ time: (this.cutoffs.at(-1).time/rate), ep: (this.cutoffs.at(-1).ep) })
        if (changeOrigin) this.cutoffs = cutoff_ts
        return cutoff_ts
    }
    getPredictionHistory(): { time: number, ep: number }[] {
        if (!this.isExist || !this.canPredict || !this.cutoffs) {
            return []
        }
        const event = this.event ?? (!Number.isFinite(this.startAt) || !Number.isFinite(this.endAt) ? new Event(this.eventId) : null)
        const startMs = Number.isFinite(this.startAt) ? this.startAt : event?.startAt?.[this.server]
        const endMs = Number.isFinite(this.endAt) ? this.endAt : event?.endAt?.[this.server]
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
            return []
        }
        const start_ts = Math.floor(startMs / 1000)
        const end_ts = Math.floor(endMs / 1000)
        const cutoff_ts: { time: number, ep: number,index:number }[] = []
        // 精简PredictionHistory，加快计算速度。
        for (let i = 0; i < this.cutoffs.length; i++) {
            if (this.checkCanBeReduce(this.cutoffs[i].time) || i==0){
                const element = this.cutoffs[i]
                cutoff_ts.push({ time: Math.floor(element.time / 1000), ep: element.ep,index:i })
            }
        }

        const history: { time: number, ep: number }[] = []
        for (let i = 0; i < cutoff_ts.length; i++) {
            // Retain first-day observations as input, but never issue a first-day estimate.
            if (this.cutoffs[cutoff_ts[i].index].time < this.predictionStartAt) continue;
            let result
            try {
                result = predict(cutoff_ts.slice(0, i + 1), start_ts, end_ts, this.rate ?? 0)
            } catch (e) {
                continue
            }
            if (result && result.ep && !isNaN(result.ep) && result.ep !== 0) {
                history.push({ time: this.cutoffs[cutoff_ts[i].index].time, ep: Math.floor(result.ep) })
            }
        }
        return history
    }
    getDaysOfEvent(ts: number) {    // 天数从0开始。存在第0天。
        if (!this.startAt)  return  0;
        const offsetMs = getServerUtcOffset(this.server) * 60 * 60 * 1000
        const eventStartAtTime = normalizeTimestamp(this.startAt)
        //console.log(this.startAt)
        const timestamp = normalizeTimestamp(ts)

        const serverStartTime = eventStartAtTime + offsetMs

        const startDate = new Date(serverStartTime)

        const hour = startDate.getUTCHours()
        const minute = startDate.getUTCMinutes()
        const second = startDate.getUTCSeconds()
        const millisecond = startDate.getUTCMilliseconds()

        let firstDayEndServerTime =
            serverStartTime +
            ((86400000 + 4 * 60 * 60 * 1000)
                - hour * 60 * 60 * 1000
                - minute * 60 * 1000
                - second * 1000
                - millisecond)

        const firstDayEndTime = firstDayEndServerTime - offsetMs

        if (timestamp < firstDayEndTime) {
            return 0
        } else {
            return Math.ceil((timestamp - firstDayEndTime) / 86400000)
        }
    }
    preProcessCutoff(){ // 数据预处理
        if (this.status == "ended"){
            if (!this.cutoffs || this.cutoffs.length === 0) return;
            //console.log('预处理啊开始')
            let finalValue = this.cutoffs.at(-1).ep
            //console.log(finalValue)
            for(let i = this.cutoffs.length-1;i>0;i--){
                if (this.cutoffs[i].time > this.endAt){
                    this.cutoffs.pop()
                    continue
                }
                if (this.cutoffs[i].ep > finalValue){
                    this.cutoffs[i].ep = finalValue
                    continue
                }
                if (this.cutoffs[i].ep <= finalValue){
                    break
                }
            }
            this.cutoffs.at(-1).ep = finalValue
        }
    }
    getDailyIncrement(divisor: number = 10000){
        this.preProcessCutoff()
        if (!Number.isFinite(divisor) || divisor <= 0) divisor = 10000
        let score:number[] = []
        let time:number[] = []
        if (!this.cutoffs || this.cutoffs.length === 0){
            return
        }
        let nearest345Ts: { score: number; time: number }[] = [];
        let daysFlags = -1
        //console.log(this.server== Server.cn)
        
        for (const c of this.cutoffs) {
            const timestamp = normalizeTimestamp(c.time)
            const date = getDateByServerTimezone(timestamp, this.server)
//console.log(date.getUTCHours(),date.getUTCMinutes())
            if ((this.server == Server.cn || this.server == Server.tw || this.server == Server.jp)&&date.getUTCHours() === 3 ) {
                
                let utcmin = date.getUTCMinutes()
                if (utcmin ===45){
                    //console.log('find 3:45',timestamp,c.ep)
                    score.push(c.ep)
                    time.push(timestamp)
                    nearest345Ts = []
                    daysFlags = -1
                    continue
                }else{
                    if (utcmin > (45-5) &&  utcmin <(45+5)){    // 10分钟的容错
                        nearest345Ts.push({score:c.ep,time:timestamp})
                        daysFlags = date.getUTCDay()
                    }else if (utcmin > (45+10)){
                        if (daysFlags!=-1 && nearest345Ts.length!=0){
                            let absLess =Infinity
                            let t345 = new Date(nearest345Ts[0].time).setUTCMinutes(45)
                            let TimeFind = -1
                            let ValueFind = -1
                            t345 = new Date(t345).setUTCMilliseconds(0)
                            if (nearest345Ts.length==0) daysFlags=-1
                            if (nearest345Ts.length==1){
                                score.push(nearest345Ts[0].score)
                                time.push(nearest345Ts[0].time)
                                nearest345Ts=[]
                                daysFlags=-1
                            }else if(daysFlags!=-1){
                                //console.log(nearest345Ts)
                                // 查找最接近3:45的
                                nearest345Ts.forEach(x=>{
                                    let t = Math.abs(t345-x.time)
                                    if (t <=absLess){
                                        TimeFind = x.time
                                        ValueFind = x.score
                                    }
                                })
                                //console.log(ValueFind,TimeFind)
                                ValueFind>0?score.push(ValueFind):null
                                TimeFind>0?time.push(TimeFind):null
                                daysFlags=-1
                                nearest345Ts=[]
                            }
                        }
                        daysFlags=-1
                    }
                }
            }
        }
        const cutoffLastDataDays = this.getDaysOfEvent(this.cutoffs[this.cutoffs.length - 1].time)   // 最后一个数据的天数
        // 缺少 03:45 采样点时，用此前一小时内最接近的记录作为近似日界点（仅补已经跨日的历史天，避免 02:45~03:44 误标进行中的当天）。
        const approximateDays = new Set<number>()
        const recordedDays = new Set(time.map(timestamp => this.getDaysOfEvent(timestamp)))
        const fallback = new Map<number, { score: number; time: number }>()
        for (const c of this.cutoffs) {
            const timestamp = normalizeTimestamp(c.time)
            const date = getDateByServerTimezone(timestamp, this.server)
            const minuteOfDay = date.getUTCHours() * 60 + date.getUTCMinutes()
            if (minuteOfDay < 2 * 60 + 45 || minuteOfDay >= 3 * 60 + 45) continue
            const day = this.getDaysOfEvent(timestamp)
            if (day >= cutoffLastDataDays || recordedDays.has(day)) continue
            const previous = fallback.get(day)
            if (!previous || timestamp > previous.time) fallback.set(day, { score: c.ep, time: timestamp })
        }
        for (const [day, point] of fallback) {
            score.push(point.score)
            time.push(point.time)
            approximateDays.add(day)
        }
        const checkpoints = score.map((value, index) => ({ score: value, time: time[index] }))
            .sort((a, b) => a.time - b.time)
        score = checkpoints.map(point => point.score)
        time = checkpoints.map(point => point.time)

        let dailyIncrement = []
        let dailyIncrementInvaildDays:number[]  = []
        let scoreFinal:number[] = []
        var j = 0   // 临时天数存放
        // 头处理
        if (score.length == 0){
            for (var i = 0;i<=this.getDaysOfEvent(this.cutoffs[this.cutoffs.length-1].time);i++){
                if (this.getDaysOfEvent(this.cutoffs[this.cutoffs.length-1].time) == 0){
                    scoreFinal.push(this.cutoffs[this.cutoffs.length-1].ep)
                    break
                }
                const dayCount = this.getDaysOfEvent(this.cutoffs[this.cutoffs.length-1].time) + 1
                scoreFinal.push(Math.round(this.cutoffs[this.cutoffs.length-1].ep * (i + 1) / dayCount))  // 末日必须等于实际档线
                dailyIncrementInvaildDays.push(scoreFinal.length-1)  // 记录增量数据不完整的天数位置
                j++ // 增加一天
            }
        }
        
        for (var i = 0;i<score.length;i++){
            if (score.length == 0) break
            if (this.getDaysOfEvent(time[i]) == j){ // 如果当天相对于活动而言天数是i，说明数据完整
                if (this.getDaysOfEvent(time[i]) == 0){ // 如果是第0天，且有数据，说明第一天虽然不满24小时，但有数据了，就直接把第一天增量设为当天的ep
                    scoreFinal.push(score[i])
                    j++
                }
                else{       // 如果是第i天，且有数据，说明当天数据完整，直接用当天的ep减去前一天的ep就是当天的增量
                    scoreFinal.push(score[i])
                    j++
                }
            }else{  // i跟相对于getDaysOfEvent的结果不一致，说明当天数据不完整，进行插值计算
                // 当i = 0时，就说明要从0开始而不是score[i-1]开始插值
                if (this.getDaysOfEvent(time[i]) > j){  // 如果这个数据是大于标记天数的，则说明需要进行插值计算
                    let lostDays = this.getDaysOfEvent(time[i]) - j +1
                    let avgIncrementValue = Math.round((i==0?(score[i] - 0):(score[i] - score[i-1]))/lostDays)    // 计算丢失的天数的平均增量
                    for (var ld = 0;ld<lostDays;ld++){
                        scoreFinal.push(Math.round(i==0?0+ avgIncrementValue * (ld+1):score[i-1] + avgIncrementValue * (ld+1)))  // 把丢失的天数的数据补全
                        dailyIncrementInvaildDays.push(scoreFinal.length-1)  // 记录增量数据不完整的天数位置
                        j++ // 增加一天
                    }
                }
            }
        }
        // 尾处理 。当尾巴 this.getDaysOfEvent(time[time.length-1])不为1的时候，就说明尾是有多项数据缺失
        if (score.length != 0){
            for(var i = 0;i<cutoffLastDataDays - this.getDaysOfEvent(time[time.length-1]);i++){   // 如果tracker最后一个数据日期跟score最后一个数据的日期有差异，说名是尾巴，要处理
                if (score.length == 0) break
                let avgIncrementValue = Math.round(((this.cutoffs[this.cutoffs.length-1].ep - score[score.length-1]))/(cutoffLastDataDays - this.getDaysOfEvent(time[time.length-1])))    // 计算丢失的天数的平均增量
                scoreFinal.push(Math.round(score[score.length-1] + avgIncrementValue * (i+1)))  // 把丢失的天数的数据补全
                if(cutoffLastDataDays - this.getDaysOfEvent(time[time.length-1]) > 1)dailyIncrementInvaildDays.push(scoreFinal.length-1)
                j++ // 因该是没什么用的了，还是加一下吧
            }
        }
        for (var i = 0;i<scoreFinal.length;i++){   // 计算增量
            if (approximateDays.has(i) || approximateDays.has(i - 1)) dailyIncrementInvaildDays.push(i)
            if (i == 0){
                    dailyIncrement.push(`${Math.round(scoreFinal[i]/divisor)}${dailyIncrementInvaildDays.includes(i) ? '!' : ''}`)
            }
            else{
                    dailyIncrement.push(`${Math.round((scoreFinal[i] - scoreFinal[i-1])/divisor)}${dailyIncrementInvaildDays.includes(i) ? '!' : ''}` )
            }
        }
        this.dailyIncrement = dailyIncrement
        this.dailyIncrementOriginData = scoreFinal
    }
    getYesterdayIncrementRate(days?:number, divisor:number = 10000){    // 从0开始。
        if (!Number.isFinite(divisor) || divisor <= 0) divisor = 10000
        if (!this.cutoffs || this.cutoffs.length === 0){
            return null
        }
        let lastCutoffTime = this.cutoffs[this.cutoffs.length-1].time
        // HHWX数据源会在快要结活的时候改为每15分钟抓取一次，因此需要主动规避
        let usePrevPoint = false
        let UTCMin =  getDateByServerTimezone(lastCutoffTime, this.server).getUTCMinutes()
        let UTCHour = getDateByServerTimezone(lastCutoffTime,this.server).getUTCHours()
       // console.log(UTCHour,UTCMin)
        let lengthLimit =2
        if (this.cutoffs.length >= 2 && (UTCMin < 3 || (UTCMin >= 25 && UTCMin <= 35))){
            lastCutoffTime = this.cutoffs[this.cutoffs.length-2].time
            usePrevPoint = true
        }
        if (UTCMin == 45 && UTCHour == 3) lengthLimit++
        let curEventDays = this.getDaysOfEvent(lastCutoffTime)
        //console.log(curEventDays)
        if (!days) days = curEventDays-1    // 如果没有传入任何参数，则是跟昨日进行对比
        if (days == -1){
            let maxIncrementDays = -1;
            let maxIncrementDaysValue =-1
            for(let i = 1;i<this.dailyIncrement.length-1;i++){  // 避开第一天跟最后一天
                //console.log(typeof(this.dailyIncrement[i]))
                if (typeof(this.dailyIncrement[i]) == 'string'){
                    if(this.dailyIncrement[i].includes('!')) continue
                    if (Number(this.dailyIncrement[i]) > maxIncrementDaysValue){
                        maxIncrementDays = i
                        maxIncrementDaysValue = Number(this.dailyIncrement[i])
                    }
                }
                if (typeof(this.dailyIncrement[i]) == 'number' && this.dailyIncrement[i] > maxIncrementDaysValue){
                    maxIncrementDays = i
                    maxIncrementDaysValue = this.dailyIncrement[i]
                }
            }
            days = maxIncrementDays
            if (days >= curEventDays-1) return null // 查过一次了，不用再查了
            //console.log(days)
        }
        if (days == 0) return null
        let lastCutoffEp = this.cutoffs[this.cutoffs.length-(usePrevPoint?2:1)].ep
        const dateNow = getDateByServerTimezone(lastCutoffTime, this.server)
        const lastestUtcHour = dateNow.getUTCHours()    // 给予补偿，时区问题。
        const lastestUtcMinutes = dateNow.getUTCMinutes()
        const faultTolerant = (ftd:Date,h:number,m:number)=>{
            let h1 = ftd.getUTCHours()
            let m1 = ftd.getUTCMinutes()
            if (h1==h && m1 == m) return true
            let timeFtd = h1*3600 + m1*60
            let queryTime = h *3600 + m*60
            if (Math.abs(timeFtd - queryTime) > 6*60) return true
        }
        // 当传入days参数后，只提取对应的那一段
        let daysEndRecord = new Map<number,number>()    // 上一天的3:45
        let daysCurRecord = new Map<number,number>()    // 这一天的日增
        let daysEndRecordBestResult = new Map<number,number>()    // 上一天的3:45
        let daysCurRecordBestResult = new Map<number,number>()    // 这一天的日增
        /*
        for (const c of this.cutoffs) {
            let allowPushFlag = false
            const timestamp = normalizeTimestamp(c.time)
            const d = this.getDaysOfEvent(timestamp)
            if (d== days || d == days-1){
                allowPushFlag = true
            }
            if (d== curEventDays || d == curEventDays-1 ){
                allowPushFlag = true
            }
            const date = getDateByServerTimezone(timestamp, this.server)
            if (allowPushFlag && (this.server == Server.cn || this.server == Server.tw || this.server == Server.jp) &&faultTolerant(date,3,45)) {
                daysEndRecord.set(d,c.ep)
            }
            if (allowPushFlag && (this.server == Server.cn || this.server == Server.tw || this.server == Server.jp) &&faultTolerant(date,lastestUtcHour,lastestUtcMinutes)) {
                daysCurRecord.set(d,c.ep)
            }
        }
            */
        for (const c of this.cutoffs){
            // 如果curEventDays是昨天呢？
            const timestamp = normalizeTimestamp(c.time)
            const d = this.getDaysOfEvent(timestamp)
            const date = getDateByServerTimezone(timestamp, this.server)
            if (d == days || d == curEventDays){     // 如果是对比天数
                let h1 = date.getUTCHours()
                let m1 = date.getUTCMinutes()
                let total =  Math.abs((lastestUtcHour*3600+(lastestUtcMinutes*60))-(h1*3600+m1*60))
                if (daysCurRecordBestResult.has(d)){
                    if (daysCurRecordBestResult.get(d)>= total){
                        daysCurRecordBestResult.set(d,total)
                        daysCurRecord.set(d,c.ep)
                    }
                }else{
                    daysCurRecordBestResult.set(d,total)
                }
            }
            if (d == days-1 || d == curEventDays-1){
                let h1 = date.getUTCHours()
                let m1 = date.getUTCMinutes()
                let total =  Math.abs((3*3600+(45*60))-(h1*3600+m1*60))
                if (daysEndRecordBestResult.has(d)){
                    if (daysEndRecordBestResult.get(d)>= total){
                        daysEndRecordBestResult.set(d,total)
                        daysEndRecord.set(d,c.ep)
                    }
                }else{
                    daysEndRecordBestResult.set(d,total)
                }
            }
        }
        /*
        console.log(daysEndRecord)
        console.log(daysCurRecord)
        console.log(daysEndRecordBestResult)
        console.log(daysCurRecordBestResult)
        */
        let warnFlags = false
        // 判断是否需要标记时间不准确
        let warnValue = 8*60    // 警告阈值8分钟
        if (daysEndRecordBestResult.get(days-1) > warnValue || daysEndRecordBestResult.get(curEventDays-1) > warnValue || 
            daysCurRecordBestResult.get(days) >warnValue || daysCurRecordBestResult.get(curEventDays) > warnValue
        ){
            warnFlags = true
        }
        // 此时score里边应该会有两个数据，一个是昨日3:45，一个是今日3:45的数据
        let TodaysIncrement = daysEndRecord.get(curEventDays-1)?(lastCutoffEp - daysEndRecord.get(curEventDays-1)):null
        let PreCmpDaysIncrement = (daysEndRecord.get(days-1) && daysCurRecord.get(days))?( daysCurRecord.get(days) - daysEndRecord.get(days-1) ):null
        if (TodaysIncrement == null || PreCmpDaysIncrement == null ) return null
        let rate:number = TodaysIncrement / PreCmpDaysIncrement
        let tips = '昨日'   
        if (days != curEventDays-1) tips = `Day${days+1}`     // days是从0开始的
        let result =  `${tips}同时刻日增${Math.round((PreCmpDaysIncrement)/divisor)} 现在是${tips}的${Math.round(rate * 100)}%${rate*100>=100?'↑':'↓'}${warnFlags?' !':''}`
        //console.log(result)
        return result
    }
    getAnyCutoffSpeedByTime(ts:number=0,prevTimeOffset:number=3600000){
        return computeCutoffSpeedByTime(this.cutoffs, ts, prevTimeOffset);
    }
    getHourlySpeedData(intervalMs: number = 3_600_000): HourlySpeedPoint[] {
        if (this.isExist == false || !this.cutoffs) {
            return [];
        }
        return sampleCutoffHourlySpeed(this.cutoffs, this.startAt, this.endAt, intervalMs);
    }
    checkIfTsExist(ts:number):number{
        if (this.cutoffs.length == 0) return 0;
        let left = 0
        let right = this.cutoffs.length-1
        while (left <= right) {
            let middle = Math.floor(left + ((right - left) / 2))
            if (ts < this.cutoffs[middle].time){
                // 需要往右边查找
                right = middle-1
            }else if (ts > this.cutoffs[middle].time){
                // 往左边找
                left = middle +1
            }else if (ts == this.cutoffs[middle].time){
                return middle //  这里直接返回middle，方便后续对比
            }
        }
        return 0
    }
    findNearestTsIndex(ts:number):number{   // 找最相似的
        if (this.cutoffs.length == 0) return -1;
        if (this.cutoffs.length == 1) return 0;
        let left = 0
        let right = this.cutoffs.length-1
        //console.log(right)
        let findIndex = -1
        //let findTs = this.cutoffs[this.cutoffs.length-1].time
        while (left <= right) {
            //if (left == right) return left  这个貌似不是最优，，，
            let middle = Math.floor(left + ((right - left) / 2))
            //console.log('middle:',middle)
            if (ts == this.cutoffs[middle].time){
                return middle // 相同的直接返回，虽然 概率不大
            }
            else if (ts < this.cutoffs[middle].time){
                // 需要往左边查找
                right = middle-1
            }else if (ts > this.cutoffs[middle].time){
                // 往右边找
                left = middle +1
            }
            //console.log('left:',left,'right',right)

        }
        // 结束后，比较left与right哪个更接近
        if (right<0) return 0
        if (left >= this.cutoffs.length) return this.cutoffs.length-1
        let absLeft = Math.abs(this.cutoffs[left].time - ts)
        let absRight = Math.abs(this.cutoffs[right].time - ts)
        
        if (absLeft < absRight){
            return left
        }else if(absLeft > absRight){
            return right
        }else if (absLeft == absRight){
            return left
        }
        return findIndex

        // 最喜欢天音了最喜欢天音了最喜欢天音了
        // 呃呃，我不是音gachi但是我确实喜欢
        // 天音真的是一个很努力的女生。你们不要黑她好吗，我很喜欢天音的努力，很喜欢他为Morfonica的努力付出

        // 莲之空是什么不认识。
        // 眩耀夜行我说真好听吧。
    }
    getChartData(setStartToZero = false): { x: number, y: number }[] {
        if (this.isExist == false || !this.cutoffs?.length) {
            return [];
        }
        const chartData = [{ x: setStartToZero ? 0 : this.startAt, y: 0 }];

        // 在访问 this.cutoffs[0].time 之前检查 this.cutoffs 是否存在且长度大于0
        // 对Chart的精度进行下降，加快绘制速度
        let chartDataReduce = this.cutoffs.length > 580?this.reduceAcc(true,true,false):this.cutoffs
        let tempTime = chartDataReduce && chartDataReduce.length > 0 ? chartDataReduce[0].time : null;
        // 如果 tempTime 为 null，则后续逻辑应当考虑这种情况以避免错误
        let ep = -1
        for (let i = 0; i < chartDataReduce.length; i++) {
            const element = chartDataReduce[i];
            if (element.ep>=ep || i === chartDataReduce.length - 1){ // 保留上游修正过的实测尾点
                ep = element.ep
            }else if (element.ep<ep){
                //console.log('EP异常：上一个EP是',ep,'现在EP是',element.ep,'差值',ep-element.ep)
                continue
            }
            if (setStartToZero) { 
                // 确保 tempTime 不为 null 才执行减法操作
                chartData.push({ x: tempTime ? (element.time - this.startAt) : 0, y: element.ep });
            } else {
                chartData.push({ x: element.time, y: element.ep });
            }
            tempTime = element.time;
        }
        return chartData;
    }
    getPredictChartData(setStartToZero = false): { x: number, y: number }[] {
        if (!this.predictEP2) return [];
        // Clip on every draw, so newer tracker and pushed points always win over the cached forecast.
        const anchor = this.latestCutoff;
        const future = this.forecast.cutoffs.filter(p => p.time > anchor.time && p.ep >= anchor.ep);
        const origin = setStartToZero ? this.startAt : 0;
        return [anchor, ...future].map(p => ({ x: p.time - origin, y: p.ep }));
    }
    getAvgDailyIncrement(acc:number=10000){

        // 仅从第二天开始统计到倒数第二天结束
        //console.log(this.dailyIncrementOriginData.length)
        if (this.dailyIncrementOriginData.length <3) return 0
        let len = this.dailyIncrementOriginData.length
        let totalEp = this.dailyIncrementOriginData[len-2] - this.dailyIncrementOriginData[0]
        let CutoffAvgDailyIncrementVal = Math.round((totalEp /(len-2) ) /acc)
        return CutoffAvgDailyIncrementVal
    }

}

export function loadCutoff(eventId: number, server: Server, tier: number, manualOptions?: ManualCutoffOptions){
    if (manualOptions){
        return new Cutoff(eventId,server,tier,manualOptions)
    }else{
        if (hasSubscriptCache(server,eventId,tier)){
            return readSubscriptCache(server,eventId,tier)
        }
        else{
            return  new Cutoff(eventId,server,tier,manualOptions)
        }
    }
}

// 音宝音宝，，，


// 优化：如果用户指定了一个当前服务器不存在的活动，则默认寻找日服（甚至是5001的台服）
// 允许使用预测排期判定开活时，已到达预测开始时间则保留原服务器。
export function checkCutoffEventIfNeedFallbackToUpperServer(eventId:number,server:Server,tier?:number,now:number = Date.now()):Server{
    const eIdStr = `${eventId}`
    const rawEvent = mainAPI["events"]?.[eIdStr]
    if (!rawEvent) return server
    if (rawEvent.startAt?.[server] != null) return server
    const predictedWindow = getResolvedEventTimeWindow(eventId, server)
    if (predictedWindow && now >= predictedWindow.startAt) return server
    const preferList = [Server.jp,Server.cn,Server.tw,Server.en,Server.kr]
    for(const s of preferList){
        if (s == server) continue
        if (rawEvent.startAt?.[s] != null){
            if (tier){
                const checkTier = tierListOfServer[Server[s]]?.includes(tier) ?? false
                if (checkTier){
                    server = s
                    return server
                }
            }
            else{
                server = s
                break
            }
        }
    }
    return server
}
