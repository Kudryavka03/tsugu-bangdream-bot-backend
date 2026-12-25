use core::arch::wasm32::*;

const BASE64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[inline(always)]
unsafe fn encode_block_12_to_16(
    raw: v128,
    zero: v128,
    mask_c0: v128,
    mask_c1: v128,
    mask_c2: v128,
    mask_c3: v128,
    v51: v128,
    v26: v128,
    v13: v128,
    offset_lut: v128,
) -> v128 {
    let lanes = i8x16_shuffle::<
        2, 1, 0, 16,
        5, 4, 3, 16,
        8, 7, 6, 16,
        11, 10, 9, 16,
    >(raw, zero);

    let c0 = v128_and(u32x4_shr(lanes, 18), mask_c0);
    let c1 = v128_and(u32x4_shr(lanes, 4), mask_c1);
    let c2 = v128_and(u32x4_shl(lanes, 10), mask_c2);
    let c3 = v128_and(u32x4_shl(lanes, 24), mask_c3);
    let indices = v128_or(v128_or(c0, c1), v128_or(c2, c3));

    let lt26_mask = v128_and(u8x16_lt(indices, v26), v13);
    let lut_idx = v128_or(u8x16_sub_sat(indices, v51), lt26_mask);
    let offsets = i8x16_swizzle(offset_lut, lut_idx);
    i8x16_add(indices, offsets)
}

/// 4x-unrolled SIMD128 Base64 encoder (48 input bytes -> 64 Base64 ASCII bytes per iteration).
pub unsafe fn encode_base64_simd(src: *const u8, src_len: usize, dst: *mut u8) -> usize {
    if src_len == 0 {
        return 0;
    }

    let mut i = 0usize;
    let mut o = 0usize;

    let zero = u8x16_splat(0);
    let mask_c0 = u32x4_splat(0x0000_003f);
    let mask_c1 = u32x4_splat(0x0000_3f00);
    let mask_c2 = u32x4_splat(0x003f_0000);
    let mask_c3 = u32x4_splat(0x3f00_0000);
    let v51 = u8x16_splat(51);
    let v26 = u8x16_splat(26);
    let v13 = u8x16_splat(13);
    let offset_lut = i8x16(
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0,
    );

    // 4x unrolled SIMD128 loop: 48 bytes -> 64 bytes
    while i + 52 <= src_len {
        let r0 = v128_load(src.add(i) as *const v128);
        let r1 = v128_load(src.add(i + 12) as *const v128);
        let r2 = v128_load(src.add(i + 24) as *const v128);
        let r3 = v128_load(src.add(i + 36) as *const v128);

        let a0 = encode_block_12_to_16(r0, zero, mask_c0, mask_c1, mask_c2, mask_c3, v51, v26, v13, offset_lut);
        let a1 = encode_block_12_to_16(r1, zero, mask_c0, mask_c1, mask_c2, mask_c3, v51, v26, v13, offset_lut);
        let a2 = encode_block_12_to_16(r2, zero, mask_c0, mask_c1, mask_c2, mask_c3, v51, v26, v13, offset_lut);
        let a3 = encode_block_12_to_16(r3, zero, mask_c0, mask_c1, mask_c2, mask_c3, v51, v26, v13, offset_lut);

        v128_store(dst.add(o) as *mut v128, a0);
        v128_store(dst.add(o + 16) as *mut v128, a1);
        v128_store(dst.add(o + 32) as *mut v128, a2);
        v128_store(dst.add(o + 48) as *mut v128, a3);

        i += 48;
        o += 64;
    }

    while i + 16 <= src_len {
        let raw = v128_load(src.add(i) as *const v128);
        let ascii = encode_block_12_to_16(raw, zero, mask_c0, mask_c1, mask_c2, mask_c3, v51, v26, v13, offset_lut);
        v128_store(dst.add(o) as *mut v128, ascii);
        i += 12;
        o += 16;
    }

    while i + 3 <= src_len {
        let b0 = *src.add(i) as usize;
        let b1 = *src.add(i + 1) as usize;
        let b2 = *src.add(i + 2) as usize;
        let n = (b0 << 16) | (b1 << 8) | b2;
        *dst.add(o) = BASE64_TABLE[(n >> 18) & 0x3f];
        *dst.add(o + 1) = BASE64_TABLE[(n >> 12) & 0x3f];
        *dst.add(o + 2) = BASE64_TABLE[(n >> 6) & 0x3f];
        *dst.add(o + 3) = BASE64_TABLE[n & 0x3f];
        i += 3;
        o += 4;
    }

    let rem = src_len - i;
    if rem == 1 {
        let b0 = *src.add(i) as usize;
        *dst.add(o) = BASE64_TABLE[b0 >> 2];
        *dst.add(o + 1) = BASE64_TABLE[(b0 & 0x03) << 4];
        *dst.add(o + 2) = b'=';
        *dst.add(o + 3) = b'=';
        o += 4;
    } else if rem == 2 {
        let b0 = *src.add(i) as usize;
        let b1 = *src.add(i + 1) as usize;
        *dst.add(o) = BASE64_TABLE[b0 >> 2];
        *dst.add(o + 1) = BASE64_TABLE[((b0 & 0x03) << 4) | (b1 >> 4)];
        *dst.add(o + 2) = BASE64_TABLE[(b1 & 0x0f) << 2];
        *dst.add(o + 3) = b'=';
        o += 4;
    }

    o
}
