//! What JavaScript calls: numbers in, numbers out, and longer results left where it can read them.
//!
//! sx!: the only unsafe code in the crate. JavaScript passes back pointers it got from
//! `tw_alloc` and handles it got from `tw_cff_open`, with the lengths it was given.
//! WebAssembly keeps any mistake inside this module's own memory.
//!
//! @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)

use crate::{cff::Outlines, subset::subset_cff};
use std::cell::RefCell;

/// A font table with what was read from it.
pub struct Table {
    bytes: Vec<u8>,
    outlines: Option<Outlines>,
}

thread_local! {
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static NUMBERS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

/// Leaves numbers for JavaScript to read; gives how many.
fn numbers(v: &[f64]) -> i32 {
    NUMBERS.with_borrow_mut(|o| {
        o.clear();
        o.extend_from_slice(v);
    });
    v.len() as i32
}

/// Where the numbers of the last bounds or outline start.
#[no_mangle]
pub extern "C" fn tw_numbers() -> *const f64 {
    NUMBERS.with_borrow(|o| o.as_ptr())
}

/// Where the last subset starts.
#[no_mangle]
pub extern "C" fn tw_out() -> *const u8 {
    OUT.with_borrow(|o| o.as_ptr())
}

/// Memory for `len` bytes, to be filled and handed to one of the calls below, which frees it.
#[no_mangle]
pub extern "C" fn tw_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Takes back memory from `tw_alloc`.
///
/// # Safety
/// `ptr` and `len` must be from one `tw_alloc` call, used once.
unsafe fn taken(ptr: *mut u8, len: usize) -> Vec<u8> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) }.into_vec()
}

/// Keeps a CFF table and reads its layout. The handle is always valid; see `tw_cff_glyphs`.
///
/// # Safety
/// `ptr` and `len` must be from one `tw_alloc` call, used once.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_open(ptr: *mut u8, len: usize, cff2: i32, units_per_em: f64) -> *mut Table {
    let bytes = unsafe { taken(ptr, len) };
    let outlines = Outlines::read(&bytes, cff2 != 0, units_per_em).ok();
    Box::into_raw(Box::new(Table { bytes, outlines }))
}

/// # Safety
/// `t` must be a handle from `tw_cff_open`, not used again.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_close(t: *mut Table) {
    drop(unsafe { Box::from_raw(t) });
}

/// How many glyphs the table has, or -1 when its outlines are for the TypeScript to read.
///
/// # Safety
/// `t` must be an open handle.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_glyphs(t: *const Table) -> i32 {
    unsafe { &*t }.outlines.as_ref().map_or(-1, |o| o.glyph_count() as i32)
}

/// Bounds: 4 numbers at `tw_numbers`, 0 when the glyph draws nothing, -1 for the TypeScript.
///
/// # Safety
/// `t` must be an open handle.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_bounds(t: *const Table, gid: u32) -> i32 {
    let t = unsafe { &*t };
    match t.outlines.as_ref().map(|o| o.bounds(&t.bytes, gid as usize)) {
        Some(Ok(Some(b))) => numbers(&b),
        Some(Ok(None)) => 0,
        _ => -1,
    }
}

/// An outline as numbers at `tw_numbers` (see `PathOf`): how many, or -1 for the TypeScript.
///
/// # Safety
/// `t` must be an open handle.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_outline(t: *const Table, gid: u32) -> i32 {
    let t = unsafe { &*t };
    match t.outlines.as_ref().map(|o| o.outline(&t.bytes, gid as usize)) {
        Some(Ok(v)) => numbers(&v),
        _ => -1,
    }
}

/// The table cut down to the glyph ids at `ids` (little-endian u32s): its length, with
/// the bytes at `tw_out`, or -1 for the TypeScript.
///
/// # Safety
/// `t` must be an open handle; `ids` and `len` from one `tw_alloc` call, used once.
#[no_mangle]
pub unsafe extern "C" fn tw_cff_subset(t: *const Table, ids: *mut u8, len: usize) -> i32 {
    let (t, ids) = unsafe { (&*t, taken(ids, len)) };
    let ids: Vec<u32> = ids.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    match subset_cff(&t.bytes, &ids) {
        Ok(v) => {
            let n = v.len() as i32;
            OUT.set(v);
            n
        }
        Err(_) => -1,
    }
}
