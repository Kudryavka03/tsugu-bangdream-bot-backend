// @ts-nocheck
import * as koishi_1 from "koishi";
import { requestWithTiming } from './requestWithTiming';
export const remoteDBLogger = new koishi_1.Logger('tsugu-remoteDB');
const statusCodeList = [200, 409, 422];
function parseError(e) {
    //如果404，且报错原因为user api is not available，则说明是本地数据库未开启
    if (e.response?.status == 404 && e.response?.data?.data == '错误: 服务器未启用数据库') {
        return {
            status: 'fail',
            data: '错误: 远程服务器未启用数据库'
        };
    }
    remoteDBLogger.error(e.response);
    return {
        status: 'fail',
        data: e.response?.data?.data || '错误: 远程服务器未知错误\n或无法连接至服务器'
    };
}
export async function getRemoteDBUserData(RemoteDBUrl, platform, userId) {
    try {
        const url = `${RemoteDBUrl}/user/getUserData`;
        const postData = { platform, userId };
        const result = await requestWithTiming('POST', url, (client) => client.post(url, postData), remoteDBLogger, postData);
        if (!statusCodeList.includes(result.status)) {
            throw new Error();
        }
        return result.data;
    }
    catch (e) {
        return parseError(e);
    }
}
export async function changeUserData(RemoteDBUrl, platform, userId, update) {
    try {
        const url = `${RemoteDBUrl}/user/changeUserData`;
        const postData = { platform, userId, update };
        const result = await requestWithTiming('POST', url, (client) => client.post(url, postData), remoteDBLogger, postData);
        if (!statusCodeList.includes(result.status)) {
            throw new Error();
        }
        return result.data;
    }
    catch (e) {
        return parseError(e);
    }
}
async function bindingRequest(url: string, payload: object) {
    try {
        // Preserve verification error codes without logging IDs or the challenge.
        const result = await requestWithTiming('POST', url, client => client.post(url, payload, {
            validateStatus: status => statusCodeList.includes(status),
        }), remoteDBLogger);
        return result.data;
    }
    catch (e) {
        return { status: 'fail', data: e.response?.data?.data || '错误: 远程服务器未知错误\n或无法连接至服务器' };
    }
}

export function bindPlayerRequest(RemoteDBUrl, platform, userId, bindingAction?: 'bind' | 'unbind') {
    return bindingRequest(`${RemoteDBUrl}/user/bindPlayerRequest`, { platform, userId, bindingAction });
}

export function bindPlayerVerify(RemoteDBUrl, platform, userId, server, playerId, bindingAction, bindingId?: string) {
    return bindingRequest(`${RemoteDBUrl}/user/bindPlayerVerification`, { platform, userId, server, playerId, bindingAction, bindingId });
}

export function cancelPlayerBinding(RemoteDBUrl, platform, userId, bindingId: string) {
    return bindingRequest(`${RemoteDBUrl}/user/cancelPlayerBinding`, { platform, userId, bindingId });
}
