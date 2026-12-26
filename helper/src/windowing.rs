//! Finding, describing, switching and starting windows.

use crate::input::MARK;
use serde_json::{Value, json};
use std::ffi::c_void;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, PCWSTR, PWSTR, w};

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

fn title(hwnd: HWND) -> String {
    let mut buf = [0u16; 300];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn class(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// Store apps keep hidden "cloaked" windows around. They look visible but are not.
fn on_screen(hwnd: HWND) -> bool {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return false;
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut cloaked).cast::<c_void>(), 4);
        cloaked == 0
    }
}

fn is_shell(hwnd: HWND) -> bool {
    matches!(class(hwnd).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

fn all() -> Vec<HWND> {
    unsafe extern "system" fn each(hwnd: HWND, list: LPARAM) -> BOOL {
        unsafe { &mut *(list.0 as *mut Vec<HWND>) }.push(hwnd);
        true.into()
    }
    let mut list: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&raw mut list as isize));
    }
    list
}

/// The window to work in: the one in front, looking past Swoop's own.
pub fn target(own: &[u32]) -> Option<HWND> {
    let front = unsafe { GetForegroundWindow() };
    if !front.is_invalid() && !own.contains(&pid_of(front)) {
        return Some(front);
    }
    all().into_iter().find(|&h| on_screen(h) && !own.contains(&pid_of(h)) && !title(h).is_empty() && !is_shell(h))
}

pub fn popups_of(target: HWND) -> Vec<HWND> {
    let pid = pid_of(target);
    all()
        .into_iter()
        .take_while(|&h| h != target) // only what is drawn above it
        .filter(|&h| pid_of(h) == pid && on_screen(h))
        .filter(|&h| {
            let c = class(h);
            c == "#32768" || c.contains("Popup") || c == "ComboLBox" || c.contains("DropDown")
        })
        .take(4)
        .collect()
}

fn exe(pid: u32) -> (String, bool) {
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return (String::new(), true) };
        let mut buf = [0u16; 520];
        let mut len = buf.len() as u32;
        let path = match QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) {
            Ok(()) => String::from_utf16_lossy(&buf[..len as usize]),
            Err(_) => String::new(),
        };
        let up = elevated(process);
        let _ = CloseHandle(process);
        (path.rsplit('\\').next().unwrap_or("").to_string(), up)
    }
}

unsafe fn elevated(process: HANDLE) -> bool {
    unsafe {
        let mut token = HANDLE::default();
        // Not being allowed to ask is itself the answer: it runs above us.
        if OpenProcessToken(process, TOKEN_QUERY, &mut token).is_err() {
            return true;
        }
        let mut info = TOKEN_ELEVATION::default();
        let mut size = 0;
        let ok = GetTokenInformation(token, TokenElevation, Some((&raw mut info).cast()), size_of::<TOKEN_ELEVATION>() as u32, &mut size);
        let _ = CloseHandle(token);
        ok.is_ok() && info.TokenIsElevated != 0
    }
}

pub fn describe(hwnd: Option<HWND>) -> Value {
    let Some(hwnd) = hwnd else { return Value::Null };
    let mut r = RECT::default();
    unsafe {
        let _ = GetWindowRect(hwnd, &mut r);
    }
    let (exe, up) = exe(pid_of(hwnd));
    let (_, we_are_up) = self::exe(std::process::id());
    json!({
        "hwnd": hwnd.0 as i64, "title": title(hwnd), "exe": exe,
        "blocked": up && !we_are_up,
        "x": r.left, "y": r.top, "w": r.right - r.left, "h": r.bottom - r.top,
    })
}

pub fn list(own: &[u32]) -> Vec<Value> {
    all()
        .into_iter()
        .filter(|&h| unsafe { IsWindowVisible(h) }.as_bool() && !title(h).is_empty() && !is_shell(h) && !own.contains(&pid_of(h)))
        .filter(|&h| on_screen(h) || unsafe { IsIconic(h) }.as_bool())
        .filter(|&h| unsafe { GetWindowLongPtrW(h, GWL_EXSTYLE) } as u32 & WS_EX_TOOLWINDOW.0 == 0)
        .map(|h| json!({"hwnd": h.0 as i64, "title": title(h), "exe": exe(pid_of(h)).0}))
        .collect()
}

pub fn activate(hwnd: isize) -> Result<(), String> {
    let hwnd = HWND(hwnd as *mut c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return Err("that window has closed".into());
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if GetForegroundWindow() == hwnd {
            return Ok(());
        }
        if !SetForegroundWindow(hwnd).as_bool() {
            // Windows only lets the app with the latest input switch windows.
            // A tap on an unused key makes that us.
            let tap = |flags| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: MARK } },
            };
            SendInput(&[tap(KEYBD_EVENT_FLAGS(0)), tap(KEYEVENTF_KEYUP)], size_of::<INPUT>() as i32);
            let _ = SetForegroundWindow(hwnd);
        }
        for _ in 0..20 {
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    }
    Err("Windows would not bring that window to the front".into())
}

/// Before typing: if Swoop's own bar is in front, go back to the person's window.
pub fn focus_target(own: &[u32]) {
    let front = unsafe { GetForegroundWindow() };
    if (front.is_invalid() || own.contains(&pid_of(front)))
        && let Some(t) = target(own)
    {
        let _ = activate(t.0 as isize);
    }
}

pub fn launch(what: &str, args: Option<&str>) -> Result<(), String> {
    let (file, params) = (HSTRING::from(what), args.map(HSTRING::from));
    let result = unsafe {
        ShellExecuteW(None, w!("open"), &file, params.as_ref().map_or(PCWSTR::null(), |p| PCWSTR(p.as_ptr())), None, SW_SHOWNORMAL)
    };
    // By old convention, anything above 32 means it worked.
    if result.0 as usize > 32 { Ok(()) } else { Err(format!("Windows could not open \"{what}\"")) }
}

/// Everything in the Start menu's app list, Store apps included.
pub fn apps() -> Vec<Value> {
    unsafe fn text(item: &IShellItem, form: SIGDN) -> Option<String> {
        unsafe {
            let p = item.GetDisplayName(form).ok()?;
            let s = p.to_string().ok();
            CoTaskMemFree(Some(p.0.cast_const().cast()));
            s
        }
    }
    let mut found = Vec::new();
    unsafe {
        let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) else { return found };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return found };
        loop {
            let mut one = [None];
            if items.Next(&mut one, None).is_err() {
                break;
            }
            let Some(item) = one[0].take() else { break };
            if let (Some(name), Some(id)) = (text(&item, SIGDN_NORMALDISPLAY), text(&item, SIGDN_PARENTRELATIVEPARSING)) {
                found.push(json!({"name": name, "id": id}));
            }
        }
    }
    found
}
