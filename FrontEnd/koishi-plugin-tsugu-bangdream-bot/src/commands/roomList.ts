import type { Config } from "../config";
import type { BandoriStationClient } from "../api/bandoriStation";
import { mergeStationRooms, queryAllRoom, queryRoomNumberFromBandoriStation, type Room, type StationRoomCache } from "../types/Room";
import { getReplyFromBackend } from "../api/getReplyFromBackend";
import { requestWithTiming } from "../api/requestWithTiming";

export async function commandRoomList(
    config: Pick<Config, 'RemoteDBSwitch' | 'RemoteDBUrl' | 'backendUrl' | 'compress'>,
    keyWord?: string,
    stationRooms?: StationRoomCache,
    stationClient?: Pick<BandoriStationClient, 'roomListReady'>,
) {
    let rooms: Room[] | undefined;
    if (config.RemoteDBSwitch) {
        const url = `${config.RemoteDBUrl}/station/queryAllRoom`;
        try {
            const options = stationRooms ? { params: { includeBandoriStation: false }, timeout: 5000 } : undefined;
            const res = await requestWithTiming('GET', url, (client) => client.get(url, options));
            if (res.data.status === 'success') rooms = res.data.data;
        } catch (error) {
            if (!stationRooms) throw error;
        }
    } else {
        rooms = await queryAllRoom(!stationRooms);
    }

    let fallbackRooms: Room[] | undefined;
    if (stationRooms && stationClient && !stationClient.roomListReady) {
        try {
            const httpRooms = await queryRoomNumberFromBandoriStation(5000);
            if (!stationClient.roomListReady) fallbackRooms = httpRooms;
        } catch {
            // Continue with any fresh WebSocket cache entries and Tsugu rooms.
        }
    }

    const bandoriStationRooms = fallbackRooms ?? stationRooms?.list();
    if (!rooms && !bandoriStationRooms?.length) return ['从远程服务器获取房间列表失败'];

    const availableRooms = bandoriStationRooms ? mergeStationRooms(rooms ?? [], bandoriStationRooms) : rooms;
    if (!availableRooms.length) {
        return ['myc'];
    }

    const roomList = keyWord == null ? availableRooms : availableRooms.filter(room => room.rawMessage.includes(keyWord));
    if (!roomList.length) {
        return [`没有找到包含 ${keyWord} 的房间`];
    }

    return await getReplyFromBackend(`${config.backendUrl}/roomList`, {
        roomList,
        compress: config.compress,
    });
}
