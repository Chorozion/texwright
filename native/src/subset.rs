//! CFF subsetting that keeps glyph ids: the twin of src/font/cffsubset.ts.
//!
//! Glyphs left out become `endchar` and subroutines nobody calls become `return`, so every
//! number in the PDF stays as it is. The output is the same bytes the TypeScript writes.
//!
//! @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)

use crate::{subr_bias, Bytes, Odd, Res};

const ENDCHAR: &[u8] = &[14];
const RETURN: &[u8] = &[11];
const CHARSET: u16 = 15;
const ENCODING: u16 = 16;
const CHARSTRINGS: u16 = 17;
const PRIVATE: u16 = 18;
const SUBRS: u16 = 19;
const CHARSTRING_TYPE: u16 = 0x0c06;
const ROS: u16 = 0x0c1e;
const FDARRAY: u16 = 0x0c24;
const FDSELECT: u16 = 0x0c25;
/// Most charstring bytes traced per glyph, subroutines included.
const TRACE_BUDGET: u32 = 1 << 20;

struct Index<'a> {
    start: usize,
    end: usize,
    items: Vec<&'a [u8]>,
}

fn read_index(r: Bytes<'_>, pos: usize) -> Res<Index<'_>> {
    let count = r.u16(pos)? as usize;
    if count == 0 {
        return Ok(Index { start: pos, end: pos + 2, items: vec![] });
    }
    let size = r.u8(pos + 2)? as usize;
    if !(1..=4).contains(&size) {
        return Err(Odd);
    }
    let base = pos + 3 + (count + 1) * size - 1;
    let mut items = Vec::with_capacity(count);
    let mut prev = r.uint(pos + 3, size)?;
    if prev != 1 {
        return Err(Odd);
    }
    for i in 1..=count {
        let next = r.uint(pos + 3 + i * size, size)?;
        items.push(r.slice(base + prev, base + next)?);
        prev = next;
    }
    Ok(Index { start: pos, end: base + prev, items })
}

fn write_index(items: &[&[u8]], out: &mut Vec<u8>) {
    if items.is_empty() {
        out.extend([0, 0]);
        return;
    }
    let total = 1 + items.iter().map(|b| b.len()).sum::<usize>();
    let size = match total {
        0..=0xff => 1,
        0x100..=0xffff => 2,
        0x1_0000..=0xff_ffff => 3,
        _ => 4,
    };
    out.reserve(3 + (items.len() + 1) * size + total);
    out.extend([(items.len() >> 8) as u8, items.len() as u8, size as u8]);
    let mut at = 1u32;
    out.extend(&at.to_be_bytes()[4 - size..]);
    for b in items {
        at += b.len() as u32;
        out.extend(&at.to_be_bytes()[4 - size..]);
    }
    for b in items {
        out.extend_from_slice(b);
    }
}

fn index_bytes(items: &[&[u8]]) -> Vec<u8> {
    let mut v = vec![];
    write_index(items, &mut v);
    v
}

struct Entry<'a> {
    op: u16,
    /// Reals are read as 0: every operand used here is an integer.
    operands: Vec<i64>,
    raw: &'a [u8],
}

impl Entry<'_> {
    /// An operand that is a position or a size.
    fn at(&self, i: usize) -> Res<usize> {
        self.operands.get(i).and_then(|&v| usize::try_from(v).ok()).ok_or(Odd)
    }
}

fn read_dict(b: &[u8]) -> Res<Vec<Entry<'_>>> {
    let r = Bytes(b);
    let (mut out, mut operands, mut start, mut p) = (vec![], vec![], 0, 0);
    while p < b.len() {
        let b0 = b[p];
        match b0 {
            0..=21 => {
                let mut op = b0 as u16;
                p += 1;
                if b0 == 12 {
                    op = 0x0c00 | r.u8(p)? as u16;
                    p += 1;
                }
                out.push(Entry { op, operands: std::mem::take(&mut operands), raw: &b[start..p] });
                start = p;
            }
            28 => {
                operands.push(r.u16(p + 1)? as i16 as i64);
                p += 3;
            }
            29 => {
                operands.push(r.i32(p + 1)? as i64);
                p += 5;
            }
            30 => {
                p += 1;
                loop {
                    let v = r.u8(p)?;
                    p += 1;
                    if v & 0x0f == 0x0f || v & 0xf0 == 0xf0 {
                        break;
                    }
                }
                operands.push(0);
            }
            32..=246 => {
                operands.push(b0 as i64 - 139);
                p += 1;
            }
            247..=250 => {
                operands.push((b0 as i64 - 247) * 256 + r.u8(p + 1)? as i64 + 108);
                p += 2;
            }
            251..=254 => {
                operands.push(-(b0 as i64 - 251) * 256 - r.u8(p + 1)? as i64 - 108);
                p += 2;
            }
            _ => return Err(Odd),
        }
    }
    Ok(out)
}

/// A DICT with some operators given fixed-size integer operands; the Encoding is dropped from a Top DICT.
fn write_dict(entries: &[Entry], replace: &[(u16, &[usize])], drop_encoding: bool) -> Vec<u8> {
    let mut out = vec![];
    for e in entries {
        if drop_encoding && e.op == ENCODING {
            continue;
        }
        match replace.iter().find(|(op, _)| *op == e.op) {
            Some((_, values)) => {
                for &v in *values {
                    out.push(29);
                    out.extend((v as u32).to_be_bytes());
                }
                if e.op > 0xff {
                    out.push(12);
                }
                out.push(e.op as u8);
            }
            None => out.extend_from_slice(e.raw),
        }
    }
    out
}

/// Marks the subroutines a charstring calls.
struct Tracer<'a, 'b> {
    local: &'b [&'a [u8]],
    global: &'b [&'a [u8]],
    used_local: &'b mut [bool],
    used_global: &'b mut [bool],
    stack: &'b mut Vec<i64>,
    stems: usize,
    budget: u32,
    ended: bool,
}

impl Tracer<'_, '_> {
    /// False when it cannot tell what is called: then every subroutine stays.
    fn run(&mut self, code: &[u8], depth: u32) -> bool {
        if depth > 10 {
            return false;
        }
        let byte = |p: usize| code.get(p).copied().unwrap_or(0) as i64;
        let mut p = 0;
        while p < code.len() {
            if self.budget == 0 {
                return false;
            }
            self.budget -= 1;
            let b0 = code[p];
            match b0 {
                32..=246 => {
                    self.stack.push(b0 as i64 - 139);
                    p += 1;
                }
                247..=250 => {
                    self.stack.push((b0 as i64 - 247) * 256 + byte(p + 1) + 108);
                    p += 2;
                }
                251..=254 => {
                    self.stack.push(-(b0 as i64 - 251) * 256 - byte(p + 1) - 108);
                    p += 2;
                }
                255 => {
                    self.stack.push(0);
                    p += 5;
                }
                28 => {
                    self.stack.push((byte(p + 1) << 8 | byte(p + 2)) as i16 as i64);
                    p += 3;
                }
                1 | 3 | 18 | 23 => {
                    self.stems += self.stack.len() >> 1;
                    self.stack.clear();
                    p += 1;
                }
                19 | 20 => {
                    self.stems += self.stack.len() >> 1;
                    self.stack.clear();
                    p += 1 + ((self.stems + 7) >> 3);
                }
                10 | 29 => {
                    p += 1;
                    let (subrs, used) = if b0 == 10 { (self.local, &mut *self.used_local) } else { (self.global, &mut *self.used_global) };
                    let Some(raw) = self.stack.pop() else { return false };
                    let Ok(i) = usize::try_from(raw + subr_bias(subrs.len())) else { return false };
                    let Some(code) = subrs.get(i) else { return false };
                    used[i] = true;
                    if !self.run(code, depth + 1) {
                        return false;
                    }
                    if self.ended {
                        return true;
                    }
                }
                11 => return true,
                14 => {
                    self.ended = true;
                    return true;
                }
                12 => {
                    let b1 = byte(p + 1);
                    p += 2;
                    if b1 != 0 && !(34..=37).contains(&b1) {
                        return false;
                    }
                    self.stack.clear();
                }
                _ => {
                    self.stack.clear();
                    p += 1;
                }
            }
        }
        true
    }
}

fn charset_length(r: Bytes, at: usize, glyphs: usize) -> Res<usize> {
    let format = r.u8(at)?;
    if format == 0 {
        return Ok(1 + 2 * (glyphs - 1));
    }
    if format > 2 {
        return Err(Odd);
    }
    let (mut p, mut covered) = (at + 1, 1);
    while covered < glyphs {
        let left = r.uint(p + 2, format as usize)?;
        p += 2 + format as usize;
        covered += left + 1;
    }
    Ok(p - at)
}

fn fd_select_length(r: Bytes, at: usize, glyphs: usize) -> Res<usize> {
    match r.u8(at)? {
        0 => Ok(1 + glyphs),
        3 => Ok(5 + 3 * r.u16(at + 1)? as usize),
        _ => Err(Odd),
    }
}

fn fd_of(r: Bytes, at: usize, gid: usize) -> Res<usize> {
    if r.u8(at)? == 0 {
        return Ok(r.u8(at + 1 + gid)? as usize);
    }
    let n = r.u16(at + 1)? as usize;
    for k in 0..n {
        let first = r.u16(at + 3 + 3 * k)? as usize;
        let next = r.u16(at + 6 + 3 * k)? as usize;
        if gid >= first && gid < next {
            return Ok(r.u8(at + 5 + 3 * k)? as usize);
        }
    }
    Ok(0)
}

#[derive(Default)]
struct Private<'a> {
    entries: Vec<Entry<'a>>,
    subrs: Vec<&'a [u8]>,
    used: Vec<bool>,
}

fn read_private<'a>(r: Bytes<'a>, dict: &[Entry]) -> Res<Private<'a>> {
    let Some(e) = dict.iter().find(|e| e.op == PRIVATE).filter(|e| e.operands.len() >= 2) else { return Ok(Private::default()) };
    let (size, offset) = (e.at(0)?, e.at(1)?);
    let entries = read_dict(r.slice(offset, offset + size)?)?;
    let subrs = match entries.iter().find(|e| e.op == SUBRS) {
        Some(e) => read_index(r, offset + e.at(0)?)?.items,
        None => vec![],
    };
    let used = vec![false; subrs.len()];
    Ok(Private { entries, subrs, used })
}

/// Replaces the subroutines nobody calls, unless a charstring could not be followed.
fn prune<'a>(subrs: &[&'a [u8]], used: &[bool], traced: bool) -> Vec<&'a [u8]> {
    subrs.iter().zip(used).map(|(s, u)| if *u || !traced { *s } else { RETURN }).collect()
}

/// The CFF table with only the glyphs of `gids` (glyph 0 is always kept) drawn.
pub fn subset_cff(cff: &[u8], gids: &[u32]) -> Res<Vec<u8>> {
    let r = Bytes(cff);
    if r.u8(0)? != 1 {
        return Err(Odd);
    }
    let names = read_index(r, r.u8(2)? as usize)?;
    let tops = read_index(r, names.end)?;
    if tops.items.len() != 1 {
        return Err(Odd);
    }
    let strings = read_index(r, tops.end)?;
    let gsubrs = read_index(r, strings.end)?;
    let top = read_dict(tops.items[0])?;
    let get = |op: u16| top.iter().find(|e| e.op == op);
    if get(CHARSTRING_TYPE).is_some_and(|e| e.operands.first() != Some(&2)) {
        return Err(Odd);
    }
    let chars = read_index(r, get(CHARSTRINGS).ok_or(Odd)?.at(0)?)?;
    let glyphs = chars.items.len();
    if glyphs == 0 {
        return Err(Odd);
    }
    let mut keep = vec![false; glyphs];
    keep[0] = true;
    for &g in gids {
        *keep.get_mut(g as usize).ok_or(Odd)? = true;
    }

    let cid = get(ROS).is_some();
    let (mut fds, mut select_at) = (vec![], 0);
    let mut privates = vec![];
    if cid {
        select_at = get(FDSELECT).ok_or(Odd)?.at(0)?;
        for d in read_index(r, get(FDARRAY).ok_or(Odd)?.at(0)?)?.items {
            let d = read_dict(d)?;
            privates.push(read_private(r, &d)?);
            fds.push(d);
        }
    } else {
        privates.push(read_private(r, &top)?);
    }

    let mut used_global = vec![false; gsubrs.items.len()];
    let mut traced = true;
    let mut stack = vec![];
    for g in (0..glyphs).filter(|&g| keep[g]) {
        let fd = if cid { fd_of(r, select_at, g)? } else { 0 };
        let p = privates.get_mut(fd).ok_or(Odd)?;
        stack.clear();
        let mut t = Tracer { local: &p.subrs, global: &gsubrs.items, used_local: &mut p.used, used_global: &mut used_global, stack: &mut stack, stems: 0, budget: TRACE_BUDGET, ended: false };
        traced &= t.run(chars.items[g], 0);
    }

    // The pieces in the order they are written.
    let header = [1u8, 0, 4, 4];
    let name_index = r.slice(names.start, names.end)?;
    let string_index = r.slice(strings.start, strings.end)?;
    let gsubr_index = index_bytes(&prune(&gsubrs.items, &used_global, traced));
    let charset = match get(CHARSET) {
        Some(e) if e.at(0)? > 2 => Some(r.slice(e.at(0)?, e.at(0)? + charset_length(r, e.at(0)?, glyphs)?)?),
        _ => None,
    };
    let fd_select = if cid { Some(r.slice(select_at, select_at + fd_select_length(r, select_at, glyphs)?)?) } else { None };
    let kept: Vec<&[u8]> = chars.items.iter().zip(&keep).map(|(c, k)| if *k { *c } else { ENDCHAR }).collect();
    let char_index = index_bytes(&kept);
    let blocks: Vec<(Vec<u8>, Vec<u8>)> = privates
        .iter()
        .map(|p| {
            if p.subrs.is_empty() {
                return (write_dict(&p.entries, &[], false), vec![]);
            }
            // Fixed-size operands: the DICT's size does not depend on the offset it holds.
            let size = write_dict(&p.entries, &[(SUBRS, &[0])], false).len();
            (write_dict(&p.entries, &[(SUBRS, &[size])], false), index_bytes(&prune(&p.subrs, &p.used, traced)))
        })
        .collect();
    let block_len = |b: &(Vec<u8>, Vec<u8>)| b.0.len() + b.1.len();

    let top_dict = |charset_at: usize, chars_at: usize, private: [usize; 2], array_at: usize, select_to: usize| {
        let (c, s, a, f) = ([charset_at], [chars_at], [array_at], [select_to]);
        let mut m: Vec<(u16, &[usize])> = vec![(CHARSTRINGS, &s)];
        if charset.is_some() {
            m.push((CHARSET, &c));
        }
        if cid {
            m.push((FDARRAY, &a));
            m.push((FDSELECT, &f));
        } else {
            m.push((PRIVATE, &private));
        }
        index_bytes(&[&write_dict(&top, &m, true)])
    };
    let top_size = top_dict(0, 0, [0, 0], 0, 0).len();
    let charset_at = header.len() + name_index.len() + top_size + string_index.len() + gsubr_index.len();
    let select_to = charset_at + charset.map_or(0, <[u8]>::len);
    let chars_at = select_to + fd_select.map_or(0, <[u8]>::len);
    let after = chars_at + char_index.len();

    let mut array = vec![];
    let mut private = [blocks.first().map_or(0, |b| b.0.len()), after];
    if cid {
        let write = |first: usize| {
            let mut at = first;
            let dicts: Vec<Vec<u8>> = fds
                .iter()
                .zip(&blocks)
                .map(|(d, b)| {
                    let v = write_dict(d, &[(PRIVATE, &[b.0.len(), at])], false);
                    at += block_len(b);
                    v
                })
                .collect();
            index_bytes(&dicts.iter().map(Vec::as_slice).collect::<Vec<_>>())
        };
        let size = write(0).len();
        array = write(after + size);
        private = [0, 0];
    }
    let top_index = top_dict(charset_at, chars_at, private, after, select_to);
    if top_index.len() != top_size {
        return Err(Odd);
    }

    let mut out = Vec::with_capacity(after + array.len() + blocks.iter().map(block_len).sum::<usize>());
    for piece in [&header[..], name_index, &top_index, string_index, &gsubr_index, charset.unwrap_or(&[]), fd_select.unwrap_or(&[]), &char_index, &array] {
        out.extend_from_slice(piece);
    }
    for (dict, subrs) in &blocks {
        out.extend_from_slice(dict);
        out.extend_from_slice(subrs);
    }
    Ok(out)
}
