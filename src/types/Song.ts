import { callAPIAndCacheResponse } from '@/api/getApi'
import { Image } from 'skia-canvas'
import { downloadFile } from '@/api/downloadFile'
import { getServerByPriority, Server } from '@/types/Server'
import mainAPI, { getMainAPIRevision } from '@/types/_Main'
import { Bestdoriurl } from '@/config'
import { arraysEqual } from '@/api/utils'
import { stringToNumberArray } from '@/types/utils'
import { assetErrorImageBuffer } from "@/image/utils";
import { loadImageScoped } from '@/image/renderScope';

export const difficultyName = {//难度名称
    0: "easy",
    1: "normal",
    2: "hard",
    3: "expert",
    4: "special"
}

export const tagNameList = {
    'normal': '原创曲',
    'anime': '翻唱曲',
    'tie_up': 'EXTRA歌曲',
}

export const difficultyColorList = [ //画难度时使用的配色
    "#8eb4fd",
    "#a6f692",
    "#fbdf8c",
    "#ff898b",
    "#f383cb"
]
export const difficultyNameList = [ //难度名称List
    'easy',
    'normal',
    'hard',
    'expert',
    'special'
]

export function normalizeSongDifficulty(rawDifficulty: any): Song['difficulty'] {
    if (!rawDifficulty || typeof rawDifficulty !== 'object') {
        return {};
    }
    const normalized: Song['difficulty'] = {};
    for (const key of Object.keys(rawDifficulty)) {
        const entry = rawDifficulty[key];
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        normalized[key as any] = Array.isArray(entry.publishedAt)
            ? { ...entry, publishedAt: stringToNumberArray(entry.publishedAt) }
            : { ...entry };
    }
    return normalized;
}

export function mergeTimestampArrays(
    primary?: Array<number | null>,
    fallback?: Array<number | null>,
): Array<number | null> {
    const len = Math.max(primary?.length ?? 0, fallback?.length ?? 0);
    const merged: Array<number | null> = [];
    for (let i = 0; i < len; i++) {
        merged.push(primary?.[i] ?? fallback?.[i] ?? null);
    }
    return merged;
}

export function mergeSongDifficulty(
    primary: Song['difficulty'],
    fallback: Song['difficulty'],
): Song['difficulty'] {
    const merged: Song['difficulty'] = {};
    const keys = new Set([
        ...Object.keys(fallback ?? {}),
        ...Object.keys(primary ?? {}),
    ]);
    for (const key of keys) {
        const fallbackEntry = fallback?.[key as any];
        const primaryEntry = primary?.[key as any];
        if (primaryEntry && fallbackEntry) {
            const entry = { ...fallbackEntry, ...primaryEntry };
            if (Array.isArray(primaryEntry.publishedAt) || Array.isArray(fallbackEntry.publishedAt)) {
                entry.publishedAt = mergeTimestampArrays(primaryEntry.publishedAt, fallbackEntry.publishedAt);
            }
            merged[key as any] = entry;
        } else {
            const entry = primaryEntry ?? fallbackEntry;
            merged[key as any] = entry.publishedAt
                ? { ...entry, publishedAt: [...entry.publishedAt] }
                : { ...entry };
        }
    }
    return merged;
}

export function isSongDetailStale(songData: any, mainSongData: any): boolean {
    if (!mainSongData) {
        return false;
    }
    const detailPublishedAt = stringToNumberArray(songData?.publishedAt ?? []);
    const mainPublishedAt = stringToNumberArray(mainSongData?.publishedAt ?? []);
    if (!arraysEqual(detailPublishedAt, mainPublishedAt)) {
        return true;
    }
    const mainDiff = mainSongData?.difficulty;
    const detailDiff = songData?.difficulty;
    if (mainDiff && typeof mainDiff === 'object') {
        for (const key of Object.keys(mainDiff)) {
            if (!detailDiff || !detailDiff[key]) {
                return true;
            }
            const mainDiffPublished = mainDiff[key]?.publishedAt;
            if (Array.isArray(mainDiffPublished)) {
                const detailDiffPublished = stringToNumberArray(detailDiff[key]?.publishedAt ?? []);
                if (!arraysEqual(detailDiffPublished, stringToNumberArray(mainDiffPublished))) {
                    return true;
                }
            }
        }
    }
    return false;
}

export class Song {
    songId: number;
    isExist = false;
    data: object;
    tag: string;
    bandId: number;
    jacketImage: Array<string>;
    musicTitle: Array<string | null>;
    publishedAt: Array<number | null>;
    closedAt: Array<number | null>;
    difficulty: {
        [difficultyId: number]: {
            playLevel: number,
            multiLiveScoreMap?: object,
            notesQuantity?: number,
            scoreC?: number,
            scoreB?: number,
            scoreA?: number,
            scoreS?: number,
            scoreSS?: number,
            publishedAt?: Array<number | null>,
        }
    };
    length: number;
    notes: {
        [difficultyId: number]: number
    };
    bpm: {
        [difficultyId: number]: Array<{
            bpm: number,
            start: number,
            end: number
        }>
    }


    //other
    bgmId: string;
    bgmFile: string;
    seq: number;
    achievements: Array<{
        musicId: number,
        achievementType: string,
        rewardType: string,
        quantity: number,
    }>
    detail: {
        lyricist: string[],
        composer: string[],
        arranger: string[],
    }
    howToGet: Array<string | null>
    //用于模糊搜索
    songLevels: number[] = []
    nickname: string | null = null;

    //meta数据
    hasMeta = false;

    meta: {
        [difficultyId: number]: {
            [skillDuration: number]: [
                withoutFeverWithoutSkill: number,
                withoutFeverWithSkill: number,
                withFeverWithoutSkill: number,
                withFeverWithSkill: number
            ]
        }
    }

    isInitfull = false

    constructor(songId: number,apiData?:object) {
        this.songId = songId
        let songData
            songData = mainAPI['songs'][songId.toString()]
        
        if (songData == undefined) {
            this.isExist = false;
            return
        }

        this.isExist = true;
        this.data = songData
        this.tag = songData['tag']
        this.bandId = songData['bandId']
        this.jacketImage = songData['jacketImage']
        this.musicTitle = songData['musicTitle']
        this.publishedAt = songData['publishedAt'] ? stringToNumberArray(songData['publishedAt']) : [];
        this.closedAt = songData['closedAt'] ? stringToNumberArray(songData['closedAt']) : [];
        this.difficulty = normalizeSongDifficulty(songData['difficulty'])
        this.length = songData['length']
        this.notes = songData['notes']
        this.bpm = songData['bpm']
        this.nickname = songData['nickname']
        for (let i in this.difficulty) {
            const playLevel = this.difficulty[i].playLevel;
            this.songLevels.push(playLevel !== undefined ? playLevel : 0);
        }

        //meta数据
        const metaData = mainAPI['meta'][songId.toString()]
        if (metaData == undefined) {
            return
        }
        this.hasMeta = true
        this.meta = metaData

    }
    async initFull() {
        if (this.isInitfull) {
            return
        }
        if (this.isExist == false) {
            return
        }
        const prevPublishedAt = this.publishedAt;
        const prevClosedAt = this.closedAt;
        const prevDifficulty = this.difficulty;

        const songData = await this.getData()

        this.data = songData

        this.tag = songData['tag']
        this.bandId = songData['bandId']
        this.jacketImage = songData['jacketImage']
        this.musicTitle = songData['musicTitle']
        const detailPublishedAt = songData['publishedAt'] ? stringToNumberArray(songData['publishedAt']) : [];
        const detailClosedAt = songData['closedAt'] ? stringToNumberArray(songData['closedAt']) : [];
        const detailDifficulty = normalizeSongDifficulty(songData['difficulty']);
        this.publishedAt = mergeTimestampArrays(detailPublishedAt, prevPublishedAt);
        this.closedAt = mergeTimestampArrays(detailClosedAt, prevClosedAt);
        this.difficulty = mergeSongDifficulty(detailDifficulty, prevDifficulty);
        this.length = songData['length']
        this.notes = songData['notes']
        this.bpm = songData['bpm']

        //other
        this.bgmId = songData['bgmId']
        this.bgmFile = songData['bgmFile']
        this.achievements = songData['achievements']
        this.seq = songData['seq']
        this.detail = {
            lyricist: songData['lyricist'],
            composer: songData['composer'],
            arranger: songData['arranger'],
        }
        this.howToGet = songData['howToGet']
        this.isInitfull = true
    }
    async getData() {
        let songData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/songs/${this.songId}.json`, 1, 3, false, 0)
        const mainSongData = mainAPI['songs']?.[this.songId.toString()]
        if (isSongDetailStale(songData, mainSongData)) {
            try {
                songData = await callAPIAndCacheResponse(`${Bestdoriurl}/api/songs/${this.songId}.json`, 0, 1, false, 2)
            } catch {
                // Fall back to cached songData when offline or upstream refresh fails; initFull merges mainAPI timestamps.
            }
        }
        return songData
    }
    isAvailableOn(server: Server, time: number): boolean {
        const publishedAt = this.publishedAt?.[server];
        const closedAt = this.closedAt?.[server];
        return Number.isFinite(publishedAt) && publishedAt > 0 && publishedAt <= time && !(closedAt > 0 && closedAt <= time);
    }
    getSongRip(): number {
        return Math.ceil(this.songId / 10) * 10
    }
    private async fetchSongJacketBufferWithFallback(jacketImageUrl: string): Promise<Buffer> {
        let jacketImageBuffer = await downloadFile(jacketImageUrl);
        if (jacketImageBuffer.equals(assetErrorImageBuffer)) {
            console.log("download failed, try to download jacket from other servers");
            const servers = ['jp', 'cn', 'en', 'tw', 'kr'];
            const jacketImageName = this.jacketImage[this.jacketImage.length - 1];
            for (const server of servers) {
                const retryUrl = `${Bestdoriurl}/assets/${server}/musicjacket/musicjacket${this.getSongRip()}_rip/assets-star-forassetbundle-startapp-musicjacket-musicjacket${this.getSongRip()}-${jacketImageName.toLowerCase()}-jacket.png`;
                jacketImageBuffer = await downloadFile(retryUrl, true, false, 1);
                if (!jacketImageBuffer.equals(assetErrorImageBuffer)) break;
            }
        }
        return jacketImageBuffer;
    }

    async getSongJacketImage(displayedServerList: Server[] = [Server.jp, Server.cn],cacheOnly=false): Promise<Image> {
        const jacketImageUrl = this.getSongJacketImageURL(displayedServerList)
        const image = await loadImageScoped(jacketImageUrl, () => this.fetchSongJacketBufferWithFallback(jacketImageUrl))
        return cacheOnly ? null : image
    }
    async getSongJacketBuffer(displayedServerList: Server[] = [Server.jp, Server.cn],cacheOnly=false): Promise<Buffer> {
        const jacketImageUrl = this.getSongJacketImageURL(displayedServerList)
        var jacketImageBuffer = await downloadFile(jacketImageUrl)
        //下载失败自动尝试切换服务器下载
        if (jacketImageBuffer.equals(assetErrorImageBuffer)) {
            console.log("download failed, try to download jacket from other servers")
          const servers = ['jp', 'cn', 'en', 'tw', 'kr'];
          var jacketImageName = this.jacketImage[this.jacketImage.length - 1];
          for (const server of servers) {
            const retryUrl = `${Bestdoriurl}/assets/${server}/musicjacket/musicjacket${this.getSongRip()}_rip/assets-star-forassetbundle-startapp-musicjacket-musicjacket${this.getSongRip()}-${jacketImageName.toLowerCase()}-jacket.png`;
            jacketImageBuffer = await downloadFile(retryUrl, true, false, 1);
            if (!jacketImageBuffer.equals(assetErrorImageBuffer)) break;
          }
        }
        return cacheOnly?null:await jacketImageBuffer
    }
    getSongJacketImageURL(displayedServerList?: Server[]): string {
        var server = getServerByPriority(this.publishedAt, displayedServerList)
        var jacketImageName = this.jacketImage[this.jacketImage.length - 1]
        var songRip = this.getSongRip();
        if (this.songId == 13 || this.songId == 40) {
            songRip = 30;
        } else if(this.songId == 273) { //针对273的修复
            server = Server.cn;
        }
        var jacketImageUrl = `${Bestdoriurl}/assets/${Server[server]}/musicjacket/musicjacket${songRip}_rip/assets-star-forassetbundle-startapp-musicjacket-musicjacket${songRip}-${jacketImageName.toLowerCase()}-jacket.png`
        return jacketImageUrl
    }
    getTagName(): string {
        if (this.tag == undefined) {
            return this.tag
        }
        return tagNameList[this.tag]
    }
    async getSongChart(difficultyId: number,retry = false): Promise<any> {
        try{
            const songChart = await callAPIAndCacheResponse(`${Bestdoriurl}/api/charts/${this.songId}/${difficultyName[difficultyId]}.json`,1/0,2,false,0)
            return songChart
        }
        catch(e){
            return null
        }
    }
    getMaxMetaDiffId(withFever: boolean = true): number{
        var maxDiff = 0, maxMeta = 0
        for (var i in this.difficulty) {
            const difficultyId = parseInt(i)
            const meta = this.calcMeta(withFever, difficultyId)
            if (meta > maxMeta) {
                maxDiff = difficultyId
                maxMeta = meta
            }
        }
        return maxDiff
    }
    /*
    第一个键是歌曲ID，第二个键是难度ID，第三个键是技能时长
    取到的数组是[ 非fever非技能占比, 非fever技能占比, fever非技能占比, fever技能占比 ]
    天下EX，7秒技能的话就取meta[125][3][7]
    返回[ 1.7464, 2.1164, 2.0527, 2.789 ]
    协力带fever，只看2.0527, 2.789
    如果技能是115%的话总百分比为2.0527 + 215% * 2.789

    上面那个算出来之后，最后再乘准确度加成1.1 * P% + 0.8 * (1 - P%)
    得到的就和站上meta的数字一样了
    然后乘上队伍综合力就行
    */

    calcMeta(withFever: boolean, difficultyId: number, scoreUpMaxValue: number = defaultSongMetaSkill.scoreUp, skillDuration: number = defaultSongMetaSkill.duration, accruacy: number = 100): number {
        if (this.hasMeta == false) {
            return 0
        }
        if (withFever) {
            var skillParameter = this.meta[difficultyId][skillDuration][2] + (100 + scoreUpMaxValue) / 100 * this.meta[difficultyId][skillDuration][3]
        }
        else {
            var skillParameter = this.meta[difficultyId][skillDuration][0] + (100 + scoreUpMaxValue) / 100 * this.meta[difficultyId][skillDuration][1]
        }
        var scoreParameter = skillParameter * (1.1 * accruacy / 100 + 0.8 * (1 - accruacy / 100))
        return scoreParameter
    }
}

export function getLatestReleasedSongs(server: Server, now: number = Date.now()): Song[] {
    let latestPublishedAt = -Infinity;
    let latestSongs: Song[] = [];
    for (const id of Object.keys(mainAPI['songs'])) {
        const song = new Song(Number(id));
        if (!song.isAvailableOn(server, now)) continue;

        const publishedAt = song.publishedAt[server];
        if (publishedAt > latestPublishedAt) {
            latestPublishedAt = publishedAt;
            latestSongs = [song];
        } else if (publishedAt === latestPublishedAt) {
            latestSongs.push(song);
        }
    }
    return latestSongs;
}

//获取时间范围内指定服务器推出的新歌
export function getPresentSongList(mainServer: Server, start: number = Date.now(), end: number = Date.now()): Song[] {
    var songList: Array<Song> = []
    var songListMain = mainAPI['songs']

    for (const songId in songListMain) {
        if (Object.prototype.hasOwnProperty.call(songListMain, songId)) {
            const song = new Song(parseInt(songId))
            // 检查活动的发布时间和结束时间是否在指定范围内
            if (song.publishedAt[mainServer] == null) {
                continue
            }
            if (song.publishedAt[mainServer] <= end && song.publishedAt[mainServer] >= start) {
                songList.push(song)
            }
            for (let i in song.difficulty) {
                const diffPublishedAt = song.difficulty[i].publishedAt?.[mainServer];
                if (diffPublishedAt != null) {
                    if (diffPublishedAt <= end && diffPublishedAt >= start) {
                        songList.push(song)
                    }
                }
            }
        }
    }

    return songList
}
export interface songInRank {
    songId: number,
    difficulty: number,
    meta: number,
    rank: number
}
export interface SongMetaSkill {
    scoreUp: number,
    duration: number
}

export const defaultSongMetaSkill: Readonly<SongMetaSkill> = { scoreUp: 100, duration: 7 }

let metaRankingCacheSongsRef: object | null = null;
let metaRankingCacheMetaRef: object | null = null;
let metaRankingCacheSongsCount = -1;
let metaRankingCacheRevision = -1;
const defaultMetaRankingCache = new Map<string, ReadonlyArray<songInRank>>();

let allSongsCacheSongsRef: object | null = null;
let allSongsCacheMetaRef: object | null = null;
let allSongsCacheCount = -1;
let allSongsCacheRevision = -1;
let allSongsCachedList: Song[] = [];

export function getAllSongsCached(): Song[] {
    const songsObj = mainAPI['songs'];
    const metaObj = mainAPI['meta'];
    if (!songsObj) return [];
    const keys = Object.keys(songsObj);
    const rev = typeof getMainAPIRevision === 'function' ? getMainAPIRevision() : 0;
    if (
        songsObj !== allSongsCacheSongsRef ||
        metaObj !== allSongsCacheMetaRef ||
        keys.length !== allSongsCacheCount ||
        rev !== allSongsCacheRevision
    ) {
        allSongsCacheSongsRef = songsObj;
        allSongsCacheMetaRef = metaObj;
        allSongsCacheCount = keys.length;
        allSongsCacheRevision = rev;
        allSongsCachedList = keys.map((k) => new Song(Number(k)));
    }
    return allSongsCachedList;
}

export function getMetaRanking(Fever: boolean, mainServer: Server, skill?: SongMetaSkill): songInRank[] {
    const isDefaultSkill =
        skill === undefined ||
        (skill.scoreUp === defaultSongMetaSkill.scoreUp && skill.duration === defaultSongMetaSkill.duration);
    const songsObj = mainAPI['songs'];
    const metaObj = mainAPI['meta'];
    const metaKeys = Object.keys(metaObj ?? {});
    const rev = typeof getMainAPIRevision === 'function' ? getMainAPIRevision() : 0;

    if (
        songsObj !== metaRankingCacheSongsRef ||
        metaObj !== metaRankingCacheMetaRef ||
        metaKeys.length !== metaRankingCacheSongsCount ||
        rev !== metaRankingCacheRevision
    ) {
        metaRankingCacheSongsRef = songsObj;
        metaRankingCacheMetaRef = metaObj;
        metaRankingCacheSongsCount = metaKeys.length;
        metaRankingCacheRevision = rev;
        defaultMetaRankingCache.clear();
    }

    const cacheKey = `${Fever ? 1 : 0}:${mainServer}`;
    if (isDefaultSkill && defaultMetaRankingCache.has(cacheKey)) {
        return defaultMetaRankingCache.get(cacheKey)!.map((item) => ({ ...item }));
    }

    const songRankList: songInRank[] = [];
    const allSongs = getAllSongsCached();
    for (let i = 0; i < allSongs.length; i++) {
        const song = allSongs[i];
        if (!song.hasMeta) continue;
        if (song.publishedAt[mainServer] == null || !song.notes || Object.keys(song.notes).length === 0) {
            continue;
        }
        for (const j in song.difficulty) {
            const difficulty = parseInt(j);
            const meta = song.calcMeta(Fever, difficulty, skill?.scoreUp, skill?.duration);
            songRankList.push({
                songId: song.songId,
                difficulty,
                meta,
                rank: 0,
            });
        }
    }
    songRankList.sort((a, b) => b.meta - a.meta);
    // 同分共享组内首个名次（1、2、2、4），忽略算分产生的浮点误差。
    for (let i = 1; i < songRankList.length; i++) {
        const previousRank = songRankList[i - 1].rank;
        songRankList[i].rank = Math.abs(songRankList[i].meta - songRankList[previousRank].meta) < 1e-9
            ? previousRank : i;
    }

    if (isDefaultSkill) {
        defaultMetaRankingCache.set(cacheKey, songRankList.map((item) => ({ ...item })));
    }
    return songRankList;
}

export function calcLoseFire(song1:Song,song2:Song,fever:boolean,diffId1:number,diffId2:number,mainServer:Server){ // 亏火计算，没写完，用到再写
    const meta1 = song1.calcMeta(fever, diffId1)
    const meta2 = song2.calcMeta(fever, diffId2)

    // Ensure `high` is the song with higher meta (A 相对 B 出分更高)
    let highMeta = meta1, lowMeta = meta2
    let highSong = song1, lowSong = song2
    let highDiff = diffId1, lowDiff = diffId2
    if (meta2 > meta1) {
        highMeta = meta2; lowMeta = meta1
        highSong = song2; lowSong = song1
        highDiff = diffId2; lowDiff = diffId1
    }

    const isSameSong = song1.songId === song2.songId || song1.musicTitle[mainServer] == song2.musicTitle[mainServer]
    const titleHigh = isSameSong ? (difficultyNameList[highDiff]?.toUpperCase() || 'Unknown') : ((highSong.musicTitle && highSong.musicTitle[mainServer]) || 'Unknown')
    const titleLow = isSameSong ? (difficultyNameList[lowDiff]?.toUpperCase() || 'Unknown') : ((lowSong.musicTitle && lowSong.musicTitle[mainServer]) || 'Unknown')
    const song1Title = isSameSong ? (difficultyNameList[diffId1]?.toUpperCase() || 'Unknown') : ((song1.musicTitle && song1.musicTitle[mainServer]) || 'Unknown')
    const song2Title = isSameSong ? (difficultyNameList[diffId2]?.toUpperCase() || 'Unknown') : ((song2.musicTitle && song2.musicTitle[mainServer]) || 'Unknown')

    // Guard: identical or non-positive meta
    if (highMeta <= 0 || lowMeta <= 0 || Math.abs(highMeta - lowMeta) < 1e-9) {
        const tips = `${titleHigh} 与 ${titleLow} 的 meta 相同或无效，无法计算亏火`
        return { ok: false, tips }
    }

    const diff = highMeta - lowMeta

    // 1) 计算 n 使得 n * highMeta ≈ (n+1) * lowMeta
    //    解得 n = lowMeta / (highMeta - lowMeta)
    const equalPlaysExact = lowMeta / diff
    const equalPlaysRound = Math.round(equalPlaysExact)
    const equalPlaysCeil = Math.ceil(equalPlaysExact)

    // 2) 计算打多少把会亏一火（游戏中 1 火 = 5 把）
    //    损失一火的价值 = 5 * highMeta
    //    每多打一把 lowSong 相比 highSong 亏损 = (highMeta - lowMeta)
    //    所以需要的把数 = 5 * highMeta / (highMeta - lowMeta)
    const playsToLoseOneFireExact = 5 * highMeta / diff
    const playsToLoseOneFire = Math.ceil(playsToLoseOneFireExact)

    // 3) 各打 30 把，B 相较于 A 会亏多少火
    //    差值总量 = 30 * (highMeta - lowMeta)
    //    换算为火 = 差值总量 / (5 * highMeta)
    const lostFiresFor30Plays = (30*15 * diff) / (5 * highMeta)

    const timesPerOneRound = 3600
    const extraTime1 = 30   // 严格模式
    const extraTime2 = 40   // 宽松判定
    let song1CountPerRoundStrict = Math.floor(timesPerOneRound / (Math.floor(song1.length) + extraTime1))
    let song2CountPerRoundStrict = Math.floor(timesPerOneRound / (Math.floor(song2.length) + extraTime1))
    const totalScoreSong1PreRound = (song1CountPerRoundStrict*15 * meta1)
    const totalScoreSong2PreRound = (song2CountPerRoundStrict*15 * meta2)


    const tips = []
    tips.push(`${titleHigh} 相较于 ${titleLow} 出分更高 (meta: ${highMeta.toFixed(4)} vs ${lowMeta.toFixed(4)})`)
    // 
    tips.push(`打三火（15把）时，同样出分下 ${titleHigh} 比 ${titleLow} 少用 ${(((highMeta*15)-(lowMeta*15))/(lowMeta*5)).toFixed(4)} 火`) 
    tips.push(`打三火（15把）时，同样出分下 ${titleLow} 比 ${titleHigh} 多用 ${(((highMeta*15)-(lowMeta*15))/(highMeta*5)).toFixed(4)} 火`) 
    tips.push(`约: ${titleHigh} 打 ${equalPlaysRound} 把 ≈ ${titleLow} 打 ${equalPlaysRound + 1} 把`) 
    tips.push(`精确值: n = ${equalPlaysExact.toFixed(4)} (向上取整 ${equalPlaysCeil})`)
    tips.push(`大约打 ${playsToLoseOneFire} 把 （${Math.round(playsToLoseOneFireExact/5)}火） ${titleLow} 会亏一火，精确值 ${playsToLoseOneFireExact.toFixed(4)}`)
    tips.push(`固定30把3火时，${titleLow} 相较于 ${titleHigh} 会亏约 ${lostFiresFor30Plays.toFixed(2)} 火`)
    

    if (totalScoreSong1PreRound<totalScoreSong2PreRound){
        let lose = (totalScoreSong2PreRound - totalScoreSong1PreRound) / (5*meta2)
        tips.push(`严格一个周回内，${song1Title} 相较于 ${song2Title} 会亏约 ${lose.toFixed(2)} 火`)
        tips.push(`严格一个周回内，${song1Title} 相较于 ${song2Title} 会少打 ${Math.abs(song1CountPerRoundStrict - song2CountPerRoundStrict)} 把`)
    }else{
        let lose = (totalScoreSong1PreRound - totalScoreSong2PreRound) / (5*meta1)
        tips.push(`严格一个周回内，${song2Title} 相较于 ${song1Title} 会亏约 ${lose.toFixed(2)} 火`)
        tips.push(`严格一个周回内，${song2Title} 相较于 ${song1Title} 会少打 ${Math.abs(song1CountPerRoundStrict - song2CountPerRoundStrict)} 把`)
    }

    return {
        ok: true,
        highSong: highSong.songId,
        lowSong: lowSong.songId,
        highMeta,
        lowMeta,
        equalPlaysExact,
        equalPlaysRound,
        equalPlaysCeil,
        playsToLoseOneFireExact,
        playsToLoseOneFire,
        lostFiresFor30Plays,
        tips: tips.join('\n')
    }
}
