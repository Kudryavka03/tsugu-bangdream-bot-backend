import { BandoriStationurl } from "@/config";
import { Player } from "@/types/Player";
import { unescape } from "querystring";
import { Server, getServerByName } from "@/types/Server";
import { tsuguUser, userPlayerInList } from '@/database/userDB'
import { Stack } from '@/types/utils'
import { logger } from "@/logger";
import * as axios from 'axios'
import * as dotenv from 'dotenv';
dotenv.config();


interface RoomOption {
    number: number | string;
    rawMessage: string;
    source: string;
    userId: string;
    time: number;
    avatarUrl?: string;
    userName?: string;
    bandoriStationToken?: string;
    forwardToBandoriStation?: boolean;
}

export class Room {
    number: number | string;
    rawMessage: string;
    source: string;
    userId: string;
    time: number;
    player: userPlayerInList
    avatarUrl?: string;
    userName?: string;
    constructor({ number, rawMessage, source, userId, time, avatarUrl, userName }: RoomOption) {
        this.number = number
        this.rawMessage = rawMessage
        this.source = source
        this.userId = userId
        this.time = time
        this.avatarUrl = avatarUrl
        this.userName = userName
    }
    setPlayer(player: Player) {
        this.player = {
            playerId: player.playerId,
            server: player.server
        }
    }
}

//房间栈
const roomStack = new Stack<Room>(100)
const bandoriStationRooms = new Map<string, Room>();
const roomLifetimeMs = 150 * 1000;

//获取所有房间
export async function queryAllRoom(includeBandoriStation = true): Promise<Room[]> {
    const includeUpstream = includeBandoriStation && process.env.USE_BANDORISTATION === 'true';
    if (includeUpstream) {
        try {
            for (const room of await queryRoomNumberFromBandoriStation()) {
                const key = String(room.number);
                const cached = bandoriStationRooms.get(key);
                if (!cached || room.time > cached.time) {
                    bandoriStationRooms.set(key, room);
                }
            }
        } catch (e) {
            console.log(e);
        }
    }

    const cutoff = Date.now() - roomLifetimeMs;
    const latestRooms = new Map<string, Room>();
    for (const room of roomStack.stack) {
        const key = String(room.number);
        const latest = latestRooms.get(key);
        if (room.time >= cutoff && (!latest || room.time > latest.time)) {
            latestRooms.set(key, room);
        }
    }
    if (includeUpstream) {
        for (const [key, room] of bandoriStationRooms) {
            if (room.time < cutoff) {
                bandoriStationRooms.delete(key);
                continue;
            }
            const local = latestRooms.get(key);
            if (!local) {
                latestRooms.set(key, room);
            } else if (room.time > local.time) {
                latestRooms.set(key, Object.assign(new Room(local), {
                    player: local.player,
                    time: room.time,
                    rawMessage: room.rawMessage,
                    source: room.source,
                }));
            }
        }
    }
    return [...latestRooms.values()].sort((a, b) => b.time - a.time);
}

//从BandoriStation获取房间号
export async function queryRoomNumberFromBandoriStation(): Promise<Room[]> {
    const Data = await axios.default.post(BandoriStationurl, { function: 'query_room_number' })
    const response = Data.data?.response
    const roomList: Room[] = []
    for (let i = 0; i < response.length; i++) {
        const roomData = response[i];
        let source = decodeUrl(roomData['source_info']['name'])
        const room = new Room({
            number: Number(roomData['number']),
            rawMessage: decodeUrl(roomData['raw_message']),
            source: source,
            userName: decodeUrl(roomData['user_info']['username']),
            userId: roomData['user_info']['user_id'],
            time: roomData['time'],
            avatarUrl: roomData['user_info']['avatar'] == '' ? undefined : `https://asset.bandoristation.com/images/user-avatar/${roomData['user_info']['avatar']}`
        })
        if (roomData['user_info']?.['bandori_player_brief_info']?.['user_id'] != undefined) {
            const player = new Player(
                roomData['user_info']['bandori_player_brief_info']['user_id'],
                getServerByName(roomData['user_info']['bandori_player_brief_info']['server'])
            )
            await player.initFull(false,1)
            room.setPlayer(player)
        }
        roomList.push(room)
    }
    return roomList
}

function decodeUrl(text: string): string {
    if (text == undefined) {
        return ''
    }
    let testStr = text.replace(/\%u/g, "%u")
    try{
        return decodeURIComponent(testStr)   // 当车包含诸如150%之类的字符是会导致decodeURIComponent失败。
    }
    catch{
        return testStr                       // 回退
    }
    //return unescape(text.replace(/\%u/g, "%u"))   // 不用这个了
}

//提交房间号
export async function submitRoomNumber({
    number, rawMessage, source, userId, time, userName, bandoriStationToken, avatarUrl, forwardToBandoriStation = true,
}: RoomOption, userpPlayerInList?: userPlayerInList) {
    if (source == 'onebot' || source == 'red' || source == 'chronocat') {
        source = 'qq'
    }
    const room = new Room({
        number: number,
        rawMessage: rawMessage,
        source: source,
        userId: userId,
        time: time,
        userName: userName,
        avatarUrl: avatarUrl
    })

    //玩家数据
    if (userpPlayerInList) {
        const player = new Player(userpPlayerInList.playerId, userpPlayerInList.server)
        await player.initFull(false, 1)
        if (!player.initError && player.isExist) {
            room.setPlayer(player)
        }
    }
    roomStack.push(room)

    if (forwardToBandoriStation && process.env.USE_BANDORISTATION == 'true' && source == 'qq') {
        if (bandoriStationToken == '' || bandoriStationToken == undefined) {
            bandoriStationToken = 'ZtV4EX2K9Onb'
        }

        const url = `${BandoriStationurl}`
        const data = {
            function: 'submit_room_number',
            number: number,
            user_id: userId,
            raw_message: rawMessage,
            source: 'Tsugu',
            token: bandoriStationToken
        }
        try {
            await axios.default.post(url, data)
        } catch (e) {
            logger('station', `error: ${e}`)
        }
    }
}
