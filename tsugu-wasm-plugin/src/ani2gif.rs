use core::arch::wasm32::*;

const LZW_MAX_CODE: u16 = 4096;
const LZW_DFA_STATES: usize = 4096 * 256; // Exact (prefix << 8) | k transition table (zero hash collisions!)
const HIST_SIZE: usize = 32768;
const EXACT_HASH_SIZE: usize = 1024;
const EXACT_HASH_MASK: usize = EXACT_HASH_SIZE - 1;
const MEMO_HASH_SIZE: usize = 65536; // 256 KiB tag table -> ~99.5% hit rate on multi-frame anime stickers
const MEMO_HASH_MASK: usize = MEMO_HASH_SIZE - 1;

pub struct Ani2GifTables {
    pub indexed_stream: Vec<u8>,
    pub sum_r: Vec<u32>,
    pub sum_g: Vec<u32>,
    pub sum_b: Vec<u32>,
    pub counts: Vec<u32>,
    pub memo_keys: Vec<u32>,
    pub memo_vals: Vec<u8>,
    pub lzw_stamp: Vec<u32>,
    pub lzw_code: Vec<u16>,
    pub lzw_gen: u32,
}

impl Ani2GifTables {
    pub const fn new() -> Self {
        Self {
            indexed_stream: Vec::new(),
            sum_r: Vec::new(),
            sum_g: Vec::new(),
            sum_b: Vec::new(),
            counts: Vec::new(),
            memo_keys: Vec::new(),
            memo_vals: Vec::new(),
            lzw_stamp: Vec::new(),
            lzw_code: Vec::new(),
            lzw_gen: 1,
        }
    }

    fn ensure_lzw(&mut self) {
        if self.lzw_stamp.len() < LZW_DFA_STATES {
            self.lzw_stamp.resize(LZW_DFA_STATES, 0);
            self.lzw_code.resize(LZW_DFA_STATES, 0);
        }
    }

    #[inline(always)]
    fn next_lzw_gen(&mut self) -> u32 {
        self.lzw_gen = self.lzw_gen.wrapping_add(1);
        if self.lzw_gen == 0 {
            self.lzw_stamp.fill(0);
            self.lzw_gen = 1;
        }
        self.lzw_gen
    }
}

#[derive(Clone, Copy)]
struct HistogramBin {
    sum_r: u64,
    sum_g: u64,
    sum_b: u64,
    count: u32,
    avg_r: f64,
    avg_g: f64,
    avg_b: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SplitChannel {
    R,
    G,
    B,
}

struct ColorBucket {
    bins: Vec<HistogramBin>,
    total_count: u64,
    split_channel: SplitChannel,
    score: f64,
}

fn compute_color_bits(entry_count: usize) -> u8 {
    let mut bits = 1u8;
    while (1usize << bits) < entry_count && bits < 8 {
        bits += 1;
    }
    bits
}

fn build_bucket(bins: Vec<HistogramBin>) -> ColorBucket {
    let mut total_count = 0u64;
    let mut min_r = 255.0f64;
    let mut max_r = 0.0f64;
    let mut min_g = 255.0f64;
    let mut max_g = 0.0f64;
    let mut min_b = 255.0f64;
    let mut max_b = 0.0f64;

    for bin in &bins {
        total_count += bin.count as u64;
        if bin.avg_r < min_r {
            min_r = bin.avg_r;
        }
        if bin.avg_r > max_r {
            max_r = bin.avg_r;
        }
        if bin.avg_g < min_g {
            min_g = bin.avg_g;
        }
        if bin.avg_g > max_g {
            max_g = bin.avg_g;
        }
        if bin.avg_b < min_b {
            min_b = bin.avg_b;
        }
        if bin.avg_b > max_b {
            max_b = bin.avg_b;
        }
    }

    let span_r = (max_r - min_r) * 0.299;
    let span_g = (max_g - min_g) * 0.587;
    let span_b = (max_b - min_b) * 0.114;

    let mut split_channel = SplitChannel::G;
    let mut max_span = span_g;
    if span_r > max_span {
        split_channel = SplitChannel::R;
        max_span = span_r;
    }
    if span_b > max_span {
        split_channel = SplitChannel::B;
        max_span = span_b;
    }

    let score = if bins.len() > 1 {
        max_span * (total_count as f64).sqrt()
    } else {
        0.0
    };

    ColorBucket {
        bins,
        total_count,
        split_channel,
        score,
    }
}

fn split_bucket_median_cut(mut bucket: ColorBucket) -> (ColorBucket, ColorBucket) {
    let ch = bucket.split_channel;
    bucket.bins.sort_by(|a, b| {
        let va = match ch {
            SplitChannel::R => a.avg_r,
            SplitChannel::G => a.avg_g,
            SplitChannel::B => a.avg_b,
        };
        let vb = match ch {
            SplitChannel::R => b.avg_r,
            SplitChannel::G => b.avg_g,
            SplitChannel::B => b.avg_b,
        };
        va.total_cmp(&vb)
    });

    let half = (bucket.total_count as f64) * 0.5;
    let mut running = 0.0f64;
    let mut split_idx = 1usize;
    let len = bucket.bins.len();
    for i in 0..len.saturating_sub(1) {
        running += bucket.bins[i].count as f64;
        if running >= half {
            split_idx = i + 1;
            break;
        }
    }

    let right_bins = bucket.bins.split_off(split_idx);
    let left_bins = bucket.bins;
    (build_bucket(left_bins), build_bucket(right_bins))
}

#[inline(always)]
fn hash_rgb24(rgb: u32) -> usize {
    (rgb.wrapping_mul(2654435761)) as usize
}

#[inline]
unsafe fn find_nearest_simd(
    r: i16,
    g: i16,
    b: i16,
    pal_r: &[i16; 256],
    pal_g: &[i16; 256],
    pal_b: &[i16; 256],
    chunks8: usize,
) -> u8 {
    let rv = i16x8_splat(r);
    let gv = i16x8_splat(g);
    let bv = i16x8_splat(b);

    let mut best = u32x4_splat(u32::MAX);
    let mut idx_lo = u32x4(0, 1, 2, 3);
    let mut idx_hi = u32x4(4, 5, 6, 7);
    let step8 = u32x4_splat(8);

    let pr_ptr = pal_r.as_ptr();
    let pg_ptr = pal_g.as_ptr();
    let pb_ptr = pal_b.as_ptr();

    for c in 0..chunks8 {
        let base = c << 3;
        let dr = i16x8_sub(rv, v128_load(pr_ptr.add(base) as *const v128));
        let dg = i16x8_sub(gv, v128_load(pg_ptr.add(base) as *const v128));
        let db = i16x8_sub(bv, v128_load(pb_ptr.add(base) as *const v128));

        let dr2_lo = i32x4_extmul_low_i16x8(dr, dr);
        let dr2_hi = i32x4_extmul_high_i16x8(dr, dr);
        let dg2_lo = i32x4_extmul_low_i16x8(dg, dg);
        let dg2_hi = i32x4_extmul_high_i16x8(dg, dg);
        let db2_lo = i32x4_extmul_low_i16x8(db, db);
        let db2_hi = i32x4_extmul_high_i16x8(db, db);

        let dist_lo = i32x4_add(
            i32x4_add(i32x4_shl(dr2_lo, 1), i32x4_shl(dg2_lo, 2)),
            i32x4_add(i32x4_shl(db2_lo, 1), db2_lo),
        );
        let dist_hi = i32x4_add(
            i32x4_add(i32x4_shl(dr2_hi, 1), i32x4_shl(dg2_hi, 2)),
            i32x4_add(i32x4_shl(db2_hi, 1), db2_hi),
        );

        let packed_lo = v128_or(u32x4_shl(dist_lo, 8), idx_lo);
        let packed_hi = v128_or(u32x4_shl(dist_hi, 8), idx_hi);
        best = u32x4_min(best, u32x4_min(packed_lo, packed_hi));

        idx_lo = u32x4_add(idx_lo, step8);
        idx_hi = u32x4_add(idx_hi, step8);
    }

    let m0 = u32x4_extract_lane::<0>(best);
    let m1 = u32x4_extract_lane::<1>(best);
    let m2 = u32x4_extract_lane::<2>(best);
    let m3 = u32x4_extract_lane::<3>(best);
    let min_packed = m0.min(m1).min(m2.min(m3));
    (min_packed & 0xff) as u8
}

/// Zero-collision O(1) LZW encoder using a generation-stamped `4096 x 256` flat DFA transition table
/// and a `u64` bit accumulator (flushing multiple bytes at once, zero table memset on Clear-Code reset).
unsafe fn write_lzw_image_data_fast(
    out: &mut Vec<u8>,
    index_stream: &[u8],
    min_code_size: u8,
    tables: &mut Ani2GifTables,
) {
    let clear_code = 1u16 << min_code_size;
    let eoi_code = clear_code + 1;
    let code_mask = clear_code - 1;

    let mut next_code = eoi_code + 1;
    let mut code_size = (min_code_size + 1) as u32;
    let mut cur_gen = tables.next_lzw_gen();

    let stamp_ptr = tables.lzw_stamp.as_mut_ptr();
    let code_ptr = tables.lzw_code.as_mut_ptr();

    let mut bit_buffer = 0u64;
    let mut bit_count = 0u32;
    let mut sub_block = [0u8; 255];
    let mut sub_len = 0usize;

    macro_rules! emit_code {
        ($code:expr) => {{
            bit_buffer |= ($code as u64) << bit_count;
            bit_count += code_size;
            while bit_count >= 8 {
                *sub_block.get_unchecked_mut(sub_len) = (bit_buffer & 0xff) as u8;
                sub_len += 1;
                bit_buffer >>= 8;
                bit_count -= 8;
                if sub_len == 255 {
                    out.push(255);
                    out.extend_from_slice(&sub_block);
                    sub_len = 0;
                }
            }
        }};
    }

    emit_code!(clear_code);

    if !index_stream.is_empty() {
        let mut prefix = (*index_stream.get_unchecked(0) as u16) & code_mask;

        for &byte in &index_stream[1..] {
            let k = (byte as u16) & code_mask;
            let state_idx = ((prefix as usize) << 8) | (k as usize);

            if *stamp_ptr.add(state_idx) == cur_gen {
                prefix = *code_ptr.add(state_idx);
            } else {
                emit_code!(prefix);

                if next_code == LZW_MAX_CODE {
                    emit_code!(clear_code);
                    next_code = eoi_code + 1;
                    code_size = (min_code_size + 1) as u32;
                    cur_gen = tables.next_lzw_gen();
                } else {
                    if (next_code as u32) >= (1u32 << code_size) {
                        code_size += 1;
                    }
                    *stamp_ptr.add(state_idx) = cur_gen;
                    *code_ptr.add(state_idx) = next_code;
                    next_code += 1;
                }

                prefix = k;
            }
        }

        emit_code!(prefix);
    }

    emit_code!(eoi_code);

    if bit_count > 0 {
        sub_block[sub_len] = (bit_buffer & 0xff) as u8;
        sub_len += 1;
        if sub_len == 255 {
            out.push(255);
            out.extend_from_slice(&sub_block);
            sub_len = 0;
        }
    }
    if sub_len > 0 {
        out.push(sub_len as u8);
        out.extend_from_slice(&sub_block[..sub_len]);
    }
    out.push(0x00);
}

pub unsafe fn encode_rgba_frames_to_gif(
    frames_rgba: &[u8],
    width: u16,
    height: u16,
    delays_cs: &[u16],
    alpha_threshold: u8,
    max_colors: usize,
    loop_count: i32,
    disposal_override: i32,
    tables: &mut Ani2GifTables,
    out: &mut Vec<u8>,
) {
    let pixel_count = (width as usize) * (height as usize);
    let frame_count = delays_cs.len();
    let total_pixels = frame_count * pixel_count;
    let total_bytes = total_pixels * 4;

    tables.ensure_lzw();
    if tables.indexed_stream.len() < total_pixels {
        tables.indexed_stream.resize(total_pixels, 0);
    }

    let clamped_max_colors = max_colors.clamp(2, 256);
    let mut has_transparent = false;
    let mut exceed_exact = false;

    let mut exact_keys = [0u32; EXACT_HASH_SIZE];
    let mut exact_vals = [0u8; EXACT_HASH_SIZE];
    let mut exact_palette: Vec<[u8; 3]> = Vec::with_capacity(clamped_max_colors);

    let mut offset = 0usize;
    while offset < total_bytes {
        let a = *frames_rgba.get_unchecked(offset + 3);
        if a < alpha_threshold {
            has_transparent = true;
            if exceed_exact {
                break;
            }
        } else if !exceed_exact {
            let r = *frames_rgba.get_unchecked(offset);
            let g = *frames_rgba.get_unchecked(offset + 1);
            let b = *frames_rgba.get_unchecked(offset + 2);
            let rgb = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
            let tag = 0x0100_0000 | rgb;
            let mut slot = (hash_rgb24(rgb) >> 22) & EXACT_HASH_MASK;
            let mut exists = false;
            while exact_keys[slot] != 0 {
                if exact_keys[slot] == tag {
                    exists = true;
                    break;
                }
                slot = (slot + 1) & EXACT_HASH_MASK;
            }
            if !exists {
                if exact_palette.len() >= clamped_max_colors {
                    exceed_exact = true;
                    if has_transparent {
                        break;
                    }
                } else {
                    exact_keys[slot] = tag;
                    exact_vals[slot] = exact_palette.len() as u8;
                    exact_palette.push([r, g, b]);
                }
            }
        }
        offset += 4;
    }

    let max_opaque_colors = if has_transparent {
        clamped_max_colors - 1
    } else {
        clamped_max_colors
    };

    let palette: Vec<[u8; 3]>;
    let transparent_index: u8;
    let color_bits: u8;
    let table_size: usize;
    let lzw_min_code_size: u8;

    if !exceed_exact && exact_palette.is_empty() {
        palette = vec![[0, 0, 0]];
        transparent_index = 1;
        has_transparent = true;
        color_bits = 1;
        table_size = 2;
        lzw_min_code_size = 2;
        tables.indexed_stream[..total_pixels].fill(transparent_index);
    } else if !exceed_exact && exact_palette.len() <= max_opaque_colors {
        transparent_index = if has_transparent {
            exact_palette.len() as u8
        } else {
            0
        };
        let total_used = exact_palette.len() + usize::from(has_transparent);
        color_bits = compute_color_bits(total_used);
        table_size = 1usize << color_bits;
        lzw_min_code_size = color_bits.max(2);

        let idx_out = tables.indexed_stream.as_mut_ptr();
        for p in 0..total_pixels {
            let off = p << 2;
            let a = *frames_rgba.get_unchecked(off + 3);
            if a < alpha_threshold {
                *idx_out.add(p) = transparent_index;
            } else {
                let r = *frames_rgba.get_unchecked(off) as u32;
                let g = *frames_rgba.get_unchecked(off + 1) as u32;
                let b = *frames_rgba.get_unchecked(off + 2) as u32;
                let rgb = (r << 16) | (g << 8) | b;
                let tag = 0x0100_0000 | rgb;
                let mut slot = (hash_rgb24(rgb) >> 22) & EXACT_HASH_MASK;
                while *exact_keys.get_unchecked(slot) != tag {
                    slot = (slot + 1) & EXACT_HASH_MASK;
                }
                *idx_out.add(p) = *exact_vals.get_unchecked(slot);
            }
        }
        palette = exact_palette;
    } else {
        if tables.sum_r.len() < HIST_SIZE {
            tables.sum_r.resize(HIST_SIZE, 0);
            tables.sum_g.resize(HIST_SIZE, 0);
            tables.sum_b.resize(HIST_SIZE, 0);
            tables.counts.resize(HIST_SIZE, 0);
        } else {
            tables.sum_r.fill(0);
            tables.sum_g.fill(0);
            tables.sum_b.fill(0);
            tables.counts.fill(0);
        }

        let sr_ptr = tables.sum_r.as_mut_ptr();
        let sg_ptr = tables.sum_g.as_mut_ptr();
        let sb_ptr = tables.sum_b.as_mut_ptr();
        let cnt_ptr = tables.counts.as_mut_ptr();

        let mut off = 0usize;
        while off < total_bytes {
            let a = *frames_rgba.get_unchecked(off + 3);
            if a >= alpha_threshold {
                let r = *frames_rgba.get_unchecked(off) as u32;
                let g = *frames_rgba.get_unchecked(off + 1) as u32;
                let b = *frames_rgba.get_unchecked(off + 2) as u32;
                let bin_idx = (((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)) as usize;
                *sr_ptr.add(bin_idx) += r;
                *sg_ptr.add(bin_idx) += g;
                *sb_ptr.add(bin_idx) += b;
                *cnt_ptr.add(bin_idx) += 1;
            }
            off += 4;
        }

        let mut bins = Vec::with_capacity(4096);
        for i in 0..HIST_SIZE {
            let cnt = *cnt_ptr.add(i);
            if cnt == 0 {
                continue;
            }
            let c_f64 = cnt as f64;
            let sr = *sr_ptr.add(i) as u64;
            let sg = *sg_ptr.add(i) as u64;
            let sb = *sb_ptr.add(i) as u64;
            bins.push(HistogramBin {
                sum_r: sr,
                sum_g: sg,
                sum_b: sb,
                count: cnt,
                avg_r: (sr as f64) / c_f64,
                avg_g: (sg as f64) / c_f64,
                avg_b: (sb as f64) / c_f64,
            });
        }

        let mut buckets: Vec<ColorBucket> = Vec::with_capacity(max_opaque_colors);
        buckets.push(build_bucket(bins));
        while buckets.len() < max_opaque_colors {
            let mut best_idx: Option<usize> = None;
            let mut best_score = 0.0f64;
            for (i, b) in buckets.iter().enumerate() {
                if b.bins.len() > 1 && b.score > best_score {
                    best_score = b.score;
                    best_idx = Some(i);
                }
            }
            let Some(idx) = best_idx else { break };
            let target = buckets.swap_remove(idx);
            let len_after_remove = buckets.len();
            let (left, right) = split_bucket_median_cut(target);
            if idx == len_after_remove {
                buckets.push(left);
            } else {
                let displaced = core::mem::replace(&mut buckets[idx], left);
                buckets.push(displaced);
            }
            buckets.push(right);
        }

        palette = buckets
            .iter()
            .map(|bucket| {
                let mut r = 0u64;
                let mut g = 0u64;
                let mut b = 0u64;
                for bin in &bucket.bins {
                    r += bin.sum_r;
                    g += bin.sum_g;
                    b += bin.sum_b;
                }
                let denom = bucket.total_count.max(1) as f64;
                [
                    ((r as f64 / denom).round() as i32).clamp(0, 255) as u8,
                    ((g as f64 / denom).round() as i32).clamp(0, 255) as u8,
                    ((b as f64 / denom).round() as i32).clamp(0, 255) as u8,
                ]
            })
            .collect();

        transparent_index = if has_transparent {
            palette.len() as u8
        } else {
            0
        };
        let total_used = palette.len() + usize::from(has_transparent);
        color_bits = compute_color_bits(total_used);
        table_size = 1usize << color_bits;
        lzw_min_code_size = color_bits.max(2);

        let pal_len = palette.len();
        let mut pal_r = [4096i16; 256];
        let mut pal_g = [4096i16; 256];
        let mut pal_b = [4096i16; 256];
        for i in 0..pal_len {
            pal_r[i] = palette[i][0] as i16;
            pal_g[i] = palette[i][1] as i16;
            pal_b[i] = palette[i][2] as i16;
        }
        let chunks8 = (pal_len + 7) >> 3;

        if tables.memo_keys.len() < MEMO_HASH_SIZE {
            tables.memo_keys.resize(MEMO_HASH_SIZE, 0);
            tables.memo_vals.resize(MEMO_HASH_SIZE, 0);
        } else {
            tables.memo_keys.fill(0);
        }

        let mk_ptr = tables.memo_keys.as_mut_ptr();
        let mv_ptr = tables.memo_vals.as_mut_ptr();
        let idx_out = tables.indexed_stream.as_mut_ptr();

        let mut last_rgb = u32::MAX;
        let mut last_idx = 0u8;

        for p in 0..total_pixels {
            let off = p << 2;
            let a = *frames_rgba.get_unchecked(off + 3);
            if a < alpha_threshold {
                *idx_out.add(p) = transparent_index;
            } else {
                let r = *frames_rgba.get_unchecked(off);
                let g = *frames_rgba.get_unchecked(off + 1);
                let b = *frames_rgba.get_unchecked(off + 2);
                let rgb = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
                if rgb == last_rgb {
                    *idx_out.add(p) = last_idx;
                } else {
                    let tag = 0x0100_0000 | rgb;
                    let slot = (hash_rgb24(rgb) >> 16) & MEMO_HASH_MASK;
                    let idx = if *mk_ptr.add(slot) == tag {
                        *mv_ptr.add(slot)
                    } else {
                        let best = find_nearest_simd(
                            r as i16,
                            g as i16,
                            b as i16,
                            &pal_r,
                            &pal_g,
                            &pal_b,
                            chunks8,
                        );
                        *mk_ptr.add(slot) = tag;
                        *mv_ptr.add(slot) = best;
                        best
                    };
                    last_rgb = rgb;
                    last_idx = idx;
                    *idx_out.add(p) = idx;
                }
            }
        }
    }

    let disposal: u8 = if disposal_override >= 0 {
        disposal_override.clamp(0, 7) as u8
    } else if has_transparent {
        2
    } else {
        1
    };

    out.clear();
    out.reserve(16384.max(frame_count * 1024));

    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    let packed_lsd = 0x80u8 | (7u8 << 4) | ((color_bits - 1) & 0x07);
    out.push(packed_lsd);
    out.push(if has_transparent { transparent_index } else { 0 });
    out.push(0);

    for &[r, g, b] in &palette {
        out.push(r);
        out.push(g);
        out.push(b);
    }
    if table_size > palette.len() {
        out.resize(out.len() + (table_size - palette.len()) * 3, 0);
    }

    if frame_count > 1 && loop_count >= 0 {
        let clamped_loop = (loop_count.clamp(0, 65535)) as u16;
        out.extend_from_slice(&[0x21, 0xff, 0x0b]);
        out.extend_from_slice(b"NETSCAPE2.0");
        out.extend_from_slice(&[0x03, 0x01]);
        out.extend_from_slice(&clamped_loop.to_le_bytes());
        out.push(0x00);
    }

    for (i, &delay_cs) in delays_cs.iter().enumerate() {
        out.extend_from_slice(&[0x21, 0xf9, 0x04]);
        let gce_packed = ((disposal & 0x07) << 2) | u8::from(has_transparent);
        out.push(gce_packed);
        out.extend_from_slice(&delay_cs.to_le_bytes());
        out.push(if has_transparent { transparent_index } else { 0 });
        out.push(0x00);

        out.push(0x2c);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.push(0x00);

        out.push(lzw_min_code_size);
        let start = i * pixel_count;
        let end = start + pixel_count;
        // Safety: `indexed_stream[start..end]` is only read while `lzw_stamp`/`lzw_code` are mutated.
        let frame_slice = core::slice::from_raw_parts(tables.indexed_stream.as_ptr().add(start), end - start);
        write_lzw_image_data_fast(out, frame_slice, lzw_min_code_size, tables);
    }

    out.push(0x3b);
}

pub unsafe fn encode_atlas_to_gif(
    atlas_rgba: &[u8],
    atlas_w: usize,
    out_w: u16,
    out_h: u16,
    sprite_rects: &[i32],
    delays_cs: &[u16],
    alpha_threshold: u8,
    max_colors: usize,
    loop_count: i32,
    disposal_override: i32,
    frames_scratch: &mut Vec<u8>,
    tables: &mut Ani2GifTables,
    out: &mut Vec<u8>,
) {
    let frame_count = delays_cs.len();
    let frame_bytes = (out_w as usize) * (out_h as usize) * 4;
    let total_bytes = frame_count * frame_bytes;
    frames_scratch.clear();
    frames_scratch.resize(total_bytes, 0u8);

    let out_w_usize = out_w as usize;
    for f in 0..frame_count {
        let base = f * 6;
        let src_x0 = sprite_rects[base] as usize;
        let src_y0 = sprite_rects[base + 1] as usize;
        let dst_x0 = sprite_rects[base + 2] as usize;
        let dst_y0 = sprite_rects[base + 3] as usize;
        let copy_w = sprite_rects[base + 4];
        let copy_h = sprite_rects[base + 5];

        if copy_w > 0 && copy_h > 0 {
            let cw = copy_w as usize;
            let ch = copy_h as usize;
            let row_bytes = cw * 4;
            let frame_base = f * frame_bytes;
            for row in 0..ch {
                let src_start = ((src_y0 + row) * atlas_w + src_x0) * 4;
                let dst_start = frame_base + ((dst_y0 + row) * out_w_usize + dst_x0) * 4;
                core::ptr::copy_nonoverlapping(
                    atlas_rgba.as_ptr().add(src_start),
                    frames_scratch.as_mut_ptr().add(dst_start),
                    row_bytes,
                );
            }
        }
    }

    encode_rgba_frames_to_gif(
        frames_scratch,
        out_w,
        out_h,
        delays_cs,
        alpha_threshold,
        max_colors,
        loop_count,
        disposal_override,
        tables,
        out,
    );
}
