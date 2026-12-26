//! Notices when the person uses the mouse or keyboard while Swoop is working.
//!
//! Only installed during a task. It reports that input happened, never which
//! key it was, except Esc, which stops Swoop.

use crate::input::{MARK, was_ours};
use crate::shared;
use serde_json::json;
use std::cell::RefCell;
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Where Swoop's bar is, and which processes are Swoop's.
static OWN: Mutex<(Vec<u32>, [i32; 4])> = Mutex::new((Vec::new(), [0; 4]));

pub fn set_own(pids: Vec<u32>) {
    if let Ok(mut own) = OWN.lock() {
        own.0 = pids;
    }
}
pub fn set_bar(rect: [i32; 4]) {
    if let Ok(mut own) = OWN.lock() {
        own.1 = rect;
    }
}
fn over_bar(x: i32, y: i32) -> bool {
    OWN.lock().is_ok_and(|own| {
        let [bx, by, bw, bh] = own.1;
        x >= bx && y >= by && x < bx + bw && y < by + bh
    })
}
fn typing_to_swoop() -> bool {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
    }
    OWN.lock().is_ok_and(|own| own.0.contains(&pid))
}

const TURN_ON: u32 = WM_APP + 1;
const TURN_OFF: u32 = WM_APP + 2;

pub struct Watcher {
    thread: u32,
}

impl Watcher {
    pub fn set(&self, on: bool) {
        unsafe {
            let _ = PostThreadMessageW(self.thread, if on { TURN_ON } else { TURN_OFF }, WPARAM(0), LPARAM(0));
        }
    }
}

struct State {
    events: mpsc::Sender<&'static str>,
    moved: f64,
    last: (i32, i32),
    since: Instant,
    last_esc: Option<Instant>,
    quiet_until: Instant,
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
}

fn report(kind: &'static str) {
    STATE.with_borrow_mut(|s| {
        let Some(s) = s else { return };
        // Stop our own half-done action right here, before the app even hears of it.
        shared::retire_current();
        // One message per burst is plenty. Esc always gets through.
        if kind == "esc" || kind == "esc2" || Instant::now() > s.quiet_until {
            s.quiet_until = Instant::now() + Duration::from_millis(250);
            let _ = s.events.send(kind);
        }
    });
}

unsafe extern "system" fn on_mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let info = unsafe { &*(l.0 as *const MSLLHOOKSTRUCT) };
        if info.dwExtraInfo == MARK {
            STATE.with_borrow_mut(|s| s.iter_mut().for_each(|s| s.last = (info.pt.x, info.pt.y)));
        } else {
            if over_bar(info.pt.x, info.pt.y) || (w.0 as u32 == WM_MOUSEMOVE && was_ours(info.pt.x, info.pt.y)) {
                // Using Swoop's bar, or an echo of our own move.
                STATE.with_borrow_mut(|s| s.iter_mut().for_each(|s| s.last = (info.pt.x, info.pt.y)));
            } else if w.0 as u32 == WM_MOUSEMOVE {
                // A bumped desk is not a takeover: ask for a real movement. The first
                // event after a pause only says where the mouse is, not that it moved.
                let far = STATE.with_borrow_mut(|s| {
                    let Some(s) = s else { return false };
                    let (px, py) = std::mem::replace(&mut s.last, (info.pt.x, info.pt.y));
                    if s.since.elapsed() > Duration::from_millis(400) {
                        s.since = Instant::now();
                        s.moved = 0.0;
                        return false;
                    }
                    s.moved += (((info.pt.x - px).pow(2) + (info.pt.y - py).pow(2)) as f64).sqrt();
                    s.moved > 14.0
                });
                if far {
                    report("mouse");
                }
            } else if matches!(w.0 as u32, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
                report("mouse");
            }
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

unsafe extern "system" fn on_key(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && matches!(w.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
        let info = unsafe { &*(l.0 as *const KBDLLHOOKSTRUCT) };
        if info.dwExtraInfo != MARK {
            if info.vkCode == 0x1B {
                let twice = STATE.with_borrow_mut(|s| {
                    let Some(s) = s else { return false };
                    let now = Instant::now();
                    let twice = s.last_esc.is_some_and(|t| now - t < Duration::from_millis(700));
                    s.last_esc = if twice { None } else { Some(now) };
                    twice
                });
                report(if twice { "esc2" } else { "esc" });
            } else if !typing_to_swoop() {
                report("key");
            }
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

pub fn start() -> Watcher {
    let (events, inbox) = mpsc::channel::<&'static str>();
    // Hooks must return fast, so another thread does the writing.
    std::thread::spawn(move || {
        for kind in inbox {
            shared::send(&json!({"event": "user", "kind": kind}));
        }
    });
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || unsafe {
        STATE.set(Some(State {
            events,
            moved: 0.0,
            last: (0, 0),
            since: Instant::now(),
            last_esc: None,
            quiet_until: Instant::now(),
        }));
        let mut msg = MSG::default();
        // Makes the message queue exist before anyone posts to it.
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let _ = tell.send(GetCurrentThreadId());
        let module = GetModuleHandleW(None).ok().map(|m| m.into());
        let mut hooks: Vec<HHOOK> = Vec::new();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            match msg.message {
                TURN_ON if hooks.is_empty() => {
                    hooks.extend(SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), module, 0).ok());
                    hooks.extend(SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), module, 0).ok());
                }
                TURN_OFF => {
                    for hook in hooks.drain(..) {
                        let _ = UnhookWindowsHookEx(hook);
                    }
                }
                _ => {
                    DispatchMessageW(&msg);
                }
            }
        }
    });
    Watcher { thread: told.recv().unwrap_or(0) }
}
