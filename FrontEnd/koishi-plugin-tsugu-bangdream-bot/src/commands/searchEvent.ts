// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";
import type { FeverSkill } from './feverSearch';
export async function commandEvent(config, displayedServerList, text = '', mainServer?, feverSkill?: FeverSkill) {
    return await (0, getReplyFromBackend_1.getReplyFromBackend)(`${config.backendUrl}/searchEvent`, {
        displayedServerList,
        mainServer,
        text,
        useEasyBG: config.useEasyBG,
        compress: config.compress,
        ...(feverSkill && { feverSkill }),
    });
}
