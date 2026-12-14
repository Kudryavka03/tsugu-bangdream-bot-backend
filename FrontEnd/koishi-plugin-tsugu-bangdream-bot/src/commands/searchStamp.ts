import { h, type Session } from 'koishi';
import type { Config } from '../index';
import { getServerByName, isServer, Server } from '../types/Server';
import { qqButtonsEnabled, replyWithActions } from '../qqCards';
import type { QQPanel } from './qqActions';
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
    session: Session,
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
) {
    return postStampSearch(config, session, '/searchStamp', text, mainServer, displayedServerList, serverOverride);
}

export async function commandSearchEventStamp(
    config: Config,
    session: Session,
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
) {
    return postStampSearch(config, session, '/searchEventStamp', text, mainServer, displayedServerList, serverOverride);
}

// Only replace the overlap hint produced by appendOverlapHintBeforeAudio.
// A numeric query alone may have matched just a stamp or just an event.
async function stampOverlapPanel(
    config: Config, list: BackendMessage[], text: string, serverOverride?: Server,
): Promise<QQPanel | undefined> {
    if (!Buffer.isBuffer(list?.[0]) || typeof list[1] !== 'string') return;
    const hint = list[1];
    const overlap = /^提示: 编号 ([1-9]\d{0,2}) 同时对应(?:活动「([\s\S]+)」| \1 号活动)，如需查询活动奖励表情请使用：查活动表情 \1$/u.exec(hint);
    if (!overlap) return;

    const id = overlap[1];
    const tokens = text.trim().split(/[\s（）()]+/u).filter(Boolean);
    if (!tokens.includes(id)) return;
    const inlineServer = tokens.find(token => token !== id);
    if (inlineServer && serverOverride === undefined) {
        serverOverride = getServerByName(inlineServer.toLowerCase())
            ?? await serverNameFuzzySearchResult(config, inlineServer).catch(() => -1);
    }
    if (serverOverride !== undefined && !isServer(serverOverride)) return;
    const target = serverOverride === undefined ? id : `${id} -s ${Server[serverOverride]}`;
    const eventTitle = overlap[2]?.replace(/[\r\n]+/g, ' ').replace(/[\\`*_\[\]<>@~]/g, '\\$&');
    return {
        title: `编号 ${id} 同时对应表情和活动`,
        description: `已发送表情原图。也可以查看${eventTitle ? `活动「${eventTitle}」` : '这期活动'}的奖励表情和卡牌。`,
        rows: [[
            { label: '查活动表情', command: `查活动表情 ${target}` },
            { label: '查活动卡牌', command: `查活动卡牌 ${target}` },
        ]],
        fallback: hint,
    };
}

async function postStampSearch(
    config: Config,
    session: Session & { seq?: number },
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
    if (list === null) return;
    const panel = endpoint === '/searchStamp' && qqButtonsEnabled(session, config)
        ? await stampOverlapPanel(config, list, text, serverOverride) : undefined;
    if (!panel) return sendStampReply(session, list);

    // The overlap reply contains one image, the hint and optionally a separate voice message.
    const media = [list[0], ...list.slice(2)];
    const nextSeq = (session.seq || 0) + media.length;
    await sendStampReply(session, media);
    session.seq = Math.max(session.seq || 0, nextSeq);
    const fallback = await replyWithActions(session, config, [], panel);
    if (fallback.length) await session.send(fallback);
}
