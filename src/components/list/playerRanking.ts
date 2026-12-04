import { Canvas } from 'skia-canvas'

import { Card } from '@/types/Card';
import { drawCardIconCached } from '@/components/card';
import { drawDegree } from '@/components/degree';
import { Server } from '@/types/Server';
import { Degree } from '@/types/Degree';
import { drawText, drawTextMeasureText, drawTextToCtx, wrapText } from '@/image/text';
import { loadImageScoped } from '@/image/renderScope';
import { drawCrispImage } from '@/image/resample';
import { downloadFileCache } from '@/api/downloadFileCache';
import { Bestdoriurl } from "@/config"
import type { CutoffEventTop } from '@/types/CutoffEventTop';

interface User {
    uid: number | string,
    name?: string,
    introduction?: string,
    rank?: number,
    sid?: number,
    strained?: number,
    degrees: number[]
    ranking: number,
    currentPt: number
}

interface RankingRowOptions {
    signature?: string;
    scale?: number;
    hideUserId?: boolean;
}

function removeBraces(text?: string | null): string {
    return (text ?? '').replace(/\[[^\]]*\]/g, '');
}

export async function drawPlayerRankingInList(
    user: User,
    backgroundColor = 'white',
    server: Server,
    w = 800,
    h = 110,
    cutoffEventTop?: CutoffEventTop,
    options?: RankingRowOptions,
): Promise<Canvas> {
    if (user.ranking == undefined) return;

    async function loadAsset<T>(draw: () => Promise<T>): Promise<T | undefined> {
        try {
            return await draw();
        } catch (error) {
            if (!options) throw error;
        }
    }

    const badgeUrl = `${Bestdoriurl}/res/image/${Server[server]}_${user.ranking}.png`;
    const badgeImage = user.ranking > 0 && user.ranking <= 3
        ? loadAsset(async () => loadImageScoped(badgeUrl, () => downloadFileCache(badgeUrl, !options)))
        : undefined;
    const headShotImage = user.sid == null ? undefined : loadAsset(async () => {
        const card = new Card(user.sid);
        if (options && !card.isExist) return undefined;
        return drawCardIconCached({
            card,
            trainingStatus: options ? Boolean(user.strained) : user.strained != 0,
            cardIdVisible: false,
            skillTypeVisible: false,
            cardTypeVisible: false,
            server: options ? server : undefined,
        });
    });
    const degreeImages = user.degrees.map(id => loadAsset(async () => {
        const degree = new Degree(id);
        if (options && !degree.isExist) return undefined;
        return drawDegree(degree, server);
    }));
    const [badge, headShot, degrees] = await Promise.all([badgeImage, headShotImage, Promise.all(degreeImages)]);

    const detailsWidth = options ? 210 : 150;
    const profileWidth = options ? Math.max(1, Math.min(450, w - 210 - detailsWidth - 25)) : 450;
    const scale = options?.scale ?? 1;
    const introduction = options?.signature ?? removeBraces(user.introduction);
    const introWrapped = introduction && scale === 1 && !options
        ? wrapText({ text: introduction, textSize: 20, maxWidth: profileWidth, font: 'old' })
        : undefined;
    const introductionImage = introduction && !introWrapped
        ? drawText({ text: introduction, textSize: 20 * scale, maxWidth: profileWidth * scale })
        : undefined;
    const rowHeight = options && introductionImage ? Math.max(h * scale, 83 * scale + introductionImage.height) : h * scale;
    const canvas = new Canvas(Math.round(w * scale), Math.ceil(rowHeight));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (scale !== 1) ctx.scale(scale, scale);

    function drawLabel(text: string, x: number, y: number, textSize: number, maxWidth: number, rightAlign = false) {
        if (scale === 1 && !options) {
            const wrapped = wrapText({ text, textSize, maxWidth, font: 'old' });
            const width =
                wrapped.numberOfLines === 0
                    ? 1
                    : wrapped.numberOfLines === 1
                    ? Math.max(1, drawTextMeasureText(wrapped.wrappedText[0], textSize, 'old'))
                    : Math.max(1, maxWidth);
            const left = rightAlign ? x - width : x;
            drawTextToCtx(ctx, left, y, { text, textSize, maxWidth, font: 'old' });
            return;
        }
        const maxPixelWidth = maxWidth * scale;
        const image = drawText({ text, textSize: textSize * scale, maxWidth: maxPixelWidth, forceSingleLine: Boolean(options) });
        const pixelWidth = options ? Math.min(maxPixelWidth, image.width) : image.width;
        const width = pixelWidth / scale;
        const left = rightAlign ? x - width : x;
        if (scale === 1 && pixelWidth === image.width) ctx.drawImage(image, left, y);
        else ctx.drawImage(image, left, y, width, image.height / scale);
    }

    if (badge) drawCrispImage(ctx, badge, 12, 45, 45, 21, { scale });
    else drawLabel(`#${user.ranking}`, 12, 45, 21, options ? 68 : 100);
    if (headShot) drawCrispImage(ctx, headShot, 85, 10, 90, 90, { scale });
    const name = removeBraces(user.name);
    if (name) drawLabel(name, 210, 10, 23, profileWidth);
    degrees.filter(Boolean).forEach((degree, i) => {
        drawCrispImage(ctx, degree, Math.round(210 + (degree.width / 2 + 10) * i), 46, Math.round(degree.width / 2), Math.round(degree.height / 2), { scale });
    });
    if (introWrapped) {
        drawTextToCtx(ctx, 210, 75, { text: introduction, textSize: 20, maxWidth: profileWidth, font: 'old' });
    } else if (introductionImage) {
        if (scale === 1) ctx.drawImage(introductionImage, 210, 75);
        else ctx.drawImage(introductionImage, 210, 75, introductionImage.width / scale, introductionImage.height / scale);
    }

    if (user.rank != null) drawLabel(`等级 ${user.rank}`, w - 10, 10, 23, detailsWidth, true);
    if (!options?.hideUserId) drawLabel(`#${user.uid}`, w - 10, 45, 20, detailsWidth, true);
    const average = cutoffEventTop && typeof user.uid === 'number' ? ` (${cutoffEventTop.getUserAvgScoreById(user.uid)})` : '';
    drawLabel(`${user.currentPt}分${average}`, w - 10, 70, 23, options ? detailsWidth : 250, true);

    return canvas;
}
