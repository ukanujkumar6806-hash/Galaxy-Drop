//! Screens and screenshots.

use crate::{scale, shared};
use base64::Engine;
use serde_json::{Value, json};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::core::BOOL;

pub fn monitors() -> Vec<Value> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        let list = unsafe { &mut *(list.0 as *mut Vec<Value>) };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(m, &mut info) }.as_bool() {
            let r = info.rcMonitor;
            let (mut dx, mut dy) = (96u32, 96u32);
            unsafe {
                let _ = GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
            }
            list.push(json!({
                "x": r.left, "y": r.top, "w": r.right - r.left, "h": r.bottom - r.top,
                "scale": dx as f64 / 96.0,
                "primary": info.dwFlags & 1 == 1,
            }));
        }
        true.into()
    }
    let mut list: Vec<Value> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&raw mut list as isize));
    }
    list
}

/// A picture of part of the screen, straight from Windows, as BGRA.
struct Grabber {
    screen: HDC,
    memory: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    from: (i32, i32, i32, i32),
    size: (i32, i32),
}

impl Grabber {
    fn new(from: (i32, i32, i32, i32), size: (i32, i32)) -> Result<Self, String> {
        unsafe {
            let screen = GetDC(None);
            let memory = CreateCompatibleDC(Some(screen));
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size.0,
                    biHeight: -size.1, // negative: top row first
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let bitmap = match CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(b) if !bits.is_null() => b,
                _ => {
                    let _ = DeleteDC(memory);
                    ReleaseDC(None, screen);
                    return Err("could not make a bitmap for the screenshot".into());
                }
            };
            let old = SelectObject(memory, bitmap.into());
            SetStretchBltMode(memory, COLORONCOLOR);
            Ok(Grabber { screen, memory, bitmap, old, bits: bits.cast(), from, size })
        }
    }

    fn grab(&mut self) -> Result<&[u8], String> {
        let (x, y, w, h) = self.from;
        let (dw, dh) = self.size;
        unsafe {
            let ok = if (w, h) == (dw, dh) {
                BitBlt(self.memory, 0, 0, w, h, Some(self.screen), x, y, SRCCOPY).is_ok()
            } else {
                StretchBlt(self.memory, 0, 0, dw, dh, Some(self.screen), x, y, w, h, SRCCOPY).as_bool()
            };
            if !ok {
                return Err("Windows would not let Swoop see the screen (it may be locked)".into());
            }
            let _ = GdiFlush();
            Ok(std::slice::from_raw_parts(self.bits, dw as usize * dh as usize * 4))
        }
    }
}

impl Drop for Grabber {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.memory, self.old);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.memory);
            ReleaseDC(None, self.screen);
        }
    }
}

/// Half-size copy of what the last screenshot showed, to see if anything happened since.
static LAST_SEEN: Mutex<Option<(Area, Vec<u8>)>> = Mutex::new(None);

type Area = (i32, i32, i32, i32);
const HALF: fn(Area) -> (i32, i32) = |a| ((a.2 / 2).max(1), (a.3 / 2).max(1));

/// Waits until something has changed since the last screenshot, and then until the
/// picture stops changing. Apps draw what was typed a moment after they receive it,
/// so a picture taken too soon would look as if nothing had happened.
fn settle(from: Area, epoch: u64, min: u64, max: u64, expect: u64) -> Result<(), String> {
    let start = Instant::now();
    let (w, _) = HALF(from);
    let mut half = Grabber::new(from, HALF(from))?;
    let mut last = half.grab()?.to_vec();
    let before = LAST_SEEN.lock().ok().and_then(|s| s.clone()).filter(|(area, _)| *area == from).map(|(_, p)| p);
    let mut happened = before.as_ref().is_none_or(|b| scale::difference(b, &last, w as usize).is_some_and(|d| !d.is_tiny()));
    let mut blink: Option<scale::Patch> = None;
    let mut calm = 0;
    while start.elapsed() < Duration::from_millis(max) && shared::check(epoch).is_ok() {
        sleep(Duration::from_millis(35));
        let now = half.grab()?;
        match scale::difference(&last, now, w as usize) {
            None => calm += 1,
            // A caret or a spinner changes the same small patch again and again.
            Some(d) if d.is_tiny() && blink.is_some_and(|b| b.same_place(&d)) => calm += 1,
            Some(d) => {
                calm = 0;
                blink = d.is_tiny().then_some(d);
                happened |= before.as_ref().is_some_and(|b| scale::difference(b, now, w as usize).is_some_and(|d| !d.is_tiny()));
            }
        }
        last.copy_from_slice(now);
        let waited = start.elapsed();
        if calm >= 2 && waited >= Duration::from_millis(min) && (happened || waited >= Duration::from_millis(expect)) {
            break;
        }
    }
    Ok(())
}

pub fn capture(job: &Value) -> Result<Value, String> {
    let get = |k: &str| job[k].as_i64().map(|v| v as i32).ok_or_else(|| format!("missing {k}"));
    let from = (get("x")?, get("y")?, get("w")?, get("h")?);
    let (out_w, out_h) = (get("outW")?, get("outH")?);
    if from.2 < 1 || from.3 < 1 || out_w < 1 || out_h < 1 || out_w > from.2 || out_h > from.3 {
        return Err("bad screenshot size".into());
    }
    let start = Instant::now();
    if let Some(max) = job["settleMax"].as_u64() {
        let ms = |k: &str| job[k].as_u64().unwrap_or(0);
        settle(from, job["epoch"].as_u64().unwrap_or(0), ms("settleMin"), max, ms("settleExpect"))?;
    }
    let settled = start.elapsed();
    let mut grabber = Grabber::new(from, (from.2, from.3))?;
    let rgb = scale::shrink(grabber.grab()?, from.2 as usize, from.3 as usize, out_w as usize, out_h as usize);
    if job["settleMax"].is_u64() || job["remember"] == true {
        let seen = Grabber::new(from, HALF(from))?.grab()?.to_vec();
        if let Ok(mut last) = LAST_SEEN.lock() {
            *last = Some((from, seen));
        }
    }
    let mut jpeg = Vec::with_capacity(200_000);
    jpeg_encoder::Encoder::new(&mut jpeg, job["quality"].as_u64().unwrap_or(78) as u8)
        .encode(&rgb, out_w as u16, out_h as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "jpeg": base64::engine::general_purpose::STANDARD.encode(&jpeg),
        "w": out_w, "h": out_h,
        "settleMs": settled.as_millis() as u64,
        "ms": (start.elapsed() - settled).as_millis() as u64,
    }))
}
