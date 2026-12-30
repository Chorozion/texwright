//! Compares with the TypeScript: reads a list of tables and prints a hash per font, with times.
//! fonts <list file>, each line: path <tab> cff2 (0 or 1) <tab> units per em
//!
//! @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
use std::time::Instant;
use texwright_native::{cff::Outlines, subset::subset_cff};

fn hash(h: &mut u64, b: &[u8]) {
    for &x in b {
        *h = (*h ^ x as u64).wrapping_mul(0x100000001b3) & 0xffff_ffff_ffff;
    }
}

fn main() {
    let list = std::fs::read_to_string(std::env::args().nth(1).expect("a list file")).expect("the list");
    let mut spent = [0.0f64; 3];
    for line in list.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        let (data, cff2) = (std::fs::read(f[0]).expect("a table"), f[1] == "1");
        let t = Instant::now();
        let Ok(o) = Outlines::read(&data, cff2, f[2].parse().expect("a number")) else {
            println!("odd");
            continue;
        };
        let (mut boxes, mut paths, mut odd) = (vec![], vec![], 0);
        for g in 0..o.glyph_count() {
            match o.bounds(&data, g) {
                Ok(Some(b)) => boxes.extend(b),
                Ok(None) => boxes.push(-99999.0),
                Err(_) => odd += 1,
            }
        }
        spent[0] += t.elapsed().as_secs_f64() * 1e3;
        let t = Instant::now();
        for g in 0..o.glyph_count() {
            paths.extend(o.outline(&data, g).unwrap_or_default());
        }
        spent[1] += t.elapsed().as_secs_f64() * 1e3;
        let bytes = |v: &[f64]| v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>();
        let (mut a, mut b, mut c) = (0xcbf29ce4u64, 0xcbf29ce4u64, 0xcbf29ce4u64);
        hash(&mut a, &bytes(&boxes));
        hash(&mut b, &bytes(&paths));
        let mut size = 0;
        for step in [1, 7, 97] {
            let gids: Vec<u32> = (0..o.glyph_count() as u32).step_by(step).collect();
            let t = Instant::now();
            let s = if cff2 { Err(texwright_native::Odd) } else { subset_cff(&data, &gids) };
            spent[2] += t.elapsed().as_secs_f64() * 1e3;
            let s = s.unwrap_or_default();
            size += s.len();
            hash(&mut c, &s);
        }
        println!("{} {odd} {a:x} {b:x} {c:x} {size}", o.glyph_count());
    }
    eprintln!("ms: bounds {:.1}, outlines {:.1}, subsets {:.1}", spent[0], spent[1], spent[2]);
}
