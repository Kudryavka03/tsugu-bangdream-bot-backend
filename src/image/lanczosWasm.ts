/**
 * Separable Q14 Lanczos-2 / Keys-Cubic WebAssembly SIMD128 driver backed by `tsugu-wasm-plugin`.
 * Runs identically on x86_64 (AVX2/SSE4.1) and ARM64 (Neoverse-V2 NEON) in Node 18+.
 * Never imports `@/` aliases so CommonJS workers without tsconfig-paths load cleanly.
 */

import * as path from 'node:path';

const { acquireLanczosWorkspace } = require(path.resolve(__dirname, '../../tsugu-wasm-plugin')) as typeof import('../../tsugu-wasm-plugin');

export interface AxisKernelQ14 {
    offsets: Int32Array;
    counts: Int32Array;
    indices: Int32Array;
    weights: Int16Array;
    coveragesQ14: Int32Array;
    allUnitCoverage: boolean;
    maxTaps: number;
}

const MAX_WASM_WORKSPACE_BYTES = 128 * 1024 * 1024; // 128 MiB guard
const align16 = (n: number) => (n + 15) & ~15;

/**
 * Executes separable Q14 Lanczos-2 / Cubic via `tsugu-wasm-plugin` SIMD128 + Ring Buffer into `outBytes`.
 * Returns `true` if handled by WASM SIMD128, or `false` to fall back to JS.
 */
export function runWasmSimdLanczos(
    srcBytes: Uint8Array | Uint8ClampedArray,
    srcW: number,
    srcH: number,
    isOpaque: boolean,
    xKernel: AxisKernelQ14,
    yKernel: AxisKernelQ14,
    outW: number,
    outH: number,
    outBytes: Uint8ClampedArray,
): boolean {
    if (outW <= 0 || outH <= 0 || srcW <= 0 || srcH <= 0) return false;

    // Only copy the active vertical slice [minSrcY .. maxSrcY] of srcBytes into WASM linear memory!
    let minSrcY = srcH - 1;
    let maxSrcY = 0;
    if (yKernel.indices.length === 0) {
        minSrcY = 0;
        maxSrcY = 0;
    } else {
        for (let i = 0; i < yKernel.indices.length; i++) {
            const r = yKernel.indices[i];
            if (r < minSrcY) minSrcY = r;
            if (r > maxSrcY) maxSrcY = r;
        }
    }
    const activeSrcRows = maxSrcY - minSrcY + 1;
    const srcSliceBytes = activeSrcRows * srcW * 4;
    const pureOpaqueFastPath = isOpaque && xKernel.allUnitCoverage && yKernel.allUnitCoverage;

    let ringRows = 1;
    while (ringRows <= yKernel.maxTaps + 2) ringRows <<= 1;
    const ringMask = ringRows - 1;

    const relSrc = 0;
    const relDst = pureOpaqueFastPath ? align16(relSrc + srcSliceBytes) : 0;
    const relXOff = align16(pureOpaqueFastPath ? relDst + outW * outH * 4 : relSrc + srcSliceBytes);
    const relXCnt = relXOff + outW * 4;
    const relXIdx = relXCnt + outW * 4;
    const relXW = relXIdx + xKernel.indices.length * 4;
    const relAcc = align16(relXW + xKernel.weights.length * 2);
    const relRing = relAcc + outW * 16;
    const totalBytes = align16(relRing + ringRows * outW * 16);

    if (totalBytes > MAX_WASM_WORKSPACE_BYTES) return false;
    const ws = acquireLanczosWorkspace(totalBytes);
    if (!ws) return false;

    const { basePtr, u8, i16, i32, exports } = ws;
    const srcPtr = basePtr + relSrc;
    const dstPtr = basePtr + relDst;
    const xOffPtr = basePtr + relXOff;
    const xCntPtr = basePtr + relXCnt;
    const xIdxPtr = basePtr + relXIdx;
    const xWPtr = basePtr + relXW;
    const accPtr = basePtr + relAcc;
    const ringPtr = basePtr + relRing;

    const sliceStartByte = minSrcY * srcW * 4;
    u8.set(srcBytes.subarray(sliceStartByte, sliceStartByte + srcSliceBytes), srcPtr);

    i32.set(xKernel.offsets, xOffPtr >>> 2);
    i32.set(xKernel.counts, xCntPtr >>> 2);
    i32.set(xKernel.indices, xIdxPtr >>> 2);
    i16.set(xKernel.weights, xWPtr >>> 1);

    const cachedRow = new Int32Array(ringRows).fill(-1);
    const yOff = yKernel.offsets;
    const yCnt = yKernel.counts;
    const yIdx = yKernel.indices;
    const yW = yKernel.weights;
    const horizFn = pureOpaqueFastPath ? exports.horizOpaque : exports.horizPremul;

    if (pureOpaqueFastPath) {
        for (let oy = 0; oy < outH; oy++) {
            const syCount = yCnt[oy];
            if (syCount === 0) continue;
            const syStart = yOff[oy];
            for (let ky = 0; ky < syCount; ky++) {
                const srcY = yIdx[syStart + ky];
                const slot = srcY & ringMask;
                const ringRowPtr = ringPtr + slot * outW * 16;
                if (cachedRow[slot] !== srcY) {
                    cachedRow[slot] = srcY;
                    horizFn(
                        srcPtr + (srcY - minSrcY) * srcW * 4,
                        xOffPtr,
                        xCntPtr,
                        xIdxPtr,
                        xWPtr,
                        ringRowPtr,
                        outW,
                    );
                }
                exports.vacc(accPtr, ringRowPtr, yW[syStart + ky], outW, ky === 0 ? 1 : 0);
            }
            exports.packOpaque(accPtr, dstPtr + oy * outW * 4, outW);
        }
        outBytes.set(u8.subarray(dstPtr, dstPtr + outW * outH * 4));
        return true;
    }

    // Premultiplied Alpha + Subpixel Boundary Coverage Path
    const xCovQ14 = xKernel.coveragesQ14;
    const yCovQ14 = yKernel.coveragesQ14;
    const accBase32 = accPtr >>> 2;

    for (let oy = 0; oy < outH; oy++) {
        const syCount = yCnt[oy];
        const covY = yCovQ14[oy];
        if (syCount === 0 || covY <= 0) continue;
        const syStart = yOff[oy];

        for (let ky = 0; ky < syCount; ky++) {
            const srcY = yIdx[syStart + ky];
            const slot = srcY & ringMask;
            const ringRowPtr = ringPtr + slot * outW * 16;
            if (cachedRow[slot] !== srcY) {
                cachedRow[slot] = srcY;
                horizFn(
                    srcPtr + (srcY - minSrcY) * srcW * 4,
                    xOffPtr,
                    xCntPtr,
                    xIdxPtr,
                    xWPtr,
                    ringRowPtr,
                    outW,
                );
            }
            exports.vacc(accPtr, ringRowPtr, yW[syStart + ky], outW, ky === 0 ? 1 : 0);
        }

        const outRowBase = oy * outW * 4;
        for (let ox = 0; ox < outW; ox++) {
            const covX = xCovQ14[ox];
            if (covX <= 0) continue;
            const aIdx = accBase32 + (ox << 2);
            const pA = i32[aIdx + 3] >> 14;
            if (pA <= 16) continue;

            const clampedPA = pA > 65025 ? 65025 : pA;
            const covCombinedQ14 = (covY * covX + 8192) >> 14;
            const finalA = (((clampedPA * covCombinedQ14) / 255 + 8192) | 0) >> 14;
            if (finalA <= 0) continue;

            const pR = i32[aIdx] >> 14;
            const pG = i32[aIdx + 1] >> 14;
            const pB = i32[aIdx + 2] >> 14;
            const halfPA = pA >> 1;
            const r = ((pR * 255 + halfPA) / pA) | 0;
            const g = ((pG * 255 + halfPA) / pA) | 0;
            const b = ((pB * 255 + halfPA) / pA) | 0;
            const d = outRowBase + (ox << 2);
            outBytes[d] = r < 0 ? 0 : r > 255 ? 255 : r;
            outBytes[d + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
            outBytes[d + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
            outBytes[d + 3] = finalA > 255 ? 255 : finalA;
        }
    }
    return true;
}
