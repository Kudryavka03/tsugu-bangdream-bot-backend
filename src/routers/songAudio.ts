import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { downloadFile } from '@/api/downloadFile';
import { Bestdoriurl, globalDefaultServer } from '@/config';
import { FuzzySearchResult, isFuzzySearchResult } from '@/fuzzySearch';
import { assetErrorImageBuffer } from '@/image/utils';
import { middleware } from '@/routers/middleware';
import { resolveSongsForQuery } from '@/routers/searchTextInfo';
import { listToBase64, ReplyItem } from '@/routers/utils';
import { isServer, isServerList, Server, serverList } from '@/types/Server';
import { Song } from '@/types/Song';
import { drawSongList } from '@/view/songList';

export type SongAudioMode = 'audio' | 'file';

export interface SongAudioDeps {
    downloadFile?: (url: string, ignoreErr?: boolean, overwrite?: boolean, retryCount?: number) => Promise<Buffer>;
}

const router = express.Router();

export function sanitizeSongFilename(songId: number, title: string): string {
    const cleanTitle = (title ?? '')
        .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim();
    const base = cleanTitle ? `${songId} - ${cleanTitle}` : `bgm_${songId}`;
    const trimmed = base.slice(0, 120).replace(/[. ]+$/g, '').trim() || `bgm_${songId}`;
    return `${trimmed}.mp3`;
}

function isValidAudioBuffer(buffer: unknown): buffer is Buffer {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    if (assetErrorImageBuffer && buffer.equals(assetErrorImageBuffer)) return false;
    const head = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) return false;
    return true;
}

function buildSongAudioServerCandidates(
    song: Song,
    displayedServerList: Server[],
    mainServer?: Server,
): Server[] {
    const ordered = [
        ...(mainServer !== undefined ? [mainServer] : []),
        ...displayedServerList,
        Server.jp,
        Server.cn,
        Server.en,
        Server.tw,
        Server.kr,
    ];
    const published: Server[] = [];
    const others: Server[] = [];
    const seen = new Set<Server>();
    for (const server of ordered) {
        if (seen.has(server) || !serverList.includes(server)) continue;
        seen.add(server);
        if (song.publishedAt?.[server] != null) {
            published.push(server);
        } else {
            others.push(server);
        }
    }
    return [...published, ...others];
}

function pickSongDisplayTitle(song: Song, servers: Server[]): string {
    for (const server of [...servers, ...serverList]) {
        const title = song.musicTitle?.[server];
        if (typeof title === 'string' && title.trim()) {
            return title.trim();
        }
    }
    return `song_${song.songId}`;
}

export async function resolveSongAudioBuffer(
    song: Song,
    displayedServerList: Server[] = globalDefaultServer,
    mainServer?: Server,
    deps?: SongAudioDeps,
): Promise<Buffer | null> {
    try {
        await song.initFull();
    } catch {
        // Fall back to deterministic bgmId pattern if detail metadata cannot be fetched.
    }

    const bgmId = typeof song.bgmId === 'string' && song.bgmId.trim()
        ? song.bgmId.trim()
        : `bgm${String(song.songId).padStart(3, '0')}`;

    const fetchFile = deps?.downloadFile ?? downloadFile;
    const candidateServers = buildSongAudioServerCandidates(song, displayedServerList, mainServer);

    for (const server of candidateServers) {
        const url = `${Bestdoriurl}/assets/${Server[server]}/sound/${bgmId}_rip/${bgmId}.mp3`;
        try {
            const buffer = await fetchFile(url, false, false, 2);
            if (isValidAudioBuffer(buffer)) {
                return buffer;
            }
        } catch {
            // Try next candidate server.
        }
    }
    return null;
}

export async function commandSongAudio(
    displayedServerList: Server[] = globalDefaultServer,
    input: string | FuzzySearchResult | undefined,
    mainServer: Server = displayedServerList[0] ?? globalDefaultServer[0],
    mode: SongAudioMode = 'audio',
    deps?: SongAudioDeps,
    compress = true,
): Promise<ReplyItem[]> {
    const resolved = await resolveSongsForQuery(displayedServerList, input, mainServer);
    if (resolved.ok === false) {
        return [resolved.error];
    }

    if (resolved.songs.length > 1) {
        const commandHint = mode === 'file' ? '下载歌曲' : '听歌';
        const firstId = resolved.songs[0].songId;
        const hint = `搜索存在多个结果，请使用歌曲 ID 或更精确的曲名，例如：${commandHint} ${firstId}`;
        const listImages = await drawSongList(
            { songId: resolved.songs.map(s => s.songId), _all: [] },
            displayedServerList,
            compress,
            undefined,
            mainServer,
            undefined,
            true,
        );
        return [...listImages, hint];
    }

    const song = resolved.songs[0];
    const audioBuffer = await resolveSongAudioBuffer(song, displayedServerList, mainServer, deps);
    if (!audioBuffer) {
        return ['错误: 歌曲音频下载失败，请稍后重试'];
    }

    if (mode === 'file') {
        const titleServers = [
            ...(mainServer !== undefined ? [mainServer] : []),
            ...displayedServerList,
        ];
        const title = pickSongDisplayTitle(song, titleServers);
        const filename = sanitizeSongFilename(song.songId, title);
        return [{
            type: 'file',
            mime: 'audio/mpeg',
            filename,
            data: audioBuffer,
        }];
    }

    return [{
        type: 'audio',
        mime: 'audio/mpeg',
        data: audioBuffer,
    }];
}

router.post(
    '/',
    [
        body('displayedServerList').optional().custom(isServerList),
        body('mainServer').optional().custom(isServer),
        body('fuzzySearchResult').optional().custom(isFuzzySearchResult),
        body('text').optional().isString(),
        body('mode').optional().isIn(['audio', 'file']),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { displayedServerList, mainServer, fuzzySearchResult, text, mode, compress } = req.body;
        const searchText = typeof text === 'string' ? text.trim() : undefined;
        if (searchText && fuzzySearchResult) {
            return res.status(422).json({ status: 'failed', data: 'text 与 fuzzySearchResult 不能同时存在' });
        }
        try {
            const servers: Server[] = Array.isArray(displayedServerList) && displayedServerList.length > 0
                ? displayedServerList
                : (mainServer !== undefined ? [mainServer, ...globalDefaultServer.filter(s => s !== mainServer)] : globalDefaultServer);
            const result = await commandSongAudio(
                servers,
                searchText || fuzzySearchResult || '',
                mainServer,
                mode ?? 'audio',
                undefined,
                compress ?? true,
            );
            if (result.some(item => typeof item === 'string' && !/^(?:错误:|没有搜索到|查曲只能指定)/.test(item)) && result.some(item => Buffer.isBuffer(item))) {
                res.locals.skipErrorPage = true;
            } else if (result.length === 1 && typeof result[0] === 'string' && !/^(?:错误:|没有搜索到|查曲只能指定)/.test(result[0])) {
                res.locals.skipErrorPage = true;
            }
            res.send(listToBase64(result));
        } catch (e) {
            console.log(e);
            res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

export { router as songAudioRouter };
