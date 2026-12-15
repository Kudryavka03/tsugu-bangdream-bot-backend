// @ts-nocheck
import * as getReplyFromBackend_1 from "../api/getReplyFromBackend";

export const MIRROR_CHART_NOTICE = '当前谱面为镜像谱面';
export const MIRROR_CANCELLED_NOTICE = '因为用户默认谱面设置为镜像且传入了镜像选项，因此本次谱面生成为非镜像谱面';

const DEFAULT_MIRROR_TRUTHY = new Set(['on', 'true', 'yes', '开', '开启', '打开', '启用', '是', '镜像']);
const DEFAULT_MIRROR_FALSY = new Set(['off', 'false', 'no', '关', '关闭', '取消', '停用', '否', '非镜像', '正常', '还原']);
const MIRROR_KEYWORDS = new Set(['mirror', 'mirrored', '镜像', '反转']);

export function chartMirrorArgs(input: string[], mirror?: boolean) {
    const args = input.filter(part => !MIRROR_KEYWORDS.has(part.toLowerCase()));
    return { args, requested: !!mirror || args.length !== input.length };
}

export function parseDefaultMirrorMode(value: unknown): boolean | null {
    if (typeof value !== 'string') {
        return null;
    }
    const normalized = value.trim().toLowerCase();
    if (!normalized) {
        return null;
    }
    if (DEFAULT_MIRROR_TRUTHY.has(normalized)) {
        return true;
    }
    if (DEFAULT_MIRROR_FALSY.has(normalized)) {
        return false;
    }
    return null;
}

export function resolveChartMirrorState(defaultMirror: unknown, mirrorRequested: unknown) {
    const isDefault = Boolean(defaultMirror);
    const isRequested = Boolean(mirrorRequested);
    return {
        effectiveMirror: isDefault !== isRequested,
        mirrorCancelledByDefault: isDefault && isRequested,
    };
}

function isSongChartImageReply(replyList: unknown[]): boolean {
    if (!Array.isArray(replyList) || replyList.length === 0) {
        return false;
    }
    const hasImage = replyList.some((item) => Buffer.isBuffer(item));
    if (!hasImage) {
        return false;
    }
    const isMultipleSongList = replyList.some((item) => typeof item === 'string' && item.includes('搜索存在多个结果'));
    return !isMultipleSongList;
}

export function applySongChartMirrorNotice(
    replyList: Array<string | Buffer>,
    { effectiveMirror, mirrorCancelledByDefault }: { effectiveMirror: boolean; mirrorCancelledByDefault: boolean },
): Array<string | Buffer> {
    if (!isSongChartImageReply(replyList)) {
        return replyList;
    }
    if (mirrorCancelledByDefault) {
        if (replyList.some((item) => typeof item === 'string' && item.includes(MIRROR_CANCELLED_NOTICE))) {
            return replyList;
        }
        return [MIRROR_CANCELLED_NOTICE, ...replyList];
    }
    if (effectiveMirror) {
        if (replyList.some((item) => typeof item === 'string' && item.includes('镜像'))) {
            return replyList;
        }
        return [MIRROR_CHART_NOTICE, ...replyList];
    }
    return replyList;
}

export async function commandSongChart(config, displayedServerList, songId, difficultyId, mirror = false) {
    return await (0, getReplyFromBackend_1.getReplyFromBackend)(`${config.backendUrl}/songChart`, {
        displayedServerList,
        songId,
        compress: config.compress,
        difficultyId,
        mirror
    });
}
