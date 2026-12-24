import type { Session } from 'koishi';
import type { Config } from '../index';
import type { Server } from '../types/Server';
import { serverNameFuzzySearchResult } from '../api/fuzzySearch';
import { getTypedReplyFromBackend, type BackendMessage } from '../api/getReplyFromBackend';
import { paresMessageList } from '../utils';

export type ParsedResourceCommandArgs =
    | { ok: true; text: string; serverOverride?: Server; page?: number }
    | { ok: false; error: string };

const MAX_IMAGES_PER_MESSAGE = 10;

async function resolveOptionalServerOption(
    config: Config,
    serverOption?: string,
): Promise<{ ok: true; serverOverride?: Server } | { ok: false; error: string }> {
    const clean = serverOption?.trim();
    if (!clean) {
        return { ok: true };
    }
    const matched = await serverNameFuzzySearchResult(config, clean);
    if (matched === -1) {
        return { ok: false, error: `错误: 服务器名「${clean}」未能匹配任何服务器` };
    }
    return { ok: true, serverOverride: matched };
}

export async function parseResourceCommandArgs(
    config: Config,
    args: string[],
    serverOption?: string,
    pageOption?: number,
): Promise<ParsedResourceCommandArgs> {
    const serverRes = await resolveOptionalServerOption(config, serverOption);
    if (serverRes.ok === false) {
        return serverRes;
    }

    if (pageOption !== undefined && (!Number.isSafeInteger(pageOption) || pageOption < 1)) {
        return { ok: false, error: '错误: 页码必须是正整数' };
    }

    const text = (args ?? [])
        .map(item => String(item ?? '').trim())
        .filter(Boolean)
        .join(' ')
        .trim();

    return {
        ok: true,
        text,
        serverOverride: serverRes.serverOverride,
        page: pageOption,
    };
}

export async function sendResourceReply(
    session: { platform?: string; send: (content: any) => Promise<any> },
    list: BackendMessage[],
) {
    if (!Array.isArray(list) || list.length === 0) {
        await session.send('错误: 未获取到资源内容');
        return;
    }

    const images: Buffer[] = [];
    const texts: string[] = [];
    for (const item of list) {
        if (typeof item === 'string') {
            if (item) texts.push(item);
        } else if (Buffer.isBuffer(item)) {
            images.push(item);
        }
    }

    if (images.length === 0) {
        if (texts.length === 1) {
            await session.send(texts[0]);
        } else if (texts.length > 1) {
            await session.send(paresMessageList(texts));
        }
        return;
    }

    // Chunk image batches to avoid platform multi-image message limits.
    for (let i = 0; i < images.length; i += MAX_IMAGES_PER_MESSAGE) {
        const chunk = images.slice(i, i + MAX_IMAGES_PER_MESSAGE);
        const isLast = i + MAX_IMAGES_PER_MESSAGE >= images.length;
        if (isLast && texts.length > 0) {
            // Preserve 先图后文 order for QQ compatibility.
            await session.send(paresMessageList([...chunk, ...texts]));
        } else {
            await session.send(paresMessageList(chunk));
        }
    }
}

export async function commandSearchResource(
    config: Config,
    session: Session,
    text: string,
    mainServer: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
    page?: number,
) {
    const payload: Record<string, unknown> = {
        text: text ?? '',
        mainServer,
        displayedServerList,
        compress: config.compress,
    };
    if (serverOverride !== undefined) {
        payload.server = serverOverride;
    }
    if (page !== undefined) {
        payload.page = page;
    }

    const list = await getTypedReplyFromBackend(`${config.backendUrl}/searchResource`, payload);
    if (list === null) return;
    await sendResourceReply(session, list);
}
