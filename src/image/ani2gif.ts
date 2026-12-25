import * as fs from 'fs';
import * as path from 'path';
import { Canvas, Image, loadImage } from 'skia-canvas';
import { cacheRootPath } from '@/config';

const {
    encodeRgbaFramesToGif: wasmEncodeRgbaFramesToGif,
    encodeSpriteAtlasToGif: wasmEncodeSpriteAtlasToGif,
} = require(path.resolve(__dirname, '../../tsugu-wasm-plugin')) as typeof import('../../tsugu-wasm-plugin');

export interface Ani2GifSpriteFrame {
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    borderLeft: number;
    borderRight: number;
    borderTop: number;
    borderBottom: number;
    paddingLeft: number;
    paddingRight: number;
    paddingTop: number;
    paddingBottom: number;
}

export interface Ani2GifParsedAtlas {
    sprites: Ani2GifSpriteFrame[];
    frameWidth: number;
    frameHeight: number;
}

export interface Ani2GifRgbaFrame {
    data: Uint8ClampedArray | Uint8Array;
    delayCs?: number;
}

export interface Ani2GifAtlasInput {
    atlas: Buffer | string | Record<string, unknown>;
    texture: Buffer | Image;
    config?: Buffer | string | Record<string, unknown> | null;
    frameRate?: number;
}

export interface Ani2GifOptions {
    frameRate?: number;
    loopCount?: number | null;
    alphaThreshold?: number;
    maxColors?: number;
    scale?: number;
    disposal?: number;
}

export interface Ani2GifCachedOptions extends Ani2GifOptions {
    cacheDir?: string;
}

interface PaletteResult {
    palette: Array<[number, number, number]>;
    transparentIndex: number;
    hasTransparent: boolean;
    colorBits: number;
    tableSize: number;
    lzwMinCodeSize: number;
    mapFrames: (frames: Ani2GifRgbaFrame[]) => Uint8Array[];
}

interface HistogramBin {
    sumR: number;
    sumG: number;
    sumB: number;
    count: number;
    avgR: number;
    avgG: number;
    avgB: number;
}

interface ColorBucket {
    bins: HistogramBin[];
    totalCount: number;
    minR: number;
    maxR: number;
    minG: number;
    maxG: number;
    minB: number;
    maxB: number;
    splitChannel: 'r' | 'g' | 'b';
    score: number;
}

const GIF87A_SIG = Buffer.from('GIF87a', 'ascii');
const GIF89A_SIG = Buffer.from('GIF89a', 'ascii');
const NETSCAPE_APP_EXT = Buffer.from('NETSCAPE2.0', 'ascii');

const DEFAULT_FRAME_RATE = 15;
const MIN_FRAME_RATE = 1;
const MAX_FRAME_RATE = 50;
const MIN_DELAY_CS = 2;

const DEFAULT_ALPHA_THRESHOLD = 128;
const DEFAULT_MAX_COLORS = 256;

const LZW_TABLE_SIZE = 8192;
const LZW_TABLE_MASK = LZW_TABLE_SIZE - 1;
const LZW_MAX_CODE = 4096;

const pendingDiskCacheTasks = new Map<string, Promise<Buffer>>();

class ByteWriter {
    private buf: Uint8Array;
    private length = 0;

    constructor(initialCapacity = 16384) {
        this.buf = new Uint8Array(Math.max(256, initialCapacity));
    }

    private ensure(extra: number): void {
        const needed = this.length + extra;
        if (needed <= this.buf.length) return;
        let nextCap = this.buf.length * 2;
        while (nextCap < needed) {
            nextCap *= 2;
        }
        const next = new Uint8Array(nextCap);
        next.set(this.buf.subarray(0, this.length));
        this.buf = next;
    }

    writeByte(value: number): void {
        this.ensure(1);
        this.buf[this.length++] = value & 0xff;
    }

    writeUint16LE(value: number): void {
        this.ensure(2);
        this.buf[this.length++] = value & 0xff;
        this.buf[this.length++] = (value >>> 8) & 0xff;
    }

    writeBytes(bytes: ArrayLike<number>): void {
        const count = bytes.length;
        if (count === 0) return;
        this.ensure(count);
        if (bytes instanceof Uint8Array || Buffer.isBuffer(bytes)) {
            this.buf.set(bytes, this.length);
            this.length += count;
            return;
        }
        for (let i = 0; i < count; i++) {
            this.buf[this.length++] = bytes[i] & 0xff;
        }
    }

    reserveZero(count: number): void {
        if (count <= 0) return;
        this.ensure(count);
        this.buf.fill(0, this.length, this.length + count);
        this.length += count;
    }

    toBuffer(): Buffer {
        return Buffer.from(this.buf.subarray(0, this.length));
    }
}

function parseJsonSource(raw: Buffer | string | Record<string, unknown>, label: string): Record<string, any> {
    if (Buffer.isBuffer(raw)) {
        return JSON.parse(raw.toString('utf8'));
    }
    if (typeof raw === 'string') {
        return JSON.parse(raw);
    }
    if (raw && typeof raw === 'object') {
        return raw as Record<string, any>;
    }
    throw new Error(`Ani2Gif: invalid ${label} input`);
}

function toInt(value: unknown, fallback = 0): number {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function compareNaturalSpriteNames(a: string, b: string): number {
    const partsA = a.split(/(\d+)/);
    const partsB = b.split(/(\d+)/);
    const len = Math.min(partsA.length, partsB.length);
    for (let i = 0; i < len; i++) {
        const segA = partsA[i];
        const segB = partsB[i];
        if (segA === segB) continue;
        const isNumA = /^\d+$/.test(segA);
        const isNumB = /^\d+$/.test(segB);
        if (isNumA && isNumB) {
            const numDiff = Number(segA) - Number(segB);
            if (numDiff !== 0) return numDiff;
            const lenDiff = segA.length - segB.length;
            if (lenDiff !== 0) return lenDiff;
        } else {
            const cmp = segA.localeCompare(segB);
            if (cmp !== 0) return cmp;
        }
    }
    return partsA.length - partsB.length;
}

function computeColorBits(entryCount: number): number {
    let bits = 1;
    while ((1 << bits) < entryCount && bits < 8) {
        bits++;
    }
    return bits;
}

function buildBucket(bins: HistogramBin[]): ColorBucket {
    let totalCount = 0;
    let minR = 255;
    let maxR = 0;
    let minG = 255;
    let maxG = 0;
    let minB = 255;
    let maxB = 0;

    for (let i = 0; i < bins.length; i++) {
        const bin = bins[i];
        totalCount += bin.count;
        if (bin.avgR < minR) minR = bin.avgR;
        if (bin.avgR > maxR) maxR = bin.avgR;
        if (bin.avgG < minG) minG = bin.avgG;
        if (bin.avgG > maxG) maxG = bin.avgG;
        if (bin.avgB < minB) minB = bin.avgB;
        if (bin.avgB > maxB) maxB = bin.avgB;
    }

    const spanR = (maxR - minR) * 0.299;
    const spanG = (maxG - minG) * 0.587;
    const spanB = (maxB - minB) * 0.114;

    let splitChannel: 'r' | 'g' | 'b' = 'g';
    let maxSpan = spanG;
    if (spanR > maxSpan) {
        splitChannel = 'r';
        maxSpan = spanR;
    }
    if (spanB > maxSpan) {
        splitChannel = 'b';
        maxSpan = spanB;
    }

    const score = bins.length > 1 ? maxSpan * Math.sqrt(totalCount) : 0;
    return {
        bins,
        totalCount,
        minR,
        maxR,
        minG,
        maxG,
        minB,
        maxB,
        splitChannel,
        score,
    };
}

function splitBucketMedianCut(bucket: ColorBucket): [ColorBucket, ColorBucket] {
    const channel = bucket.splitChannel;
    const sorted = [...bucket.bins].sort((a, b) => {
        if (channel === 'r') return a.avgR - b.avgR;
        if (channel === 'g') return a.avgG - b.avgG;
        return a.avgB - b.avgB;
    });

    const half = bucket.totalCount / 2;
    let running = 0;
    let splitIdx = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
        running += sorted[i].count;
        if (running >= half) {
            splitIdx = i + 1;
            break;
        }
    }

    return [
        buildBucket(sorted.slice(0, splitIdx)),
        buildBucket(sorted.slice(splitIdx)),
    ];
}

function quantizeFrames(
    frames: Ani2GifRgbaFrame[],
    pixelCount: number,
    alphaThreshold: number,
    maxColors: number,
): PaletteResult {
    const clampedMaxColors = Math.max(2, Math.min(256, Math.trunc(maxColors)));
    let hasTransparent = false;
    const exactColorSet = new Set<number>();
    let exceedExact = false;

    for (let f = 0; f < frames.length; f++) {
        const data = frames[f].data;
        for (let offset = 0; offset < pixelCount * 4; offset += 4) {
            if (data[offset + 3] < alphaThreshold) {
                hasTransparent = true;
                continue;
            }
            if (!exceedExact) {
                const rgb = (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2];
                exactColorSet.add(rgb);
                if (exactColorSet.size > clampedMaxColors) {
                    exceedExact = true;
                }
            }
        }
    }

    const maxOpaqueColors = hasTransparent ? clampedMaxColors - 1 : clampedMaxColors;

    // All-transparent fast path
    if (exactColorSet.size === 0) {
        const colorBits = 1;
        const tableSize = 2;
        const transparentIndex = 1;
        return {
            palette: [[0, 0, 0]],
            transparentIndex,
            hasTransparent: true,
            colorBits,
            tableSize,
            lzwMinCodeSize: 2,
            mapFrames: (inputFrames) =>
                inputFrames.map(() => new Uint8Array(pixelCount).fill(transparentIndex)),
        };
    }

    // Exact lossless palette path when unique RGB colors fit inside the color table
    if (!exceedExact && exactColorSet.size <= maxOpaqueColors) {
        const palette: Array<[number, number, number]> = [];
        const rgbToIndex = new Map<number, number>();
        for (const rgb of exactColorSet) {
            rgbToIndex.set(rgb, palette.length);
            palette.push([(rgb >>> 16) & 0xff, (rgb >>> 8) & 0xff, rgb & 0xff]);
        }

        const transparentIndex = hasTransparent ? palette.length : 0;
        const totalUsed = palette.length + (hasTransparent ? 1 : 0);
        const colorBits = computeColorBits(totalUsed);
        const tableSize = 1 << colorBits;
        const lzwMinCodeSize = Math.max(2, colorBits);

        return {
            palette,
            transparentIndex,
            hasTransparent,
            colorBits,
            tableSize,
            lzwMinCodeSize,
            mapFrames: (inputFrames) =>
                inputFrames.map(frame => {
                    const out = new Uint8Array(pixelCount);
                    const data = frame.data;
                    for (let p = 0, offset = 0; p < pixelCount; p++, offset += 4) {
                        if (data[offset + 3] < alphaThreshold) {
                            out[p] = transparentIndex;
                        } else {
                            const rgb = (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2];
                            out[p] = rgbToIndex.get(rgb)!;
                        }
                    }
                    return out;
                }),
        };
    }

    // Weighted Median-Cut quantization using a 15-bit (5-5-5) RGB histogram
    const HIST_SIZE = 32768;
    const sumR = new Uint32Array(HIST_SIZE);
    const sumG = new Uint32Array(HIST_SIZE);
    const sumB = new Uint32Array(HIST_SIZE);
    const counts = new Uint32Array(HIST_SIZE);

    for (let f = 0; f < frames.length; f++) {
        const data = frames[f].data;
        for (let offset = 0; offset < pixelCount * 4; offset += 4) {
            if (data[offset + 3] < alphaThreshold) continue;
            const r = data[offset];
            const g = data[offset + 1];
            const b = data[offset + 2];
            const binIdx = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
            sumR[binIdx] += r;
            sumG[binIdx] += g;
            sumB[binIdx] += b;
            counts[binIdx] += 1;
        }
    }

    const bins: HistogramBin[] = [];
    for (let i = 0; i < HIST_SIZE; i++) {
        const count = counts[i];
        if (count === 0) continue;
        bins.push({
            sumR: sumR[i],
            sumG: sumG[i],
            sumB: sumB[i],
            count,
            avgR: sumR[i] / count,
            avgG: sumG[i] / count,
            avgB: sumB[i] / count,
        });
    }

    const buckets: ColorBucket[] = [buildBucket(bins)];
    while (buckets.length < maxOpaqueColors) {
        let bestIdx = -1;
        let bestScore = 0;
        for (let i = 0; i < buckets.length; i++) {
            if (buckets[i].bins.length > 1 && buckets[i].score > bestScore) {
                bestScore = buckets[i].score;
                bestIdx = i;
            }
        }
        if (bestIdx === -1) break;
        const [left, right] = splitBucketMedianCut(buckets[bestIdx]);
        buckets[bestIdx] = left;
        buckets.push(right);
    }

    const palette: Array<[number, number, number]> = buckets.map(bucket => {
        let r = 0;
        let g = 0;
        let b = 0;
        for (const bin of bucket.bins) {
            r += bin.sumR;
            g += bin.sumG;
            b += bin.sumB;
        }
        return [
            Math.max(0, Math.min(255, Math.round(r / bucket.totalCount))),
            Math.max(0, Math.min(255, Math.round(g / bucket.totalCount))),
            Math.max(0, Math.min(255, Math.round(b / bucket.totalCount))),
        ];
    });

    const transparentIndex = hasTransparent ? palette.length : 0;
    const totalUsed = palette.length + (hasTransparent ? 1 : 0);
    const colorBits = computeColorBits(totalUsed);
    const tableSize = 1 << colorBits;
    const lzwMinCodeSize = Math.max(2, colorBits);

    // Memoize exact RGB -> nearest palette index across frames
    const nearestCache = new Map<number, number>();
    const palLen = palette.length;
    const palR = new Int32Array(palLen);
    const palG = new Int32Array(palLen);
    const palB = new Int32Array(palLen);
    for (let i = 0; i < palLen; i++) {
        palR[i] = palette[i][0];
        palG[i] = palette[i][1];
        palB[i] = palette[i][2];
    }

    const findNearest = (r: number, g: number, b: number): number => {
        const rgb = (r << 16) | (g << 8) | b;
        const cached = nearestCache.get(rgb);
        if (cached !== undefined) return cached;

        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < palLen; i++) {
            const dr = r - palR[i];
            const dg = g - palG[i];
            const db = b - palB[i];
            const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
            if (dist < bestDist) {
                bestDist = dist;
                bestIdx = i;
                if (dist === 0) break;
            }
        }
        nearestCache.set(rgb, bestIdx);
        return bestIdx;
    };

    return {
        palette,
        transparentIndex,
        hasTransparent,
        colorBits,
        tableSize,
        lzwMinCodeSize,
        mapFrames: (inputFrames) =>
            inputFrames.map(frame => {
                const out = new Uint8Array(pixelCount);
                const data = frame.data;
                for (let p = 0, offset = 0; p < pixelCount; p++, offset += 4) {
                    if (data[offset + 3] < alphaThreshold) {
                        out[p] = transparentIndex;
                    } else {
                        out[p] = findNearest(data[offset], data[offset + 1], data[offset + 2]);
                    }
                }
                return out;
            }),
    };
}

function writeLzwImageData(writer: ByteWriter, indexStream: Uint8Array, minCodeSize: number): void {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    const codeMask = clearCode - 1;

    let nextCode = eoiCode + 1;
    let codeSize = minCodeSize + 1;

    const keys = new Int32Array(LZW_TABLE_SIZE);
    const vals = new Int16Array(LZW_TABLE_SIZE);
    keys.fill(-1);

    let bitBuffer = 0;
    let bitCount = 0;
    const subBlock = new Uint8Array(255);
    let subLen = 0;

    const flushSubBlock = () => {
        if (subLen === 0) return;
        writer.writeByte(subLen);
        writer.writeBytes(subBlock.subarray(0, subLen));
        subLen = 0;
    };

    const emitCode = (code: number) => {
        bitBuffer |= code << bitCount;
        bitCount += codeSize;
        while (bitCount >= 8) {
            subBlock[subLen++] = bitBuffer & 0xff;
            bitBuffer >>>= 8;
            bitCount -= 8;
            if (subLen === 255) {
                flushSubBlock();
            }
        }
    };

    emitCode(clearCode);

    if (indexStream.length > 0) {
        let prefix = indexStream[0] & codeMask;

        for (let i = 1; i < indexStream.length; i++) {
            const k = indexStream[i] & codeMask;
            const tuple = (prefix << 8) | k;
            let slot = ((tuple * 2654435761) >>> 19) & LZW_TABLE_MASK;
            let foundCode = -1;

            while (keys[slot] !== -1) {
                if (keys[slot] === tuple) {
                    foundCode = vals[slot];
                    break;
                }
                slot = (slot + 1) & LZW_TABLE_MASK;
            }

            if (foundCode !== -1) {
                prefix = foundCode;
            } else {
                emitCode(prefix);

                if (nextCode === LZW_MAX_CODE) {
                    emitCode(clearCode);
                    nextCode = eoiCode + 1;
                    codeSize = minCodeSize + 1;
                    keys.fill(-1);
                } else {
                    if (nextCode >= (1 << codeSize)) {
                        codeSize++;
                    }
                    keys[slot] = tuple;
                    vals[slot] = nextCode++;
                }

                prefix = k;
            }
        }

        emitCode(prefix);
    }

    emitCode(eoiCode);

    if (bitCount > 0) {
        subBlock[subLen++] = bitBuffer & 0xff;
        if (subLen === 255) {
            flushSubBlock();
        }
    }
    flushSubBlock();
    writer.writeByte(0x00);
}

/**
 * Converts Bestdori/Unity animated sticker sprite-atlas assets (`animestamp_*`)
 * or raw RGBA frame sequences into GIF89a buffers.
 */
export class Ani2Gif {
    private readonly options: Ani2GifOptions;

    constructor(options: Ani2GifOptions = {}) {
        this.options = options;
    }

    static isGifBuffer(buffer: unknown): buffer is Buffer {
        if (!Buffer.isBuffer(buffer) || buffer.length < 6) return false;
        const head = buffer.subarray(0, 6);
        return head.equals(GIF89A_SIG) || head.equals(GIF87A_SIG);
    }

    static parseAtlas(rawAtlas: Buffer | string | Record<string, unknown>): Ani2GifParsedAtlas {
        const parsed = parseJsonSource(rawAtlas, 'atlas');
        const rawSprites = parsed?.Base?.mSprites ?? parsed?.mSprites;
        if (!Array.isArray(rawSprites)) {
            throw new Error('Ani2Gif: atlas missing Base.mSprites array');
        }

        const spritesWithIndex: Array<{ sprite: Ani2GifSpriteFrame; index: number }> = [];
        for (let i = 0; i < rawSprites.length; i++) {
            const item = rawSprites[i];
            if (!item || typeof item !== 'object') continue;
            const width = toInt(item.width);
            const height = toInt(item.height);
            if (width <= 0 || height <= 0) continue;
            spritesWithIndex.push({
                index: i,
                sprite: {
                    name: typeof item.name === 'string' ? item.name : String(i),
                    x: toInt(item.x),
                    y: toInt(item.y),
                    width,
                    height,
                    borderLeft: toInt(item.borderLeft),
                    borderRight: toInt(item.borderRight),
                    borderTop: toInt(item.borderTop),
                    borderBottom: toInt(item.borderBottom),
                    paddingLeft: toInt(item.paddingLeft),
                    paddingRight: toInt(item.paddingRight),
                    paddingTop: toInt(item.paddingTop),
                    paddingBottom: toInt(item.paddingBottom),
                },
            });
        }

        if (spritesWithIndex.length === 0) {
            throw new Error('Ani2Gif: atlas contains no valid sprite frames');
        }

        spritesWithIndex.sort((a, b) => {
            const cmp = compareNaturalSpriteNames(a.sprite.name, b.sprite.name);
            return cmp !== 0 ? cmp : a.index - b.index;
        });

        const sprites = spritesWithIndex.map(item => item.sprite);
        let frameWidth = 1;
        let frameHeight = 1;
        for (const s of sprites) {
            const fullW = Math.max(0, s.paddingLeft) + s.width + Math.max(0, s.paddingRight);
            const fullH = Math.max(0, s.paddingTop) + s.height + Math.max(0, s.paddingBottom);
            if (fullW > frameWidth) frameWidth = fullW;
            if (fullH > frameHeight) frameHeight = fullH;
        }

        return { sprites, frameWidth, frameHeight };
    }

    static parseFrameRate(
        rawConfig: Buffer | string | Record<string, unknown> | null | undefined,
        fallback = DEFAULT_FRAME_RATE,
    ): number {
        const clampedFallback = Math.max(MIN_FRAME_RATE, Math.min(MAX_FRAME_RATE, Math.round(fallback)));
        if (rawConfig == null) return clampedFallback;
        try {
            const parsed = parseJsonSource(rawConfig, 'config');
            const rawFps = parsed?.Base?.frameRate ?? parsed?.frameRate;
            const fps = Number(rawFps);
            if (!Number.isFinite(fps) || fps <= 0) {
                return clampedFallback;
            }
            return Math.max(MIN_FRAME_RATE, Math.min(MAX_FRAME_RATE, fps));
        } catch {
            return clampedFallback;
        }
    }

    static computeFrameDelays(frameCount: number, frameRate = DEFAULT_FRAME_RATE): number[] {
        if (!Number.isSafeInteger(frameCount) || frameCount <= 0) {
            return [];
        }
        const safeFps = Number.isFinite(frameRate) && frameRate > 0
            ? Math.max(MIN_FRAME_RATE, Math.min(MAX_FRAME_RATE, frameRate))
            : DEFAULT_FRAME_RATE;

        const delays = new Array<number>(frameCount);
        for (let i = 0; i < frameCount; i++) {
            const startCs = Math.round((i * 100) / safeFps);
            const endCs = Math.round(((i + 1) * 100) / safeFps);
            delays[i] = Math.max(MIN_DELAY_CS, endCs - startCs);
        }
        return delays;
    }

    async convertAtlas(input: Ani2GifAtlasInput): Promise<Buffer> {
        const { sprites, frameWidth, frameHeight } = Ani2Gif.parseAtlas(input.atlas);
        const fallbackFps = this.options.frameRate ?? DEFAULT_FRAME_RATE;
        const frameRate = input.frameRate !== undefined && Number.isFinite(input.frameRate) && input.frameRate > 0
            ? Math.max(MIN_FRAME_RATE, Math.min(MAX_FRAME_RATE, input.frameRate))
            : Ani2Gif.parseFrameRate(input.config, fallbackFps);

        const textureImage = Buffer.isBuffer(input.texture)
            ? await loadImage(input.texture)
            : input.texture;
        if (!textureImage || textureImage.width <= 0 || textureImage.height <= 0) {
            throw new Error('Ani2Gif: invalid sprite-sheet texture');
        }

        const scale = this.options.scale !== undefined && Number.isFinite(this.options.scale) && this.options.scale > 0
            ? this.options.scale
            : 1;
        const outW = Math.max(1, Math.round(frameWidth * scale));
        const outH = Math.max(1, Math.round(frameHeight * scale));

        const frames: Ani2GifRgbaFrame[] = [];
        if (scale === 1) {
            const atlasCanvas = new Canvas(textureImage.width, textureImage.height);
            atlasCanvas.gpu = false;
            let atlasData: Uint8ClampedArray;
            try {
                const ctx = atlasCanvas.getContext('2d');
                ctx.drawImage(textureImage, 0, 0);
                atlasData = ctx.getImageData(0, 0, textureImage.width, textureImage.height).data;
            } finally {
                atlasCanvas.width = 1;
            }

            const atlasW = textureImage.width;
            const atlasH = textureImage.height;
            const spriteRects = new Int32Array(sprites.length * 6);
            for (let i = 0; i < sprites.length; i++) {
                const sprite = sprites[i];
                const srcX0 = Math.max(0, sprite.x);
                const srcY0 = Math.max(0, sprite.y);
                const dstX0 = Math.max(0, sprite.paddingLeft) + (srcX0 - sprite.x);
                const dstY0 = Math.max(0, sprite.paddingTop) + (srcY0 - sprite.y);
                const copyW = Math.min(
                    sprite.width - (srcX0 - sprite.x),
                    atlasW - srcX0,
                    outW - dstX0,
                );
                const copyH = Math.min(
                    sprite.height - (srcY0 - sprite.y),
                    atlasH - srcY0,
                    outH - dstY0,
                );
                const base = i * 6;
                spriteRects[base] = srcX0;
                spriteRects[base + 1] = srcY0;
                spriteRects[base + 2] = dstX0;
                spriteRects[base + 3] = dstY0;
                spriteRects[base + 4] = copyW;
                spriteRects[base + 5] = copyH;
            }

            const alphaThreshold = this.options.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD;
            const maxColors = Math.max(2, Math.min(256, Math.trunc(this.options.maxColors ?? DEFAULT_MAX_COLORS)));
            const delaysCs = Ani2Gif.computeFrameDelays(sprites.length, frameRate);
            const loopCount = this.options.loopCount === undefined ? 0 : this.options.loopCount;
            const disposalOverride = this.options.disposal !== undefined
                ? Math.max(0, Math.min(7, Math.trunc(this.options.disposal)))
                : -1;

            const wasmGif = wasmEncodeSpriteAtlasToGif({
                atlasRgba: atlasData,
                atlasWidth: atlasW,
                atlasHeight: atlasH,
                outWidth: outW,
                outHeight: outH,
                spriteRects,
                delaysCs,
                alphaThreshold,
                maxColors,
                loopCount: loopCount === null ? null : Math.max(0, Math.min(65535, Math.trunc(loopCount))),
                disposalOverride,
            });
            if (wasmGif) {
                return wasmGif;
            }

            for (let i = 0; i < sprites.length; i++) {
                const frameBuf = new Uint8ClampedArray(outW * outH * 4);
                const base = i * 6;
                const srcX0 = spriteRects[base];
                const srcY0 = spriteRects[base + 1];
                const dstX0 = spriteRects[base + 2];
                const dstY0 = spriteRects[base + 3];
                const copyW = spriteRects[base + 4];
                const copyH = spriteRects[base + 5];

                if (copyW > 0 && copyH > 0) {
                    const rowBytes = copyW * 4;
                    for (let row = 0; row < copyH; row++) {
                        const srcStart = ((srcY0 + row) * atlasW + srcX0) * 4;
                        const dstStart = ((dstY0 + row) * outW + dstX0) * 4;
                        frameBuf.set(atlasData.subarray(srcStart, srcStart + rowBytes), dstStart);
                    }
                }
                frames.push({ data: frameBuf });
            }
        } else {
            const frameCanvas = new Canvas(outW, outH);
            frameCanvas.gpu = false;
            try {
                const ctx = frameCanvas.getContext('2d');
                for (const sprite of sprites) {
                    ctx.clearRect(0, 0, outW, outH);
                    ctx.drawImage(
                        textureImage,
                        sprite.x,
                        sprite.y,
                        sprite.width,
                        sprite.height,
                        Math.max(0, sprite.paddingLeft) * scale,
                        Math.max(0, sprite.paddingTop) * scale,
                        sprite.width * scale,
                        sprite.height * scale,
                    );
                    const pixels = ctx.getImageData(0, 0, outW, outH).data;
                    frames.push({ data: new Uint8ClampedArray(pixels) });
                }
            } finally {
                frameCanvas.width = 1;
            }
        }

        return this.convertFrames(frames, outW, outH, frameRate);
    }

    convertFrames(
        frames: Ani2GifRgbaFrame[],
        width: number,
        height: number,
        frameRateOverride?: number,
    ): Buffer {
        if (!Array.isArray(frames) || frames.length === 0) {
            throw new Error('Ani2Gif: frames array must be non-empty');
        }
        const w = Math.trunc(width);
        const h = Math.trunc(height);
        if (!Number.isSafeInteger(w) || w <= 0 || w > 65535 || !Number.isSafeInteger(h) || h <= 0 || h > 65535) {
            throw new Error(`Ani2Gif: invalid frame dimensions ${width}x${height}`);
        }

        const pixelCount = w * h;
        const expectedBytes = pixelCount * 4;
        for (let i = 0; i < frames.length; i++) {
            if (!frames[i]?.data || frames[i].data.length < expectedBytes) {
                throw new Error(`Ani2Gif: frame ${i} buffer too small (expected ${expectedBytes} bytes)`);
            }
        }

        const alphaThreshold = this.options.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD;
        const maxColors = this.options.maxColors ?? DEFAULT_MAX_COLORS;
        const frameRate = frameRateOverride ?? this.options.frameRate ?? DEFAULT_FRAME_RATE;
        const delays = Ani2Gif.computeFrameDelays(frames.length, frameRate);
        const resolvedDelays = new Uint16Array(frames.length);
        for (let i = 0; i < frames.length; i++) {
            const rawDelay = frames[i].delayCs;
            resolvedDelays[i] = rawDelay !== undefined && Number.isFinite(rawDelay)
                ? Math.max(0, Math.min(65535, Math.round(rawDelay)))
                : delays[i];
        }
        const loopCount = this.options.loopCount === undefined ? 0 : this.options.loopCount;
        const disposalOverride = this.options.disposal !== undefined
            ? Math.max(0, Math.min(7, Math.trunc(this.options.disposal)))
            : -1;

        const wasmGif = wasmEncodeRgbaFramesToGif({
            frames,
            width: w,
            height: h,
            delaysCs: resolvedDelays,
            alphaThreshold,
            maxColors: Math.max(2, Math.min(256, Math.trunc(maxColors))),
            loopCount: loopCount === null ? null : Math.max(0, Math.min(65535, Math.trunc(loopCount))),
            disposalOverride,
        });
        if (wasmGif) {
            return wasmGif;
        }

        const quantized = quantizeFrames(frames, pixelCount, alphaThreshold, maxColors);
        const indexedFrames = quantized.mapFrames(frames);

        const disposal = this.options.disposal !== undefined
            ? Math.max(0, Math.min(7, Math.trunc(this.options.disposal)))
            : (quantized.hasTransparent ? 2 : 1);

        const writer = new ByteWriter(Math.max(16384, frames.length * 1024));

        // 1. Header
        writer.writeBytes(GIF89A_SIG);

        // 2. Logical Screen Descriptor
        writer.writeUint16LE(w);
        writer.writeUint16LE(h);
        const packedLsd = 0x80 | (7 << 4) | ((quantized.colorBits - 1) & 0x07);
        writer.writeByte(packedLsd);
        writer.writeByte(quantized.hasTransparent ? quantized.transparentIndex : 0);
        writer.writeByte(0); // pixel aspect ratio

        // 3. Global Color Table
        for (const [r, g, b] of quantized.palette) {
            writer.writeByte(r);
            writer.writeByte(g);
            writer.writeByte(b);
        }
        const paddingEntries = quantized.tableSize - quantized.palette.length;
        if (paddingEntries > 0) {
            writer.reserveZero(paddingEntries * 3);
        }

        // 4. NETSCAPE2.0 Looping Extension
        if (frames.length > 1 && loopCount !== null) {
            const clampedLoop = Math.max(0, Math.min(65535, Math.trunc(loopCount)));
            writer.writeByte(0x21);
            writer.writeByte(0xff);
            writer.writeByte(0x0b);
            writer.writeBytes(NETSCAPE_APP_EXT);
            writer.writeByte(0x03);
            writer.writeByte(0x01);
            writer.writeUint16LE(clampedLoop);
            writer.writeByte(0x00);
        }

        // 5. Image Frames
        for (let i = 0; i < indexedFrames.length; i++) {
            const rawDelay = frames[i].delayCs;
            const delayCs = rawDelay !== undefined && Number.isFinite(rawDelay)
                ? Math.max(0, Math.min(65535, Math.round(rawDelay)))
                : delays[i];

            // Graphic Control Extension
            writer.writeByte(0x21);
            writer.writeByte(0xf9);
            writer.writeByte(0x04);
            const gcePacked = ((disposal & 0x07) << 2) | (quantized.hasTransparent ? 0x01 : 0x00);
            writer.writeByte(gcePacked);
            writer.writeUint16LE(delayCs);
            writer.writeByte(quantized.hasTransparent ? quantized.transparentIndex : 0);
            writer.writeByte(0x00);

            // Image Descriptor
            writer.writeByte(0x2c);
            writer.writeUint16LE(0);
            writer.writeUint16LE(0);
            writer.writeUint16LE(w);
            writer.writeUint16LE(h);
            writer.writeByte(0x00);

            // LZW Minimum Code Size + Sub-blocks
            writer.writeByte(quantized.lzwMinCodeSize);
            writeLzwImageData(writer, indexedFrames[i], quantized.lzwMinCodeSize);
        }

        // 6. GIF Trailer
        writer.writeByte(0x3b);
        return writer.toBuffer();
    }

    static async convertAtlasCached(
        cacheKey: string,
        loadAssets: () => Promise<Ani2GifAtlasInput>,
        options: Ani2GifCachedOptions = {},
    ): Promise<Buffer> {
        const safeKey = cacheKey.replace(/[^a-zA-Z0-9._-]/g, '_');
        const cacheDir = options.cacheDir ?? path.join(cacheRootPath, '_thumbs', 'ani2gif');
        const filePath = path.join(cacheDir, `${safeKey}.gif`);
        const inflightKey = filePath;

        const existingTask = pendingDiskCacheTasks.get(inflightKey);
        if (existingTask) {
            return existingTask;
        }

        const task = (async () => {
            try {
                const cached = await fs.promises.readFile(filePath);
                if (Ani2Gif.isGifBuffer(cached)) {
                    return cached;
                }
            } catch {
                // Cache miss or unreadable; generate below.
            }

            const assets = await loadAssets();
            const converter = new Ani2Gif(options);
            const gifBuffer = await converter.convertAtlas(assets);

            const tempFile = path.join(cacheDir, `.${safeKey}.${process.pid}.${Date.now()}.tmp`);
            try {
                await fs.promises.mkdir(cacheDir, { recursive: true });
                await fs.promises.writeFile(tempFile, gifBuffer);
                await fs.promises.rename(tempFile, filePath);
            } catch {
                await fs.promises.unlink(tempFile).catch(() => {});
            }

            return gifBuffer;
        })().finally(() => {
            if (pendingDiskCacheTasks.get(inflightKey) === task) {
                pendingDiskCacheTasks.delete(inflightKey);
            }
        });

        pendingDiskCacheTasks.set(inflightKey, task);
        return task;
    }
}
