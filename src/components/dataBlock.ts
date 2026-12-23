import { Canvas, Image, CanvasRenderingContext2D } from 'skia-canvas';
import { setFontStyle } from '@/image/text';
import { drawChild } from '@/image/resample';
import { drawDecoratedImage, inheritSurfaceDecorations, registerSurfaceDecorations, titleMatchedRoundedRectPath } from '@/image/surfaceShadow';
import { GUIDE_THEME, guideGradient, drawGuideHeadingDots, drawGuideSingleLineText } from '@/image/theme';

interface datablockOptions {
    list: Array<Canvas | Image>;
    BG?: boolean;
    topLeftText?: string;
    opacity?: number;
    maxWidth?: number;
}

interface VerticalDatablockOptions extends datablockOptions {
    contentPadding?: { horizontal?: number; vertical?: number };
}

const HEADING_SIZE = 70;

/** Shared guide section: rounded white body and an attached gradient heading. */
async function drawBlockSurface(
    canvas: Canvas, ctx: CanvasRenderingContext2D,
    width: number, height: number, opacity: number,
    heading?: string, verticalHeading = false, scale = 1,
) {
    ctx.save();
    titleMatchedRoundedRectPath(ctx, 50, 0, width, height, GUIDE_THEME.cardRadius);
    ctx.clip();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = GUIDE_THEME.surface;
    ctx.fillRect(50, 0, width, height);
    ctx.globalAlpha = 1;
    if (heading !== undefined) {
        const headingWidth = verticalHeading ? HEADING_SIZE : width;
        const headingHeight = verticalHeading ? height : HEADING_SIZE;
        ctx.fillStyle = guideGradient(ctx, 50, 0, headingWidth, headingHeight);
        ctx.fillRect(50, 0, headingWidth, headingHeight);
        if (verticalHeading) {
            // Rotate the same official background with the side heading.
            ctx.save();
            ctx.translate(50, height);
            ctx.rotate(-Math.PI / 2);
            await drawGuideHeadingDots(ctx, 0, 0, height, HEADING_SIZE);
            ctx.restore();
        } else {
            await drawGuideHeadingDots(ctx, 50, 0, headingWidth, headingHeight);
        }
        setFontStyle(ctx, 34, 'old');
        ctx.fillStyle = GUIDE_THEME.surface;
        ctx.textBaseline = 'middle';
        if (verticalHeading) {
            ctx.translate(50 + HEADING_SIZE / 2, height / 2);
            ctx.rotate(-Math.PI / 2);
            ctx.textAlign = 'center';
            drawGuideSingleLineText(ctx, heading, 0, 0, height - 70);
        } else {
            drawGuideSingleLineText(ctx, heading, 85, HEADING_SIZE / 2, width - 70);
        }
    }
    ctx.restore();
    registerSurfaceDecorations(canvas, [{
        x: 50 * scale, y: 0, width: width * scale, height: height * scale,
        radius: GUIDE_THEME.cardRadius * scale,
        cornerStyle: 'title-matched',
        border: false,
    }]);
}

interface DatablockContentOptions {
    width: number;
    height: number;
    drawContent: (ctx: CanvasRenderingContext2D) => void;
    topLeftText?: string;
    opacity?: number;
    contentPadding?: VerticalDatablockOptions['contentPadding'];
    scale?: number;
}

export async function drawDatablockContent({
    width, height, drawContent, topLeftText, opacity = 0.9,
    contentPadding: { horizontal = 50, vertical = 50 } = {},
    scale = 1,
}: DatablockContentOptions): Promise<Canvas> {
    const heading = topLeftText == null ? undefined : topLeftText;
    const headingHeight = heading === undefined ? 0 : HEADING_SIZE;
    const blockWidth = Math.round(width + horizontal * 2);
    const blockHeight = Math.round(height + vertical * 2 + headingHeight);
    const canvas = scale === 1
        ? new Canvas(blockWidth + 100, blockHeight)
        : new Canvas(Math.round((blockWidth + 100) * scale), Math.round(blockHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.save();
    if (scale !== 1) ctx.scale(scale, scale);
    await drawBlockSurface(canvas, ctx, blockWidth, blockHeight, opacity, heading, false, scale);
    ctx.translate(50 + horizontal, vertical + headingHeight);
    drawContent(ctx);
    ctx.restore();
    return canvas;
}

/** Default to the established 50px content padding and 70px heading slot. */
export async function drawDatablock({
    list, BG = true, topLeftText, opacity = 0.9,
    contentPadding,
}: VerticalDatablockOptions): Promise<Canvas> {
    const contentHeight = Math.round(list.reduce((sum, image) => sum + image.height, 0));
    const maxW = Math.round(list.reduce((width, image) => Math.max(width, image.width), 0));
    if (BG) {
        return drawDatablockContent({
            width: maxW, height: contentHeight, topLeftText, opacity, contentPadding,
            drawContent(ctx) {
                let y = 0;
                for (const image of list) {
                    drawDecoratedImage(ctx, image, 0, y);
                    y += image.height;
                }
            },
        });
    }

    const canvas = new Canvas(maxW + 200, contentHeight);
    const ctx = canvas.getContext('2d');
    let y = 0;
    for (const image of list) {
        drawChild(ctx, image, 0, y);
        inheritSurfaceDecorations(canvas, image, 0, y);
        y += image.height;
    }
    return canvas;
}

/** Horizontal layout keeps its legacy child coordinates and outer dimensions. */
export async function drawDatablockHorizontal({
    list, BG = true, topLeftText, opacity = 0.9,
}: datablockOptions): Promise<Canvas> {
    const heading = topLeftText == null ? undefined : topLeftText;
    const headingWidth = BG && heading !== undefined ? HEADING_SIZE : 0;
    const contentWidth = Math.round(list.reduce((sum, image) => sum + image.width, 0));
    const maxH = Math.round(list.reduce((height, image) => Math.max(height, image.height), 0));
    const width = contentWidth + (BG ? 200 : 0) + headingWidth;
    const height = maxH + 100;
    const canvas = new Canvas(width, height);
    const ctx = canvas.getContext('2d');
    if (BG) {
        // One connected surface avoids the old title's fixed 380px side tab
        // and the body being drawn 50px below the bottom of the canvas.
        await drawBlockSurface(canvas, ctx, width - 100, height, opacity, heading, true);
    }
    let x = (BG ? 100 : 0) + headingWidth;
    for (const image of list) {
        if (BG) drawDecoratedImage(ctx, image, x, 50);
        else {
            drawChild(ctx, image, x, 50);
            inheritSurfaceDecorations(canvas, image, x, 50);
        }
        x += image.width;
    }
    return canvas;
}
