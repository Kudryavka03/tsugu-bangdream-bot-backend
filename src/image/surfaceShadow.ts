import { Canvas, CanvasRenderingContext2D, Image, Path2D } from 'skia-canvas';
import { drawCrispImage } from './resample';
import { GUIDE_THEME } from './theme';

export type CornerRadius = number | [number, number, number, number];
export type CornerStyle = 'legacy' | 'title-matched';

export const CARD_CORNER_RADIUS = GUIDE_THEME.cardRadius;

export interface SurfaceDecoration {
    x: number;
    y: number;
    width: number;
    height: number;
    radius?: CornerRadius;
    cornerStyle?: CornerStyle;
    shadow?: boolean;
    border?: boolean;
}

interface RoundedImageOptions {
    radius?: number;
    shadow?: boolean;
    border?: boolean;
    borderColor?: string;
}

const decorations = new WeakMap<object, SurfaceDecoration[]>();
const logicalHeights = new WeakMap<object, number>();

export const SURFACE_SHADOW_PADDING = 48;
const SHADOW_PADDING = SURFACE_SHADOW_PADDING;
const surfaceShadowAtlases = new Map<string, ShadowAtlas>();
const MAX_ROUNDED_CACHE_ENTRIES = 64;
const roundedClipPathCache = new Map<string, Path2D>();
const roundedFrameSpriteCache = new Map<string, { under: Image | null; over: Image | null }>();

interface ShadowAtlas {
    canvas: Canvas;
    image: Image;
    radius: number;
    size: number;
    sliceStart: number;
    sliceEnd: number;
}

function setBoundedCache<T>(cache: Map<string, T>, key: string, value: T): T {
    if (cache.size >= MAX_ROUNDED_CACHE_ENTRIES && !cache.has(key)) {
        const firstKey = cache.keys().next().value;
        if (firstKey !== undefined) cache.delete(firstKey);
    }
    cache.set(key, value);
    return value;
}

function normalizeRadius(radius: CornerRadius, width: number, height: number): [number, number, number, number] {
    const maxRadius = Math.max(0, Math.min(width, height) / 2);
    const values = typeof radius === 'number' ? [radius, radius, radius, radius] : radius;
    return values.map((value) => Math.max(0, Math.min(value, maxRadius))) as [number, number, number, number];
}

export function roundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
): void {
    const [topLeft, topRight, bottomRight, bottomLeft] = normalizeRadius(radius, width, height);
    ctx.beginPath();
    ctx.moveTo(x + topLeft, y);
    ctx.lineTo(x + width - topRight, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + topRight);
    ctx.lineTo(x + width, y + height - bottomRight);
    ctx.quadraticCurveTo(x + width, y + height, x + width - bottomRight, y + height);
    ctx.lineTo(x + bottomLeft, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - bottomLeft);
    ctx.lineTo(x, y + topLeft);
    ctx.quadraticCurveTo(x, y, x + topLeft, y);
    ctx.closePath();
}

function appendTitleMatchedRoundedRect(
    target: CanvasRenderingContext2D | Path2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
): void {
    const [topLeft, topRight, bottomRight, bottomLeft] = normalizeRadius(radius, width, height);
    const kappa = 0.5522847498307936;
    target.moveTo(x + topLeft, y);
    target.lineTo(x + width - topRight, y);
    target.bezierCurveTo(
        x + width - topRight + topRight * kappa, y,
        x + width, y + topRight - topRight * kappa,
        x + width, y + topRight,
    );
    target.lineTo(x + width, y + height - bottomRight);
    target.bezierCurveTo(
        x + width, y + height - bottomRight + bottomRight * kappa,
        x + width - bottomRight + bottomRight * kappa, y + height,
        x + width - bottomRight, y + height,
    );
    target.lineTo(x + bottomLeft, y + height);
    target.bezierCurveTo(
        x + bottomLeft - bottomLeft * kappa, y + height,
        x, y + height - bottomLeft + bottomLeft * kappa,
        x, y + height - bottomLeft,
    );
    target.lineTo(x, y + topLeft);
    target.bezierCurveTo(
        x, y + topLeft - topLeft * kappa,
        x + topLeft - topLeft * kappa, y,
        x + topLeft, y,
    );
    target.closePath();
}

// Cubic approximation of a true circular quarter arc. This matches the
// original title.png silhouette much more closely than the legacy quadratic.
export function titleMatchedRoundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
): void {
    ctx.beginPath();
    appendTitleMatchedRoundedRect(ctx, x, y, width, height, radius);
}

function createSurfaceShadowAtlas(cornerStyle: CornerStyle, radius: number): ShadowAtlas {
    // Leave a real straight edge between the corners. With a wide guide
    // shadow, a 2px centre would blur both corners together and make small
    // radii (including square surfaces) lose their shadow entirely.
    const core = radius * 2 + 106;
    const size = core + SHADOW_PADDING * 2;
    const sliceStart = SHADOW_PADDING + radius;
    const sliceEnd = SHADOW_PADDING + core - radius;
    const atlas = new Canvas(size, size);
    atlas.gpu = false;
    const ctx = atlas.getContext('2d');
    const path = cornerStyle === 'title-matched' ? titleMatchedRoundedRectPath : roundedRectPath;

    const drawShadowPass = (color: string, blur: number, offsetX: number, offsetY: number) => {
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = blur;
        ctx.shadowOffsetX = offsetX;
        ctx.shadowOffsetY = offsetY;
        ctx.fillStyle = '#ffffff';
        path(ctx, SHADOW_PADDING, SHADOW_PADDING, core, core, radius);
        ctx.fill();
        ctx.restore();
    };

    // Adapt the guide's 30px/30px/40px pink shadow to the bot's 900px cards.
    // Nine-slice caching avoids a full-card blur on very tall result lists.
    drawShadowPass(GUIDE_THEME.shadow, 26, 12, 12);

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000000';
    path(ctx, SHADOW_PADDING, SHADOW_PADDING, core, core, radius);
    ctx.fill();
    ctx.restore();

    const image = new Image(atlas.toBufferSync('png'));
    return { canvas: atlas, image, radius, size, sliceStart, sliceEnd };
}

function getSurfaceShadowAtlas(cornerStyle: CornerStyle, radius: number): ShadowAtlas {
    const key = `${cornerStyle}:${radius}`;
    let atlas = surfaceShadowAtlases.get(key);
    if (!atlas) {
        atlas = createSurfaceShadowAtlas(cornerStyle, radius);
        surfaceShadowAtlases.set(key, atlas);
    }
    return atlas;
}

function drawNineSliceShadow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    cornerStyle: CornerStyle,
    requestedRadius: number,
): void {
    if (width <= 0 || height <= 0) return;

    const atlas = getSurfaceShadowAtlas(cornerStyle, requestedRadius);
    const radius = Math.min(atlas.radius, width / 2, height / 2);
    const sourceX = [0, atlas.sliceStart, atlas.sliceEnd, atlas.size];
    const sourceY = sourceX;
    const destinationX = [x - SHADOW_PADDING, x + radius, x + width - radius, x + width + SHADOW_PADDING];
    const destinationY = [y - SHADOW_PADDING, y + radius, y + height - radius, y + height + SHADOW_PADDING];

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
            if (row === 1 && column === 1) continue;

            const sourceWidth = sourceX[column + 1] - sourceX[column];
            const sourceHeight = sourceY[row + 1] - sourceY[row];
            const destinationWidth = destinationX[column + 1] - destinationX[column];
            const destinationHeight = destinationY[row + 1] - destinationY[row];
            if (destinationWidth <= 0 || destinationHeight <= 0) continue;

            ctx.drawImage(
                atlas.image,
                sourceX[column],
                sourceY[row],
                sourceWidth,
                sourceHeight,
                destinationX[column],
                destinationY[row],
                destinationWidth,
                destinationHeight,
            );
        }
    }
    ctx.restore();
}

export function registerSurfaceDecorations<T extends Canvas>(canvas: T, newDecorations: SurfaceDecoration[]): T {
    if (newDecorations.length === 0) return canvas;
    const existing = decorations.get(canvas) ?? [];
    decorations.set(canvas, existing.concat(newDecorations));
    return canvas;
}

export function getSurfaceDecorations(source: Canvas | Image): readonly SurfaceDecoration[] {
    return decorations.get(source) ?? [];
}

export function registerLogicalHeight<T extends Canvas>(canvas: T, height: number): T {
    logicalHeights.set(canvas, height);
    return canvas;
}

export function getLogicalHeight(source: Canvas | Image): number {
    return Math.round(logicalHeights.get(source) ?? source.height);
}

export function inheritSurfaceDecorations(
    target: Canvas,
    source: Canvas | Image,
    offsetX: number,
    offsetY: number,
    scaleX: number = 1,
    scaleY: number = 1,
): void {
    const inherited = getSurfaceDecorations(source);
    if (inherited.length === 0) return;

    const alignedX = scaleX === 1 ? Math.round(offsetX) : offsetX;
    const alignedY = scaleY === 1 ? Math.round(offsetY) : offsetY;
    const radiusScale = Math.min(Math.abs(scaleX), Math.abs(scaleY));
    registerSurfaceDecorations(target, inherited.map((item) => ({
        ...item,
        x: alignedX + item.x * scaleX,
        y: alignedY + item.y * scaleY,
        width: item.width * scaleX,
        height: item.height * scaleY,
        radius: typeof item.radius === 'number'
            ? item.radius * radiusScale
            : item.radius?.map((value) => value * radiusScale) as CornerRadius,
    })));
}

export function drawSurfaceShadows(
    ctx: CanvasRenderingContext2D,
    source: Canvas | Image,
    offsetX: number,
    offsetY: number,
    scaleX: number = 1,
    scaleY: number = 1,
): void {
    const radiusScale = Math.min(Math.abs(scaleX), Math.abs(scaleY));
    for (const item of getSurfaceDecorations(source)) {
        if (item.shadow === false) continue;
        const cornerStyle = item.cornerStyle ?? 'legacy';
        const radius = item.radius ?? (cornerStyle === 'title-matched' ? CARD_CORNER_RADIUS : 25);
        const requestedRadius = (typeof radius === 'number'
            ? radius
            : Math.max(...radius)) * radiusScale;
        drawNineSliceShadow(
            ctx,
            offsetX + item.x * scaleX,
            offsetY + item.y * scaleY,
            item.width * scaleX,
            item.height * scaleY,
            cornerStyle,
            requestedRadius,
        );
    }
}

export function drawSurfaceBorders(
    ctx: CanvasRenderingContext2D,
    source: Canvas | Image,
    offsetX: number,
    offsetY: number,
    scaleX: number = 1,
    scaleY: number = 1,
): void {
    const radiusScale = Math.min(Math.abs(scaleX), Math.abs(scaleY));
    for (const item of getSurfaceDecorations(source)) {
        if (!item.border) continue;

        const cornerStyle = item.cornerStyle ?? 'legacy';
        const radius = item.radius ?? (cornerStyle === 'title-matched' ? CARD_CORNER_RADIUS : 25);
        const scaledRadius = typeof radius === 'number'
            ? radius * radiusScale
            : radius.map((value) => value * radiusScale) as CornerRadius;
        const x = offsetX + item.x * scaleX;
        const y = offsetY + item.y * scaleY;
        const width = item.width * scaleX;
        const height = item.height * scaleY;

        ctx.save();
        ctx.strokeStyle = GUIDE_THEME.border;
        ctx.lineWidth = 1;
        const path = cornerStyle === 'title-matched' ? titleMatchedRoundedRectPath : roundedRectPath;
        path(ctx, x + 0.5, y + 0.5, width - 1, height - 1, scaledRadius);
        ctx.stroke();
        ctx.restore();
    }
}

export function drawDecoratedImage(
    ctx: CanvasRenderingContext2D,
    source: Canvas | Image,
    x: number,
    y: number,
    replayCanvas = true,
): void {
    if (!source || source.width <= 0 || source.height <= 0) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    drawSurfaceShadows(ctx, source, rx, ry);
    if (replayCanvas && source instanceof Canvas) {
        ctx.drawCanvas(source, rx, ry);
    } else {
        ctx.drawImage(source, rx, ry);
    }
    drawSurfaceBorders(ctx, source, rx, ry);
}

function getRoundedClipPath(width: number, height: number, safeRadius: number): Path2D {
    const key = `${width}x${height}:${safeRadius}`;
    let clipPath = roundedClipPathCache.get(key);
    if (!clipPath) {
        clipPath = new Path2D();
        appendTitleMatchedRoundedRect(clipPath, 0, 0, width, height, safeRadius);
        setBoundedCache(roundedClipPathCache, key, clipPath);
    }
    return clipPath;
}

function getRoundedFrameSprites(
    width: number,
    height: number,
    safeRadius: number,
    shadow: boolean,
    border: boolean,
    borderColor: string,
): { under: Image | null; over: Image | null } {
    const key = `${width}x${height}:${safeRadius}:${shadow ? 1 : 0}:${border ? borderColor : ''}`;
    const cached = roundedFrameSpriteCache.get(key);
    if (cached) return cached;

    let under: Image | null = null;
    if (shadow) {
        const underCanvas = new Canvas(width + 4, height + 6);
        underCanvas.gpu = false;
        const uctx = underCanvas.getContext('2d');
        uctx.fillStyle = 'rgba(150, 0, 51, 0.09)';
        titleMatchedRoundedRectPath(uctx, 1, 2, width, height, safeRadius);
        uctx.fill();
        uctx.fillStyle = 'rgba(150, 0, 51, 0.045)';
        titleMatchedRoundedRectPath(uctx, 2, 4, width, height, safeRadius);
        uctx.fill();
        under = new Image(underCanvas.toBufferSync('png'));
    }

    let over: Image | null = null;
    if (border) {
        const overCanvas = new Canvas(width + 2, height + 2);
        overCanvas.gpu = false;
        const octx = overCanvas.getContext('2d');
        octx.strokeStyle = borderColor;
        octx.lineWidth = 1;
        titleMatchedRoundedRectPath(octx, 1.5, 1.5, width - 1, height - 1, Math.max(0, safeRadius - 0.5));
        octx.stroke();
        over = new Image(overCanvas.toBufferSync('png'));
    }

    return setBoundedCache(roundedFrameSpriteCache, key, { under, over });
}

export function drawRoundedImage(
    ctx: CanvasRenderingContext2D,
    image: Image,
    x: number,
    y: number,
    width: number,
    height: number,
    {
        radius = Math.max(6, Math.min(GUIDE_THEME.cardRadius, Math.min(width, height) * 0.08)),
        shadow = true,
        border = true,
        borderColor = GUIDE_THEME.border,
    }: RoundedImageOptions = {},
): void {
    const safeRadius = Math.max(0, Math.min(radius, width / 2, height / 2));
    const m = ctx.currentTransform;
    const isUnscaledAxisAligned =
        width > 0 &&
        height > 0 &&
        width <= 512 &&
        height <= 512 &&
        Number.isInteger(width) &&
        Number.isInteger(height) &&
        Math.abs(m.a - 1) < 1e-6 &&
        Math.abs(m.d - 1) < 1e-6 &&
        Math.abs(m.b) < 1e-6 &&
        Math.abs(m.c) < 1e-6;

    if (isUnscaledAxisAligned) {
        const rx = Math.round(x);
        const ry = Math.round(y);
        const clipPath = getRoundedClipPath(width, height, safeRadius);
        const sprites = (shadow || border)
            ? getRoundedFrameSprites(width, height, safeRadius, shadow, border, borderColor)
            : null;
        if (sprites?.under) {
            ctx.drawImage(sprites.under, rx, ry);
        }
        ctx.save();
        ctx.translate(rx, ry);
        ctx.clip(clipPath);
        drawCrispImage(ctx, image, 0, 0, width, height);
        ctx.restore();
        if (sprites?.over) {
            ctx.drawImage(sprites.over, rx - 1, ry - 1);
        }
        return;
    }

    if (shadow) {
        ctx.save();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.09)';
        titleMatchedRoundedRectPath(ctx, x + 1, y + 2, width, height, safeRadius);
        ctx.fill();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.045)';
        titleMatchedRoundedRectPath(ctx, x + 2, y + 4, width, height, safeRadius);
        ctx.fill();
        ctx.restore();
    }

    ctx.save();
    titleMatchedRoundedRectPath(ctx, x, y, width, height, safeRadius);
    ctx.clip();
    drawCrispImage(ctx, image, x, y, width, height);
    ctx.restore();

    if (border) {
        ctx.save();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1;
        titleMatchedRoundedRectPath(ctx, x + 0.5, y + 0.5, width - 1, height - 1, Math.max(0, safeRadius - 0.5));
        ctx.stroke();
        ctx.restore();
    }
}
