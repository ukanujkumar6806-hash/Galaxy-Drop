//! Mouse and keyboard, through SendInput.

use crate::keys::{self, Combo};
use crate::shared::check;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Marks our own events, so the watcher can tell them from the person's.
pub const MARK: usize = 0x5357_4F50; // "SWOP"

fn send(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows blocked the input. The window may be running as administrator.".into())
    }
}

fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: MARK },
        },
    }
}

fn key(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: MARK },
        },
    }
}

fn vk_event(vk: u16, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if keys::is_extended(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    key(vk, unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16, flags)
}

pub fn cursor() -> (i32, i32) {
    let mut p = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut p);
    }
    (p.x, p.y)
}

/// Where we put the pointer lately. Windows can report such a move again a
/// moment later without our mark, and that must not count as the person.
static TRAIL: Mutex<VecDeque<(Instant, i32, i32)>> = Mutex::new(VecDeque::new());

pub fn was_ours(x: i32, y: i32) -> bool {
    let Ok(trail) = TRAIL.lock() else { return false };
    trail.iter().any(|(t, tx, ty)| t.elapsed() < Duration::from_millis(400) && (tx - x).abs() <= 2 && (ty - y).abs() <= 2)
}

fn jump(x: i32, y: i32) -> Result<(), String> {
    if let Ok(mut trail) = TRAIL.lock() {
        trail.push_back((Instant::now(), x, y));
        if trail.len() > 90 {
            trail.pop_front();
        }
    }
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        )
    };
    // Aim at the middle of the pixel, so rounding never lands on a neighbour.
    let norm = |v: i32, origin: i32, size: i32| (((v - origin) as i64 * 65536 + 32768) / size as i64) as i32;
    send(&[mouse(norm(x, vx, vw), norm(y, vy, vh), 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)])
}

/// Moves the pointer along an eased path so a person can follow it.
pub fn glide(x: i32, y: i32, ms: u64, epoch: u64) -> Result<(), String> {
    let (sx, sy) = cursor();
    let far = ((x - sx).pow(2) as f64 + (y - sy).pow(2) as f64).sqrt();
    if ms > 0 && far > 12.0 {
        let start = Instant::now();
        loop {
            check(epoch)?;
            let t = start.elapsed().as_millis() as f64 / ms as f64;
            if t >= 1.0 {
                break;
            }
            let e = 1.0 - (1.0 - t).powi(3);
            jump(sx + ((x - sx) as f64 * e) as i32, sy + ((y - sy) as f64 * e) as i32)?;
            sleep(Duration::from_millis(7));
        }
    }
    check(epoch)?;
    jump(x, y)
}

fn button_flags(button: &str) -> Result<(MOUSE_EVENT_FLAGS, MOUSE_EVENT_FLAGS), String> {
    // With swapped buttons, Windows wants the physical button, not the logical one.
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
    let left = (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
    let right = (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP);
    Ok(match (button, swapped) {
        ("left", false) | ("right", true) => left,
        ("right", false) | ("left", true) => right,
        ("middle", _) => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => return Err(format!("unknown mouse button {button}")),
    })
}

pub fn click(button: &str, count: u32, modifiers: &str, epoch: u64) -> Result<(), String> {
    let (down, up) = button_flags(button)?;
    let held = if modifiers.is_empty() { vec![] } else { keys::parse(modifiers)?.modifiers };
    hold(&held)?;
    let result = (|| {
        for i in 0..count.clamp(1, 3) {
            check(epoch)?;
            if i > 0 {
                sleep(Duration::from_millis(45));
            }
            send(&[mouse(0, 0, 0, down), mouse(0, 0, 0, up)])?;
        }
        Ok(())
    })();
    release(&held);
    result
}

pub fn drag(from: (i32, i32), to: (i32, i32), epoch: u64) -> Result<(), String> {
    let (down, up) = button_flags("left")?;
    glide(from.0, from.1, 120, epoch)?;
    send(&[mouse(0, 0, 0, down)])?;
    let result = (|| {
        sleep(Duration::from_millis(60));
        // Many apps start a drag only after a few small moves.
        glide(from.0 + (to.0 - from.0).signum() * 6, from.1 + (to.1 - from.1).signum() * 6, 0, epoch)?;
        sleep(Duration::from_millis(30));
        glide(to.0, to.1, 260, epoch)?;
        sleep(Duration::from_millis(60));
        Ok(())
    })();
    // Whatever happened, never leave the button held down.
    send(&[mouse(0, 0, 0, up)])?;
    result
}

pub fn scroll(dx: i32, dy: i32, epoch: u64) -> Result<(), String> {
    for (amount, flag, sign) in [(dy, MOUSEEVENTF_WHEEL, -1), (dx, MOUSEEVENTF_HWHEEL, 1)] {
        for _ in 0..amount.abs().min(60) {
            check(epoch)?;
            send(&[mouse(0, 0, amount.signum() * sign * 120, flag)])?;
            sleep(Duration::from_millis(8));
        }
    }
    Ok(())
}

fn hold(vks: &[u16]) -> Result<(), String> {
    for &vk in vks {
        if let Err(e) = send(&[vk_event(vk, false)]) {
            release(vks);
            return Err(e);
        }
    }
    Ok(())
}

fn release(vks: &[u16]) {
    for &vk in vks.iter().rev() {
        let _ = send(&[vk_event(vk, true)]);
    }
}

pub fn press_combo(combo: &Combo, times: u32, epoch: u64) -> Result<(), String> {
    hold(&combo.modifiers)?;
    let result = (|| {
        if let Some(vk) = combo.key {
            for i in 0..times {
                check(epoch)?;
                if i > 0 {
                    sleep(Duration::from_millis(15));
                }
                send(&[vk_event(vk, false), vk_event(vk, true)])?;
            }
        } else {
            sleep(Duration::from_millis(30));
        }
        Ok(())
    })();
    release(&combo.modifiers);
    result
}

pub fn type_text(text: &str, soft_newlines: bool, epoch: u64) -> Result<(), String> {
    let text = text.replace("\r\n", "\n");
    let mut batch: Vec<INPUT> = Vec::with_capacity(64);
    let flush = |batch: &mut Vec<INPUT>| -> Result<(), String> {
        if !batch.is_empty() {
            check(epoch)?;
            send(batch)?;
            batch.clear();
            sleep(Duration::from_millis(6));
        }
        Ok(())
    };
    for ch in text.chars() {
        match ch {
            '\n' => {
                flush(&mut batch)?;
                let shift = if soft_newlines { vec![0xA0] } else { vec![] };
                press_combo(&Combo { modifiers: shift, key: Some(0x0D) }, 1, epoch)?;
            }
            '\t' => {
                flush(&mut batch)?;
                press_combo(&Combo { modifiers: vec![], key: Some(0x09) }, 1, epoch)?;
            }
            _ => {
                let mut units = [0u16; 2];
                for unit in ch.encode_utf16(&mut units) {
                    batch.push(key(0, *unit, KEYEVENTF_UNICODE));
                    batch.push(key(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                }
                if batch.len() >= 32 {
                    flush(&mut batch)?;
                }
            }
        }
    }
    flush(&mut batch)
}
