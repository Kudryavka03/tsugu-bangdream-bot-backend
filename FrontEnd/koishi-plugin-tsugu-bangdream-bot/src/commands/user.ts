// @ts-nocheck
import * as Server_1 from "../types/Server";
import * as Player_1 from "../types/Player";
import * as config_1 from "../config";
import * as searchPlayer_1 from "./searchPlayer";
import * as utils_1 from "./utils";
import * as utils_2 from "../utils";
import * as remoteDB_1 from "../api/remoteDB";
import * as userDB_1 from "../database/userDB";
import { qqButtonsEnabled, replyWithActions } from '../qqCards';
import { bindingRows } from './qqActions';
import { escapeQQMarkdown } from '../api/replyPanel';
export async function getUser(session, config) {
    let user;
    // 如果开启了远程数据库，则从远程数据库获取用户数据
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.getRemoteDBUserData)(config.RemoteDBUrl, session.platform, session.userId);
        if (tempData?.status != 'success') {
            throw new Error(tempData?.data);
        }
        user = tempData.data;
    }
    else {
        user = session.user?.tsugu ?? (await session.observeUser(['tsugu'])).tsugu;
    }
    return user;
}
function bindingMismatch(config, session, server: Server_1.Server, prefix: string, message: string) {
    const command = `绑定玩家 ${Server_1.Server[server]}`;
    const fallback = `${message}\n发送「${prefix}${command}」重新获取验证码。`;
    if (!qqButtonsEnabled(session, config)) return fallback;
    return replyWithActions(session, config, [], {
        title: `绑定${config_1.serverNameFullList[server]}账号失败`,
        description: escapeQQMarkdown(message.replace(/^错误[:：]\s*/, '')),
        rows: [[{ label: '重新绑定', command }]],
        personal: true,
        fallback,
    }, 'query', prefix);
}

// 绑定玩家
export async function commandBindPlayer(config, session, server?: Server_1.Server) {
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    if (server === undefined) return bindingPrompt(config, session, user.mainServer);
    // 生成验证码
    let tempID;
    // 如果使用远程服务器，则从远程服务器获取验证码
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.bindPlayerRequest)(config.RemoteDBUrl, session.platform, session.userId);
        if (tempData.status != 'success') {
            return tempData.data;
        }
        tempID = tempData.data.verifyCode;
    }
    else {
        // 生成从10000到99999的随机数，且不包含64和89
        tempID = (0, utils_1.generateVerifyCode)();
    }
    await session.send([
        `正在绑定${config_1.serverNameFullList[server]}玩家，本次验证码为`,
        String(tempID),
        '请在游戏里把个人签名（评论）或当前使用的乐队编队名称改成上面的验证码并保存。',
        '然后回到本次对话，只发送你的数字玩家 ID。',
    ].join('\n'));
    // 用玩家 ID 消息回复重试按钮，保留原指令的前缀。
    const prefix = session.stripped?.prefix || '';
    let replySession = session;
    const timeout = config_1.bindingPlayerPromptWaitingTime;
    const input = qqButtonsEnabled(session, config)
        ? await session.prompt(reply => {
            replySession = reply;
            return reply.stripped.content;
        }, { timeout })
        : await session.prompt(timeout);
    // 处理input，检测是否为数字
    let playerId;
    // prompt超时
    if (!input) {
        return '错误: 等待超时';
    }
    playerId = parseInt(input);
    if (Number.isNaN(playerId)) {
        return '错误: 无效的玩家id';
    }
    // 验证玩家信息，如果使用远程服务器，则从远程服务器获取验证码
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.bindPlayerVerify)(config.RemoteDBUrl, session.platform, session.userId, server, playerId, 'bind');
        if (tempData.status != 'success') {
            if (typeof tempData.data === 'string' && tempData.data.trimEnd().endsWith('都与验证码不匹配')) {
                return bindingMismatch(config, replySession, server, prefix, tempData.data);
            }
            return tempData.data;
        }
        else {
            // 修改玩家绑定信息
            // 清除验证码，将绑定状态设为 Success
            session.send(`绑定 ${config_1.serverNameFullList[server]} 玩家 ${playerId} 成功, 正在生成玩家状态图片`);
            user.platform = session.platform;
            user.userId = session.userId;
            const result = (0, utils_2.paresMessageList)(await (0, searchPlayer_1.commandSearchPlayer)(config, playerId, server));
            return result;
        }
    }
    else {
        const player = new Player_1.Player(playerId, server);
        await session.send(`正在验证玩家信息${playerId}，请稍后...`);
        await player.initFull();
        if (player.initError) {
            return '错误: 请求api超时, 请稍后重试';
        }
        else if (!player.isExist) {
            return `错误: 不存在玩家${playerId}`;
        }
        else if (player.profile.mainUserDeck.deckName == tempID.toString() || player.profile.introduction == tempID.toString()) {
            const userPlayerInList = { playerId, server };
            try {
                await (0, userDB_1.updateUserPlayerList)(session, 'bind', userPlayerInList, true);
            }
            catch (e) {
                return e.message;
            }
            session.send(`绑定 ${config_1.serverNameFullList[server]} 玩家ID: ${playerId} 成功, 正在生成玩家状态图片`);
            const result = (0, utils_2.paresMessageList)(await (0, searchPlayer_1.commandSearchPlayer)(config, playerId, server));
            return result;
        }
        else {
            const message = `错误: \n评论为: "${player.profile.introduction}", \n卡组名为: "${player.profile.mainUserDeck.deckName}", \n都与验证码不匹配`;
            return bindingMismatch(config, replySession, server, prefix, message);
        }
    }
}
// 解绑玩家，如果使用远程服务器，需要验证
export async function commandUnbindPlayer(config, session, server, index) {
    //const backendUrl = config.backendUrl
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    let playerInList;
    try {
        playerInList = (0, userDB_1.getUserPlayerByUser)(user, server);
    }
    catch (e) {
        return e.message;
    }
    const playerId = playerInList.playerId;
    // 生成验证码
    let tempID;
    // 如果使用远程服务器，则从远程服务器获取验证码
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.bindPlayerRequest)(config.RemoteDBUrl, session.platform, session.userId);
        if (tempData.status != 'success') {
            return tempData.data;
        }
        tempID = tempData.data.verifyCode;
    }
    else {
        // 本地解除绑定不需要验证码
        const userPlayerInList = { playerId, server };
        try {
            await (0, userDB_1.updateUserPlayerList)(session, 'unbind', userPlayerInList, true);
        }
        catch (e) {
            return e.message;
        }
        session.send(`解除绑定${config_1.serverNameFullList[server]}玩家${playerId}成功`);
        return;
    }
    await session.send(`正在解除绑定绑定来自 ${config_1.serverNameFullList[server]} 账号 玩家ID: ${playerId}，请将你的\n评论(个性签名)\n或者\n你的当前使用的卡组的卡组名(乐队编队名称)\n改为以下数字后，发送任意消息继续\n${tempID}`);
    // 等待下一步录入
    const input = await session.prompt(config_1.bindingPlayerPromptWaitingTime);
    if (!input) {
        return '错误: 等待超时';
    }
    // 验证玩家信息，如果使用远程服务器，则从远程服务器获取验证码
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.bindPlayerVerify)(config.RemoteDBUrl, session.platform, session.userId, server, playerId, 'unbind');
        if (tempData.status != 'success') {
            return tempData.data;
        }
        else {
            // 修改玩家绑定信息
            // 清除验证码，将绑定状态设为 Success
            session.send(`解除绑定 ${config_1.serverNameFullList[server]} 玩家ID: ${playerId} 成功`);
            user.platform = session.platform;
            user.userId = session.userId;
            return;
        }
    }
}
export function bindingPrompt(config, session, mainServer: Server_1.Server, message = '', context: 'query' | 'team' | 'settlement' = 'query') {
    const title = message ? '请先绑定玩家' : '绑定玩家';
    const scope = context === 'team' ? 'team' : 'query';
    const cnOnly = context === 'settlement';
    const rows = bindingRows(mainServer, cnOnly);
    const prefix = session.stripped?.prefix || '';
    const commands = rows.flat().map(({ label, command }) => `${label}请发送「${prefix}${command}」`);
    const steps = [
        '② 在游戏里，把个人签名或当前使用的乐队编队名称改成验证码并保存。',
        '③ 回到本次对话，只发送数字玩家 ID，等待验证结果。',
    ];
    const guide = (first: string) => [...(message ? [message.trim(), ''] : []), first, ...steps].join('\n');
    const fallback = title + '\n' + guide(['① 发送对应指令获取验证码，无需切换主服务器，也不用填写玩家 ID。', ...commands].join('\n'));
    if (!qqButtonsEnabled(session, config, scope)) return fallback;
    return replyWithActions(session, config, [], {
        title,
        description: guide(cnOnly
            ? '① 点击「绑定国服账号」发送指令，获取验证码。此时不用填玩家 ID。'
            : '① 选择游戏账号所在的服务器，发送指令获取验证码。无需切换主服务器，也不用填写玩家 ID。'),
        rows,
        personal: true,
        fallback,
    }, scope);
}

// 玩家状态
export async function commandPlayerInfo(config, session, index) {
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    // A shortcut such as 日服玩家状态 supplies a server name in place of the index.
    let server;
    if (typeof index === 'string' && !/^\d+$/.test(index)) {
        server = Server_1.getServerByName(index.toLowerCase());
        if (!Server_1.isServer(server)) return '错误: 服务器名未能匹配任何服务器';
        index = undefined;
    }
    let playerInList;
    if (user.userPlayerList.length == 0) {
        const message = server === undefined ? '未绑定任何玩家' : `未绑定任何玩家。本次查询使用${config_1.serverNameFullList[server]}账号。`;
        return bindingPrompt(config, session, user.mainServer, message);
    }
    if (index != undefined) {
        if (!Number.isSafeInteger(Number(index)) || index > user.userPlayerList.length || index < 1) {
            return '错误: 无效的绑定信息ID';
        }
        playerInList = user.userPlayerList[index - 1];
    }
    else {
        const target = server ?? user.mainServer;
        if (!user.userPlayerList.some(player => player.server == target)) {
            return bindingPrompt(config, session, user.mainServer, `尚未绑定${config_1.serverNameFullList[target]}玩家`);
        }
        playerInList = (0, userDB_1.getUserPlayerByUser)(user, target);
    }
    const result = (0, utils_2.paresMessageList)(await (0, searchPlayer_1.commandSearchPlayer)(config, playerInList.playerId, playerInList.server));
    return result;
}
// 玩家绑定信息列表
export async function commandPlayerList(config, session) {
    let user;
    let result = '';
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    if (user.userPlayerList.length == 0) {
        result += '未绑定任何玩家\n';
    }
    else {
        result += '已绑定玩家列表:\n';
        for (let i = 0; i < user.userPlayerList.length; i++) {
            const playerInList = user.userPlayerList[i];
            result += `${i + 1}. ${config_1.serverNameFullList[playerInList.server]}: ${playerInList.playerId}\n`;
        }
        result += `当前默认玩家绑定信息ID: ${user.userPlayerIndex + 1}\n`;
    }
    result += `当前主服务器: ${config_1.serverNameFullList[user.mainServer] ?? '未设置'}\n`;
    result += `默认显示服务器顺序: ${(user.displayedServerList ?? config_1.globalDefaultServer).map(s => config_1.serverNameFullList[s]).join(", ")}\n`;
    result += `默认镜像谱面: ${user.defaultMirrorChart ? '开启' : '关闭'}\n`;
    if (!user.userPlayerList.length) return bindingPrompt(config, session, user.mainServer, result);
    return result;
}
// 切换玩家绑定信息ID
export async function commandSwitchPlayerIndex(config, session, index) {
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    if (!user.userPlayerList.length) return bindingPrompt(config, session, user.mainServer, '未绑定任何玩家');
    if (index < 1 || index > user.userPlayerList.length) {
        return '错误: 无效的绑定信息ID';
    }
    user.userPlayerIndex = index - 1;
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.changeUserData)(config.RemoteDBUrl, session.platform, session.userId, { userPlayerIndex: user.userPlayerIndex });
        if (tempData.status != 'success') {
            return tempData.data;
        }
        else {
            return `已切换至绑定信息ID: ${index}`;
        }
    }
    else {
        user.userPlayerIndex = index - 1;
        return `已切换至绑定信息ID: ${index}`;
    }
}
export async function commandSwitchServerMode(config, session, server) {
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.changeUserData)(config.RemoteDBUrl, session.platform, session.userId, { mainServer: server });
        if (tempData.status != 'success') {
            return tempData.data;
        }
        else {
            user.mainServer = server;
            return `Switch Main Server to ${config_1.serverNameFullList[server]} successfully!`;
        }
    }
    else {
        user.mainServer = server;
        return `Switch Main Server to ${config_1.serverNameFullList[server]} successfully!`;
    }
}
export async function commandSwitchDisplayedServerList(config, session, serverName) {
    const servers = serverName.map(s => (0, Server_1.getServerByName)(s));
    if (new Set(servers).size != servers.length) {
        return '错误: 指定了重复的服务器';
    }
    if (servers.length == 0) {
        return '错误: 请指定至少一个服务器';
    }
    if (servers.includes(undefined)) {
        return '错误: 指定了不存在的服务器';
    }
    else {
        let user;
        try {
            user = await getUser(session, config);
        }
        catch (error) {
            return error.message;
        }
        if (config.RemoteDBSwitch) {
            const tempData = await (0, remoteDB_1.changeUserData)(config.RemoteDBUrl, session.platform, session.userId, { displayedServerList: servers });
            if (tempData.status != 'success') {
                return tempData.data;
            }
            else {
                user.displayedServerList = servers;
                return `成功切换默认显示服务器顺序: ${servers.map(s => config_1.serverNameFullList[s]).join(", ")}`;
            }
        }
        else {
            user.displayedServerList = servers;
            return `成功切换默认显示服务器顺序: ${servers.map(s => config_1.serverNameFullList[s]).join(", ")}`;
        }
    }
}
export async function commandSwitchShareRoomNumberMode(config, session, mode) {
    if (mode == undefined) {
        return '错误: 未知的车辆模式';
    }
    let user;
    try {
        user = await getUser(session, config);
    }
    catch (error) {
        return error.message;
    }
    if (config.RemoteDBSwitch) {
        const tempData = await (0, remoteDB_1.changeUserData)(config.RemoteDBUrl, session.platform, session.userId, { shareRoomNumber: mode });
        if (tempData.status != 'success') {
            return tempData.data;
        }
        else {
            user.shareRoomNumber = mode;
            return `已${mode ? '开启' : '关闭'}车牌转发`;
        }
    }
    else {
        user.shareRoomNumber = mode;
        return `已${mode ? '开启' : '关闭'}车牌转发`;
    }
}
export async function setUserDefaultMirrorChart(config, session, mode) {
    if (typeof mode !== 'boolean') {
        return { ok: false, message: '错误: 未知的默认镜像谱面模式' };
    }
    if (config.RemoteDBSwitch) {
        let user;
        try {
            user = await getUser(session, config);
        }
        catch (error) {
            return { ok: false, message: error.message };
        }
        const tempData = await (0, remoteDB_1.changeUserData)(config.RemoteDBUrl, session.platform, session.userId, { defaultMirrorChart: mode });
        if (tempData?.status != 'success') {
            return { ok: false, message: tempData?.data || '错误: 修改默认镜像谱面设置失败' };
        }
        user.defaultMirrorChart = mode;
    }
    else {
        const user = session.user?.tsugu ?? (await session.observeUser?.(['tsugu']))?.tsugu;
        if (!user) {
            return { ok: false, message: '错误: 无法获取当前用户数据' };
        }
        user.defaultMirrorChart = mode;
    }
    return { ok: true, message: `已${mode ? '开启' : '关闭'}默认镜像谱面（仅对当前用户生效）` };
}
export async function commandSwitchDefaultMirrorChart(config, session, mode) {
    const result = await setUserDefaultMirrorChart(config, session, mode);
    return result.message;
}
