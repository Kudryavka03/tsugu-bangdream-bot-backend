// @ts-nocheck
import * as config_1 from "../config";
import * as Player_1 from "./Player";
import * as Server_1 from "./Server";
import axios from "axios";
import type { BandoriStationRoom } from "../api/bandoriStation";
import { requestWithTiming } from "../api/requestWithTiming";

const roomLifetimeMs = 150_000;
const stationEchoWindowMs = 10_000;
const stationName = 'BandoriStation';

interface RoomOptions {
    number: number | string;
    rawMessage: string;
    source: string;
    userId: string | number;
    time: number;
    avatarUrl?: string;
    userName?: string;
}

//栈函数
class Stack {
    constructor(maxLength) {
        this.stack = [];
        this.maxLength = maxLength;
    }
    push(item) {
        this.stack.unshift(item); // 将新元素插入到堆栈的最前面
        if (this.stack.length > this.maxLength) {
            this.stack.pop(); // 如果堆栈长度超过指定的最大长度，自动弹出最后一个元素
        }
    }
    pop() {
        return this.stack.shift(); // 弹出并返回最前面的元素
    }
    isEmpty() {
        return this.stack.length === 0;
    }
    size() {
        return this.stack.length;
    }
    clear() {
        this.stack = [];
    }
}
export class Room {
    number: number | string;
    rawMessage: string;
    source: string;
    userId: string | number;
    time: number;
    avatarUrl?: string;
    userName?: string;
    player?: BandoriStationRoom['player'];

    constructor({ number, rawMessage, source, userId, time, avatarUrl, userName }: RoomOptions) {
        this.number = number;
        this.rawMessage = rawMessage;
        this.source = source;
        this.userId = userId;
        this.time = time;
        this.avatarUrl = avatarUrl;
        this.userName = userName;
    }
    setPlayer(player: BandoriStationRoom['player']) {
        this.player = {
            playerId: player.playerId,
            server: player.server
        };
    }
}

function roomKey(number: Room['number']) {
    return String(number);
}

function roomDescription(room: Room) {
    const message = room.rawMessage.trim();
    const number = roomKey(room.number);
    const description = message.startsWith(number) && !/^[0-9]/.test(message.slice(number.length))
        ? message.slice(number.length)
        : message;
    return description.trim().replace(/\s+/g, ' ');
}

export class StationRoomCache {
    private readonly rooms = new Map<string, Room>();

    add(rooms: readonly BandoriStationRoom[]) {
        const now = Date.now();
        this.removeExpired(now);
        for (const entry of rooms) {
            const time = entry.time ?? now;
            if (!Number.isFinite(time) || now - time > roomLifetimeMs) continue;
            const key = roomKey(entry.number);
            const previous = this.rooms.get(key);
            if (previous && previous.time > time) continue;
            const userId = String(entry.userId ?? '').trim();
            const sameAuthor = userId && previous?.userId === userId ? previous : undefined;

            const description = entry.description.trim();
            const rawMessage = description === entry.number || description.startsWith(`${entry.number} `)
                ? description
                : [entry.number, description].filter(Boolean).join(' ');
            const room = new Room({
                number: entry.number,
                rawMessage,
                time,
                source: entry.source || sameAuthor?.source || stationName,
                userId,
                userName: entry.userName || sameAuthor?.userName || '',
                avatarUrl: entry.avatarUrl || sameAuthor?.avatarUrl,
            });
            room.player = entry.player ?? sameAuthor?.player;
            this.rooms.set(key, room);
        }
    }

    list(): Room[] {
        this.removeExpired(Date.now());
        return [...this.rooms.values()].sort((a, b) => b.time - a.time);
    }

    private removeExpired(now: number) {
        for (const [key, room] of this.rooms) {
            if (now - room.time > roomLifetimeMs) this.rooms.delete(key);
        }
    }
}

export function mergeStationRooms(rooms: readonly Room[], stationRooms: readonly Room[]): Room[] {
    const now = Date.now();
    const localRooms = new Map<string, Room>();
    for (const room of rooms) {
        if (now - room.time > roomLifetimeMs) continue;
        const key = roomKey(room.number);
        const existing = localRooms.get(key);
        if (!existing || existing.time < room.time) localRooms.set(key, room);
    }
    const merged = new Map(localRooms);
    for (const stationRoom of stationRooms) {
        if (now - stationRoom.time > roomLifetimeMs) continue;
        const key = roomKey(stationRoom.number);
        const existing = merged.get(key);
        if (existing && existing.time >= stationRoom.time) continue;

        const local = localRooms.get(key);
        // BandoriStation can echo a local post under the shared forwarding account.
        if (local && stationRoom.time - local.time <= stationEchoWindowMs
            && roomDescription(local) === roomDescription(stationRoom)) continue;
        merged.set(key, stationRoom);
    }
    return [...merged.values()].sort((a, b) => b.time - a.time);
}

//房间栈
const roomStack = new Stack(100);
const legacyStationRooms = new Map<string, Room>();

//获取所有房间
export async function queryAllRoom(includeBandoriStation = true): Promise<Room[]> {
    if (!includeBandoriStation) return mergeStationRooms(roomStack.stack, []);

    try {
        for (const room of await queryRoomNumberFromBandoriStation()) {
            const key = roomKey(room.number);
            const previous = legacyStationRooms.get(key);
            if (!previous || previous.time < room.time) {
                legacyStationRooms.set(key, room);
            }
        }
    } catch (error) {
        console.log(error);
    }

    const cutoff = Date.now() - roomLifetimeMs;
    for (const [key, room] of legacyStationRooms) {
        if (room.time < cutoff) legacyStationRooms.delete(key);
    }
    return mergeStationRooms(roomStack.stack, [...legacyStationRooms.values()]);
}
//从BandoriStation获取房间号
export async function queryRoomNumberFromBandoriStation(timeout?: number): Promise<Room[]> {
    const url = config_1.BandoriStationurl;
    const { data } = await requestWithTiming('POST', url, () => axios.post(url, { function: 'query_room_number' }, { timeout }));
    if (data?.status === 'failure' || !Array.isArray(data?.response)) {
        throw new Error('BandoriStation 返回的车牌列表无效');
    }

    const roomList: Room[] = [];
    for (const roomData of data.response) {
        const number = String(roomData?.number ?? '');
        const time = Number(roomData?.time);
        if (!/^\d{5,6}$/.test(number) || !Number.isFinite(time) || time <= 0) continue;

        const user = roomData.user_info;
        const avatar = typeof user?.avatar === 'string' ? user.avatar : '';
        const room = new Room({
            number,
            rawMessage: decodeUrl(roomData.raw_message),
            source: decodeUrl(roomData.source_info?.name) || stationName,
            userName: decodeUrl(user?.username),
            userId: user?.user_id ?? '',
            time,
            avatarUrl: avatar ? `https://asset.bandoristation.com/images/user-avatar/${encodeURIComponent(avatar)}` : undefined,
        });
        const playerInfo = user?.bandori_player_brief_info;
        if (playerInfo?.user_id != null) {
            const player = new Player_1.Player(playerInfo.user_id, Server_1.getServerByName(playerInfo.server));
            room.setPlayer(player);
        }
        roomList.push(room);
    }
    return roomList;
}
function decodeUrl(text: unknown): string {
    if (typeof text !== 'string') return '';
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}
//提交房间号
export async function submitRoomNumber({ number, rawMessage, source, userId, time, userName, bandoriStationToken, avatarUrl }: RoomOptions & { bandoriStationToken?: string }, userpPlayerInList?: BandoriStationRoom['player'], forwardToBandoriStation = true) {
    if (source == 'onebot' || source == 'red' || source == 'chronocat') {
        source = 'qq';
    }
    source = 'qq';
    
    const room = new Room({
        number: number,
        rawMessage: rawMessage,
        source: source,
        userId: userId,
        time: time,
        userName: userName,
        avatarUrl: avatarUrl
    });
    //玩家数据
    if (userpPlayerInList) {
        const player = new Player_1.Player(userpPlayerInList.playerId, userpPlayerInList.server);
        //await player.initFull(false, 2);
        room.setPlayer(player);
        /*
        if (!player.initError && player.isExist) {
            room.setPlayer(player);
        }
        */
    }
    roomStack.push(room);
    if (forwardToBandoriStation && source == 'qq') {
        if (bandoriStationToken == '' || bandoriStationToken == undefined) {
            bandoriStationToken = 'ZtV4EX2K9Onb';
        }
        //const url = `${config_1.BandoriStationurl}`;
        const url = 'http://127.0.0.1/station-upload';
        const data = {
            function: 'submit_room_number',
            number: number,
            user_id: userId,
            raw_message: rawMessage,
            source: 'Tsugu',
            token: bandoriStationToken
        };
        try {
            await requestWithTiming('POST', url, () => axios.post(url, data));
            
        }
        catch (e) {
            console.log('station', `error: ${e}`);
        }
    }
}
