import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { h } from 'koishi';
import type { Config } from '../index';
import type { Server } from '../types/Server';
import { getTypedReplyFromBackend, type BackendMessage } from '../api/getReplyFromBackend';
import { isDirectSession } from '../reminder';
import { paresMessageList } from '../utils';

export function sanitizeLocalFilename(rawName: string): string {
    const clean = (rawName ?? '')
        .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim();
    const withoutExt = clean.replace(/\.mp3$/i, '').trim();
    const base = withoutExt.slice(0, 120).replace(/[. ]+$/g, '').trim() || 'song';
    return `${base}.mp3`;
}

export async function uploadFileToSession(
    session: any,
    data: Buffer,
    filename: string,
    mime = 'audio/mpeg',
) {
    const safeName = sanitizeLocalFilename(filename);
    const platform = session?.platform;

    if (platform === 'qqguild') {
        await session.send('错误: QQ 频道暂不支持上传歌曲文件，请在 QQ 群聊或私聊中使用');
        return;
    }

    if (platform === 'qq') {
        try {
            const res = await session.send(h.file(data, mime || 'audio/mpeg', { title: safeName }));
            if (Array.isArray(res) && res.length === 0) {
                await session.send('错误: 上传歌曲文件失败，请确认当前 QQ 机器人已开通文件上传权限或稍后重试');
            }
        } catch {
            await session.send('错误: 上传歌曲文件失败，请稍后重试');
        }
        return;
    }

    const direct = isDirectSession(session);
    const internal = session?.bot?.internal ?? session?.onebot;

    const uploadWithTempAndBase64 = async (
        uploader: (fileArg: string) => Promise<any>,
    ) => {
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsugu-song-'));
        const tempPath = path.join(tempDir, safeName);
        try {
            await fs.promises.writeFile(tempPath, data);
            try {
                await uploader(tempPath);
            } catch {
                await uploader(`base64://${data.toString('base64')}`);
            }
        } finally {
            await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    };

    try {
        if (!direct && typeof internal?.uploadGroupFile === 'function') {
            const groupId = session.guildId || session.channelId;
            if (groupId) {
                await uploadWithTempAndBase64((fileArg) => internal.uploadGroupFile(groupId, fileArg, safeName));
                return;
            }
        }

        if (direct && typeof internal?.uploadPrivateFile === 'function') {
            const userId = session.userId;
            if (userId) {
                await uploadWithTempAndBase64((fileArg) => internal.uploadPrivateFile(userId, fileArg, safeName));
                return;
            }
        }

        await session.send(h.file(data, mime || 'audio/mpeg', { title: safeName }));
    } catch {
        await session.send('错误: 上传歌曲文件失败，请稍后重试');
    }
}

export async function sendSongAudioReply(session: any, list: BackendMessage[] | null) {
    if (list === null) return;
    if (!Array.isArray(list) || list.length === 0) {
        await session.send('错误: 未获取到歌曲内容');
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
        // adapter-qq QQMessageEncoder merges media + text into one MEDIA message only when image precedes text (先图后文).
        if (session?.platform === 'qq') {
            const images = batch.filter((x): x is Buffer => Buffer.isBuffer(x));
            const texts = batch.filter((x): x is string => typeof x === 'string' && x !== '');
            await session.send(paresMessageList([...images, ...texts]));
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
            if (session?.platform === 'qqguild') {
                await session.send('错误: QQ 频道暂不支持发送语音消息，请在 QQ 群聊或私聊中使用');
                continue;
            }
            const res = await session.send(h.audio(item.data, item.mime || 'audio/mpeg'));
            if (session?.platform === 'qq' && Array.isArray(res) && res.length === 0) {
                await session.send('错误: 语音发送失败（QQ 官方机器人发送语音需要启用 ntsilk/silk 转码插件，且长音频可能受官方语音时长或大小限制，可改用「下载歌曲」获取 MP3 文件）');
            }
            continue;
        }
        if (item && typeof item === 'object' && item.type === 'file' && item.data) {
            await flushPending();
            await uploadFileToSession(session, item.data, item.filename, item.mime || 'audio/mpeg');
        }
    }

    await flushPending();
}

export async function commandDownloadSong(
    config: Config,
    session: any,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    const list = await getTypedReplyFromBackend(`${config.backendUrl}/songAudio`, {
        displayedServerList,
        mainServer,
        text: text ?? '',
        mode: 'file',
        compress: config.compress,
    });
    await sendSongAudioReply(session, list);
}

export async function commandListenSong(
    config: Config,
    session: any,
    displayedServerList: Server[],
    text = '',
    mainServer?: Server,
) {
    const list = await getTypedReplyFromBackend(`${config.backendUrl}/songAudio`, {
        displayedServerList,
        mainServer,
        text: text ?? '',
        mode: 'audio',
        compress: config.compress,
    });
    await sendSongAudioReply(session, list);
}
