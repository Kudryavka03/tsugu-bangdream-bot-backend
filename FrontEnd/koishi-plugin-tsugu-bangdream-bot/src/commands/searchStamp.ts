import { h } from 'koishi';
import type { Config } from '../index';
import type { Server } from '../types/Server';
import { serverNameFuzzySearchResult } from '../api/fuzzySearch';
import { getTypedReplyFromBackend, type BackendMessage } from '../api/getReplyFromBackend';
import { paresMessageList } from '../utils';

export type ParsedStampCommandArgs =
    | { ok: true; text: string; serverOverride?: Server }
    | { ok: false; error: string };

async function resolveOptionalServerOption(
    config: Config,
    serverOption?: string,
): Promise<{ ok: true; serverOverride?: Server } | { ok: false; error: string }> {
    const cleanServerOption = serverOption?.trim();
    if (!cleanServerOption) {
        return { ok: true };
    }
    const matched = await serverNameFuzzySearchResult(config, cleanServerOption);
    if (matched === -1) {
        return { ok: false, error: `错误: 服务器名「${cleanServerOption}」未能匹配任何服务器` };
    }
    return { ok: true, serverOverride: matched };
}

function normalizeStampArgs(args: string[]): string {
    return args
        .map((item) => String(item ?? '').trim())
        .filter(Boolean)
        .join(' ')
        .trim();
}

export async function parseStampCommandArgs(
    config: Config,
    args: string[],
    serverOption?: string,
): Promise<ParsedStampCommandArgs> {
    const serverRes = await resolveOptionalServerOption(config, serverOption);
    if (serverRes.ok === false) {
        return serverRes;
    }

    const text = normalizeStampArgs(args);
    if (!text) {
        return {
            ok: false,
            error: '错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查表情',
        };
    }

    return { ok: true, text, serverOverride: serverRes.serverOverride };
}

export async function parseEventStampCommandArgs(
    config: Config,
    args: string[],
    serverOption?: string,
): Promise<ParsedStampCommandArgs> {
    const serverRes = await resolveOptionalServerOption(config, serverOption);
    if (serverRes.ok === false) {
        return serverRes;
    }
    return { ok: true, text: normalizeStampArgs(args), serverOverride: serverRes.serverOverride };
}

export async function sendStampReply(session: { send: (content: any) => Promise<any> }, list: BackendMessage[]) {
    if (!Array.isArray(list) || list.length === 0) {
        await session.send('错误: 未获取到表情内容');
        return;
    }

    const pending: Array<string | Buffer> = [];
    const flushPending = async () => {
        if (pending.length === 0) return;
        const batch = pending.splice(0, pending.length);
        if (batch.length === 1 && typeof batch[0] === 'string') {
            if (batch[0]) await session.send(batch[0]);
            return;
        }
        await session.send(paresMessageList(batch));
    };

    for (const item of list) {
        if (typeof item === 'string') {
            if (item) pending.push(item);
            continue;
        }
        if (Buffer.isBuffer(item)) {
            pending.push(item);
            continue;
        }
        if (item && typeof item === 'object' && item.type === 'audio' && item.data) {
            await flushPending();
            // 语音需要作为独立的语音消息发送，避免与图片合并后在 QQ 等平台发送失败。
            await session.send(h.audio(item.data, item.mime || 'audio/mpeg'));
        }
    }

    await flushPending();
}

export async function commandSearchStamp(
    config: Config,
    session: { send: (content: any) => Promise<any> },
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
) {
    return postStampSearch(config, session, '/searchStamp', text, mainServer, displayedServerList, serverOverride);
}

export async function commandSearchEventStamp(
    config: Config,
    session: { send: (content: any) => Promise<any> },
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
) {
    return postStampSearch(config, session, '/searchEventStamp', text, mainServer, displayedServerList, serverOverride);
}

async function postStampSearch(
    config: Config,
    session: { send: (content: any) => Promise<any> },
    endpoint: '/searchStamp' | '/searchEventStamp',
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
) {
    const payload: Record<string, unknown> = {
        text,
        mainServer,
        displayedServerList,
        compress: config.compress,
    };
    if (serverOverride !== undefined) {
        payload.server = serverOverride;
    }

    const list = await getTypedReplyFromBackend(`${config.backendUrl}${endpoint}`, payload);
    await sendStampReply(session, list);
}
