export interface WasmRgbaFrameInput {
    data: Uint8Array | Uint8ClampedArray;
}

export interface WasmEncodeFramesGifOptions {
    frames: readonly WasmRgbaFrameInput[];
    width: number;
    height: number;
    delaysCs: readonly number[] | Uint16Array;
    alphaThreshold?: number;
    maxColors?: number;
    loopCount?: number | null;
    disposalOverride?: number;
}

export interface WasmEncodeAtlasGifOptions {
    atlasRgba: Uint8Array | Uint8ClampedArray;
    atlasWidth: number;
    atlasHeight: number;
    outWidth: number;
    outHeight: number;
    spriteRects: Int32Array;
    delaysCs: readonly number[] | Uint16Array;
    alphaThreshold?: number;
    maxColors?: number;
    loopCount?: number | null;
    disposalOverride?: number;
}

export interface LanczosWasmExports {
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

export interface LanczosWorkspace {
    basePtr: number;
    u8: Uint8Array;
    i16: Int16Array;
    i32: Int32Array;
    exports: LanczosWasmExports;
}

export function isWasmAvailable(): boolean;
export function getBase64EncodedLength(byteLength: number): number;
export function encodeBase64ToBuffer(src: Uint8Array, dst: Uint8Array, dstOffset?: number): number;
export function encodeBase64Buffer(src: Uint8Array): Buffer;
export function encodeRgbaFramesToGif(options: WasmEncodeFramesGifOptions): Buffer | null;
export function encodeSpriteAtlasToGif(options: WasmEncodeAtlasGifOptions): Buffer | null;
export function acquireLanczosWorkspace(requiredBytes: number): LanczosWorkspace | null;
