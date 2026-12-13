import { Canvas, CanvasRenderingContext2D, DOMMatrix, Image } from 'skia-canvas';

export function drawCrispImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    dx: number,
    dy: number,
): void;
export function drawCrispImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
): void;
export function drawCrispImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
): void;
export function drawCrispImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    a0: number,
    a1: number,
    a2?: number,
    a3?: number,
    a4?: number,
    a5?: number,
    a6?: number,
    a7?: number,
): void {
    if (!source || source.width <= 0 || source.height <= 0) return;
    if (source instanceof Image && !source.complete) return;

    let sx = 0;
    let sy = 0;
    let sw = source.width;
    let sh = source.height;
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;

    if (a6 !== undefined && a7 !== undefined) {
        sx = a0;
        sy = a1;
        sw = a2!;
        sh = a3!;
        dx = a4!;
        dy = a5!;
        dw = a6;
        dh = a7;
    } else if (a2 !== undefined && a3 !== undefined) {
        dx = a0;
        dy = a1;
        dw = a2;
        dh = a3;
    } else {
        dx = a0;
        dy = a1;
        dw = sw;
        dh = sh;
    }

    if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return;

    const m = ctx.currentTransform;
    const ctmScaleX = Math.hypot(m.a, m.b) || 1;
    const ctmScaleY = Math.hypot(m.c, m.d) || 1;
    const physW = dw * ctmScaleX;
    const physH = dh * ctmScaleY;

    const isFullSource = sx === 0 && sy === 0 && sw === source.width && sh === source.height;

    // <2x downscale, 1:1, or upscaling fast path (Skia MipmapMode::Nearest selects Mip 0 here anyway)
    if (physW * 2 > sw && physH * 2 > sh) {
        if (
            isFullSource &&
            Math.abs(m.a - 1) < 1e-6 &&
            Math.abs(m.d - 1) < 1e-6 &&
            Math.abs(m.b) < 1e-6 &&
            Math.abs(m.c) < 1e-6 &&
            Math.abs(dw - sw) < 0.01 &&
            Math.abs(dh - sh) < 0.01 &&
            Number.isInteger(dx) &&
            Number.isInteger(dy)
        ) {
            if (source instanceof Canvas) {
                ctx.drawCanvas(source, dx, dy);
            } else {
                ctx.drawImage(source, dx, dy);
            }
            return;
        }
        const needEnableSmoothing = !ctx.imageSmoothingEnabled;
        if (needEnableSmoothing) {
            ctx.save();
            ctx.imageSmoothingEnabled = true;
        }
        if (isFullSource) {
            ctx.drawImage(source, dx, dy, dw, dh);
        } else {
            ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
        }
        if (needEnableSmoothing) {
            ctx.restore();
        }
        return;
    }

    // Single-pass native Skia Pattern Mipmap downscaling (0 temporary Canvas)
    const pattern = ctx.createPattern(source, 'no-repeat');
    if (!pattern) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
        ctx.restore();
        return;
    }

    const patScaleX = dw / sw;
    const patScaleY = dh / sh;
    pattern.setTransform(new DOMMatrix([
        patScaleX,
        0,
        0,
        patScaleY,
        dx - sx * patScaleX,
        dy - sy * patScaleY,
    ]));

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    ctx.fillStyle = pattern;
    ctx.fillRect(dx, dy, dw, dh);
    ctx.restore();
}

/** Draw an unscaled child Canvas or Image at (dx, dy), avoiding offscreen rasterization for Canvas children. */
export function drawChild(
    ctx: CanvasRenderingContext2D,
    source: Canvas | Image,
    dx: number,
    dy: number,
): void {
    if (!source || source.width <= 0 || source.height <= 0) return;
    if (source instanceof Canvas) {
        ctx.drawCanvas(source, dx, dy);
    } else if (source.complete) {
        ctx.drawImage(source, dx, dy);
    }
}
