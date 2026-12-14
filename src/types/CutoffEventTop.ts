import { Server } from "@/types/Server";
import { Event, getResolvedEventTimeWindow } from '@/types/Event';
import { getCutoffEventTopData } from "@/api/cutoffDataSource";
import { buildLttbSeriesFromTimeline, MAX_CHART_POINTS_PER_DATASET } from "@/components/chart_Timeline";
import {
    buildPlayerSnapshotTimeline,
    buildTopPointsIndex,
    getTopTierHistory,
    PlayerTimePoint,
    TopPointsIndex,
    TopTierHistoryResult,
} from "@/types/TrackerTop";


export class CutoffEventTop{
    eventId:number;
    server:Server;
    startAt:number;
    endAt:number;
    status: 'not_start' | 'in_progress' | 'ended';
    isInitfull: boolean = false;
    isExist = false;
    dataSourceName = 'Bestdori';
    points:{
        time:number,
        uid:number,
        value:number
    }[];
    users:{
        uid:number,
        name:string,
        introduction:string,
        rank:number,
        sid:number,
        strained:number,
        degrees:number[]
        ranking:number,
        currentPt:number
    }[];
    private pointsIndex?: TopPointsIndex;
    private indexedPointsRef?: CutoffEventTop['points'];
    private userByUid?: Map<number, CutoffEventTop['users'][number]>;
    private indexedUsersRef?: CutoffEventTop['users'];
    constructor(eventId:number,server:Server){
        //console.log(server)
        const event = new Event(eventId)
        if(!event.isExist){
            this.isExist = false;
            return;
        }
        this.eventId = eventId;
        this.server = server;
        this.isExist = true;
        const resolvedWindow = getResolvedEventTimeWindow(event, server);
        this.startAt = resolvedWindow ? resolvedWindow.startAt : event.startAt[server];
        this.endAt = resolvedWindow ? resolvedWindow.endAt : event.endAt[server];
        var time = Date.now();
        if (this.startAt == null || !Number.isFinite(this.startAt) || time < this.startAt) {
            this.status = 'not_start';
        }
        else if (this.endAt != null && Number.isFinite(this.endAt) && time > this.endAt) {
            this.status = 'ended';
        }
        else {
            this.status = 'in_progress';
        }
    }
    async initFull(interval = 0){
        if (!this.isExist){
            return
        }
        if(this.isInitfull){
            return;
        }
        const result = await getCutoffEventTopData({
            server: this.server,
            eventId: this.eventId,
            interval,
            forceReadCache: this.status == 'ended',
            validateFreshness: this.status == 'ended',
            endAt: this.endAt,
        })
        if(!result || result.data == undefined){
            this.isExist = false;
            return;
        }
        this.dataSourceName = result.sourceName
        const topData = result.data
        this.isExist = true;
        this.points = topData['points'] as {
            time:number,
            uid:number,
            value:number
        }[];
        this.users = topData['users'] as {
            uid:number,
            name:string,
            introduction:string,
            rank:number,
            sid:number,
            strained:number,
            degrees:number[],
            ranking:number,
            currentPt:number
        }[];
        if(this.points.length == 0 || this.users.length == 0){//如果没有数据，返回不存在
            this.isExist = false
            return
        }
        this.ensurePointsIndex();
        const userMap = this.ensureUsersIndex();
        var latestRanking = this.getLatestRanking();
        for(let j =0;j<latestRanking.length;j++){
            const user = userMap?.get(latestRanking[j].uid);
            if(user){
                user.ranking = j+1;
                user.currentPt = latestRanking[j].point;
            }
        }
        this.isInitfull = true
    }

    private ensurePointsIndex(): TopPointsIndex | undefined {
        if (!this.points || this.points.length === 0) return undefined;
        if (!this.pointsIndex || this.indexedPointsRef !== this.points) {
            this.pointsIndex = buildTopPointsIndex(this.points, 10);
            this.indexedPointsRef = this.points;
        }
        return this.pointsIndex;
    }

    private ensureUsersIndex(): Map<number, CutoffEventTop['users'][number]> | undefined {
        if (!this.users) return undefined;
        if (!this.userByUid || this.indexedUsersRef !== this.users) {
            this.userByUid = new Map();
            for (let i = 0; i < this.users.length; i++) {
                this.userByUid.set(this.users[i].uid, this.users[i]);
            }
            this.indexedUsersRef = this.users;
        }
        return this.userByUid;
    }

    getTopTierHistory(tier = 10): TopTierHistoryResult {
        if (tier === 10) {
            return this.ensurePointsIndex()?.history ?? { cutoffs: [], latestRanking: [] };
        }
        return getTopTierHistory(this.points ?? [], tier);
    }

    getTrackedUids(): number[] {
        const idx = this.ensurePointsIndex();
        return idx ? Array.from(idx.pointsByUid.keys()) : [];
    }

    getPlayerPoints(uid: number): readonly PlayerTimePoint[] {
        return this.ensurePointsIndex()?.pointsByUid.get(uid) ?? [];
    }

    getPlayerSnapshotTimeline(uid: number, order: 'asc' | 'desc' = 'asc', normalizeTime = true): PlayerTimePoint[] {
        const idx = this.ensurePointsIndex();
        return idx ? buildPlayerSnapshotTimeline(idx, uid, order, normalizeTime) : [];
    }

    getChartData(setStartToZero = false, playerId?: number, excludedPlayerIds?: ReadonlySet<number>): { [key: number]: { x: number, y: number }[] } {
        if (this.isExist == false) {
            return;
        }
        const idx = this.ensurePointsIndex();
        if (!idx) return {};
        const chartDate: { [key: number]: { x: number, y: number }[] } = {};
        if (playerId != undefined) {
            if (excludedPlayerIds?.has(playerId)) return chartDate;
            const pts = idx.pointsByUid.get(playerId);
            if (pts && pts.length > 0) {
                chartDate[playerId] = buildLttbSeriesFromTimeline(pts, this.startAt, setStartToZero, MAX_CHART_POINTS_PER_DATASET);
            }
            return chartDate;
        }
        for (const [uid, pts] of idx.pointsByUid) {
            if (excludedPlayerIds?.has(uid) || pts.length === 0) continue;
            chartDate[uid] = buildLttbSeriesFromTimeline(pts, this.startAt, setStartToZero, MAX_CHART_POINTS_PER_DATASET);
        }
        return chartDate;
    }
    getLatestRanking():{uid:number,point:number}[]{
        var result:{uid:number,point:number}[] =[]
        var index = Math.max(0, this.points.length - 10);
        while(index<this.points.length){
            const element = this.points[index];
            result.push({uid:element.uid,point:element.value});
            index ++;
        }
        result.sort((a,b)=>b.point-a.point)
        return result;
    }
    getUserByUid(id:number):{
        uid:number,
        name:string,
        introduction:string,
        rank:number,
        sid:number,
        strained:number,
        degrees:number[]
        ranking:number,
        currentPt:number
    }{
        return this.ensureUsersIndex()?.get(id);
    }
    getUserNameById(id:number):string{
        return this.ensureUsersIndex()?.get(id)?.name;
    }
    getUserAvgScoreById(id:number):number{
        if (!this.isInitfull) return 0
        const userRankingTable = this.getPlayerPoints(id)
        //console.log(userRankingTable.length)
        // 取25%~65%之间的分数
        let x = Math.round(userRankingTable.length * 0.25)
        let y = Math.round(userRankingTable.length * 0.65)
        let z = 0;
        let totalPoint = 0;
        for(let i =x;i<y;i++){
            if (i <= 0) continue;
            let value = (userRankingTable[i].value - userRankingTable[i-1].value)
            
            if (((userRankingTable[i].time - userRankingTable[i-1].time) <= 2*60*1000) && value!=0 ){   // 反炸
                z++
                totalPoint+=value
            }
        }
        //console.log(totalPoint,z,Math.round(totalPoint / z))
        //console.log(Math.round(totalPoint / z))
        return Math.round(totalPoint / z)
    }
}
