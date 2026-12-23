import { Canvas } from 'skia-canvas'

import { Card } from '@/types/Card';
import { drawCardIcon } from '@/components/card';
import { drawDegree } from '@/components/degree';
import { Server } from '@/types/Server';
import { Degree } from '@/types/Degree';
import { drawTextMeasureText, drawTextToCtx, setFontStyle, wrapText } from '@/image/text';
import { loadImageScoped } from '@/image/renderScope';
import { drawCrispImage } from '@/image/resample';
import { downloadFileCache } from '@/api/downloadFileCache';
import { Bestdoriurl } from "@/config"
import type { CutoffEventTop } from '@/types/CutoffEventTop';
import { GUIDE_THEME } from '@/image/theme';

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
    const scale = options?.scale ?? 1;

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
    const headShotImage = user.sid == null || user.sid <= 0 ? undefined : loadAsset(async () => {
        const card = new Card(user.sid);
        if (!card.isExist) return undefined;
        return drawCardIcon({
            card,
            trainingStatus: options ? Boolean(user.strained) : user.strained != 0,
            cardIdVisible: false,
            skillTypeVisible: false,
            cardTypeVisible: false,
            server: options ? server : undefined,
        }, Math.max(1, Math.round(90 * scale)));
    });
    const degreeImages = user.degrees.map(id => loadAsset(async () => {
        const degree = new Degree(id);
        if (!degree.isExist) return undefined;
        return drawDegree(degree, server, undefined, Math.max(1, Math.round(25 * scale)));
    }));
    const [badge, headShot, degrees] = await Promise.all([badgeImage, headShotImage, Promise.all(degreeImages)]);

    const detailsWidth = options ? 210 : 150;
    const profileWidth = options ? Math.max(1, Math.min(450, w - 210 - detailsWidth - 25)) : 450;
    const introduction = options?.signature ?? removeBraces(user.introduction);
    const introductionSize = 20 * scale;
    const introductionLineHeight = introductionSize * 4 / 3;
    const introductionOptions = {
        text: introduction,
        textSize: introductionSize,
        lineHeight: introductionLineHeight,
        maxWidth: profileWidth * scale,
        font: 'old' as const,
    };
    const introductionHeight = options && introduction
        ? Math.max(1, wrapText(introductionOptions).numberOfLines) * introductionLineHeight
        : 0;
    const rowHeight = introductionHeight > 0 ? Math.max(h * scale, 83 * scale + introductionHeight) : h * scale;
    const canvas = new Canvas(Math.round(w * scale), Math.ceil(rowHeight));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    function drawLabel(text: string, x: number, y: number, textSize: number, maxWidth: number, rightAlign = false) {
        const pixelSize = textSize * scale;
        const pixelWidth = maxWidth * scale;
        if (options) {
            const singleLine = String(text ?? '').replace(/[\r\n]+/g, ' ');
            ctx.save();
            ctx.fillStyle = GUIDE_THEME.text;
            ctx.textBaseline = 'alphabetic';
            ctx.textAlign = rightAlign ? 'right' : 'left';
            ctx.textWrap = false;
            setFontStyle(ctx, pixelSize, 'old');
            const measured = typeof (ctx as any).measureTextWidth === 'function'
                ? (ctx as any).measureTextWidth(singleLine)
                : ctx.measureText(singleLine).width;
            const fitScale = measured > 0 && pixelWidth > 0 ? Math.min(1, pixelWidth / measured) : 1;
            ctx.translate(x * scale, y * scale + pixelSize);
            if (fitScale < 1) ctx.scale(fitScale, 1);
            ctx.fillText(singleLine, 0, 0);
            ctx.restore();
            return;
        }
        const textOptions = { text, textSize: pixelSize, maxWidth: pixelWidth, font: 'old' as const };
        const wrapped = wrapText(textOptions);
        const naturalWidth = wrapped.numberOfLines === 0
            ? 1
            : wrapped.numberOfLines === 1
                ? Math.max(1, drawTextMeasureText(wrapped.wrappedText[0], pixelSize, 'old'))
                : Math.max(1, pixelWidth);
        const left = rightAlign ? x * scale - naturalWidth : x * scale;
        drawTextToCtx(ctx, left, y * scale, textOptions);
    }

    if (badge) drawCrispImage(ctx, badge, Math.round(12 * scale), Math.round(45 * scale),
        Math.round(45 * scale), Math.round(21 * scale));
    else drawLabel(`#${user.ranking}`, 12, 45, 21, options ? 68 : 100);
    if (headShot) ctx.drawImage(headShot, Math.round(85 * scale), Math.round(10 * scale));
    const name = removeBraces(user.name);
    if (name) drawLabel(name, 210, 10, 23, profileWidth);
    degrees.filter(Boolean).forEach((degree, i) => {
        ctx.drawImage(degree, Math.round((210 + 125 * i) * scale), Math.round(46 * scale));
    });
    if (introduction) drawTextToCtx(ctx, 210 * scale, 75 * scale, introductionOptions);

    if (user.rank != null) drawLabel(`等级 ${user.rank}`, w - 10, 10, 23, detailsWidth, true);
    if (!options?.hideUserId) drawLabel(`#${user.uid}`, w - 10, 45, 20, detailsWidth, true);
    const average = cutoffEventTop && typeof user.uid === 'number' ? ` (${cutoffEventTop.getUserAvgScoreById(user.uid)})` : '';
    drawLabel(`${user.currentPt}分${average}`, w - 10, 70, 23, options ? detailsWidth : 250, true);

    return canvas;
}
