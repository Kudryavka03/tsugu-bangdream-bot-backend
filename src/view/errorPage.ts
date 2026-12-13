import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { Canvas, CanvasRenderingContext2D, FontLibrary, Image, Path2D, loadImage } from 'skia-canvas';
import { assetsRootPath } from '@/config';
import { wrapText } from '@/image/text';
import { getJpegQuality } from '@/image/jpegQuality';
import { drawCrispImage } from '@/image/resample';

export const ERROR_CHARACTERS = [
    'kasumi',
    'ran',
    'aya',
    'yukina',
    'kokoro',
    'mashiro',
    'layer',
    'tomori',
    'uika',
    'arare',
    'hotaru',
    'raika',
] as const;

export type ErrorCharacter = (typeof ERROR_CHARACTERS)[number];
export type ErrorPageCode = 400 | 401 | 403 | 404 | 500;

export interface ErrorPageOptions {
    message: string;
    code?: ErrorPageCode;
    character?: ErrorCharacter;
    compress?: boolean;
    badgeText?: string;
}

export interface ErrorClassification {
    isError: boolean;
    code: ErrorPageCode;
    displayMessage: string;
}

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const BODY_CENTER_X = 998;
const BODY_MAX_TEXT_WIDTH = 580;
const PILL_HEIGHT = 60;
const PILL_MIN_WIDTH = 280;
const PILL_MAX_WIDTH = 480;

const ERROR_FONT_PATH = path.join(assetsRootPath, 'Fonts', 'Montserrat-ExtraBoldItalic.ttf');
const ERROR_FONT_FAMILY = 'MontserratError';
if (existsSync(ERROR_FONT_PATH)) {
    FontLibrary.use(ERROR_FONT_FAMILY, [ERROR_FONT_PATH]);
}

const HEADING_FONT_STACK = FontLibrary.has(ERROR_FONT_FAMILY)
    ? `"${ERROR_FONT_FAMILY}", Arial, sans-serif`
    : 'Arial, sans-serif';
const BODY_FONT_STACK = 'old, "Microsoft Yahei", sans-serif';

const EXCLAMATION_BOLT_PATH = new Path2D(
    'M39.52 28.546c-1.822 0-3.946.956-5.768 2.442l5.262-10.51c1.821-3.609.708-6.581-2.63-6.475-3.239.106-6.173 1.274-9.209 6.688L15.134 44.68c-1.822 3.61-.709 6.582 2.63 6.476 1.822 0 3.947-.955 5.768-2.441l-5.261 10.509c-1.822 3.61-.709 6.582 2.63 6.476 3.238-.107 6.476-1.274 9.209-6.688l12.04-23.991c1.822-3.61.608-6.582-2.63-6.476',
);
const EXCLAMATION_STAR_PATH = new Path2D(
    'M20.718 85.275c.405-.426.709-.958.608-1.597l-.911-7.027 4.351-5.43c.405-.425.506-1.064.304-1.703-.203-.532-.709-.958-1.215-1.065l-6.678-1.277-3.542-5.962c-.303-.533-.81-.852-1.416-.852-.608 0-1.114.32-1.316.852l-3.137 6.281L1.19 69.2c-.506.106-1.012.638-1.113 1.17-.101.32-.101.746 0 1.065l.303.64 4.655 5.11-.506 7.026c0 .639.203 1.171.709 1.49.505.32 1.113.426 1.619.107l6.07-3.087 6.275 2.661c.404.426 1.011.32 1.517-.106',
);

const DEFAULT_BADGES: Record<ErrorPageCode, string> = {
    400: '400 Bad Request',
    401: '401 Unauthorized',
    403: '403 Forbidden',
    404: '404 Not Found',
    500: '500 Internal Error',
};

const NON_ERROR_EXACT = new Set(['myc', 'Check Console']);
const NON_ERROR_PREFIXES = [
    '[Tsugu Runtime Memory',
    '已尝试触发GC',
    '删除档线成功',
    '预热档线添加成功',
    '当前档线缓存订阅列表',
    'Size of measure cache',
    '已登记',
    '已移除',
    '已刷新',
    '今天没有角色生日',
    '当前已经有一个组队组曲的计算正在进行',
];
const INTERNAL_ERROR_PATTERN = /内部错误|加载失败|发生错误|数据错误|处理失败|生成失败|没法下载|下载失败|暂时无法/;
const BAD_REQUEST_PREFIX_PATTERN = /无效|格式|关键词|过多|不能同时|必须是|须为|须在|须早于|请输入|不支持|仅允许|仅支持|类型不是|不是festival|只能指定|输入有误|参数错误|请使用|请发送|同档线/;
const NOT_FOUND_PATTERN = /没有搜索到|没有找到|没找到|找不到|不存在|未找到|暂无可查询|暂无已开始|暂无已收官|没有进行中的|没有已发布的|没有卡池卡牌|没有歌榜歌曲|没有可播放|未上传组队方案|没有该活动的|没有当前可用的|没有歌曲差异|没有该排名|没有前十记录|没有可绘制的|不在.*前十名里|数据不足|至少需要两次|数据唔够|活动未开始|尚未结束|没有.*的结榜记录|无法获取/;
const BAD_REQUEST_PATTERN = /^请输入|参数错误|不能同时|须在.*之间|须早于|须为正整数|仅支持国服|只能指定一种|待对比的活动.*输入有误|对比档线太多|同档线|不在活动范围内|不在当前.*时间内|未选择活动|指定时段请使用|仅在群聊中可用|必须是正整数|必须是布尔值|必须是 1 至|限一行|已超过.*登记期限|已在本群登记|同时使用|车牌格式错误|无效的/;

const assetCache = new Map<string, Promise<Image>>();
const characterCache = new Map<ErrorCharacter, Promise<Image>>();
let defaultBgCache: Promise<Canvas> | undefined;

function loadCachedImage(cacheKey: string, filePath: string, cache: Map<string, Promise<Image>>): Promise<Image> {
    let pending = cache.get(cacheKey);
    if (!pending) {
        pending = fs.readFile(filePath)
            .then(buffer => loadImage(buffer))
            .catch(err => {
                cache.delete(cacheKey);
                throw err;
            });
        cache.set(cacheKey, pending);
    }
    return pending;
}

function getErrorAsset(filename: string): Promise<Image> {
    return loadCachedImage(filename, path.join(assetsRootPath, 'error', filename), assetCache);
}

function getCharacterImage(character: ErrorCharacter): Promise<Image> {
    return loadCachedImage(
        character,
        path.join(assetsRootPath, 'error', 'characters', `img_character_${character}.webp`),
        characterCache as unknown as Map<string, Promise<Image>>,
    );
}

export function pickRandomErrorCharacter(): ErrorCharacter {
    return ERROR_CHARACTERS[Math.floor(Math.random() * ERROR_CHARACTERS.length)];
}

function isJsonPayloadString(text: string): boolean {
    if (!text.startsWith('{') && !text.startsWith('[')) {
        return false;
    }
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
}

/**
 * Classifies a bot text reply into either a non-error informational response
 * or an error with an appropriate HTTP-style status code and clean display text.
 */
export function classifyErrorMessage(rawMessage: string): ErrorClassification {
    const trimmed = String(rawMessage ?? '').trim();
    if (!trimmed || NON_ERROR_EXACT.has(trimmed) || isJsonPayloadString(trimmed)) {
        return { isError: false, code: 404, displayMessage: trimmed };
    }
    if (NON_ERROR_PREFIXES.some(prefix => trimmed.startsWith(prefix)) || /有多首歌曲，请选择一首查询/.test(trimmed)) {
        return { isError: false, code: 404, displayMessage: trimmed };
    }

    const prefixMatch = trimmed.match(/^错误\s*[:：]\s*(.+)$/s);
    if (prefixMatch) {
        const body = prefixMatch[1].trim();
        if (/^(服务器)?内部错误$/.test(body)) {
            return { isError: true, code: 500, displayMessage: '服务器内部错误，请稍后重试' };
        }
        if (INTERNAL_ERROR_PATTERN.test(body)) {
            return { isError: true, code: 500, displayMessage: body };
        }
        if (BAD_REQUEST_PREFIX_PATTERN.test(body)) {
            return { isError: true, code: 400, displayMessage: body };
        }
        return { isError: true, code: 404, displayMessage: body };
    }

    if (/^(服务器)?内部错误$/.test(trimmed)) {
        return { isError: true, code: 500, displayMessage: '服务器内部错误，请稍后重试' };
    }
    if (INTERNAL_ERROR_PATTERN.test(trimmed)) {
        return { isError: true, code: 500, displayMessage: trimmed };
    }
    if (NOT_FOUND_PATTERN.test(trimmed)) {
        return { isError: true, code: 404, displayMessage: trimmed };
    }
    if (BAD_REQUEST_PATTERN.test(trimmed)) {
        return { isError: true, code: 400, displayMessage: trimmed };
    }

    return { isError: false, code: 404, displayMessage: trimmed };
}

function drawCoverImage(
    ctx: CanvasRenderingContext2D,
    image: Image,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
    alignY: 'top' | 'center' = 'top',
) {
    const scale = Math.max(dWidth / image.width, dHeight / image.height);
    const drawW = image.width * scale;
    const drawH = image.height * scale;
    const x = dx + (dWidth - drawW) / 2;
    const y = alignY === 'top' ? dy : dy + (dHeight - drawH) / 2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(dx, dy, dWidth, dHeight);
    ctx.clip();
    drawCrispImage(ctx, image, x, y, drawW, drawH);
    ctx.restore();
}

function tileVerticallyCentered(
    ctx: CanvasRenderingContext2D,
    image: Image,
    canvasWidth: number,
    canvasHeight: number,
    targetWidth: number,
    targetHeight: number,
) {
    const x = (canvasWidth - targetWidth) / 2;
    for (let y = 0; y < canvasHeight; y += targetHeight) {
        drawCrispImage(ctx, image, x, y, targetWidth, targetHeight);
    }
}

async function renderBackgroundCanvas(width: number, height: number): Promise<Canvas> {
    const [texture, logo, bgTop, decoStar, bgStar] = await Promise.all([
        getErrorAsset('bg_pattern_texture.webp'),
        getErrorAsset('bg_pattern_logo.webp'),
        getErrorAsset('bg_top.webp'),
        getErrorAsset('deco_star.svg'),
        getErrorAsset('bg_star.png'),
    ]);

    const canvas = new Canvas(width, height);
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Horizontal pastel rainbow base gradient from official body CSS.
    const rainbow = ctx.createLinearGradient(0, 0, width, 0);
    rainbow.addColorStop(0, '#fdf1f4');
    rainbow.addColorStop(0.2, '#faf2fd');
    rainbow.addColorStop(0.4, '#ebf9fd');
    rainbow.addColorStop(0.6, '#eafdf3');
    rainbow.addColorStop(0.8, '#fdfcea');
    rainbow.addColorStop(1, '#fdf2ec');
    ctx.fillStyle = rainbow;
    ctx.fillRect(0, 0, width, height);

    // Tiled logo & texture layers (body:before).
    tileVerticallyCentered(ctx, logo, width, height, 1920, 681);
    tileVerticallyCentered(ctx, texture, width, height, 1920, 1490);

    // Top radial/soft overlay (.l-main--sub:before).
    drawCoverImage(ctx, bgTop, 0, 0, width, 690, 'top');

    // Star/ribbon decoration along the top (.l-main--sub:after).
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.5)';
    ctx.shadowBlur = 20;
    drawCrispImage(ctx, decoStar, width / 2 - 2394 * 0.508, 35, 2394, 382);
    ctx.restore();

    // Shooting star & dot backdrop behind the 404 stage (.p-error__inner:before).
    drawCoverImage(ctx, bgStar, width / 2 - 1967 * 0.45, 125, 1967, 908, 'top');

    return canvas;
}

function getBackgroundCanvas(width: number, height: number): Promise<Canvas> {
    if (width === DEFAULT_WIDTH && height === DEFAULT_HEIGHT) {
        if (!defaultBgCache) {
            defaultBgCache = renderBackgroundCanvas(DEFAULT_WIDTH, DEFAULT_HEIGHT).catch(err => {
                defaultBgCache = undefined;
                throw err;
            });
        }
        return defaultBgCache;
    }
    return renderBackgroundCanvas(width, height);
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.arcTo(x + width, y, x + width, y + r, r);
    ctx.lineTo(x + width, y + height - r);
    ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
    ctx.lineTo(x + r, y + height);
    ctx.arcTo(x, y + height, x, y + height - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

function createPinkGradient(ctx: CanvasRenderingContext2D, x1: number, x2: number) {
    const grad = ctx.createLinearGradient(x1, 0, x2, 0);
    grad.addColorStop(0, '#f31864');
    grad.addColorStop(1, '#ff9bbe');
    return grad;
}

function buildHeadingCanvas(code: ErrorPageCode): { canvas: Canvas; contentHeight: number; pad: number } {
    const pad = 44;
    const codeText = String(code);
    const errorText = 'Error';

    const measureCanvas = new Canvas(1, 1);
    measureCanvas.gpu = false;
    const mCtx = measureCanvas.getContext('2d');
    mCtx.textBaseline = 'alphabetic';

    mCtx.font = `italic 800 176px ${HEADING_FONT_STACK}`;
    mCtx.letterSpacing = '7px';
    const codeWidth = mCtx.measureText(codeText).width;

    mCtx.font = `italic 800 108px ${HEADING_FONT_STACK}`;
    mCtx.letterSpacing = '4.3px';
    const errorTextWidth = mCtx.measureText(errorText).width;

    const boltWidth = 54;
    const boltHeight = 117;
    const boltGap = 6;
    const errorGroupWidth = errorTextWidth + boltGap + boltWidth;

    const contentWidth = Math.ceil(Math.max(codeWidth, errorGroupWidth)) + 40;
    const codeBaselineY = 148;
    const errorBaselineY = 252;
    const contentHeight = 276;

    const rawCanvas = new Canvas(contentWidth + pad * 2, contentHeight + pad * 2);
    rawCanvas.gpu = false;
    const rCtx = rawCanvas.getContext('2d');
    rCtx.textBaseline = 'alphabetic';

    const centerX = rawCanvas.width / 2;

    // Line 1: 404 / 500 / 400
    rCtx.font = `italic 800 176px ${HEADING_FONT_STACK}`;
    rCtx.letterSpacing = '7px';
    const codeStartX = centerX - codeWidth / 2;
    rCtx.fillStyle = createPinkGradient(rCtx, codeStartX, codeStartX + codeWidth);
    rCtx.fillText(codeText, codeStartX, pad + codeBaselineY);

    // Line 2: Error + lightning-bolt star exclamation
    rCtx.font = `italic 800 108px ${HEADING_FONT_STACK}`;
    rCtx.letterSpacing = '4.3px';
    const errorStartX = centerX - errorGroupWidth / 2;
    rCtx.fillStyle = createPinkGradient(rCtx, errorStartX, errorStartX + errorGroupWidth);
    rCtx.fillText(errorText, errorStartX, pad + errorBaselineY);

    const boltX = errorStartX + errorTextWidth + boltGap;
    const boltY = pad + errorBaselineY - boltHeight + 16;
    rCtx.save();
    rCtx.translate(boltX, boltY);
    rCtx.scale(boltWidth / 44, boltHeight / 101);
    rCtx.fillStyle = '#fd8db4';
    rCtx.fill(EXCLAMATION_BOLT_PATH);
    rCtx.fill(EXCLAMATION_STAR_PATH);
    rCtx.restore();

    // Composite onto a second canvas with official multi-layer white outer glow.
    const glowCanvas = new Canvas(rawCanvas.width, rawCanvas.height);
    glowCanvas.gpu = false;
    const gCtx = glowCanvas.getContext('2d');
    const glows: Array<[number, string]> = [
        [30, 'rgba(255, 255, 255, 0.99)'],
        [30, 'rgba(255, 255, 255, 0.98)'],
        [8, 'rgba(255, 255, 255, 0.7)'],
    ];
    for (const [blur, color] of glows) {
        gCtx.save();
        gCtx.shadowColor = color;
        gCtx.shadowBlur = blur;
        gCtx.drawImage(rawCanvas, 0, 0);
        gCtx.restore();
    }
    gCtx.drawImage(rawCanvas, 0, 0);

    return { canvas: glowCanvas, contentHeight, pad };
}

function layoutDescriptionLines(message: string): {
    lines: string[];
    fontSize: number;
    lineHeight: number;
} {
    const normalized = String(message ?? '').trim() || '发生未知错误';
    let fontSize = 38;
    let wrapped = wrapText({
        text: normalized,
        textSize: fontSize,
        maxWidth: BODY_MAX_TEXT_WIDTH,
        lineHeight: Math.round(fontSize * 1.55),
        font: 'old',
    });

    if (wrapped.numberOfLines > 3) {
        fontSize = 30;
        wrapped = wrapText({
            text: normalized,
            textSize: fontSize,
            maxWidth: BODY_MAX_TEXT_WIDTH,
            lineHeight: Math.round(fontSize * 1.55),
            font: 'old',
        });
    }

    if (wrapped.numberOfLines > 5) {
        fontSize = 24;
        wrapped = wrapText({
            text: normalized,
            textSize: fontSize,
            maxWidth: BODY_MAX_TEXT_WIDTH,
            lineHeight: Math.round(fontSize * 1.55),
            font: 'old',
        });
    }

    const lines: string[] = [...wrapped.wrappedText];
    if (lines.length > 10) {
        lines.length = 10;
        const last = lines[9];
        lines[9] = last.length > 1 ? `${last.slice(0, -1)}…` : '…';
    }

    const lineHeight = Math.round(fontSize * 1.55);
    return { lines, fontSize, lineHeight };
}

function drawDescription(
    ctx: CanvasRenderingContext2D,
    lines: string[],
    fontSize: number,
    lineHeight: number,
    startY: number,
) {
    ctx.save();
    ctx.font = `${fontSize}px ${BODY_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    const firstBaselineOffset = Math.round(fontSize * 0.88);
    // Multi-pass white halo matching .p-error__description p text-shadow.
    const haloLayers = [42, 30, 18, 10];
    for (const blur of haloLayers) {
        ctx.save();
        ctx.shadowColor = '#ffffff';
        ctx.shadowBlur = blur;
        ctx.fillStyle = '#ffffff';
        lines.forEach((line, idx) => {
            ctx.fillText(line, BODY_CENTER_X, startY + firstBaselineOffset + idx * lineHeight);
        });
        ctx.restore();
    }

    ctx.fillStyle = '#222222';
    lines.forEach((line, idx) => {
        ctx.fillText(line, BODY_CENTER_X, startY + firstBaselineOffset + idx * lineHeight);
    });
    ctx.restore();
}

function drawStatusPill(ctx: CanvasRenderingContext2D, label: string, topY: number) {
    ctx.save();
    ctx.font = `20px ${BODY_FONT_STACK}`;
    const labelWidth = ctx.measureText(label).width;
    const pillWidth = Math.max(PILL_MIN_WIDTH, Math.min(PILL_MAX_WIDTH, Math.ceil(labelWidth + 72)));
    const pillX = BODY_CENTER_X - pillWidth / 2;

    drawRoundedRectPath(ctx, pillX, topY, pillWidth, PILL_HEIGHT, PILL_HEIGHT / 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#f31864';
    ctx.stroke();

    ctx.fillStyle = '#f31864';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, BODY_CENTER_X, topY + PILL_HEIGHT / 2 + 1, pillWidth - 36);
    ctx.restore();
}

/**
 * Renders the BanG Dream! official 404-style error canvas in widescreen (1440x900+).
 */
export async function drawErrorPageCanvas(options: ErrorPageOptions): Promise<Canvas> {
    const code: ErrorPageCode = options.code ?? 404;
    const character: ErrorCharacter =
        options.character && ERROR_CHARACTERS.includes(options.character)
            ? options.character
            : pickRandomErrorCharacter();
    const badgeText = options.badgeText || DEFAULT_BADGES[code];

    const heading = buildHeadingCanvas(code);
    const { lines, fontSize, lineHeight } = layoutDescriptionLines(options.message);

    const descGap = 36;
    const pillGap = 42;
    const descHeight = Math.max(lineHeight, lines.length * lineHeight);
    const bodyHeight = heading.contentHeight + descGap + descHeight + pillGap + PILL_HEIGHT;

    const width = DEFAULT_WIDTH;
    const height = Math.max(DEFAULT_HEIGHT, bodyHeight + 180);

    const [bgCanvas, charImage] = await Promise.all([
        getBackgroundCanvas(width, height),
        getCharacterImage(character),
    ]);

    const canvas = new Canvas(width, height);
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 1. Official layered pastel & star background
    ctx.drawImage(bgCanvas, 0, 0);

    // 2. Random official 404 character illustration (.p-error__image)
    // CSS at 1440px (--base: 1920px): .p-error__inner left = (1440 - 1100)/2 = 170;
    // .p-error__image left = -413 -> canvas x = -243, y = 0, w = 1438, h = 1222.
    drawCoverImage(ctx, charImage, -243, 0, 1438, 1222, 'top');

    // 3. Right-column heading, description, and status pill
    const bodyTopY = Math.max(90, Math.round((height - bodyHeight) / 2) - 10);
    ctx.drawImage(
        heading.canvas,
        BODY_CENTER_X - heading.canvas.width / 2,
        bodyTopY - heading.pad,
    );

    const descStartY = bodyTopY + heading.contentHeight + descGap;
    drawDescription(ctx, lines, fontSize, lineHeight, descStartY);

    const pillTopY = descStartY + descHeight + pillGap;
    drawStatusPill(ctx, badgeText, pillTopY);

    return canvas;
}

/**
 * Renders the BanG Dream! official 404-style error image buffer.
 */
export async function drawErrorPage(options: ErrorPageOptions): Promise<Buffer> {
    const canvas = await drawErrorPageCanvas(options);
    try {
        if (options.compress === false) {
            return await canvas.toBuffer('png');
        }
        const quality = getJpegQuality(canvas.width * canvas.height);
        return await canvas.toBuffer('jpeg', { quality, downsample: false });
    } finally {
        canvas.width = 1;
    }
}
