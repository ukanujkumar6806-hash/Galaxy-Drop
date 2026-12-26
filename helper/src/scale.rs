//! Shrinks a screenshot by averaging, which keeps small text readable.

/// `src` is BGRA, top row first. Returns RGB.
pub fn shrink(src: &[u8], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<u8> {
    let mut out = vec![0u8; dw * dh * 3];
    if sw == dw && sh == dh {
        for (o, i) in out.chunks_exact_mut(3).zip(src.chunks_exact(4)) {
            o[0] = i[2];
            o[1] = i[1];
            o[2] = i[0];
        }
        return out;
    }
    let cols = spans(sw, dw);
    let rows = spans(sh, dh);
    // Two passes: squeeze each needed row sideways, then add the rows up.
    let mut line = vec![0u32; dw * 3];
    let mut sum = vec![0u64; dw * 3];
    for (y, row) in rows.iter().enumerate() {
        sum.fill(0);
        for (k, &wy) in row.weights.iter().enumerate() {
            let from = (row.start + k) * sw * 4;
            let pixels = &src[from..from + sw * 4];
            for (x, col) in cols.iter().enumerate() {
                let (mut r, mut g, mut b) = (0u32, 0u32, 0u32);
                for (j, &wx) in col.weights.iter().enumerate() {
                    let p = (col.start + j) * 4;
                    b += pixels[p] as u32 * wx;
                    g += pixels[p + 1] as u32 * wx;
                    r += pixels[p + 2] as u32 * wx;
                }
                line[x * 3] = r;
                line[x * 3 + 1] = g;
                line[x * 3 + 2] = b;
            }
            for (s, l) in sum.iter_mut().zip(&line) {
                *s += *l as u64 * wy as u64;
            }
        }
        let target = &mut out[y * dw * 3..(y + 1) * dw * 3];
        for (o, s) in target.iter_mut().zip(&sum) {
            *o = ((s + (1 << 23)) >> 24).min(255) as u8;
        }
    }
    out
}

struct Span {
    start: usize,
    /// 12-bit fixed point; every span adds up to 4096.
    weights: Vec<u32>,
}

fn spans(from: usize, to: usize) -> Vec<Span> {
    let step = from as f64 / to as f64;
    (0..to)
        .map(|i| {
            let (a, b) = (i as f64 * step, (i + 1) as f64 * step);
            let start = (a.floor() as usize).min(from - 1);
            let end = (b.ceil() as usize).clamp(start + 1, from);
            let mut weights: Vec<u32> = (start..end)
                .map(|p| {
                    let cover = (b.min((p + 1) as f64) - a.max(p as f64)).max(0.0);
                    (cover / step * 4096.0).round() as u32
                })
                .collect();
            let total: u32 = weights.iter().sum();
            let biggest = (0..weights.len()).max_by_key(|&k| weights[k]).unwrap_or(0);
            weights[biggest] = (weights[biggest] + 4096).saturating_sub(total);
            Span { start, weights }
        })
        .collect()
}

/// The rectangle that holds every changed pixel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Patch {
    pub x0: usize,
    pub y0: usize,
    pub x1: usize,
    pub y1: usize,
}
impl Patch {
    /// About the size of a caret or a small spinner, in a half-size picture.
    pub fn is_tiny(&self) -> bool {
        self.x1 - self.x0 < 24 && self.y1 - self.y0 < 24
    }
    pub fn same_place(&self, o: &Patch) -> bool {
        let near = |a: usize, b: usize| a.abs_diff(b) <= 2;
        near(self.x0, o.x0) && near(self.y0, o.y0) && near(self.x1, o.x1) && near(self.y1, o.y1)
    }
}

/// Compares two BGRA pictures of the same size.
pub fn difference(a: &[u8], b: &[u8], width: usize) -> Option<Patch> {
    let mut found: Option<Patch> = None;
    let row = width * 4;
    for (y, (ra, rb)) in a.chunks_exact(row).zip(b.chunks_exact(row)).enumerate() {
        if ra == rb {
            continue;
        }
        let changed = |(p, q): (&[u8], &[u8])| (0..3).any(|i| p[i].abs_diff(q[i]) > 12);
        let mut pixels = ra.chunks_exact(4).zip(rb.chunks_exact(4));
        let Some(first) = pixels.position(changed) else { continue };
        let last = width - 1 - ra.chunks_exact(4).rev().zip(rb.chunks_exact(4).rev()).position(changed).unwrap_or(0);
        let p = found.get_or_insert(Patch { x0: first, y0: y, x1: last, y1: y });
        p.x0 = p.x0.min(first);
        p.x1 = p.x1.max(last);
        p.y1 = y;
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_colour_stays_the_same() {
        let src: Vec<u8> = std::iter::repeat_n([10u8, 200, 90, 255], 190 * 107).flatten().collect();
        let out = shrink(&src, 190, 107, 145, 81);
        assert_eq!(out.len(), 145 * 81 * 3);
        assert!(out.chunks_exact(3).all(|p| p == [90, 200, 10]));
    }

    #[test]
    fn same_size_only_swaps_channels() {
        assert_eq!(shrink(&[1, 2, 3, 0, 4, 5, 6, 0], 2, 1, 2, 1), [3, 2, 1, 6, 5, 4]);
    }

    #[test]
    fn halving_averages() {
        assert_eq!(shrink(&[0, 0, 0, 0, 200, 200, 200, 0], 2, 1, 1, 1), [100, 100, 100]);
    }

    #[test]
    fn tells_a_caret_from_text() {
        let blank = vec![255u8; 200 * 100 * 4];
        let with = |xs: std::ops::Range<usize>, ys: std::ops::Range<usize>| {
            let mut p = blank.clone();
            for y in ys {
                for x in xs.clone() {
                    p[(y * 200 + x) * 4] = 0;
                }
            }
            p
        };
        assert_eq!(difference(&blank, &blank, 200), None);
        let caret = difference(&blank, &with(40..41, 10..18), 200).unwrap();
        assert_eq!(caret, Patch { x0: 40, y0: 10, x1: 40, y1: 17 });
        assert!(caret.is_tiny());
        let moved = difference(&with(40..41, 10..18), &with(47..48, 10..18), 200).unwrap();
        assert!(!moved.same_place(&caret), "a moving caret means typing is still going on");
        assert!(!difference(&blank, &with(0..90, 10..18), 200).unwrap().is_tiny());
    }
}
