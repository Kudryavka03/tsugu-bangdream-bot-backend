import { Canvas, Image, Path2D } from 'skia-canvas';
import { setFontStyle, setFontStyleArgs } from '@/image/text';
import { assetsRootPath } from '@/config';
import * as path from 'path';
import { getFontCanvasCtxFromPool, loadImageFromPath } from '@/image/utils';
import { registerLogicalHeight, registerSurfaceDecorations, titleMatchedRoundedRectPath } from '@/image/surfaceShadow';
import { GUIDE_THEME, drawGuideSingleLineText, drawGuideStar } from '@/image/theme';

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

const SCHEDULE_TITLE_LOGICAL_HEIGHT = 112;
const SCHEDULE_TITLE_CANVAS_HEIGHT = 118;
const DEFAULT_MIN_WIDTH = 587;
const DEFAULT_MAX_WIDTH = 950;
const MAIN_LEFT_X = 56;
const PILL_LEFT_X = 52;
const RIGHT_PADDING = 24;

const MAIN_TEXT_SIZE = 58;
const MAIN_LETTER_SPACING = MAIN_TEXT_SIZE * 0.04;
const MAIN_FONT = `italic 800 ${MAIN_TEXT_SIZE}px "Montserrat", ${GUIDE_THEME.fontFamily}`;
const MAIN_BASELINE_Y = 56;
const NON_ASCII_SHEAR = -0.16;
const NON_ASCII_STROKE_WIDTH = 1.8;

const SCHEDULE_SUBTITLE_TEXT_SIZE = 20;
const SCHEDULE_SUBTITLE_LETTER_SPACING = SCHEDULE_SUBTITLE_TEXT_SIZE * 0.06;
const SCHEDULE_SUBTITLE_STROKE_WIDTH = 0.4;

const PILL_Y = 74;
const PILL_HEIGHT = 34;
const PILL_RADIUS = 17;
const PILL_CENTER_Y = PILL_Y + PILL_HEIGHT / 2;
const PILL_STAR_X = 71;
const PILL_STAR_RADIUS = 6;
const PILL_TEXT_X = 86;
const PILL_RIGHT_PAD = 24;
const PILL_MIN_WIDTH = 150;

const ICON_VIEWBOX_W = 44;
const ICON_VIEWBOX_H = 101;
const ICON_HEIGHT = 76;
const ICON_SCALE = ICON_HEIGHT / ICON_VIEWBOX_H;
const ICON_WIDTH = ICON_VIEWBOX_W * ICON_SCALE;
const ICON_TOP_Y = -2;
const ICON_GAP = 9;

const MAIN_GRADIENT_START = '#f31864';
const MAIN_GRADIENT_END = '#ff9bbe';
const ICON_FILL = '#fd8db4';
const SUBTITLE_COLOR = '#f56496';
const PILL_FILL = 'rgba(255, 255, 255, 0.95)';
const PILL_BORDER = 'rgba(245, 100, 150, 0.35)';
const PILL_STAR_COLOR = '#ff4d84';
const MAIN_HALO_COLOR = 'rgba(255, 255, 255, 0.92)';

// Official BanG Dream! schedule heading lightning-bolt-with-star SVG paths (44x101).
const LIGHTNING_PATH = new Path2D('M39.52 28.546c-1.822 0-3.946.956-5.768 2.442l5.262-10.51c1.821-3.609.708-6.581-2.63-6.475-3.239.106-6.173 1.274-9.209 6.688L15.134 44.68c-1.822 3.61-.709 6.582 2.63 6.476 1.822 0 3.947-.955 5.768-2.441l-5.261 10.509c-1.822 3.61-.709 6.582 2.63 6.476 3.238-.107 6.476-1.274 9.209-6.688l12.04-23.991c1.822-3.61.608-6.582-2.63-6.476');
const STAR_PATH = new Path2D('M20.718 85.275c.405-.426.709-.958.608-1.597l-.911-7.027 4.351-5.43c.405-.425.506-1.064.304-1.703-.203-.532-.709-.958-1.215-1.065l-6.678-1.277-3.542-5.962c-.303-.533-.81-.852-1.416-.852-.608 0-1.114.32-1.316.852l-3.137 6.281L1.19 69.2c-.506.106-1.012.638-1.113 1.17-.101.32-.101.746 0 1.065l.303.64 4.655 5.11-.506 7.026c0 .639.203 1.171.709 1.49.505.32 1.113.426 1.619.107l6.07-3.087 6.275 2.661c.404.426 1.011.32 1.517-.106');

const titleMeasureCanvas = new Canvas(1, 1);
const titleMeasureCtx = titleMeasureCanvas.getContext('2d');

function normalizeSingleLine(text: string): string {
    return String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function measureTitleWidth(text: string, font: string, letterSpacingPx: number): number {
    if (!text) return 0;
    titleMeasureCtx.font = font;
    titleMeasureCtx.letterSpacing = `${letterSpacingPx}px`;
    const metrics = titleMeasureCtx.measureText(text);
    return Math.max(metrics.width, metrics.actualBoundingBoxRight || 0);
}

/** Render Plan C title: open Montserrat gradient main title + lightning-star mark above a white rounded subtitle pill. */
export async function drawScheduleTitle(
    title1: string,
    title2: string,
    { allowSubtitleOverflow = false }: { allowSubtitleOverflow?: boolean } = {},
): Promise<Canvas> {
    const mainText = normalizeSingleLine(title1);
    const subText = normalizeSingleLine(title2);
    const hasNonAsciiMain = /[^\x00-\x7F]/.test(mainText);

    const mainRawWidth = measureTitleWidth(mainText, MAIN_FONT, MAIN_LETTER_SPACING);
    const italicOverhang = mainText && hasNonAsciiMain ? Math.abs(NON_ASCII_SHEAR) * (MAIN_TEXT_SIZE * 0.55) : 0;
    const mainMaxWidth = DEFAULT_MAX_WIDTH - MAIN_LEFT_X - italicOverhang - ICON_GAP - ICON_WIDTH - RIGHT_PADDING;
    const mainScaleX = mainRawWidth > 0 ? Math.min(1, mainMaxWidth / mainRawWidth) : 1;
    const mainDrawnWidth = mainRawWidth * mainScaleX;

    const subFont = setFontStyleArgs(SCHEDULE_SUBTITLE_TEXT_SIZE, 'old');
    const subRawWidth = measureTitleWidth(subText, subFont, SCHEDULE_SUBTITLE_LETTER_SPACING);
    const maxPillWidth = DEFAULT_MAX_WIDTH - PILL_LEFT_X - RIGHT_PADDING;
    const maxPillTextWidth = maxPillWidth - (PILL_TEXT_X - PILL_LEFT_X) - PILL_RIGHT_PAD;
    const subScaleX = !allowSubtitleOverflow && subRawWidth > 0 ? Math.min(1, maxPillTextWidth / subRawWidth) : 1;
    const subDrawnWidth = subRawWidth * subScaleX;
    const pillWidth = subText
        ? Math.max(PILL_MIN_WIDTH, Math.ceil((PILL_TEXT_X - PILL_LEFT_X) + subDrawnWidth + PILL_RIGHT_PAD))
        : 0;

    const mainRight = MAIN_LEFT_X + mainDrawnWidth + italicOverhang + (mainText ? ICON_GAP + ICON_WIDTH : 0) + RIGHT_PADDING;
    const subRight = subText ? PILL_LEFT_X + pillWidth + RIGHT_PADDING : 0;
    const canvasWidth = Math.max(DEFAULT_MIN_WIDTH, Math.ceil(Math.max(mainRight, subRight)));

    const canvas = new Canvas(canvasWidth, SCHEDULE_TITLE_CANVAS_HEIGHT);
    const ctx = canvas.getContext('2d');

    if (mainText) {
        ctx.save();
        ctx.font = MAIN_FONT;
        ctx.letterSpacing = `${MAIN_LETTER_SPACING}px`;
        ctx.textBaseline = 'alphabetic';
        ctx.textWrap = false;
        ctx.shadowColor = MAIN_HALO_COLOR;
        ctx.shadowBlur = 10;
        ctx.translate(MAIN_LEFT_X, MAIN_BASELINE_Y);
        if (hasNonAsciiMain) {
            ctx.transform(1, 0, NON_ASCII_SHEAR, 1, 0, 0);
        }
        if (mainScaleX < 1) {
            ctx.scale(mainScaleX, 1);
        }
        const gradient = ctx.createLinearGradient(0, 0, Math.max(120, mainRawWidth), 0);
        gradient.addColorStop(0, MAIN_GRADIENT_START);
        gradient.addColorStop(1, MAIN_GRADIENT_END);
        ctx.fillStyle = gradient;
        if (hasNonAsciiMain) {
            ctx.lineJoin = 'round';
            ctx.miterLimit = 2;
            ctx.lineWidth = NON_ASCII_STROKE_WIDTH;
            ctx.strokeStyle = gradient;
            ctx.strokeText(mainText, 0, 0);
        }
        ctx.fillText(mainText, 0, 0);
        ctx.restore();

        const iconX = MAIN_LEFT_X + mainDrawnWidth + italicOverhang + ICON_GAP;
        ctx.save();
        ctx.shadowColor = MAIN_HALO_COLOR;
        ctx.shadowBlur = 10;
        ctx.translate(iconX, ICON_TOP_Y);
        ctx.scale(ICON_SCALE, ICON_SCALE);
        ctx.fillStyle = ICON_FILL;
        ctx.fill(LIGHTNING_PATH);
        ctx.fill(STAR_PATH);
        ctx.restore();
    }

    if (subText) {
        ctx.save();
        titleMatchedRoundedRectPath(ctx, PILL_LEFT_X, PILL_Y, pillWidth, PILL_HEIGHT, PILL_RADIUS);
        ctx.fillStyle = PILL_FILL;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = PILL_BORDER;
        ctx.stroke();
        ctx.restore();

        drawGuideStar(ctx, PILL_STAR_X, PILL_CENTER_Y, PILL_STAR_RADIUS, PILL_STAR_COLOR, false);

        ctx.save();
        setFontStyle(ctx, SCHEDULE_SUBTITLE_TEXT_SIZE, 'old');
        ctx.letterSpacing = `${SCHEDULE_SUBTITLE_LETTER_SPACING}px`;
        ctx.textBaseline = 'middle';
        ctx.textWrap = false;
        ctx.translate(PILL_TEXT_X, PILL_CENTER_Y);
        if (subScaleX < 1) {
            ctx.scale(subScaleX, 1);
        }
        ctx.fillStyle = SUBTITLE_COLOR;
        ctx.strokeStyle = SUBTITLE_COLOR;
        ctx.lineJoin = 'round';
        ctx.lineWidth = SCHEDULE_SUBTITLE_STROKE_WIDTH;
        ctx.strokeText(subText, 0, 0);
        ctx.fillText(subText, 0, 0);
        ctx.restore();

        registerSurfaceDecorations(canvas, [{
            x: PILL_LEFT_X,
            y: PILL_Y,
            width: pillWidth,
            height: PILL_HEIGHT,
            radius: PILL_RADIUS,
            cornerStyle: 'title-matched',
            border: false,
        }]);
    }

    return registerLogicalHeight(canvas, SCHEDULE_TITLE_LOGICAL_HEIGHT);
}
