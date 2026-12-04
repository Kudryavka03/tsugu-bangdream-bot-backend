import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas';

const mipmapCache = new WeakMap<object, Map<string, Canvas>>();

export interface ResampleCrispOptions {
    cache?: boolean;
}

export interface DrawCrispImageOptions {
    scale?: number;
    cache?: boolean;
}

/**
 * Progressively halves an image or canvas before final drawing when shrinking
 * beyond 2x on either axis, reducing aliasing on icons, jackets, and artwork.
 * Disposable Canvas sources are not cached by default to avoid retaining
 * memory across large list renders.
 */
export function resampleCrisp(
    source: Image | Canvas,
    targetWidth: number,
    targetHeight: number,
    options?: ResampleCrispOptions,
): Image | Canvas {
    if (
        source.width <= 0 ||
        source.height <= 0 ||
        targetWidth <= 0 ||
        targetHeight <= 0
    ) {
        return source;
    }

    const tw = Math.max(1, Math.round(targetWidth));
    const th = Math.max(1, Math.round(targetHeight));
    if (source.width <= tw * 2 && source.height <= th * 2) {
        return source;
    }

    const shouldCache = options?.cache ?? (source instanceof Image);
    const key = `${tw}x${th}`;
    let bySize: Map<string, Canvas> | undefined;
    if (shouldCache) {
        bySize = mipmapCache.get(source);
        const cached = bySize?.get(key);
        if (cached) return cached;
    }

    const steps: Array<[number, number]> = [];
    if (source.width < tw * 3 && source.height < th * 3) {
        steps.push([tw, th]);
    } else {
        let stepW = tw * 2;
        let stepH = th * 2;
        steps.push([Math.min(source.width, stepW), Math.min(source.height, stepH)]);
        while (stepW * 3 <= source.width || stepH * 3 <= source.height) {
            stepW *= 2;
            stepH *= 2;
            if (stepW >= source.width && stepH >= source.height) break;
            steps.push([Math.min(source.width, stepW), Math.min(source.height, stepH)]);
        }
    }

    let current: Image | Canvas = source;
    for (let i = steps.length - 1; i >= 0; i--) {
        const [nextW, nextH] = steps[i];
        const step = new Canvas(nextW, nextH);
        step.gpu = false;
        const stepCtx = step.getContext('2d');
        stepCtx.imageSmoothingEnabled = true;
        stepCtx.imageSmoothingQuality = 'high';
        stepCtx.drawImage(current, 0, 0, nextW, nextH);

        if (current !== source && current instanceof Canvas) {
            current.width = 1;
        }
        current = step;
    }

    if (shouldCache && current instanceof Canvas) {
        if (!bySize) {
            bySize = new Map();
            mipmapCache.set(source, bySize);
        }
        bySize.set(key, current);
    }

    return current;
}

/**
 * Draws a source image or canvas with high-quality smoothing and progressive
 * 2x mipmap downscaling when shrunk beyond 2x, preserving caller ctx state.
 */
export function drawCrispImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    x: number,
    y: number,
    width: number,
    height: number,
    options?: DrawCrispImageOptions,
): void {
    if (
        width <= 0 ||
        height <= 0 ||
        source.width <= 0 ||
        source.height <= 0
    ) {
        return;
    }

    const scale = options?.scale ?? 1;
    if (
        scale === 1 &&
        Math.abs(source.width - width) < 0.01 &&
        Math.abs(source.height - height) < 0.01
    ) {
        ctx.drawImage(source, x, y, width, height);
        return;
    }

    const shouldCache = options?.cache ?? (source instanceof Image);
    const prepared = resampleCrisp(source, width * scale, height * scale, { cache: shouldCache });

    if (
        scale === 1 &&
        Math.abs(prepared.width - width) < 0.01 &&
        Math.abs(prepared.height - height) < 0.01 &&
        Number.isInteger(x) &&
        Number.isInteger(y)
    ) {
        ctx.drawImage(prepared, x, y);
    } else {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(prepared, x, y, width, height);
        ctx.restore();
    }

    if (!shouldCache && prepared !== source && prepared instanceof Canvas) {
        prepared.width = 1;
    }
}

/**
 * Renders a small thumbnail at exact integer physical pixel dimensions using a
 * target-aligned 2x downsample chain (avoiding blurry 0.8x near-unity passes).
 */
export function renderAlignedThumbnail(
    source: Image | Canvas,
    physWidth: number,
    physHeight: number,
): Canvas {
    const pw = Math.max(1, Math.round(physWidth));
    const ph = Math.max(1, Math.round(physHeight));

    let cur: Image | Canvas = source;
    const cw = source.width;
    const ch = source.height;
    const steps: Array<[number, number]> = [];
    let tw = pw;
    let th = ph;
    while (tw * 2.5 < cw || th * 2.5 < ch) {
        tw *= 2;
        th *= 2;
        if (tw >= cw || th >= ch) break;
        steps.push([tw, th]);
    }

    for (let i = steps.length - 1; i >= 0; i--) {
        const [sw, sh] = steps[i];
        const step = new Canvas(sw, sh);
        step.gpu = false;
        const sctx = step.getContext('2d');
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(cur, 0, 0, sw, sh);
        if (cur !== source && cur instanceof Canvas) {
            cur.width = 1;
        }
        cur = step;
    }

    const out = new Canvas(pw, ph);
    out.gpu = false;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, pw, ph);
    if (cur !== source && cur instanceof Canvas) {
        cur.width = 1;
    }

    return out;
}
