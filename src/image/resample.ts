import { AsyncLocalStorage } from 'async_hooks';
import { Canvas, CanvasRenderingContext2D, DOMMatrix, Image } from 'skia-canvas';
import { AxisKernelQ14, runWasmSimdLanczos } from './lanczosWasm';

interface SourcePixels {
    width: number;
    height: number;
    data: Uint8Array;
    isOpaque: boolean;
}

interface ResampleScopeStore {
    crisp: boolean;
    outputScale: number;
    canvasPixels: Map<Canvas, SourcePixels>;
    resampled: Map<Image | Canvas, Map<string, Canvas>>;
}

const resampleScopeStorage = new AsyncLocalStorage<ResampleScopeStore>();

/**
 * WeakMap cache for decoded raw RGBA buffers of `Image` objects:
 * - Persistent UI icons decode once in the lifetime of the process (0.00 ms thereafter).
 * - Request-scoped `Image` objects (`loadImageScoped`) decode once per request and are
 *   garbage-collected automatically when the request ends (0 MB idle memory leak).
 */
const globalImagePixelsCache = new WeakMap<Image, SourcePixels>();

/** Small 256-entry LRU cache for 1D Q14 Lanczos-2 axis kernel tables (zero `@/` imports). */
const axisKernelCache = new Map<string, AxisKernelQ14>();
const AXIS_KERNEL_CACHE_MAX = 256;

const SUPPORTS_NATIVE_LANCZOS = (() => {
    try {
        const probe = new Canvas(1, 1);
        probe.gpu = false;
        const pctx = probe.getContext('2d');
        (pctx as any).imageSmoothingQuality = 'lanczos';
        return (pctx as any).imageSmoothingQuality === 'lanczos';
    } catch {
        return false;
    }
})();

const SUPPORTS_NATIVE_RESAMPLE = typeof (Image.prototype as any).resample === 'function';

export function hasNativeRustLanczos(): boolean {
    return SUPPORTS_NATIVE_LANCZOS;
}

export function isCrispListScopeActive(): boolean {
    return resampleScopeStorage.getStore()?.crisp === true;
}

export function getResampleOutputScale(): number {
    const store = resampleScopeStorage.getStore();
    if (!store || store.crisp) return 1;
    return store.outputScale;
}

export interface ResampleScopeOptions {
    /** Set `true` for high-volume multi-item List views (`cardList`, `songList`, etc.) to use Skia Mipmap `Crisp`. */
    crisp?: boolean;
    /** Optional deferred Canvas replay scale (e.g. `1.25` in `microSummary`). */
    outputScale?: number;
}

export function runWithResampleScope<T>(fn: () => Promise<T>, options?: ResampleScopeOptions): Promise<T> {
    const existing = resampleScopeStorage.getStore();
    const nextCrisp = options?.crisp ?? existing?.crisp ?? false;
    const rawScale = options?.outputScale ?? existing?.outputScale ?? 1;
    const nextScale = !nextCrisp && Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;

    if (existing) {
        if (existing.crisp === nextCrisp && Math.abs(existing.outputScale - nextScale) < 1e-6) {
            return fn();
        }
        return resampleScopeStorage.run(
            {
                crisp: nextCrisp,
                outputScale: nextScale,
                canvasPixels: existing.canvasPixels,
                resampled: existing.resampled,
            },
            fn,
        );
    }

    return resampleScopeStorage.run(
        {
            crisp: nextCrisp,
            outputScale: nextScale,
            canvasPixels: new Map(),
            resampled: new Map(),
        },
        fn,
    );
}

/** Runs `fn` inside Skia Mipmap `Crisp` mode (for multi-item List views). */
export function runWithCrispResample<T>(fn: () => Promise<T>): Promise<T> {
    return runWithResampleScope(fn, { crisp: true, outputScale: 1 });
}

/** Runs `fn` inside WebAssembly-SIMD128 `Lanczos-2` mode (explicitly overriding any outer `crisp` scope, e.g. single-item detail fallback). */
export function runWithLanczosResample<T>(fn: () => Promise<T>, outputScale = 1): Promise<T> {
    return runWithResampleScope(fn, { crisp: false, outputScale });
}

export type ResampleKernelName = 'cubic085' | 'lanczos2' | 'lanczos3';

/**
 * Active default resampling kernel for the JS/WASM fallback (mirrors
 * `ACTIVE_RESAMPLE_KERNEL` in `skia-canvas-tsugu/src/lanczos.rs`).
 * Lanczos-2 and Lanczos-3 are retained here for comparison and easy switching.
 */
export const ACTIVE_RESAMPLE_KERNEL: ResampleKernelName = 'cubic085';

function keysCubic085(x: number): number {
    const ax = Math.abs(x);
    if (ax < 1) return 1.15 * ax * ax * ax - 2.15 * ax * ax + 1;
    if (ax < 2) return -0.85 * ax * ax * ax + 4.25 * ax * ax - 6.8 * ax + 3.4;
    return 0;
}

function lanczos2(x: number): number {
    const ax = Math.abs(x);
    if (ax < 1e-7) return 1;
    if (ax >= 2) return 0;
    const pix = Math.PI * ax;
    const pix2 = pix * 0.5;
    return (Math.sin(pix) * Math.sin(pix2)) / (pix * pix2);
}

function lanczos3(x: number): number {
    const ax = Math.abs(x);
    if (ax < 1e-7) return 1;
    if (ax >= 3) return 0;
    const pix = Math.PI * ax;
    const pix3 = pix / 3;
    return (Math.sin(pix) * Math.sin(pix3)) / (pix * pix3);
}

export function getResampleKernelSupport(kernel: ResampleKernelName = ACTIVE_RESAMPLE_KERNEL): number {
    return kernel === 'lanczos3' ? 3 : 2;
}

export function evalResampleKernel(kernel: ResampleKernelName, x: number): number {
    switch (kernel) {
        case 'cubic085':
            return keysCubic085(x);
        case 'lanczos2':
            return lanczos2(x);
        case 'lanczos3':
            return lanczos3(x);
    }
}

function detectOpaque(rawBuf: Uint8Array): boolean {
    const byteLen = rawBuf.byteLength;
    if (byteLen === 0) return true;
    if ((rawBuf.byteOffset & 3) === 0 && (byteLen & 3) === 0) {
        const u32 = new Uint32Array(rawBuf.buffer, rawBuf.byteOffset, byteLen >>> 2);
        const alphaMask = 0xff000000 | 0;
        for (let i = 0; i < u32.length; i++) {
            if ((u32[i] & alphaMask) !== alphaMask) return false;
        }
        return true;
    }
    for (let i = 3; i < byteLen; i += 4) {
        if (rawBuf[i] !== 255) return false;
    }
    return true;
}

function getSourcePixels(source: Image | Canvas, store?: ResampleScopeStore): SourcePixels {
    if (source instanceof Image) {
        const cached = globalImagePixelsCache.get(source);
        if (cached) return cached;
    } else {
        const cached = store?.canvasPixels.get(source);
        if (cached) return cached;
    }

    const width = Math.max(1, Math.round(source.width));
    const height = Math.max(1, Math.round(source.height));
    const tmp = new Canvas(width, height);
    tmp.gpu = false;
    const tctx = tmp.getContext('2d');
    if (source instanceof Canvas) {
        tctx.drawCanvas(source, 0, 0);
    } else {
        tctx.drawImage(source, 0, 0);
    }
    const rawBuf = tmp.toBufferSync('raw');
    const pixels: SourcePixels = {
        width,
        height,
        data: rawBuf,
        isOpaque: detectOpaque(rawBuf),
    };

    if (source instanceof Image) {
        globalImagePixelsCache.set(source, pixels);
    } else {
        store?.canvasPixels.set(source, pixels);
    }
    return pixels;
}

function buildAxisKernelQ14(
    srcStart: number,
    srcSpan: number,
    srcLimit: number,
    phys0: number,
    phys1: number,
    intStart: number,
    outLen: number,
    kernel: ResampleKernelName = ACTIVE_RESAMPLE_KERNEL,
): AxisKernelQ14 {
    const cacheKey = `${kernel}:${Math.round(srcStart * 16)},${Math.round(srcSpan * 16)},${srcLimit}:${Math.round((phys0 - intStart) * 256)},${Math.round((phys1 - phys0) * 256)},${outLen}`;
    const hit = axisKernelCache.get(cacheKey);
    if (hit) {
        axisKernelCache.delete(cacheKey);
        axisKernelCache.set(cacheKey, hit);
        return hit;
    }

    const physSpan = Math.max(1e-6, phys1 - phys0);
    const scale = physSpan / srcSpan;
    const filterScale = Math.min(1, scale);
    const support = getResampleKernelSupport(kernel) / filterScale;
    const minIdx = Math.max(0, Math.floor(srcStart));
    const maxIdx = Math.min(srcLimit - 1, Math.max(minIdx, Math.ceil(srcStart + srcSpan) - 1));
    const maxTapsPerOut = Math.ceil(support * 2) + 3;

    const offsets = new Int32Array(outLen);
    const counts = new Int32Array(outLen);
    const coveragesQ14 = new Int32Array(outLen);
    const tempIndices = new Int32Array(outLen * maxTapsPerOut);
    const tempWeights = new Int16Array(outLen * maxTapsPerOut);
    const tapFloats = new Float64Array(maxTapsPerOut);
    let cursor = 0;
    let actualMaxTaps = 1;
    let allUnitCoverage = true;

    for (let o = 0; o < outLen; o++) {
        const p0 = intStart + o;
        const p1 = p0 + 1;
        const c0 = Math.max(p0, phys0);
        const c1 = Math.min(p1, phys1);
        const coverage = Math.max(0, c1 - c0);
        const covQ14 = Math.round(coverage * 16384);
        coveragesQ14[o] = covQ14;
        if (covQ14 !== 16384) allUnitCoverage = false;
        offsets[o] = cursor;

        if (covQ14 <= 0) {
            counts[o] = 0;
            continue;
        }

        const samplePhys = (c0 + c1) * 0.5;
        const centerSrc = srcStart + ((samplePhys - phys0) / physSpan) * srcSpan;
        const tapStart = Math.floor(centerSrc - support - 0.5);
        const tapEnd = Math.ceil(centerSrc + support - 0.5);

        let sumW = 0;
        let count = 0;
        for (let i = tapStart; i <= tapEnd; i++) {
            const w = evalResampleKernel(kernel, ((i + 0.5) - centerSrc) * filterScale);
            if (Math.abs(w) < 1e-7) continue;
            const clamped = i < minIdx ? minIdx : i > maxIdx ? maxIdx : i;
            if (count > 0 && tempIndices[cursor + count - 1] === clamped) {
                tapFloats[count - 1] += w;
            } else {
                tempIndices[cursor + count] = clamped;
                tapFloats[count] = w;
                count++;
            }
            sumW += w;
        }

        if (count === 0 || Math.abs(sumW) < 1e-7) {
            tempIndices[cursor] = Math.min(maxIdx, Math.max(minIdx, Math.floor(centerSrc)));
            tempWeights[cursor] = 16384;
            counts[o] = 1;
            cursor += 1;
            continue;
        }

        let qSum = 0;
        const invSum = 16384 / sumW;
        for (let k = 0; k < count; k++) {
            const qw = Math.round(tapFloats[k] * invSum);
            tempWeights[cursor + k] = qw;
            qSum += qw;
        }
        tempWeights[cursor + (count >> 1)] += (16384 - qSum);
        counts[o] = count;
        if (count > actualMaxTaps) actualMaxTaps = count;
        cursor += count;
    }

    const axisKernel: AxisKernelQ14 = {
        offsets,
        counts,
        indices: tempIndices.subarray(0, cursor),
        weights: tempWeights.subarray(0, cursor),
        coveragesQ14,
        allUnitCoverage,
        maxTaps: actualMaxTaps,
    };

    if (axisKernelCache.size >= AXIS_KERNEL_CACHE_MAX) {
        const oldest = axisKernelCache.keys().next().value;
        if (oldest !== undefined) axisKernelCache.delete(oldest);
    }
    axisKernelCache.set(cacheKey, axisKernel);
    return axisKernel;
}

/** Pure-JS Q14 Ring-Buffer fallback (used only if >64MB workspace or non-SIMD platform). */
function runJsFallbackLanczos(
    srcBytes: Uint8Array,
    srcW: number,
    xKernel: AxisKernelQ14,
    yKernel: AxisKernelQ14,
    outW: number,
    outH: number,
    outBytes: Uint8ClampedArray,
): void {
    let ringRows = 1;
    while (ringRows <= yKernel.maxTaps + 2) ringRows <<= 1;
    const ringMask = ringRows - 1;
    const rowStride = outW * 4;
    const ring = new Int32Array(ringRows * rowStride);
    const cachedRow = new Int32Array(ringRows).fill(-1);
    const acc = new Int32Array(rowStride);

    const xOff = xKernel.offsets, xCnt = xKernel.counts, xIdx = xKernel.indices, xW = xKernel.weights, xCov = xKernel.coveragesQ14;
    const yOff = yKernel.offsets, yCnt = yKernel.counts, yIdx = yKernel.indices, yW = yKernel.weights, yCov = yKernel.coveragesQ14;

    for (let oy = 0; oy < outH; oy++) {
        const syCount = yCnt[oy];
        const covY = yCov[oy];
        if (syCount === 0 || covY <= 0) continue;
        const syStart = yOff[oy];
        acc.fill(8192);

        for (let ky = 0; ky < syCount; ky++) {
            const srcY = yIdx[syStart + ky];
            const slot = srcY & ringMask;
            const ringBase = slot * rowStride;
            if (cachedRow[slot] !== srcY) {
                cachedRow[slot] = srcY;
                const sRow = srcY * srcW * 4;
                for (let ox = 0; ox < outW; ox++) {
                    const sxCount = xCnt[ox];
                    const sxStart = xOff[ox];
                    let r = 8192, g = 8192, b = 8192, aAcc = 8192;
                    for (let kx = 0; kx < sxCount; kx++) {
                        const p = sRow + (xIdx[sxStart + kx] << 2);
                        const a = srcBytes[p + 3];
                        if (a === 0) continue;
                        const aw = a * xW[sxStart + kx];
                        r += srcBytes[p] * aw;
                        g += srcBytes[p + 1] * aw;
                        b += srcBytes[p + 2] * aw;
                        aAcc += 255 * aw;
                    }
                    const d = ringBase + (ox << 2);
                    ring[d] = r >> 14;
                    ring[d + 1] = g >> 14;
                    ring[d + 2] = b >> 14;
                    ring[d + 3] = aAcc >> 14;
                }
            }
            const wy = yW[syStart + ky];
            for (let i = 0; i < rowStride; i++) {
                acc[i] += ring[ringBase + i] * wy;
            }
        }

        const outRowBase = oy * outW * 4;
        for (let ox = 0; ox < outW; ox++) {
            const covX = xCov[ox];
            if (covX <= 0) continue;
            const aIdx = ox << 2;
            const pA = acc[aIdx + 3] >> 14;
            if (pA <= 16) continue;
            const clampedPA = pA > 65025 ? 65025 : pA;
            const covCombinedQ14 = (covY * covX + 8192) >> 14;
            const finalA = (((clampedPA * covCombinedQ14) / 255 + 8192) | 0) >> 14;
            if (finalA <= 0) continue;

            const halfPA = pA >> 1;
            const r = (((acc[aIdx] >> 14) * 255 + halfPA) / pA) | 0;
            const g = (((acc[aIdx + 1] >> 14) * 255 + halfPA) / pA) | 0;
            const b = (((acc[aIdx + 2] >> 14) * 255 + halfPA) / pA) | 0;
            const d = outRowBase + aIdx;
            outBytes[d] = r < 0 ? 0 : r > 255 ? 255 : r;
            outBytes[d + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
            outBytes[d + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
            outBytes[d + 3] = finalA > 255 ? 255 : finalA;
        }
    }
}

function resampleLanczosSubpixel(
    source: Image | Canvas,
    store: ResampleScopeStore | undefined,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    physX0: number,
    physX1: number,
    physY0: number,
    physY1: number,
    ixStart: number,
    iyStart: number,
    outW: number,
    outH: number,
    cacheKey: string,
): Canvas {
    let perSource = store?.resampled.get(source);
    const cached = perSource?.get(cacheKey);
    if (cached) return cached;

    const src = getSourcePixels(source, store);
    const xKernel = buildAxisKernelQ14(sx, sw, src.width, physX0, physX1, ixStart, outW);
    const yKernel = buildAxisKernelQ14(sy, sh, src.height, physY0, physY1, iyStart, outH);

    const outCanvas = new Canvas(outW, outH);
    outCanvas.gpu = false;
    const outCtx = outCanvas.getContext('2d');
    const outImgData = outCtx.createImageData(outW, outH);

    if (!runWasmSimdLanczos(src.data, src.width, src.height, src.isOpaque, xKernel, yKernel, outW, outH, outImgData.data)) {
        runJsFallbackLanczos(src.data, src.width, xKernel, yKernel, outW, outH, outImgData.data);
    }

    outCtx.putImageData(outImgData, 0, 0);

    if (store) {
        if (!perSource) {
            perSource = new Map();
            store.resampled.set(source, perSource);
        }
        perSource.set(cacheKey, outCanvas);
    }
    return outCanvas;
}

/**
 * Resamples `source` to exact integer `(targetWidth, targetHeight)` via WebAssembly-SIMD128
 * premultiplied Lanczos-2 and encodes into a standalone `Image` suitable for size-keyed LRU caching.
 */
export function resampleLanczosToImage(
    source: Image | Canvas,
    targetWidth: number,
    targetHeight: number,
): Image {
    const outW = Math.max(1, Math.round(targetWidth));
    const outH = Math.max(1, Math.round(targetHeight));
    if (SUPPORTS_NATIVE_RESAMPLE && source instanceof Image) {
        return (source as any).resample(outW, outH) as Image;
    }
    const store = resampleScopeStorage.getStore();
    const outCanvas = resampleLanczosSubpixel(
        source,
        store,
        0,
        0,
        source.width,
        source.height,
        0,
        outW,
        0,
        outH,
        0,
        0,
        outW,
        outH,
        `I:${outW}x${outH}`,
    );
    return new Image(outCanvas.toBufferSync('png'));
}

export function drawLanczosImageWithScale(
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
    outputScale = 1,
): void {
    if (!source || source.width <= 0 || source.height <= 0) return;
    if (source instanceof Image && !source.complete) return;
    if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return;

    const store = resampleScopeStorage.getStore();
    const resolvedScale = Number.isFinite(outputScale) && outputScale > 0 ? outputScale : 1;
    const isFullSource = sx === 0 && sy === 0 && sw === source.width && sh === source.height;

    if (SUPPORTS_NATIVE_LANCZOS) {
        if (Math.abs(resolvedScale - 1) < 1e-3) {
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            (ctx as any).imageSmoothingQuality = 'lanczos';
            if (isFullSource) {
                ctx.drawImage(source, dx, dy, dw, dh);
            } else {
                ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
            }
            ctx.restore();
            return;
        }
        if (SUPPORTS_NATIVE_RESAMPLE && source instanceof Image && isFullSource) {
            const mNative = ctx.currentTransform;
            const sxNative = Math.hypot(mNative.a, mNative.b) || 1;
            const syNative = Math.hypot(mNative.c, mNative.d) || 1;
            const targetW = Math.max(1, Math.round(dw * sxNative * resolvedScale));
            const targetH = Math.max(1, Math.round(dh * syNative * resolvedScale));
            const resized = (source as any).resample(targetW, targetH) as Image;
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(resized, dx, dy, dw, dh);
            ctx.restore();
            return;
        }
    }

    const m = ctx.currentTransform;
    const isAxisAligned = Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6 && m.a > 0 && m.d > 0;

    if (Math.abs(resolvedScale - 1) < 1e-3 && isAxisAligned) {
        const physX0 = dx * m.a + m.e;
        const physY0 = dy * m.d + m.f;
        const physX1 = (dx + dw) * m.a + m.e;
        const physY1 = (dy + dh) * m.d + m.f;
        const physW = physX1 - physX0;
        const physH = physY1 - physY0;
        if (!(physW > 0 && physH > 0)) return;

        // Fast 1:1 unscaled path (e.g. pre-sized SVG icons & LRU-cached band logos)
        if (isFullSource && Math.abs(physW - sw) < 0.01 && Math.abs(physH - sh) < 0.01) {
            const rx = Math.round(physX0);
            const ry = Math.round(physY0);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            if (source instanceof Canvas) {
                ctx.drawCanvas(source, rx, ry);
            } else {
                ctx.drawImage(source, rx, ry);
            }
            ctx.restore();
            return;
        }

        const snapNearInt = (v: number) => (Math.abs(v - Math.round(v)) < 1e-3 ? Math.round(v) : v);
        const px0 = snapNearInt(physX0);
        const px1 = snapNearInt(physX1);
        const py0 = snapNearInt(physY0);
        const py1 = snapNearInt(physY1);
        const ixStart = Math.floor(px0);
        const ixEnd = Math.max(ixStart + 1, Math.ceil(px1));
        const iyStart = Math.floor(py0);
        const iyEnd = Math.max(iyStart + 1, Math.ceil(py1));
        const outW = ixEnd - ixStart;
        const outH = iyEnd - iyStart;

        const cacheKey = `P:${sx},${sy},${sw},${sh}:${outW}x${outH}:${Math.round((px0 - ixStart) * 64)},${Math.round((py0 - iyStart) * 64)}:${Math.round(physW * 64)},${Math.round(physH * 64)}`;
        const outCanvas = resampleLanczosSubpixel(
            source,
            store,
            sx,
            sy,
            sw,
            sh,
            px0,
            px1,
            py0,
            py1,
            ixStart,
            iyStart,
            outW,
            outH,
            cacheKey,
        );

        // Always drawImage (SkImage snapshot + kSrcOver), never drawCanvas (which replays putImageData with kSrc)
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(outCanvas, ixStart, iyStart);
        ctx.restore();
        return;
    }

    const ctmScaleX = Math.hypot(m.a, m.b) || 1;
    const ctmScaleY = Math.hypot(m.c, m.d) || 1;
    const targetW = Math.max(1, Math.round(dw * ctmScaleX * resolvedScale));
    const targetH = Math.max(1, Math.round(dh * ctmScaleY * resolvedScale));

    if (isFullSource && Math.abs(targetW - sw) < 0.01 && Math.abs(targetH - sh) < 0.01) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, dx, dy, dw, dh);
        ctx.restore();
        return;
    }

    const cacheKey = `S:${sx},${sy},${sw},${sh}:${targetW}x${targetH}`;
    const outCanvas = resampleLanczosSubpixel(
        source,
        store,
        sx,
        sy,
        sw,
        sh,
        0,
        targetW,
        0,
        targetH,
        0,
        0,
        targetW,
        targetH,
        cacheKey,
    );

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(outCanvas, dx, dy, dw, dh);
    ctx.restore();
}

export function drawLanczosImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    dx: number,
    dy: number,
): void;
export function drawLanczosImage(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
): void;
export function drawLanczosImage(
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
export function drawLanczosImage(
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

    drawLanczosImageWithScale(ctx, source, sx, sy, sw, sh, dx, dy, dw, dh, getResampleOutputScale());
}

/** Pure Skia Pattern-Mipmap `Crisp` implementation (used directly in List views). */
export function drawSkiaCrispImage(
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
): void {
    const m = ctx.currentTransform;
    const ctmScaleX = Math.hypot(m.a, m.b) || 1;
    const ctmScaleY = Math.hypot(m.c, m.d) || 1;
    const physW = dw * ctmScaleX;
    const physH = dh * ctmScaleY;

    const isFullSource = sx === 0 && sy === 0 && sw === source.width && sh === source.height;

    if (physW * 2 > sw && physH * 2 > sh) {
        if (
            isFullSource &&
            Math.abs(m.a - 1) < 1e-6 &&
            Math.abs(m.d - 1) < 1e-6 &&
            Math.abs(m.b) < 1e-6 &&
            Math.abs(m.c) < 1e-6 &&
            Math.abs(dw - sw) < 0.01 &&
            Math.abs(dh - sh) < 0.01
        ) {
            const rx = Math.round(dx);
            const ry = Math.round(dy);
            if (source instanceof Canvas) {
                ctx.drawCanvas(source, rx, ry);
            } else {
                ctx.drawImage(source, rx, ry);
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

/**
 * Default project-wide high-quality image draw:
 * - Uses WebAssembly-SIMD128 `Lanczos-2` across all non-List views by default.
 * - Uses Skia Pattern-Mipmap `Crisp` inside List scopes (`runWithCrispResample` / `{ crisp: true }`).
 */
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

    const store = resampleScopeStorage.getStore();
    if (store?.crisp) {
        drawSkiaCrispImage(ctx, source, sx, sy, sw, sh, dx, dy, dw, dh);
        return;
    }

    drawLanczosImageWithScale(ctx, source, sx, sy, sw, sh, dx, dy, dw, dh, store?.outputScale ?? 1);
}

/** Draw an unscaled child Canvas or Image at integer-snapped (dx, dy), avoiding offscreen rasterization and subpixel blur for Canvas children. */
export function drawChild(
    ctx: CanvasRenderingContext2D,
    source: Canvas | Image,
    dx: number,
    dy: number,
): void {
    if (!source || source.width <= 0 || source.height <= 0) return;
    const rx = Math.round(dx);
    const ry = Math.round(dy);
    if (source instanceof Canvas) {
        ctx.drawCanvas(source, rx, ry);
    } else if (source.complete) {
        ctx.drawImage(source, rx, ry);
    }
}
