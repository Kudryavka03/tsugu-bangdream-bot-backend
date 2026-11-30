import { Canvas, Image } from 'skia-canvas';
import { setFontStyle, setFontStyleArgs } from '@/image/text';
import { assetsRootPath } from '@/config';
import * as path from 'path';
import { getFontCanvasCtxFromPool, loadImageFromPath } from '@/image/utils';
import { registerLogicalHeight } from '@/image/surfaceShadow';
import { drawGuideSingleLineText } from '@/image/theme';

const TITLE_LOGICAL_HEIGHT = 110;
const SUBTITLE_TEXT_SIZE = 40;
let titleImagePromise: Promise<Image> | undefined;
function getTitleImage(): Promise<Image> {
    if (!titleImagePromise) {
        titleImagePromise = loadImageFromPath(path.join(assetsRootPath, 'title.png'))
            .catch(error => { titleImagePromise = undefined; throw error; });
    }
    return titleImagePromise;
}

/** Restore the original pink tab / white pill title and its embedded shadow. */
export async function drawTitle(
    title1: string,
    title2: string,
    { allowSubtitleOverflow = false }: { allowSubtitleOverflow?: boolean } = {},
): Promise<Canvas> {
    const image = await getTitleImage();
    const subtitle = String(title2 ?? '').replace(/[\r\n]+/g, ' ');
    let width = image.width;
    if (allowSubtitleOverflow) {
        const measure = getFontCanvasCtxFromPool(setFontStyleArgs(SUBTITLE_TEXT_SIZE, 'old'));
        const metrics = measure.measureText(subtitle);
        width = Math.max(width, Math.ceil(Math.max(metrics.width, metrics.actualBoundingBoxRight) + 100));
    }
    const canvas = new Canvas(width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    ctx.textBaseline = 'middle';
    setFontStyle(ctx, 30, 'old');
    ctx.fillStyle = '#ffffff';
    drawGuideSingleLineText(ctx, title1, 74, 25, image.width - 148);
    setFontStyle(ctx, SUBTITLE_TEXT_SIZE, 'old');
    ctx.fillStyle = '#5b5b5b';
    if (allowSubtitleOverflow) {
        ctx.textWrap = false;
        ctx.fillText(subtitle, 74, 78);
    } else {
        drawGuideSingleLineText(ctx, subtitle, 74, 78, image.width - 100);
    }
    return registerLogicalHeight(canvas, TITLE_LOGICAL_HEIGHT);
}
