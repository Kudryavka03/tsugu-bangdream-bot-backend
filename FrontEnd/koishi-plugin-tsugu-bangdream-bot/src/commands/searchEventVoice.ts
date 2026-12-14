// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";
import { sendStampReply } from "./searchStamp";

export async function commandEventVoice(config, session, text = '', mainServer, displayedServerList?) {
    const list = await (0, getReplyFromBackend_1.getTypedReplyFromBackend)(`${config.backendUrl}/searchEventVoice`, {
        mainServer,
        displayedServerList,
        text: text ?? '',
        compress: config.compress,
    });
    if (list === null) return;
    if (!Array.isArray(list) || list.length === 0) {
        await session.send('该活动没有可播放的奖励表情或语音');
        return;
    }
    await sendStampReply(session, list);
}
