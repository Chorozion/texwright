//! Byte work moved out of TypeScript: CFF outlines, glyph bounds and font subsetting.
//!
//! Each function gives exactly what its TypeScript twin gives, or `Err(Odd)` for a font it
//! will not vouch for. The caller then runs the TypeScript, which has the messages people read.
//! Nothing here reads files, talks to the network or keeps state between calls.
//!
//! @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)

pub mod cff;
pub mod exports;
pub mod subset;

/// The font is damaged or unusual: use the other implementation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Odd;

pub type Res<T> = Result<T, Odd>;

/// Big-endian reads that refuse to leave the table.
#[derive(Clone, Copy)]
pub struct Bytes<'a>(pub &'a [u8]);

impl<'a> Bytes<'a> {
    #[inline]
    pub fn u8(self, p: usize) -> Res<u8> {
        self.0.get(p).copied().ok_or(Odd)
    }
    #[inline]
    pub fn u16(self, p: usize) -> Res<u16> {
        let b = self.0.get(p..).and_then(|s| s.get(..2)).ok_or(Odd)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    /// An unsigned number of 1 to 4 bytes.
    #[inline]
    pub fn uint(self, p: usize, size: usize) -> Res<usize> {
        let b = self.0.get(p..).and_then(|s| s.get(..size)).ok_or(Odd)?;
        Ok(b.iter().fold(0usize, |v, &x| v << 8 | x as usize))
    }
    #[inline]
    pub fn i32(self, p: usize) -> Res<i32> {
        Ok(self.uint(p, 4)? as u32 as i32)
    }
    /// The bytes [a, b).
    #[inline]
    pub fn slice(self, a: usize, b: usize) -> Res<&'a [u8]> {
        self.0.get(a..b).ok_or(Odd)
    }
}

/// Added to a subroutine number in a charstring to get its index.
pub fn subr_bias(count: usize) -> i64 {
    if count < 1240 {
        107
    } else if count < 33900 {
        1131
    } else {
        32768
    }
}
