import { Gacha } from "@/types/Gacha";
import { drawDatablock } from '@/components/dataBlock'
import { Canvas } from 'skia-canvas';
import { Server } from "@/types/Server";
import { drawTextToCtx, wrapText } from "@/image/text";
import { roundedRectPath } from "@/image/surfaceShadow";
import { GUIDE_THEME, guideGradient } from "@/image/theme";

export async function drawGachaDatablock(gacha: Gacha, topLeftText?: string, displayServerList?: Server[]) {
    const gachaBannerImage = await gacha.getBannerImage(displayServerList);
    const bannerWidth = 800;
    const bannerHeight = Math.max(1, Math.round(gachaBannerImage.height * bannerWidth / gachaBannerImage.width));

    const labelText = `${gacha.getTypeName()}   ID: ${gacha.gachaId}`;
    const textSize = 40;
    const lineHeight = textSize * 1.5; // 60, matches drawList default
    const wrapped = wrapText({ text: labelText, maxWidth: 760, lineHeight, textSize, font: 'old' });
    const textHeight = Math.max(1, wrapped.numberOfLines) * lineHeight;
    const textBlockHeight = textHeight + 10; // matches drawListWithLine(height + 10)

    const contentCanvas = new Canvas(bannerWidth, bannerHeight + textBlockHeight);
    const ctx = contentCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(gachaBannerImage, 0, 0, bannerWidth, bannerHeight);

    const lineY = bannerHeight + 8;
    const accentHeight = textBlockHeight - 16;
    if (accentHeight > 0) {
        ctx.save();
        ctx.fillStyle = guideGradient(ctx, 10, lineY, 6, accentHeight);
        roundedRectPath(ctx, 10, lineY, 6, accentHeight, 3);
        ctx.fill();
        ctx.restore();
    }

    drawTextToCtx(ctx, 30, bannerHeight + 10, {
        text: labelText,
        maxWidth: 760,
        lineHeight,
        textSize,
        color: GUIDE_THEME.text,
    });

    return drawDatablock({ list: [contentCanvas], topLeftText });
}
