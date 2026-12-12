import { readFileSync } from "node:fs";
import { Logger, type Session } from "koishi";
import { carKeywordPath, getUserPlayerByUser, type Config, type tsuguUser } from "../config";
import type { BandoriStationClient } from "../api/bandoriStation";
import { requestWithTiming } from "../api/requestWithTiming";
import type { WatchPlateUpload } from "../plateListener";
import { submitRoomNumber } from "../types/Room";

const logger = new Logger('tsugu-station');
const carKeywordConfig: { car: string[], fake: string[] } = JSON.parse(readFileSync(carKeywordPath, 'utf-8'));

export async function roomNumber(config: Config, session: Session, user: tsuguUser, plate: string, watchUpload: WatchPlateUpload, stationClient?: BandoriStationClient) {
    if (!user.shareRoomNumber) return;

    const rawMessage = session.content;
    const hasKeyword = (keyword: string) => rawMessage.includes(keyword.toLowerCase());
    if (!carKeywordConfig.car.some(hasKeyword) || carKeywordConfig.fake.some(hasKeyword)) return;

    const description = rawMessage.slice(plate.length).trim();
    const upload = watchUpload(plate, description);
    if (!upload) return '请稍后再上传';

    if (stationClient && !stationClient.sendRoom(plate, description)) upload.ignoreEcho();
    void recordRoomNumber(config, session, user, plate, rawMessage, !stationClient).catch(() => {
        logger.warn(`提交车牌记录失败 number=${plate}`);
    });

    const result = await upload.result;
    if (result === 'uploaded') return '车牌已上传';
    if (result === 'timeout') return '车牌上传超时';
}

async function recordRoomNumber(config: Config, session: Session, user: tsuguUser, number: string, rawMessage: string, forwardToBandoriStation: boolean) {
    const room = { number, rawMessage, userId: user.userId, userName: session.username, time: Date.now() };
    if (config.RemoteDBSwitch) {
        const url = `${config.RemoteDBUrl}/station/submitRoomNumber`;
        await requestWithTiming('POST', url, (client) => client.post(url, {
            ...room,
            platform: user.platform,
            avatarUrl: session.event.user?.avatar,
            ...(forwardToBandoriStation ? { bandoriStationToken: config.bandoriStationToken } : { forwardToBandoriStation: false }),
        }));
        return;
    }

    let player;
    try {
        player = getUserPlayerByUser(user, user.mainServer);
    } catch {
        // Users can share a plate without binding a player.
    }
    await submitRoomNumber({
        ...room,
        source: user.platform,
        bandoriStationToken: forwardToBandoriStation ? config.bandoriStationToken : undefined,
    }, player, forwardToBandoriStation);
}
