//! Swoop's hands and eyes on Windows.
//!
//! One JSON object per line. In: {"id":1,"cmd":"click","epoch":3,...}.
//! Out: {"id":1,"ok":{...}} or {"id":1,"error":"..."}, plus {"event":"..."} lines.
//!
//! Every action carries an epoch. "abort" and any real mouse or key use by the
//! person retire the current epoch, so an action still queued or half done stops.

mod keys;
mod scale;

#[cfg(windows)]
mod input;
#[cfg(windows)]
mod screen;
#[cfg(windows)]
mod ui;
#[cfg(windows)]
mod watch;
#[cfg(windows)]
mod windowing;

#[cfg(not(windows))]
fn main() {
    eprintln!("swoop-helper only runs on Windows");
    std::process::exit(1);
}

#[cfg(windows)]
pub mod shared {
    use serde_json::Value;
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    static OLDEST_LIVE: AtomicU64 = AtomicU64::new(0);
    static NEWEST_SEEN: AtomicU64 = AtomicU64::new(0);

    pub fn saw_epoch(epoch: u64) {
        NEWEST_SEEN.fetch_max(epoch, Ordering::SeqCst);
    }
    pub fn retire_up_to(epoch: u64) {
        OLDEST_LIVE.fetch_max(epoch + 1, Ordering::SeqCst);
    }
    pub fn retire_current() {
        retire_up_to(NEWEST_SEEN.load(Ordering::SeqCst));
    }
    pub fn check(epoch: u64) -> Result<(), String> {
        if epoch < OLDEST_LIVE.load(Ordering::SeqCst) { Err("stopped".into()) } else { Ok(()) }
    }

    pub fn send(line: &Value) {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

#[cfg(windows)]
fn main() {
    use serde_json::{Value, json};
    use std::io::BufRead;
    use std::sync::mpsc;
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
    use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};

    let args: Vec<String> = std::env::args().collect();
    if let [_, verb, archive, folder] = &args[..]
        && verb == "unpack"
    {
        // tar refuses entries that would land outside the folder.
        let done = std::fs::File::open(archive)
            .and_then(|f| tar::Archive::new(bzip2::read::BzDecoder::new(std::io::BufReader::new(f))).unpack(folder));
        if let Err(e) = done {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }

    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let watcher = watch::start();
    let (queue, jobs) = mpsc::channel::<Value>();

    let worker = std::thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let mut desk = Desk { ui: ui::Ui::new(), own_pids: vec![std::process::id()] };
        for job in jobs {
            let id = job["id"].clone();
            // A bug in one command must not take the whole helper down.
            let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| desk.run(&job)))
                .unwrap_or_else(|_| Err("internal error in the helper".into()));
            shared::send(&match answer {
                Ok(v) => json!({"id": id, "ok": v}),
                Err(e) => json!({"id": id, "error": e}),
            });
        }
    });

    shared::send(&json!({"event": "ready", "version": env!("CARGO_PKG_VERSION")}));

    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(job) = serde_json::from_str::<Value>(&line) else { continue };
        let epoch = job["epoch"].as_u64().unwrap_or(0);
        match job["cmd"].as_str() {
            // These two skip the queue: they must work while an action is running.
            Some("abort") => {
                shared::retire_up_to(epoch);
                shared::send(&json!({"id": job["id"], "ok": {}}));
            }
            Some("watch") => {
                if let Some(r) = job["bar"].as_array().filter(|r| r.len() == 4) {
                    watch::set_bar(std::array::from_fn(|i| r[i].as_f64().unwrap_or(0.0) as i32));
                }
                watcher.set(job["on"].as_bool().unwrap_or(false));
                shared::send(&json!({"id": job["id"], "ok": {}}));
            }
            _ => {
                shared::saw_epoch(epoch);
                if queue.send(job).is_err() {
                    break;
                }
            }
        }
    }
    // Stdin closed: the app is gone, so stop acting at once and leave.
    shared::retire_up_to(u64::MAX - 1);
    drop(queue);
    let _ = worker.join();
}

#[cfg(windows)]
struct Desk {
    ui: ui::Ui,
    own_pids: Vec<u32>,
}

#[cfg(windows)]
impl Desk {
    fn run(&mut self, job: &serde_json::Value) -> Result<serde_json::Value, String> {
        use serde_json::json;
        let num = |k: &str| job[k].as_f64().map(|v| v.round() as i32).ok_or_else(|| format!("missing {k}"));
        let text = |k: &str| job[k].as_str().ok_or_else(|| format!("missing {k}"));
        let epoch = job["epoch"].as_u64().unwrap_or(0);
        let cmd = text("cmd")?;
        // Reading is always fine. Acting needs a live epoch.
        let acting = !matches!(cmd, "hello" | "cursor" | "monitors" | "capture" | "target" | "elements" | "element_at" | "selection" | "apps" | "windows");
        if acting {
            shared::check(epoch)?;
        }
        match cmd {
            "hello" => {
                if let Some(list) = job["ownPids"].as_array() {
                    self.own_pids.extend(list.iter().filter_map(|p| p.as_u64()).map(|p| p as u32));
                    watch::set_own(self.own_pids.clone());
                }
                Ok(json!({"version": env!("CARGO_PKG_VERSION")}))
            }
            "cursor" => {
                let (x, y) = input::cursor();
                Ok(json!({"x": x, "y": y}))
            }
            "monitors" => Ok(json!(screen::monitors())),
            "capture" => screen::capture(job),
            "target" => Ok(windowing::describe(windowing::target(&self.own_pids))),
            "windows" => Ok(json!(windowing::list(&self.own_pids))),
            "activate" => {
                let hwnd = job["hwnd"].as_i64().ok_or("missing hwnd")?;
                windowing::activate(hwnd as isize)?;
                Ok(json!({}))
            }
            "focus_target" => {
                windowing::focus_target(&self.own_pids);
                Ok(json!({}))
            }
            "elements" => self.ui.elements(windowing::target(&self.own_pids), job["limit"].as_u64().unwrap_or(120) as usize),
            "element_at" => self.ui.element_at(num("x")?, num("y")?),
            "selection" => self.ui.selection(),
            "press" => self.ui.press(num("n")?, job["snapshot"].as_u64().unwrap_or(0), epoch),
            "locate" => self.ui.locate(num("n")?, job["snapshot"].as_u64().unwrap_or(0)),
            "move" => {
                input::glide(num("x")?, num("y")?, job["ms"].as_u64().unwrap_or(0), epoch)?;
                Ok(json!({}))
            }
            "click" => {
                let (x, y) = (num("x")?, num("y")?);
                input::glide(x, y, job["ms"].as_u64().unwrap_or(0), epoch)?;
                input::click(job["button"].as_str().unwrap_or("left"), job["count"].as_u64().unwrap_or(1) as u32, job["modifiers"].as_str().unwrap_or(""), epoch)?;
                Ok(json!({}))
            }
            "drag" => {
                input::drag((num("x")?, num("y")?), (num("x2")?, num("y2")?), epoch)?;
                Ok(json!({}))
            }
            "scroll" => {
                input::glide(num("x")?, num("y")?, 0, epoch)?;
                input::scroll(num("dx").unwrap_or(0), num("dy").unwrap_or(0), epoch)?;
                Ok(json!({}))
            }
            "type" => {
                windowing::focus_target(&self.own_pids);
                input::type_text(text("text")?, job["softNewlines"].as_bool().unwrap_or(false), epoch)?;
                Ok(json!({}))
            }
            "key" => {
                let combo = keys::parse(text("combo")?)?;
                windowing::focus_target(&self.own_pids);
                input::press_combo(&combo, job["times"].as_u64().unwrap_or(1).clamp(1, 50) as u32, epoch)?;
                Ok(json!({}))
            }
            "launch" => {
                windowing::launch(text("target")?, job["args"].as_str())?;
                Ok(json!({}))
            }
            "apps" => Ok(json!(windowing::apps())),
            other => Err(format!("unknown command {other}")),
        }
    }
}
