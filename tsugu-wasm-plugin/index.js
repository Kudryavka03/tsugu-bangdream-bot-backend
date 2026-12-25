'use strict';

const fs = require('node:fs');
const path = require('node:path');

const WASM_PATH = path.join(__dirname, 'dist', 'tsugu_wasm_plugin.wasm');

// 768 KiB input chunk (divisible by 3) -> 1 MiB Base64 output chunk.
// Stays warm in CPU L2/L3 cache and prevents unbounded WASM linear memory growth.
const BASE64_CHUNK_IN_BYTES = 3 * 262144;
const MAX_RETAINED_SCRATCH_BYTES = 8 * 1024 * 1024;

let instanceExports = null;
let loadFailed = false;
let cachedBuffer = null;
let viewU8 = null;
let viewI16 = null;
let viewU16 = null;
let viewI32 = null;

function getExports() {
    if (instanceExports) return instanceExports;
    if (loadFailed) return null;
    try {
        const wasmBytes = fs.readFileSync(WASM_PATH);
        const mod = new WebAssembly.Module(wasmBytes);
        const inst = new WebAssembly.Instance(mod, {});
        instanceExports = inst.exports;
        return instanceExports;
    } catch {
        loadFailed = true;
        return null;
    }
}

function syncViews(exports) {
    const buf = exports.memory.buffer;
    if (buf !== cachedBuffer) {
        cachedBuffer = buf;
        viewU8 = new Uint8Array(buf);
        viewI16 = new Int16Array(buf);
        viewU16 = new Uint16Array(buf);
        viewI32 = new Int32Array(buf);
    }
}

function isWasmAvailable() {
    return getExports() !== null;
}

/**
 * Computes exact RFC 4648 Base64 output byte length for `byteLength` input bytes.
 */
function getBase64EncodedLength(byteLength) {
    if (byteLength <= 0) return 0;
    return Math.ceil(byteLength / 3) * 4;
}

/**
 * Encodes `src` directly into `dst` starting at `dstOffset` using WASM SIMD128,
 * allocating 0 bytes of V8 JavaScript strings.
 * Returns the number of bytes written into `dst`.
 */
function encodeBase64ToBuffer(src, dst, dstOffset = 0) {
    const totalIn = src.byteLength;
    if (totalIn === 0) return 0;

    const ex = getExports();
    if (!ex) {
        const b64 = Buffer.isBuffer(src)
            ? src.toString('base64')
            : Buffer.from(src.buffer, src.byteOffset, src.byteLength).toString('base64');
        if (Buffer.isBuffer(dst)) {
            return dst.write(b64, dstOffset, b64.length, 'latin1');
        }
        for (let i = 0; i < b64.length; i++) {
            dst[dstOffset + i] = b64.charCodeAt(i);
        }
        return b64.length;
    }

    let readPos = 0;
    let writePos = dstOffset;

    while (readPos < totalIn) {
        const chunkLen = Math.min(BASE64_CHUNK_IN_BYTES, totalIn - readPos);
        const inPtr = ex.ensure_input_buf(chunkLen + 16) >>> 0;
        syncViews(ex);
        viewU8.set(src.subarray(readPos, readPos + chunkLen), inPtr);

        const written = ex.base64_encode_scratch(chunkLen) >>> 0;
        const outPtr = ex.get_output_ptr() >>> 0;
        syncViews(ex);
        dst.set(viewU8.subarray(outPtr, outPtr + written), writePos);

        readPos += chunkLen;
        writePos += written;
    }

    return writePos - dstOffset;
}

/**
 * Standalone helper returning a newly allocated `Buffer` containing Base64 ASCII bytes.
 */
function encodeBase64Buffer(src) {
    const outLen = getBase64EncodedLength(src.byteLength);
    const out = Buffer.allocUnsafe(outLen);
    encodeBase64ToBuffer(src, out, 0);
    return out;
}

/**
 * Encodes an array of `{ data: Uint8Array | Uint8ClampedArray }` RGBA frames into a GIF89a `Buffer`
 * using WASM SIMD128 Median-Cut quantization, nearest-palette lookup, and LZW encoding.
 */
function encodeRgbaFramesToGif(options) {
    const ex = getExports();
    if (!ex) return null;

    const {
        frames,
        width,
        height,
        delaysCs,
        alphaThreshold = 128,
        maxColors = 256,
        loopCount = 0,
        disposalOverride = -1,
    } = options;

    const frameCount = frames.length;
    const frameBytes = width * height * 4;
    const totalBytes = frameCount * frameBytes;

    const inPtr = ex.ensure_input_buf(totalBytes) >>> 0;
    const delaysPtr = ex.ensure_aux_u16(frameCount) >>> 0;
    syncViews(ex);

    for (let i = 0; i < frameCount; i++) {
        const fData = frames[i].data;
        const slice = fData.byteLength === frameBytes
            ? new Uint8Array(fData.buffer, fData.byteOffset, frameBytes)
            : new Uint8Array(fData.buffer, fData.byteOffset, frameBytes);
        viewU8.set(slice, inPtr + i * frameBytes);
    }

    const delaysBase = delaysPtr >>> 1;
    for (let i = 0; i < frameCount; i++) {
        viewU16[delaysBase + i] = delaysCs[i];
    }

    const outLen = ex.ani2gif_encode_frames(
        width >>> 0,
        height >>> 0,
        frameCount >>> 0,
        alphaThreshold >>> 0,
        maxColors >>> 0,
        loopCount === null ? -1 : (loopCount | 0),
        disposalOverride | 0,
    ) >>> 0;

    const outPtr = ex.get_output_ptr() >>> 0;
    syncViews(ex);
    const gifBuffer = Buffer.from(viewU8.subarray(outPtr, outPtr + outLen));

    if (totalBytes > MAX_RETAINED_SCRATCH_BYTES) {
        ex.trim_scratch_memory(MAX_RETAINED_SCRATCH_BYTES);
    }

    return gifBuffer;
}

/**
 * Crops `spriteRects` (`Int32Array` of `[srcX0, srcY0, dstX0, dstY0, copyW, copyH]` per frame)
 * directly from `atlasRgba` inside WASM linear memory and encodes to GIF89a `Buffer`.
 */
function encodeSpriteAtlasToGif(options) {
    const ex = getExports();
    if (!ex) return null;

    const {
        atlasRgba,
        atlasWidth,
        atlasHeight,
        outWidth,
        outHeight,
        spriteRects,
        delaysCs,
        alphaThreshold = 128,
        maxColors = 256,
        loopCount = 0,
        disposalOverride = -1,
    } = options;

    const frameCount = delaysCs.length;
    const atlasBytes = atlasWidth * atlasHeight * 4;

    const inPtr = ex.ensure_input_buf(atlasBytes) >>> 0;
    const rectsPtr = ex.ensure_aux_i32(frameCount * 6) >>> 0;
    const delaysPtr = ex.ensure_aux_u16(frameCount) >>> 0;
    syncViews(ex);

    const atlasU8 = new Uint8Array(atlasRgba.buffer, atlasRgba.byteOffset, atlasBytes);
    viewU8.set(atlasU8, inPtr);
    viewI32.set(spriteRects, rectsPtr >>> 2);

    const delaysBase = delaysPtr >>> 1;
    for (let i = 0; i < frameCount; i++) {
        viewU16[delaysBase + i] = delaysCs[i];
    }

    const outLen = ex.ani2gif_encode_atlas(
        atlasWidth >>> 0,
        atlasHeight >>> 0,
        outWidth >>> 0,
        outHeight >>> 0,
        frameCount >>> 0,
        alphaThreshold >>> 0,
        maxColors >>> 0,
        loopCount === null ? -1 : (loopCount | 0),
        disposalOverride | 0,
    ) >>> 0;

    const outPtr = ex.get_output_ptr() >>> 0;
    syncViews(ex);
    const gifBuffer = Buffer.from(viewU8.subarray(outPtr, outPtr + outLen));

    const totalFrameBytes = frameCount * outWidth * outHeight * 4;
    if (atlasBytes > MAX_RETAINED_SCRATCH_BYTES || totalFrameBytes > MAX_RETAINED_SCRATCH_BYTES) {
        ex.trim_scratch_memory(MAX_RETAINED_SCRATCH_BYTES);
    }

    return gifBuffer;
}

/**
 * Allocates/resizes the 16-byte-aligned Lanczos SIMD128 workspace inside `tsugu-wasm-plugin`
 * and returns `{ basePtr, u8, i16, i32, exports }`.
 */
function acquireLanczosWorkspace(requiredBytes) {
    const ex = getExports();
    if (!ex) return null;
    const basePtr = ex.ensure_lanczos_workspace(requiredBytes >>> 0) >>> 0;
    syncViews(ex);
    return {
        basePtr,
        u8: viewU8,
        i16: viewI16,
        i32: viewI32,
        exports: ex,
    };
}

module.exports = {
    isWasmAvailable,
    getBase64EncodedLength,
    encodeBase64ToBuffer,
    encodeBase64Buffer,
    encodeRgbaFramesToGif,
    encodeSpriteAtlasToGif,
    acquireLanczosWorkspace,
};
