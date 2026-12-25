mod ani2gif;
mod base64;
mod lanczos;

use std::cell::UnsafeCell;

struct ScratchPool {
    input_buf: Vec<u8>,
    output_buf: Vec<u8>,
    aux_u16: Vec<u16>,
    aux_i32: Vec<i32>,
    frames_scratch: Vec<u8>,
    lanczos_buf: Vec<u8>,
    gif_tables: ani2gif::Ani2GifTables,
}

struct SyncScratch(UnsafeCell<ScratchPool>);
unsafe impl Sync for SyncScratch {}

static SCRATCH: SyncScratch = SyncScratch(UnsafeCell::new(ScratchPool {
    input_buf: Vec::new(),
    output_buf: Vec::new(),
    aux_u16: Vec::new(),
    aux_i32: Vec::new(),
    frames_scratch: Vec::new(),
    lanczos_buf: Vec::new(),
    gif_tables: ani2gif::Ani2GifTables::new(),
}));

#[inline(always)]
unsafe fn pool() -> &'static mut ScratchPool {
    &mut *SCRATCH.0.get()
}

/// Ensures `input_buf` has at least `len` bytes capacity and returns its raw pointer in WASM linear memory.
#[no_mangle]
pub unsafe extern "C" fn ensure_input_buf(len: usize) -> *mut u8 {
    let p = pool();
    if p.input_buf.len() < len {
        p.input_buf.resize(len, 0);
    }
    p.input_buf.as_mut_ptr()
}

/// Ensures `output_buf` has at least `len` bytes capacity and returns its raw pointer in WASM linear memory.
#[no_mangle]
pub unsafe extern "C" fn ensure_output_buf(len: usize) -> *mut u8 {
    let p = pool();
    if p.output_buf.len() < len {
        p.output_buf.resize(len, 0);
    }
    p.output_buf.as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn get_output_ptr() -> *const u8 {
    pool().output_buf.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn get_output_len() -> usize {
    pool().output_buf.len()
}

#[no_mangle]
pub unsafe extern "C" fn ensure_aux_u16(count: usize) -> *mut u16 {
    let p = pool();
    if p.aux_u16.len() < count {
        p.aux_u16.resize(count, 0);
    }
    p.aux_u16.as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn ensure_aux_i32(count: usize) -> *mut i32 {
    let p = pool();
    if p.aux_i32.len() < count {
        p.aux_i32.resize(count, 0);
    }
    p.aux_i32.as_mut_ptr()
}

/// Ensures dedicated Lanczos workspace buffer of `byte_len` (8-byte aligned) and returns its base pointer.
#[no_mangle]
pub unsafe extern "C" fn ensure_lanczos_workspace(byte_len: usize) -> *mut u8 {
    let p = pool();
    let padded = (byte_len + 15) & !15;
    if p.lanczos_buf.len() < padded + 16 {
        p.lanczos_buf.resize(padded + 16, 0);
    }
    let raw = p.lanczos_buf.as_mut_ptr() as usize;
    let aligned = (raw + 15) & !15;
    aligned as *mut u8
}

/// Releases oversized transient buffers back to compact baseline capacity after huge jobs.
#[no_mangle]
pub unsafe extern "C" fn trim_scratch_memory(max_keep_bytes: usize) {
    let p = pool();
    if p.input_buf.capacity() > max_keep_bytes {
        p.input_buf = Vec::new();
    }
    if p.output_buf.capacity() > max_keep_bytes {
        p.output_buf = Vec::new();
    }
    if p.frames_scratch.capacity() > max_keep_bytes {
        p.frames_scratch = Vec::new();
    }
    if p.gif_tables.indexed_stream.capacity() > max_keep_bytes {
        p.gif_tables.indexed_stream = Vec::new();
    }
}

/// Encodes `src_len` bytes from `input_buf` into `output_buf` as RFC 4648 Base64 using SIMD128,
/// returning the number of Base64 ASCII bytes written.
#[no_mangle]
pub unsafe extern "C" fn base64_encode_scratch(src_len: usize) -> usize {
    let out_len = ((src_len + 2) / 3) * 4;
    let p = pool();
    if p.output_buf.len() < out_len + 16 {
        p.output_buf.resize(out_len + 16, 0);
    }
    if p.input_buf.len() < src_len + 16 {
        p.input_buf.resize(src_len + 16, 0);
    }
    base64::encode_base64_simd(p.input_buf.as_ptr(), src_len, p.output_buf.as_mut_ptr())
}

/// Encodes `frame_count` contiguous RGBA frames already placed in `input_buf` (with `delays_cs` in `aux_u16`)
/// into a complete GIF89a file in `output_buf`, returning the GIF byte length.
#[no_mangle]
pub unsafe extern "C" fn ani2gif_encode_frames(
    width: u32,
    height: u32,
    frame_count: usize,
    alpha_threshold: u32,
    max_colors: usize,
    loop_count: i32,
    disposal_override: i32,
) -> usize {
    let p = pool();
    let total_rgba = (width as usize) * (height as usize) * 4 * frame_count;
    let frames_slice = &p.input_buf[..total_rgba];
    let delays_slice = &p.aux_u16[..frame_count];
    ani2gif::encode_rgba_frames_to_gif(
        frames_slice,
        width as u16,
        height as u16,
        delays_slice,
        alpha_threshold as u8,
        max_colors,
        loop_count,
        disposal_override,
        &mut p.gif_tables,
        &mut p.output_buf,
    );
    p.output_buf.len()
}

/// Crops `frame_count` sprites from `atlas_rgba` in `input_buf` (sprite rects in `aux_i32`, delays in `aux_u16`)
/// and encodes into a complete GIF89a file in `output_buf`, returning the GIF byte length.
#[no_mangle]
pub unsafe extern "C" fn ani2gif_encode_atlas(
    atlas_w: usize,
    atlas_h: usize,
    out_w: u32,
    out_h: u32,
    frame_count: usize,
    alpha_threshold: u32,
    max_colors: usize,
    loop_count: i32,
    disposal_override: i32,
) -> usize {
    let p = pool();
    let atlas_bytes = atlas_w * atlas_h * 4;
    let atlas_slice = &p.input_buf[..atlas_bytes];
    let rects_slice = &p.aux_i32[..frame_count * 6];
    let delays_slice = &p.aux_u16[..frame_count];
    ani2gif::encode_atlas_to_gif(
        atlas_slice,
        atlas_w,
        out_w as u16,
        out_h as u16,
        rects_slice,
        delays_slice,
        alpha_threshold as u8,
        max_colors,
        loop_count,
        disposal_override,
        &mut p.frames_scratch,
        &mut p.gif_tables,
        &mut p.output_buf,
    );
    p.output_buf.len()
}

// Separable Q14 Lanczos / Cubic SIMD128 exports
#[no_mangle]
pub unsafe extern "C" fn horizOpaque(
    src_row_ptr: *const u8,
    x_off_ptr: *const i32,
    x_cnt_ptr: *const i32,
    x_idx_ptr: *const i32,
    x_w_ptr: *const i16,
    dst_ring_ptr: *mut i32,
    out_w: usize,
) {
    lanczos::horiz_opaque(
        src_row_ptr,
        x_off_ptr,
        x_cnt_ptr,
        x_idx_ptr,
        x_w_ptr,
        dst_ring_ptr,
        out_w,
    );
}

#[no_mangle]
pub unsafe extern "C" fn horizPremul(
    src_row_ptr: *const u8,
    x_off_ptr: *const i32,
    x_cnt_ptr: *const i32,
    x_idx_ptr: *const i32,
    x_w_ptr: *const i16,
    dst_ring_ptr: *mut i32,
    out_w: usize,
) {
    lanczos::horiz_premul(
        src_row_ptr,
        x_off_ptr,
        x_cnt_ptr,
        x_idx_ptr,
        x_w_ptr,
        dst_ring_ptr,
        out_w,
    );
}

#[no_mangle]
pub unsafe extern "C" fn vacc(
    acc_ptr: *mut i32,
    ring_row_ptr: *const i32,
    wy: i32,
    out_w: usize,
    init_bias: i32,
) {
    lanczos::vacc(acc_ptr, ring_row_ptr, wy, out_w, init_bias);
}

#[no_mangle]
pub unsafe extern "C" fn packOpaque(acc_ptr: *const i32, dst_row_ptr: *mut u8, out_w: usize) {
    lanczos::pack_opaque(acc_ptr, dst_row_ptr, out_w);
}
