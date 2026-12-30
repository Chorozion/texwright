//! CFF and CFF2 glyph bounds and outlines: the twin of src/font/cff.ts.
//!
//! Runs Type 2 charstrings with the same arithmetic, in the same order, so the numbers are the
//! same to the last bit. An operator budget and a depth limit keep a hostile font from looping.
//!
//! @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)

use crate::{subr_bias, Bytes, Odd, Res};

const MAX_OPS: u32 = 200_000;
const MAX_DEPTH: u32 = 10;

/// An INDEX: `count` items, each a byte range of the table.
#[derive(Clone, Copy, Default)]
struct Index {
    count: usize,
    end: usize,
    size: usize,
    offsets: usize,
    base: usize,
}

impl Index {
    fn read(r: Bytes, off: usize, cff2: bool) -> Res<Index> {
        let head = if cff2 { 4 } else { 2 };
        let count = r.uint(off, head)?;
        if count == 0 {
            return Ok(Index { end: off + head, ..Default::default() });
        }
        let size = r.u8(off + head)? as usize;
        if !(1..=4).contains(&size) {
            return Err(Odd);
        }
        let offsets = off + head + 1;
        let base = offsets + (count + 1) * size - 1;
        let last = r.uint(offsets + count * size, size)?;
        if last < 1 || base + last > r.0.len() {
            return Err(Odd);
        }
        Ok(Index { count, end: base + last, size, offsets, base })
    }

    #[inline]
    fn range(&self, r: Bytes, i: usize) -> Res<(usize, usize)> {
        if i >= self.count {
            return Err(Odd);
        }
        let a = r.uint(self.offsets + i * self.size, self.size)?;
        let b = r.uint(self.offsets + (i + 1) * self.size, self.size)?;
        if a < 1 || b < a || self.base + b > r.0.len() {
            return Err(Odd);
        }
        Ok((self.base + a, self.base + b))
    }

    /// The item a charstring calls: its operand plus the bias.
    #[inline]
    fn called(&self, r: Bytes, v: f64) -> Res<(usize, usize)> {
        let i = v + subr_bias(self.count) as f64;
        if i < 0.0 || i.fract() != 0.0 || i >= self.count as f64 {
            return Err(Odd);
        }
        self.range(r, i as usize)
    }
}

/// Operators with their operands; escaped operators are numbered 1200 + second byte.
struct Dict(Vec<(u16, Vec<f64>)>);

impl Dict {
    /// The last entry wins, as in the TypeScript's map.
    fn get(&self, op: u16) -> Option<&[f64]> {
        self.0.iter().rev().find(|e| e.0 == op).map(|e| e.1.as_slice())
    }
    fn first(&self, op: u16) -> Option<f64> {
        self.get(op)?.first().copied()
    }
    /// A first operand that is a position in the table.
    fn at(&self, op: u16) -> Res<Option<usize>> {
        self.first(op).map(position).transpose()
    }
}

fn position(v: f64) -> Res<usize> {
    if v >= 0.0 && v.fract() == 0.0 && v <= u32::MAX as f64 { Ok(v as usize) } else { Err(Odd) }
}

fn read_dict(r: Bytes, start: usize, end: usize) -> Res<Dict> {
    let (mut out, mut operands, mut p) = (vec![], vec![], start);
    while p < end {
        let b0 = r.u8(p)?;
        match b0 {
            23 => {
                operands.pop();
                p += 1;
            }
            0..=27 => {
                let mut op = b0 as u16;
                p += 1;
                if b0 == 12 {
                    op = 1200 + r.u8(p)? as u16;
                    p += 1;
                }
                out.push((op, std::mem::take(&mut operands)));
            }
            28 => {
                operands.push(r.u16(p + 1)? as i16 as f64);
                p += 3;
            }
            29 => {
                operands.push(r.i32(p + 1)? as f64);
                p += 5;
            }
            30 => {
                let mut s = String::new();
                p += 1;
                'number: loop {
                    let b = r.u8(p)?;
                    p += 1;
                    for nib in [b >> 4, b & 15] {
                        match nib {
                            0..=9 => s.push((b'0' + nib) as char),
                            10 => s.push('.'),
                            11 => s.push('E'),
                            12 => s.push_str("E-"),
                            14 => s.push('-'),
                            15 => break 'number,
                            _ => return Err(Odd),
                        }
                    }
                }
                let v: f64 = s.parse().map_err(|_| Odd)?;
                operands.push(if v.is_finite() { v } else { 0.0 });
            }
            32..=246 => {
                operands.push(b0 as f64 - 139.0);
                p += 1;
            }
            247..=250 => {
                operands.push((b0 as f64 - 247.0) * 256.0 + r.u8(p + 1)? as f64 + 108.0);
                p += 2;
            }
            251..=254 => {
                operands.push(-(b0 as f64 - 251.0) * 256.0 - r.u8(p + 1)? as f64 - 108.0);
                p += 2;
            }
            _ => return Err(Odd),
        }
        if operands.len() > 513 {
            return Err(Odd);
        }
    }
    Ok(Dict(out))
}

/// Takes what a charstring draws, in charstring units. `start` comes only once something is
/// drawn from a point, so a bare moveto adds nothing.
trait Sink {
    fn start(&mut self, x: f64, y: f64);
    fn line(&mut self, x: f64, y: f64);
    fn curve(&mut self, p: [f64; 8]);
}

struct BoxOf {
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
}

impl BoxOf {
    #[inline]
    fn add(&mut self, x: f64, y: f64) {
        if x < self.x0 {
            self.x0 = x;
        }
        if x > self.x1 {
            self.x1 = x;
        }
        if y < self.y0 {
            self.y0 = y;
        }
        if y > self.y1 {
            self.y1 = y;
        }
    }
}

impl Sink for BoxOf {
    fn start(&mut self, x: f64, y: f64) {
        self.add(x, y);
    }
    fn line(&mut self, x: f64, y: f64) {
        self.add(x, y);
    }
    fn curve(&mut self, [x0, y0, x1, y1, x2, y2, x3, y3]: [f64; 8]) {
        self.add(x3, y3);
        for t in extremes(x0, x1, x2, x3).into_iter().flatten() {
            self.add(bezier(x0, x1, x2, x3, t), y3);
        }
        for t in extremes(y0, y1, y2, y3).into_iter().flatten() {
            self.add(x3, bezier(y0, y1, y2, y3, t));
        }
    }
}

fn bezier(p0: f64, p1: f64, p2: f64, p3: f64, t: f64) -> f64 {
    let u = 1.0 - t;
    u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3
}

/// Parameters in (0, 1) where a cubic's derivative is zero.
fn extremes(p0: f64, p1: f64, p2: f64, p3: f64) -> [Option<f64>; 2] {
    let (lo, hi) = (p0.min(p3), p0.max(p3));
    if p1 >= lo && p1 <= hi && p2 >= lo && p2 <= hi {
        return [None, None];
    }
    let a = -p0 + 3.0 * p1 - 3.0 * p2 + p3;
    let b = 2.0 * (p0 - 2.0 * p1 + p2);
    let c = p1 - p0;
    let inside = |t: f64| (t > 0.0 && t < 1.0).then_some(t);
    if a.abs() < 1e-12 {
        return [if b.abs() > 1e-12 { inside(-c / b) } else { None }, None];
    }
    let d = b * b - 4.0 * a * c;
    if d < 0.0 {
        return [None, None];
    }
    let s = d.sqrt();
    [inside((-b + s) / (2.0 * a)), inside((-b - s) / (2.0 * a))]
}

/// Path commands as numbers: 0 x y (move), 1 x y (line), 2 and six numbers (curve), 3 (close).
struct PathOf {
    sx: f64,
    sy: f64,
    out: Vec<f64>,
}

impl Sink for PathOf {
    fn start(&mut self, x: f64, y: f64) {
        if !self.out.is_empty() {
            self.out.push(3.0);
        }
        self.out.extend([0.0, x * self.sx, y * self.sy]);
    }
    fn line(&mut self, x: f64, y: f64) {
        self.out.extend([1.0, x * self.sx, y * self.sy]);
    }
    fn curve(&mut self, p: [f64; 8]) {
        self.out.extend([2.0, p[2] * self.sx, p[3] * self.sy, p[4] * self.sx, p[5] * self.sy, p[6] * self.sx, p[7] * self.sy]);
    }
}

#[derive(Clone, Copy, Default)]
struct Private {
    subrs: Option<Index>,
    vsindex: f64,
}

#[derive(Clone, Copy)]
enum FdSelect {
    One,
    Flat(usize),
    Ranges { at: usize, n: usize, wide: bool },
}

/// A parsed CFF or CFF2 table. The bytes are passed to every call and must be the same ones.
pub struct Outlines {
    cff2: bool,
    chars: Index,
    gsubrs: Index,
    privates: Vec<Private>,
    select: FdSelect,
    regions: Vec<u16>,
    sx: f64,
    sy: f64,
}

impl Outlines {
    pub fn read(data: &[u8], cff2: bool, units_per_em: f64) -> Res<Outlines> {
        let r = Bytes(data);
        if data.len() < 4 || r.u8(0)? != if cff2 { 2 } else { 1 } {
            return Err(Odd);
        }
        let head = r.u8(2)? as usize;
        let (top, gsubrs);
        if cff2 {
            let after = head + r.u16(3)? as usize;
            r.slice(head, after)?;
            top = read_dict(r, head, after)?;
            gsubrs = Index::read(r, after, true)?;
        } else {
            let names = Index::read(r, head, false)?;
            let tops = Index::read(r, names.end, false)?;
            let (a, b) = tops.range(r, 0)?;
            top = read_dict(r, a, b)?;
            gsubrs = Index::read(r, Index::read(r, tops.end, false)?.end, false)?;
        }
        if top.first(1206).is_some_and(|v| v != 2.0) {
            return Err(Odd);
        }
        let chars = Index::read(r, top.at(17)?.ok_or(Odd)?, cff2)?;
        let scale = |i: usize| match top.get(1207) {
            Some(m) if m.len() >= 4 && m[i] != 0.0 => m[i] * units_per_em,
            _ => 1.0,
        };
        let (sx, sy) = (scale(0), scale(3));
        let mut privates = vec![];
        let mut select = FdSelect::One;
        if let Some(at) = top.at(1236)? {
            let fds = Index::read(r, at, cff2)?;
            for i in 0..fds.count.min(256) {
                let (a, b) = fds.range(r, i)?;
                privates.push(read_private(r, &read_dict(r, a, b)?, cff2)?);
            }
            match top.at(1237)? {
                Some(at) => select = read_select(r, at, chars.count)?,
                None if cff2 && privates.len() == 1 => {}
                None => return Err(Odd),
            }
        } else if cff2 {
            return Err(Odd);
        } else {
            privates.push(read_private(r, &top, false)?);
        }
        let mut regions = vec![];
        if let (true, Some(at)) = (cff2, top.at(24)?) {
            let store = at + 2;
            if r.u16(store)? == 1 {
                for i in 0..r.u16(store + 6)? as usize {
                    regions.push(r.u16(store + r.uint(store + 8 + 4 * i, 4)? + 4)?);
                }
            }
        }
        Ok(Outlines { cff2, chars, gsubrs, privates, select, regions, sx, sy })
    }

    pub fn glyph_count(&self) -> usize {
        self.chars.count
    }

    /// Outline bounds [xMin, yMin, xMax, yMax] in font units; None when the glyph draws nothing.
    pub fn bounds(&self, data: &[u8], gid: usize) -> Res<Option<[f64; 4]>> {
        let mut b = BoxOf { x0: f64::INFINITY, y0: f64::INFINITY, x1: f64::NEG_INFINITY, y1: f64::NEG_INFINITY };
        self.draw(Bytes(data), gid, &mut b)?;
        if b.x0 == f64::INFINITY {
            return Ok(None);
        }
        Ok(Some([(b.x0 * self.sx).floor(), (b.y0 * self.sy).floor(), (b.x1 * self.sx).ceil(), (b.y1 * self.sy).ceil()]))
    }

    /// The glyph's outline in font units, every contour closed (see PathOf for the numbers).
    pub fn outline(&self, data: &[u8], gid: usize) -> Res<Vec<f64>> {
        let mut p = PathOf { sx: self.sx, sy: self.sy, out: vec![] };
        self.draw(Bytes(data), gid, &mut p)?;
        if !p.out.is_empty() {
            p.out.push(3.0);
        }
        Ok(p.out)
    }

    fn fd(&self, r: Bytes, gid: usize) -> Res<usize> {
        match self.select {
            FdSelect::One => Ok(0),
            FdSelect::Flat(at) => Ok(r.u8(at + gid)? as usize),
            FdSelect::Ranges { at, n, wide } => {
                let (size, num) = if wide { (6, 4) } else { (3, 2) };
                let (mut lo, mut hi) = (0, n);
                while lo < hi {
                    let mid = (lo + hi - 1) / 2;
                    if gid < r.uint(at + size * mid, num)? {
                        hi = mid;
                    } else if gid >= r.uint(at + size * (mid + 1), num)? {
                        lo = mid + 1;
                    } else {
                        return r.uint(at + size * mid + num, size - num);
                    }
                }
                Ok(0)
            }
        }
    }

    fn draw<S: Sink>(&self, r: Bytes, gid: usize, sink: &mut S) -> Res<()> {
        if gid >= self.chars.count {
            return Ok(());
        }
        let private = *self.privates.get(self.fd(r, gid)?).ok_or(Odd)?;
        let max = if self.cff2 { 513 } else { 48 };
        let mut m = Machine {
            r,
            font: self,
            local: private.subrs,
            vsindex: private.vsindex,
            sink,
            stack: Stack { v: vec![0.0; max], n: 0, max },
            transient: [0.0; 32],
            stems: 0,
            width_done: self.cff2,
            x: 0.0,
            y: 0.0,
            open: false,
            ops: 0,
        };
        let (a, b) = self.chars.range(r, gid)?;
        m.run(a, b, 0)?;
        Ok(())
    }
}

fn read_private(r: Bytes, dict: &Dict, cff2: bool) -> Res<Private> {
    let Some([size, offset, ..]) = dict.get(18) else { return Ok(Private::default()) };
    let (size, offset) = (position(*size)?, position(*offset)?);
    r.slice(offset, offset + size)?;
    let d = read_dict(r, offset, offset + size)?;
    let subrs = match d.first(19) {
        Some(v) if v > 0.0 => Some(Index::read(r, offset + position(v)?, cff2)?),
        _ => None,
    };
    Ok(Private { subrs, vsindex: d.first(22).unwrap_or(0.0) })
}

fn read_select(r: Bytes, at: usize, glyphs: usize) -> Res<FdSelect> {
    let format = r.u8(at)?;
    match format {
        0 => {
            r.slice(at + 1, at + 1 + glyphs)?;
            Ok(FdSelect::Flat(at + 1))
        }
        3 | 4 => {
            let wide = format == 4;
            let num = if wide { 4 } else { 2 };
            let n = r.uint(at + 1, num)?;
            let first = at + 1 + num;
            r.slice(first, first + n * if wide { 6 } else { 3 } + num)?;
            Ok(FdSelect::Ranges { at: first, n, wide })
        }
        _ => Err(Odd),
    }
}

/// The operand stack, with the size limit of the format.
struct Stack {
    v: Vec<f64>,
    n: usize,
    max: usize,
}

impl Stack {
    #[inline]
    fn push(&mut self, v: f64) -> Res<()> {
        // sx: past 2^31 the TypeScript's integer conversions wrap; no real font gets there.
        if self.n >= self.max || !(v.abs() < 2147483648.0) {
            return Err(Odd);
        }
        self.v[self.n] = v;
        self.n += 1;
        Ok(())
    }
    #[inline]
    fn pop(&mut self) -> Res<f64> {
        self.n = self.n.checked_sub(1).ok_or(Odd)?;
        Ok(self.v[self.n])
    }
    fn all(&self) -> &[f64] {
        &self.v[..self.n]
    }
    /// The first N operands, when there are that many.
    fn first<const N: usize>(&self) -> Res<[f64; N]> {
        self.all().first_chunk::<N>().copied().ok_or(Odd)
    }
}

struct Machine<'a, S: Sink> {
    r: Bytes<'a>,
    font: &'a Outlines,
    local: Option<Index>,
    vsindex: f64,
    sink: &'a mut S,
    stack: Stack,
    transient: [f64; 32],
    stems: usize,
    width_done: bool,
    x: f64,
    y: f64,
    open: bool,
    ops: u32,
}

impl<S: Sink> Machine<'_, S> {
    /// Drops a leading width operand when the count says there is one.
    fn width(&mut self, has: bool) {
        if !self.width_done {
            self.width_done = true;
            if has {
                self.stack.v.copy_within(1..self.stack.n, 0);
                self.stack.n -= 1;
            }
        }
    }
    fn hints(&mut self) {
        self.width(self.stack.n % 2 == 1);
        self.stems += self.stack.n >> 1;
        self.stack.n = 0;
    }
    fn start(&mut self) {
        if !self.open {
            self.sink.start(self.x, self.y);
            self.open = true;
        }
    }
    fn move_to(&mut self, dx: f64, dy: f64) {
        self.x += dx;
        self.y += dy;
        self.open = false;
        self.stack.n = 0;
    }
    #[inline]
    fn line(&mut self, dx: f64, dy: f64) {
        self.start();
        self.x += dx;
        self.y += dy;
        self.sink.line(self.x, self.y);
    }
    #[inline]
    fn curve(&mut self, d: [f64; 6]) {
        self.start();
        let (x1, y1) = (self.x + d[0], self.y + d[1]);
        let (x2, y2) = (x1 + d[2], y1 + d[3]);
        let (x3, y3) = (x2 + d[4], y2 + d[5]);
        self.sink.curve([self.x, self.y, x1, y1, x2, y2, x3, y3]);
        self.x = x3;
        self.y = y3;
    }

    /// Runs one charstring; true at endchar.
    fn run(&mut self, start: usize, end: usize, depth: u32) -> Res<bool> {
        if depth > MAX_DEPTH {
            return Err(Odd);
        }
        let (r, cff2) = (self.r, self.font.cff2);
        let mut p = start;
        while p < end {
            self.ops += 1;
            if self.ops > MAX_OPS {
                return Err(Odd);
            }
            let b0 = r.u8(p)?;
            p += 1;
            // The stack's storage is lent out while its numbers are drawn, and put back below.
            let mut lent = Vec::new();
            macro_rules! args {
                () => {{
                    let n = std::mem::take(&mut self.stack.n);
                    lent = std::mem::take(&mut self.stack.v);
                    (&lent[..n], n)
                }};
            }
            match b0 {
                32..=246 => self.stack.push(b0 as f64 - 139.0)?,
                247..=250 => {
                    self.stack.push((b0 as f64 - 247.0) * 256.0 + r.u8(p)? as f64 + 108.0)?;
                    p += 1;
                }
                251..=254 => {
                    self.stack.push(-(b0 as f64 - 251.0) * 256.0 - r.u8(p)? as f64 - 108.0)?;
                    p += 1;
                }
                255 => {
                    self.stack.push(r.i32(p)? as f64 / 65536.0)?;
                    p += 4;
                }
                28 => {
                    self.stack.push(r.u16(p)? as i16 as f64)?;
                    p += 2;
                }
                1 | 3 | 18 | 23 => self.hints(),
                19 | 20 => {
                    self.hints();
                    p += (self.stems + 7) >> 3;
                }
                21 => {
                    self.width(self.stack.n > 2);
                    let [dx, dy] = self.stack.first()?;
                    self.move_to(dx, dy);
                }
                22 => {
                    self.width(self.stack.n > 1);
                    let [dx] = self.stack.first()?;
                    self.move_to(dx, 0.0);
                }
                4 => {
                    self.width(self.stack.n > 1);
                    let [dy] = self.stack.first()?;
                    self.move_to(0.0, dy);
                }
                5 => {
                    let (s, _) = args!();
                    for d in s.chunks_exact(2) {
                        self.line(d[0], d[1]);
                    }
                }
                6 | 7 => {
                    let (s, _) = args!();
                    let mut horizontal = b0 == 6;
                    for &d in s {
                        if horizontal {
                            self.line(d, 0.0);
                        } else {
                            self.line(0.0, d);
                        }
                        horizontal = !horizontal;
                    }
                }
                8 => {
                    let (s, _) = args!();
                    for d in s.chunks_exact(6) {
                        self.curve([d[0], d[1], d[2], d[3], d[4], d[5]]);
                    }
                }
                24 => {
                    let (s, n) = args!();
                    let mut i = 0;
                    while i + 7 < n {
                        self.curve([s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]]);
                        i += 6;
                    }
                    if i + 1 < n {
                        self.line(s[i], s[i + 1]);
                    }
                }
                25 => {
                    let (s, n) = args!();
                    let mut i = 0;
                    while i + 7 < n {
                        self.line(s[i], s[i + 1]);
                        i += 2;
                    }
                    if i + 5 < n {
                        self.curve([s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]]);
                    }
                }
                26 | 27 => {
                    let (s, n) = args!();
                    let mut i = 0;
                    let mut side = 0.0;
                    if n % 4 == 1 {
                        side = s[0];
                        i = 1;
                    }
                    for d in s[i..].chunks_exact(4) {
                        self.curve(if b0 == 26 { [side, d[0], d[1], d[2], 0.0, d[3]] } else { [d[0], side, d[1], d[2], d[3], 0.0] });
                        side = 0.0;
                    }
                }
                30 | 31 => {
                    let (s, n) = args!();
                    let mut horizontal = b0 == 31;
                    let mut i = 0;
                    while i + 3 < n {
                        let last = n - i == 5;
                        let extra = if last { s[i + 4] } else { 0.0 };
                        self.curve(if horizontal { [s[i], 0.0, s[i + 1], s[i + 2], extra, s[i + 3]] } else { [0.0, s[i], s[i + 1], s[i + 2], s[i + 3], extra] });
                        horizontal = !horizontal;
                        i += if last { 5 } else { 4 };
                    }
                }
                10 | 29 => {
                    let v = self.stack.pop()?;
                    let subrs = if b0 == 10 { self.local.ok_or(Odd)? } else { self.font.gsubrs };
                    let (a, b) = subrs.called(r, v)?;
                    if self.run(a, b, depth + 1)? {
                        return Ok(true);
                    }
                }
                11 if !cff2 => return Ok(false),
                14 if !cff2 => return Ok(true),
                15 if cff2 => self.vsindex = self.stack.pop()?,
                16 if cff2 => {
                    // blend: keep the default values, drop the deltas
                    let n = position(self.stack.pop()?)?;
                    let k = *self.font.regions.get(position(self.vsindex)?).ok_or(Odd)? as usize;
                    if self.stack.n < n * (k + 1) {
                        return Err(Odd);
                    }
                    self.stack.n -= n * k;
                }
                12 => {
                    let b1 = r.u8(p)?;
                    p += 1;
                    self.escape(b1)?;
                }
                _ => return Err(Odd),
            }
            if !lent.is_empty() {
                self.stack.v = lent;
            }
        }
        Ok(false)
    }

    /// Flex, arithmetic and storage: operators after byte 12.
    fn escape(&mut self, op: u8) -> Res<()> {
        let flag = |b: bool| if b { 1.0 } else { 0.0 };
        match op {
            35 => {
                let [a, b, c, d, e, f, g, h, i, j, k, l, _] = self.stack.first()?;
                self.curve([a, b, c, d, e, f]);
                self.curve([g, h, i, j, k, l]);
                self.stack.n = 0;
            }
            34 => {
                let s: [f64; 7] = self.stack.first()?;
                let y0 = self.y;
                self.curve([s[0], 0.0, s[1], s[2], s[3], 0.0]);
                self.curve([s[4], 0.0, s[5], y0 - self.y, s[6], 0.0]);
                self.stack.n = 0;
            }
            36 => {
                let s: [f64; 9] = self.stack.first()?;
                let y0 = self.y;
                self.curve([s[0], s[1], s[2], s[3], s[4], 0.0]);
                self.curve([s[5], 0.0, s[6], s[7], s[8], y0 - self.y - s[7]]);
                self.stack.n = 0;
            }
            37 => {
                let s: [f64; 11] = self.stack.first()?;
                let (x0, y0) = (self.x, self.y);
                let (mut dx, mut dy) = (0.0, 0.0);
                for d in s[..10].chunks_exact(2) {
                    dx += d[0];
                    dy += d[1];
                }
                self.curve([s[0], s[1], s[2], s[3], s[4], s[5]]);
                if f64::abs(dx) > f64::abs(dy) {
                    self.curve([s[6], s[7], s[8], s[9], s[10], y0 - self.y - s[7] - s[9]]);
                } else {
                    self.curve([s[6], s[7], s[8], s[9], x0 - self.x - s[6] - s[8], s[10]]);
                }
                self.stack.n = 0;
            }
            0 => self.stack.n = 0,
            3 | 4 | 10 | 11 | 12 | 15 | 24 => {
                let (b, a) = (self.stack.pop()?, self.stack.pop()?);
                self.stack.push(match op {
                    3 => flag(a != 0.0 && b != 0.0),
                    4 => flag(a != 0.0 || b != 0.0),
                    10 => b + a,
                    11 => a - b,
                    12 => if b == 0.0 { 0.0 } else { a / b },
                    15 => flag(a == b),
                    _ => b * a,
                })?;
            }
            5 | 9 | 14 | 26 => {
                let a = self.stack.pop()?;
                self.stack.push(match op {
                    5 => flag(a == 0.0),
                    9 => a.abs(),
                    14 => -a,
                    _ => a.abs().sqrt(),
                })?;
            }
            18 => {
                self.stack.pop()?;
            }
            20 => {
                let (i, v) = (self.stack.pop()?, self.stack.pop()?);
                if (0.0..32.0).contains(&i) {
                    self.transient[i as usize] = v;
                }
            }
            21 => {
                let i = self.stack.pop()?;
                self.stack.push(if (0.0..32.0).contains(&i) { self.transient[i as usize] } else { 0.0 })?;
            }
            22 => {
                let (v2, v1, s2, s1) = (self.stack.pop()?, self.stack.pop()?, self.stack.pop()?, self.stack.pop()?);
                self.stack.push(if v1 <= v2 { s1 } else { s2 })?;
            }
            23 => self.stack.push(0.5)?,
            27 => {
                let a = self.stack.pop()?;
                self.stack.push(a)?;
                self.stack.push(a)?;
            }
            28 => {
                let (b, a) = (self.stack.pop()?, self.stack.pop()?);
                self.stack.push(b)?;
                self.stack.push(a)?;
            }
            29 => {
                let i = self.stack.pop()?.max(0.0) as usize;
                let at = self.stack.n.checked_sub(1 + i).ok_or(Odd)?;
                self.stack.push(self.stack.v[at])?;
            }
            30 => {
                let (j, n) = (self.stack.pop()? as i64, self.stack.pop()? as i64);
                let from = usize::try_from(n).ok().and_then(|n| self.stack.n.checked_sub(n)).ok_or(Odd)?;
                if n > 0 {
                    let end = self.stack.n;
                    self.stack.v[from..end].rotate_right(j.rem_euclid(n) as usize);
                }
            }
            _ => return Err(Odd),
        }
        Ok(())
    }
}
