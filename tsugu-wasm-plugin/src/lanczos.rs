use core::arch::wasm32::*;

/// Exact port of `lanczosWasm.ts` Q14 separable SIMD128 convolution kernels into Rust WASM SIMD128.
///
/// - `horiz_opaque`: Horizontal Q14 pass for opaque RGBA rows (`alpha` fixed to `255 << 14 = 4_177_920`).
/// - `horiz_premul`: Horizontal Q14 pass with premultiplied alpha (`r*a, g*a, b*a, a*255`).
/// - `vacc`: Vertical Q14 accumulator across 4 pixels (16 `i32` lanes / 4 `v128` vectors) per step.
/// - `pack_opaque`: Vectorized `>> 14` shift + saturating `i32 -> i16 -> u8` clamp + `0xff00_0000` alpha pack.

pub unsafe fn horiz_opaque(
    src_row_ptr: *const u8,
    x_off_ptr: *const i32,
    x_cnt_ptr: *const i32,
    x_idx_ptr: *const i32,
    x_w_ptr: *const i16,
    dst_ring_ptr: *mut i32,
    out_w: usize,
) {
    let init_acc = i32x4(8192, 8192, 8192, 4_177_920);
    for ox in 0..out_w {
        let off = *x_off_ptr.add(ox) as usize;
        let cnt = *x_cnt_ptr.add(ox) as usize;
        let mut acc = init_acc;
        let mut idx_p = x_idx_ptr.add(off);
        let mut w_p = x_w_ptr.add(off);
        for _ in 0..cnt {
            let src_x = (*idx_p as usize) << 2;
            let px_u32 = (src_row_ptr.add(src_x) as *const u32).read_unaligned() & 0x00ff_ffff;
            let px_16 = u16x8_extend_low_u8x16(u32x4_splat(px_u32));
            let px_32 = u32x4_extend_low_u16x8(px_16);
            let w_vec = i32x4_splat((*w_p) as i32);
            acc = i32x4_add(acc, i32x4_mul(px_32, w_vec));
            idx_p = idx_p.add(1);
            w_p = w_p.add(1);
        }
        v128_store(dst_ring_ptr.add(ox << 2) as *mut v128, acc);
    }
}

pub unsafe fn horiz_premul(
    src_row_ptr: *const u8,
    x_off_ptr: *const i32,
    x_cnt_ptr: *const i32,
    x_idx_ptr: *const i32,
    x_w_ptr: *const i16,
    dst_ring_ptr: *mut i32,
    out_w: usize,
) {
    let bias = i32x4_splat(8192);
    for ox in 0..out_w {
        let off = *x_off_ptr.add(ox) as usize;
        let cnt = *x_cnt_ptr.add(ox) as usize;
        let mut acc = bias;
        let mut idx_p = x_idx_ptr.add(off);
        let mut w_p = x_w_ptr.add(off);
        for _ in 0..cnt {
            let p = src_row_ptr.add((*idx_p as usize) << 2);
            let a = (*p.add(3)) as i32;
            if a != 0 {
                let px_u32 = (p as *const u32).read_unaligned();
                let px_16 = u16x8_extend_low_u8x16(u32x4_splat(px_u32));
                let px_32 = u32x4_extend_low_u16x8(px_16);
                let a_factors = i32x4_replace_lane::<3>(i32x4_splat(a), 255);
                let premul = i32x4_mul(px_32, a_factors);
                let w_vec = i32x4_splat((*w_p) as i32);
                acc = i32x4_add(acc, i32x4_mul(premul, w_vec));
            }
            idx_p = idx_p.add(1);
            w_p = w_p.add(1);
        }
        v128_store(dst_ring_ptr.add(ox << 2) as *mut v128, acc);
    }
}

pub unsafe fn vacc(
    acc_ptr: *mut i32,
    ring_row_ptr: *const i32,
    wy: i32,
    out_w: usize,
    init_bias: i32,
) {
    let wy_vec = i32x4_splat(wy);
    let end_bytes = out_w << 4; // out_w * 16 bytes
    let end64 = end_bytes & !63;
    let mut b = 0usize;
    let acc_u8 = acc_ptr as *mut u8;
    let ring_u8 = ring_row_ptr as *const u8;

    if init_bias != 0 {
        let bias = i32x4_splat(8192);
        while b < end64 {
            let r0 = v128_load(ring_u8.add(b) as *const v128);
            let r1 = v128_load(ring_u8.add(b + 16) as *const v128);
            let r2 = v128_load(ring_u8.add(b + 32) as *const v128);
            let r3 = v128_load(ring_u8.add(b + 48) as *const v128);
            v128_store(
                acc_u8.add(b) as *mut v128,
                i32x4_add(bias, i32x4_mul(i32x4_shr(r0, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 16) as *mut v128,
                i32x4_add(bias, i32x4_mul(i32x4_shr(r1, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 32) as *mut v128,
                i32x4_add(bias, i32x4_mul(i32x4_shr(r2, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 48) as *mut v128,
                i32x4_add(bias, i32x4_mul(i32x4_shr(r3, 14), wy_vec)),
            );
            b += 64;
        }
        while b < end_bytes {
            let r0 = v128_load(ring_u8.add(b) as *const v128);
            v128_store(
                acc_u8.add(b) as *mut v128,
                i32x4_add(bias, i32x4_mul(i32x4_shr(r0, 14), wy_vec)),
            );
            b += 16;
        }
    } else {
        while b < end64 {
            let a0 = v128_load(acc_u8.add(b) as *const v128);
            let r0 = v128_load(ring_u8.add(b) as *const v128);
            let a1 = v128_load(acc_u8.add(b + 16) as *const v128);
            let r1 = v128_load(ring_u8.add(b + 16) as *const v128);
            let a2 = v128_load(acc_u8.add(b + 32) as *const v128);
            let r2 = v128_load(ring_u8.add(b + 32) as *const v128);
            let a3 = v128_load(acc_u8.add(b + 48) as *const v128);
            let r3 = v128_load(ring_u8.add(b + 48) as *const v128);
            v128_store(
                acc_u8.add(b) as *mut v128,
                i32x4_add(a0, i32x4_mul(i32x4_shr(r0, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 16) as *mut v128,
                i32x4_add(a1, i32x4_mul(i32x4_shr(r1, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 32) as *mut v128,
                i32x4_add(a2, i32x4_mul(i32x4_shr(r2, 14), wy_vec)),
            );
            v128_store(
                acc_u8.add(b + 48) as *mut v128,
                i32x4_add(a3, i32x4_mul(i32x4_shr(r3, 14), wy_vec)),
            );
            b += 64;
        }
        while b < end_bytes {
            let a0 = v128_load(acc_u8.add(b) as *const v128);
            let r0 = v128_load(ring_u8.add(b) as *const v128);
            v128_store(
                acc_u8.add(b) as *mut v128,
                i32x4_add(a0, i32x4_mul(i32x4_shr(r0, 14), wy_vec)),
            );
            b += 16;
        }
    }
}

pub unsafe fn pack_opaque(acc_ptr: *const i32, dst_row_ptr: *mut u8, out_w: usize) {
    let alpha_or = u32x4_splat(0xff00_0000);
    let end4 = out_w & !3;
    let mut ox = 0usize;
    let acc_u8 = acc_ptr as *const u8;

    while ox < end4 {
        let base = ox << 4;
        let v0 = i32x4_shr(v128_load(acc_u8.add(base) as *const v128), 14);
        let v1 = i32x4_shr(v128_load(acc_u8.add(base + 16) as *const v128), 14);
        let v2 = i32x4_shr(v128_load(acc_u8.add(base + 32) as *const v128), 14);
        let v3 = i32x4_shr(v128_load(acc_u8.add(base + 48) as *const v128), 14);
        let p01 = i16x8_narrow_i32x4(v0, v1);
        let p23 = i16x8_narrow_i32x4(v2, v3);
        let u8s = u8x16_narrow_i16x8(p01, p23);
        let rgba = v128_or(u8s, alpha_or);
        v128_store(dst_row_ptr.add(ox << 2) as *mut v128, rgba);
        ox += 4;
    }

    while ox < out_w {
        let v0 = i32x4_shr(v128_load(acc_u8.add(ox << 4) as *const v128), 14);
        let p0 = i16x8_narrow_i32x4(v0, v0);
        let u8s = u8x16_narrow_i16x8(p0, p0);
        let px = u32x4_extract_lane::<0>(u8s) | 0xff00_0000;
        (dst_row_ptr.add(ox << 2) as *mut u32).write_unaligned(px);
        ox += 1;
    }
}
