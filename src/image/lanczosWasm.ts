/**
 * Zero-dependency inline WebAssembly SIMD128 + L1 Ring-Buffer Q14 Separable Lanczos-2 Kernel.
 * Runs identically on x86_64 (AVX2/SSE4.1) and ARM64 (Neoverse-V2 NEON) in Node 18+.
 * Never imports `@/` aliases so CommonJS workers without tsconfig-paths load cleanly.
 */

export interface AxisKernelQ14 {
    offsets: Int32Array;
    counts: Int32Array;
    indices: Int32Array;
    weights: Int16Array;
    coveragesQ14: Int32Array;
    allUnitCoverage: boolean;
    maxTaps: number;
}

interface WasmExports {
    horizOpaque(
        srcRowPtr: number,
        xOffPtr: number,
        xCntPtr: number,
        xIdxPtr: number,
        xWPtr: number,
        dstRingPtr: number,
        outW: number,
    ): void;
    horizPremul(
        srcRowPtr: number,
        xOffPtr: number,
        xCntPtr: number,
        xIdxPtr: number,
        xWPtr: number,
        dstRingPtr: number,
        outW: number,
    ): void;
    vacc(
        accPtr: number,
        ringRowPtr: number,
        wy: number,
        outW: number,
        initBias: number,
    ): void;
    packOpaque(
        accPtr: number,
        dstRowPtr: number,
        outW: number,
    ): void;
}

function uleb(n: number): number[] {
    const out: number[] = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v !== 0) b |= 0x80;
        out.push(b);
    } while (v !== 0);
    return out;
}

function sleb(n: number): number[] {
    const out: number[] = [];
    let v = n | 0;
    let more = true;
    while (more) {
        let b = v & 0x7f;
        v >>= 7;
        if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
            more = false;
        } else {
            b |= 0x80;
        }
        out.push(b);
    }
    return out;
}

function section(id: number, body: number[]): number[] {
    return [id, ...uleb(body.length), ...body];
}

function simd(op: number): number[] {
    return [0xfd, ...uleb(op)];
}

function strBytes(s: string): number[] {
    const bytes = Array.from(Buffer.from(s, 'utf8'));
    return [...uleb(bytes.length), ...bytes];
}

const INITIAL_PAGES = 64; // 4 MB initial reusable workspace (grows on demand)
const MAX_WASM_WORKSPACE_BYTES = 64 * 1024 * 1024; // 64 MB cap

interface WasmContext {
    mem: WebAssembly.Memory;
    exports: WasmExports;
    u8: Uint8Array;
    i16: Int16Array;
    i32: Int32Array;
}

let wasmCtx: WasmContext | null | undefined;

function buildWasmContext(): WasmContext | null {
    try {
        // Function 0: horizOpaque(srcRowPtr, xOffPtr, xCntPtr, xIdxPtr, xWPtr, dstRingPtr, outW)
        const fnHorizOpaque = (() => {
            const L_src = 0, L_xOff = 1, L_xCnt = 2, L_xIdx = 3, L_xW = 4, L_dst = 5, L_outW = 6;
            const L_ox = 7, L_s = 8, L_e = 9, L_acc = 10, L_bias = 11;
            const code = [
                2, 3, 0x7f, 2, 0x7b,
                0x41, ...sleb(8192), ...simd(17), 0x21, L_bias,
                0x41, 0, 0x21, L_ox,
                0x02, 0x40,
                  0x03, 0x40,
                    0x20, L_ox, 0x20, L_outW, 0x4f, 0x0d, 1,
                    0x20, L_bias, 0x21, L_acc,
                    0x20, L_xOff, 0x20, L_ox, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x21, L_s,
                    0x20, L_s, 0x20, L_xCnt, 0x20, L_ox, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x6a, 0x21, L_e,
                    0x02, 0x40,
                      0x03, 0x40,
                        0x20, L_s, 0x20, L_e, 0x4f, 0x0d, 1,
                        0x20, L_acc,
                        0x20, L_src, 0x20, L_xIdx, 0x20, L_s, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x41, 2, 0x74, 0x6a,
                        ...simd(92), 2, 0, // v128.load32_zero
                        ...simd(137),      // i16x8.extend_low_i8x16_u
                        ...simd(169),      // i32x4.extend_low_i16x8_u
                        0x20, L_xW, 0x20, L_s, 0x41, 1, 0x74, 0x6a, 0x2e, 1, 0,
                        ...simd(17),       // i32x4.splat
                        ...simd(181),      // i32x4.mul
                        ...simd(174),      // i32x4.add
                        0x21, L_acc,
                        0x20, L_s, 0x41, 1, 0x6a, 0x21, L_s,
                        0x0c, 0,
                      0x0b,
                    0x0b,
                    0x20, L_dst, 0x20, L_ox, 0x41, 4, 0x74, 0x6a,
                    0x20, L_acc, 0x41, 14, ...simd(172), // i32x4.shr_s 14
                    ...simd(11), 4, 0,
                    0x20, L_ox, 0x41, 1, 0x6a, 0x21, L_ox,
                    0x0c, 0,
                  0x0b,
                0x0b,
                0x0b,
            ];
            return [...uleb(code.length), ...code];
        })();

        // Function 1: horizPremul(srcRowPtr, xOffPtr, xCntPtr, xIdxPtr, xWPtr, dstRingPtr, outW)
        // Premultiplies [R,G,B,A] into [R*A, G*A, B*A, 255*A] in Q14, skipping A==0 taps.
        const fnHorizPremul = (() => {
            const L_src = 0, L_xOff = 1, L_xCnt = 2, L_xIdx = 3, L_xW = 4, L_dst = 5, L_outW = 6;
            const L_ox = 7, L_s = 8, L_e = 9, L_raw = 10, L_a = 11, L_acc = 12, L_bias = 13;
            const code = [
                2, 5, 0x7f, 2, 0x7b,
                0x41, ...sleb(8192), ...simd(17), 0x21, L_bias,
                0x41, 0, 0x21, L_ox,
                0x02, 0x40,
                  0x03, 0x40,
                    0x20, L_ox, 0x20, L_outW, 0x4f, 0x0d, 1,
                    0x20, L_bias, 0x21, L_acc,
                    0x20, L_xOff, 0x20, L_ox, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x21, L_s,
                    0x20, L_s, 0x20, L_xCnt, 0x20, L_ox, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x6a, 0x21, L_e,
                    0x02, 0x40,
                      0x03, 0x40,
                        0x20, L_s, 0x20, L_e, 0x4f, 0x0d, 1,
                        0x20, L_src, 0x20, L_xIdx, 0x20, L_s, 0x41, 2, 0x74, 0x6a, 0x28, 2, 0, 0x41, 2, 0x74, 0x6a,
                        0x28, 2, 0, 0x22, L_raw,
                        0x41, 24, 0x76, 0x22, L_a,
                        0x04, 0x40,
                          0x20, L_acc,
                          0x20, L_raw, 0x41, ...sleb(-16777216), 0x72,
                          ...simd(17),
                          ...simd(137),
                          ...simd(169),
                          0x20, L_a,
                          0x20, L_xW, 0x20, L_s, 0x41, 1, 0x74, 0x6a, 0x2e, 1, 0,
                          0x6c,
                          ...simd(17),
                          ...simd(181),
                          ...simd(174),
                          0x21, L_acc,
                        0x0b,
                        0x20, L_s, 0x41, 1, 0x6a, 0x21, L_s,
                        0x0c, 0,
                      0x0b,
                    0x0b,
                    0x20, L_dst, 0x20, L_ox, 0x41, 4, 0x74, 0x6a,
                    0x20, L_acc, 0x41, 14, ...simd(172),
                    ...simd(11), 4, 0,
                    0x20, L_ox, 0x41, 1, 0x6a, 0x21, L_ox,
                    0x0c, 0,
                  0x0b,
                0x0b,
                0x0b,
            ];
            return [...uleb(code.length), ...code];
        })();

        // Function 2: vacc(accPtr, ringRowPtr, wy, outW, initBias)
        const fnVertAcc = (() => {
            const L_acc = 0, L_ring = 1, L_wy = 2, L_outW = 3, L_init = 4;
            const L_i = 5, L_end = 6, L_wvec = 7, L_bvec = 8;
            const code = [
                2, 2, 0x7f, 2, 0x7b,
                0x20, L_wy, ...simd(17), 0x21, L_wvec,
                0x20, L_outW, 0x41, 4, 0x74, 0x21, L_end,
                0x41, 0, 0x21, L_i,
                0x20, L_init, 0x04, 0x40,
                  0x41, ...sleb(8192), ...simd(17), 0x21, L_bvec,
                  0x02, 0x40,
                    0x03, 0x40,
                      0x20, L_i, 0x20, L_end, 0x4f, 0x0d, 1,
                      0x20, L_acc, 0x20, L_i, 0x6a,
                      0x20, L_bvec,
                      0x20, L_ring, 0x20, L_i, 0x6a, ...simd(0), 4, 0,
                      0x20, L_wvec, ...simd(181), ...simd(174),
                      ...simd(11), 4, 0,
                      0x20, L_i, 0x41, 16, 0x6a, 0x21, L_i,
                      0x0c, 0,
                    0x0b,
                  0x0b,
                0x05,
                  0x02, 0x40,
                    0x03, 0x40,
                      0x20, L_i, 0x20, L_end, 0x4f, 0x0d, 1,
                      0x20, L_acc, 0x20, L_i, 0x6a,
                      0x20, L_acc, 0x20, L_i, 0x6a, ...simd(0), 4, 0,
                      0x20, L_ring, 0x20, L_i, 0x6a, ...simd(0), 4, 0,
                      0x20, L_wvec, ...simd(181), ...simd(174),
                      ...simd(11), 4, 0,
                      0x20, L_i, 0x41, 16, 0x6a, 0x21, L_i,
                      0x0c, 0,
                    0x0b,
                  0x0b,
                0x0b,
                0x0b,
            ];
            return [...uleb(code.length), ...code];
        })();

        // Function 3: packOpaque(accPtr, dstRowPtr, outW)
        const fnPackOpaque = (() => {
            const L_acc = 0, L_dst = 1, L_outW = 2, L_ox = 3, L_zero = 4;
            const code = [
                2, 1, 0x7f, 1, 0x7b,
                0x41, 0, ...simd(17), 0x21, L_zero,
                0x41, 0, 0x21, L_ox,
                0x02, 0x40,
                  0x03, 0x40,
                    0x20, L_ox, 0x20, L_outW, 0x4f, 0x0d, 1,
                    0x20, L_dst, 0x20, L_ox, 0x41, 2, 0x74, 0x6a,
                    0x20, L_acc, 0x20, L_ox, 0x41, 4, 0x74, 0x6a, ...simd(0), 4, 0,
                    0x41, 14, ...simd(172),
                    0x20, L_zero, ...simd(133), // i16x8.narrow_i32x4_s
                    0x20, L_zero, ...simd(102), // i8x16.narrow_i16x8_u
                    ...simd(27), 0,             // i32x4.extract_lane 0
                    0x41, ...sleb(-16777216), 0x72,
                    0x36, 2, 0,
                    0x20, L_ox, 0x41, 1, 0x6a, 0x21, L_ox,
                    0x0c, 0,
                  0x0b,
                0x0b,
                0x0b,
            ];
            return [...uleb(code.length), ...code];
        })();

        const wasmBytes = new Uint8Array([
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
            ...section(1, [
                3,
                0x60, 7, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0,
                0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0,
                0x60, 3, 0x7f, 0x7f, 0x7f, 0,
            ]),
            ...section(2, [
                1, ...strBytes('env'), ...strBytes('mem'), 2, 0, ...uleb(INITIAL_PAGES),
            ]),
            ...section(3, [4, 0, 0, 1, 2]),
            ...section(7, [
                4,
                ...strBytes('horizOpaque'), 0, 0,
                ...strBytes('horizPremul'), 0, 1,
                ...strBytes('vacc'), 0, 2,
                ...strBytes('packOpaque'), 0, 3,
            ]),
            ...section(10, [4, ...fnHorizOpaque, ...fnHorizPremul, ...fnVertAcc, ...fnPackOpaque]),
        ]);

        if (!WebAssembly.validate(wasmBytes)) return null;
        const mem = new WebAssembly.Memory({ initial: INITIAL_PAGES });
        const inst = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes), { env: { mem } });
        return {
            mem,
            exports: inst.exports as unknown as WasmExports,
            u8: new Uint8Array(mem.buffer),
            i16: new Int16Array(mem.buffer),
            i32: new Int32Array(mem.buffer),
        };
    } catch {
        return null;
    }
}

function getWasmContext(requiredBytes: number): WasmContext | null {
    if (requiredBytes > MAX_WASM_WORKSPACE_BYTES) return null;
    if (wasmCtx === undefined) {
        wasmCtx = buildWasmContext();
    }
    if (!wasmCtx) return null;

    if (requiredBytes > wasmCtx.mem.buffer.byteLength) {
        const currentPages = wasmCtx.mem.buffer.byteLength >>> 16;
        const targetPages = Math.ceil(requiredBytes / 65536);
        try {
            wasmCtx.mem.grow(targetPages - currentPages);
            wasmCtx.u8 = new Uint8Array(wasmCtx.mem.buffer);
            wasmCtx.i16 = new Int16Array(wasmCtx.mem.buffer);
            wasmCtx.i32 = new Int32Array(wasmCtx.mem.buffer);
        } catch {
            return null;
        }
    }
    return wasmCtx;
}

const align16 = (n: number) => (n + 15) & ~15;

/**
 * Executes separable Q14 Lanczos-2 via WebAssembly SIMD128 + Ring Buffer into `outBytes`.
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

    const srcPtr = 0;
    const dstPtr = pureOpaqueFastPath ? align16(srcPtr + srcSliceBytes) : 0;
    const xOffPtr = align16((pureOpaqueFastPath ? dstPtr + outW * outH * 4 : srcPtr + srcSliceBytes));
    const xCntPtr = xOffPtr + outW * 4;
    const xIdxPtr = xCntPtr + outW * 4;
    const xWPtr = xIdxPtr + xKernel.indices.length * 4;
    const accPtr = align16(xWPtr + xKernel.weights.length * 2);
    const ringPtr = accPtr + outW * 16;
    const totalBytes = align16(ringPtr + ringRows * outW * 16);

    const ctx = getWasmContext(totalBytes);
    if (!ctx) return false;

    const { u8, i16, i32, exports } = ctx;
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

    // Premultiplied Alpha + Subpixel Boundary Coverage Path (SIMD horizontal + SIMD vertical + exact unpremultiply)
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
            // cov = (covY * covX) / 16384^2, alpha0..255 = clampedPA / 255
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
