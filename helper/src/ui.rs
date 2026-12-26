//! Reads buttons, fields and links through UI Automation, and presses them.

use crate::{input, shared::check, windowing};
use serde_json::{Value, json};
use std::mem::ManuallyDrop;
use std::sync::mpsc;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Variant::*;
use windows::Win32::UI::Accessibility::*;
use windows::core::{BSTR, Interface};

const KINDS: [(UIA_CONTROLTYPE_ID, &str); 18] = [
    (UIA_ButtonControlTypeId, "button"),
    (UIA_EditControlTypeId, "field"),
    (UIA_HyperlinkControlTypeId, "link"),
    (UIA_MenuItemControlTypeId, "menu item"),
    (UIA_CheckBoxControlTypeId, "checkbox"),
    (UIA_RadioButtonControlTypeId, "radio"),
    (UIA_ComboBoxControlTypeId, "dropdown"),
    (UIA_ListItemControlTypeId, "list item"),
    (UIA_TabItemControlTypeId, "tab"),
    (UIA_TreeItemControlTypeId, "tree item"),
    (UIA_SplitButtonControlTypeId, "split button"),
    (UIA_SliderControlTypeId, "slider"),
    (UIA_SpinnerControlTypeId, "spinner"),
    (UIA_DocumentControlTypeId, "document"),
    (UIA_DataItemControlTypeId, "row"),
    (UIA_HeaderItemControlTypeId, "column header"),
    (UIA_CalendarControlTypeId, "calendar"),
    (UIA_ScrollBarControlTypeId, "scroll bar"),
];

fn kind_name(id: UIA_CONTROLTYPE_ID) -> &'static str {
    KINDS.iter().find(|(k, _)| *k == id).map_or("other", |(_, n)| n)
}

pub struct Ui {
    auto: Option<IUIAutomation>,
    snapshot: u64,
    items: Vec<IUIAutomationElement>,
}

/// UI Automation objects made in the multithreaded apartment may be used from
/// any thread in it. The bindings can't know that, so this says it.
struct Shared<T>(T);
unsafe impl<T> Send for Shared<T> {}
impl<T> Shared<T> {
    fn take(self) -> T {
        self.0
    }
}

fn variant_i32(v: i32) -> VARIANT {
    VARIANT {
        Anonymous: VARIANT_0 {
            Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                vt: VT_I4,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: VARIANT_0_0_0 { lVal: v },
            }),
        },
    }
}

/// A property the control really has. Windows answers with a placeholder
/// object, not a value, for one it doesn't support, and that gives None here.
fn cached(e: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<VARIANT> {
    unsafe { e.GetCachedPropertyValueEx(id, true) }.ok()
}

fn cached_text(e: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<String> {
    let mut v = cached(e, id)?;
    unsafe {
        let text = (v.Anonymous.Anonymous.vt == VT_BSTR).then(|| String::from_utf16_lossy(&v.Anonymous.Anonymous.Anonymous.bstrVal));
        let _ = VariantClear(&mut v);
        text
    }
}

fn cached_number(e: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<i32> {
    let mut v = cached(e, id)?;
    unsafe {
        let inner = &v.Anonymous.Anonymous;
        let number = match inner.vt {
            VT_I4 => Some(inner.Anonymous.lVal),
            VT_BOOL => Some(inner.Anonymous.boolVal.0 as i32),
            _ => None,
        };
        let _ = VariantClear(&mut v);
        number
    }
}

fn read(text: windows::core::Result<BSTR>) -> String {
    text.map(|t| String::from_utf16_lossy(&t)).unwrap_or_default()
}

fn trimmed(text: &str, max: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max { clean } else { clean.chars().take(max - 1).chain(['…']).collect() }
}

fn centre(r: &RECT) -> (i32, i32) {
    ((r.left + r.right) / 2, (r.top + r.bottom) / 2)
}

impl Ui {
    pub fn new() -> Self {
        let auto: Option<IUIAutomation> = unsafe {
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
                .ok()
        };
        // A frozen app must not freeze Swoop.
        if let Some(two) = auto.as_ref().and_then(|a| a.cast::<IUIAutomation2>().ok()) {
            unsafe {
                let _ = two.SetConnectionTimeout(1200);
                let _ = two.SetTransactionTimeout(1500);
            }
        }
        Ui { auto, snapshot: 0, items: Vec::new() }
    }

    fn auto(&self) -> Result<&IUIAutomation, String> {
        self.auto.as_ref().ok_or_else(|| "UI Automation is not available".into())
    }

    pub fn elements(&mut self, target: Option<HWND>, limit: usize) -> Result<Value, String> {
        self.snapshot += 1;
        self.items.clear();
        let window = windowing::describe(target);
        let empty = json!({"snapshot": self.snapshot, "window": window, "items": [], "truncated": false});
        let (Some(target), Ok(auto)) = (target, self.auto()) else { return Ok(empty) };
        let found = unsafe { find(auto, target, limit) };
        let (elements, truncated) = match found {
            Ok(found) => found,
            Err(e) => {
                // Not fatal: the model can still work from the picture.
                let mut answer = empty;
                answer["note"] = json!(format!("controls could not be read: {e}"));
                return Ok(answer);
            }
        };
        let mut items = Vec::with_capacity(elements.len());
        for e in elements {
            let n = self.items.len() + 1;
            if let Some(described) = unsafe { describe(&e, n) } {
                items.push(described);
                self.items.push(e);
            }
        }
        Ok(json!({"snapshot": self.snapshot, "window": window, "items": items, "truncated": truncated}))
    }

    fn item(&self, n: i32, snapshot: u64) -> Result<&IUIAutomationElement, String> {
        if snapshot != self.snapshot {
            return Err("the screen has been read again since; use the newest numbers".into());
        }
        usize::try_from(n - 1).ok().and_then(|i| self.items.get(i)).ok_or_else(|| format!("there is no element {n}"))
    }

    fn live_rect(&self, n: i32, snapshot: u64) -> Result<RECT, String> {
        let r = unsafe { self.item(n, snapshot)?.CurrentBoundingRectangle() }
            .map_err(|_| format!("element {n} is gone; look again"))?;
        if r.right <= r.left || r.bottom <= r.top {
            return Err(format!("element {n} is no longer on screen; look again"));
        }
        Ok(r)
    }

    pub fn locate(&self, n: i32, snapshot: u64) -> Result<Value, String> {
        let r = self.live_rect(n, snapshot)?;
        let (x, y) = centre(&r);
        Ok(json!({"x": x, "y": y, "rect": [r.left, r.top, r.right - r.left, r.bottom - r.top]}))
    }

    /// Presses a control. Simple controls are pressed directly, without the
    /// mouse. Everything else, and anything that refuses, gets a real click.
    pub fn press(&self, n: i32, snapshot: u64, epoch: u64) -> Result<Value, String> {
        let element = self.item(n, snapshot)?.clone();
        let rect = self.live_rect(n, snapshot)?;
        let (x, y) = centre(&rect);
        if !unsafe { element.CurrentIsEnabled() }.map_or(true, |b| b.as_bool()) {
            return Err(format!("element {n} is greyed out"));
        }
        check(epoch)?;
        let kind = unsafe { element.CurrentControlType() }.unwrap_or_default();
        let direct = [
            UIA_ButtonControlTypeId,
            UIA_HyperlinkControlTypeId,
            UIA_MenuItemControlTypeId,
            UIA_CheckBoxControlTypeId,
            UIA_RadioButtonControlTypeId,
            UIA_TabItemControlTypeId,
        ]
        .contains(&kind);
        if direct && press_directly(element) {
            return Ok(json!({"x": x, "y": y, "how": "direct"}));
        }
        input::glide(x, y, 90, epoch)?;
        input::click("left", 1, "", epoch)?;
        Ok(json!({"x": x, "y": y, "how": "click"}))
    }

    /// What is under a point, and what it sits in. The safety check uses the names.
    pub fn element_at(&self, x: i32, y: i32) -> Result<Value, String> {
        let auto = self.auto()?;
        unsafe {
            let Ok(mut e) = auto.ElementFromPoint(POINT { x, y }) else { return Ok(json!({"chain": []})) };
            let walker = auto.ControlViewWalker().ok();
            let mut chain = Vec::new();
            for _ in 0..4 {
                let kind = e.CurrentControlType().unwrap_or_default();
                chain.push(json!({
                    "type": kind_name(kind),
                    "name": trimmed(&read(e.CurrentName()), 100),
                    "password": e.CurrentIsPassword().is_ok_and(|b| b.as_bool()),
                }));
                let Some(parent) = walker.as_ref().and_then(|w| w.GetParentElement(&e).ok()) else { break };
                e = parent;
            }
            Ok(json!({ "chain": chain }))
        }
    }

    /// The focused control, and any text selected in it.
    pub fn selection(&self) -> Result<Value, String> {
        let auto = self.auto()?;
        unsafe {
            let Ok(e) = auto.GetFocusedElement() else { return Ok(json!({})) };
            let password = e.CurrentIsPassword().is_ok_and(|b| b.as_bool());
            let mut text = String::new();
            if !password
                && let Ok(pattern) = e.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                && let Ok(ranges) = pattern.GetSelection()
            {
                for i in 0..ranges.Length().unwrap_or(0).min(8) {
                    if let Ok(t) = ranges.GetElement(i).and_then(|r| r.GetText(4000)) {
                        text.push_str(&read(Ok(t)));
                    }
                }
            }
            Ok(json!({
                "type": kind_name(e.CurrentControlType().unwrap_or_default()),
                "name": trimmed(&read(e.CurrentName()), 100),
                "password": password,
                "text": text,
            }))
        }
    }
}

unsafe fn find(auto: &IUIAutomation, target: HWND, limit: usize) -> windows::core::Result<(Vec<IUIAutomationElement>, bool)> {
    unsafe {
        let cache = auto.CreateCacheRequest()?;
        for p in [
            UIA_NamePropertyId,
            UIA_ControlTypePropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_IsEnabledPropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_HasKeyboardFocusPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_AutomationIdPropertyId,
            UIA_HelpTextPropertyId,
            UIA_ValueValuePropertyId,
            UIA_ToggleToggleStatePropertyId,
            UIA_SelectionItemIsSelectedPropertyId,
        ] {
            cache.AddProperty(p)?;
        }
        let kinds = KINDS
            .iter()
            .map(|(id, _)| auto.CreatePropertyCondition(UIA_ControlTypePropertyId, &variant_i32(id.0 as i32)).map(Some))
            .collect::<windows::core::Result<Vec<Option<IUIAutomationCondition>>>>()?;
        let wanted = auto.CreateOrConditionFromNativeArray(&kinds)?;

        let mut elements = Vec::new();
        let mut truncated = false;
        // Open menus and dropdown lists are windows of their own. Read them first.
        let mut roots = windowing::popups_of(target);
        roots.push(target);
        for root in roots {
            let Ok(list) = auto.ElementFromHandle(root).and_then(|r| r.FindAllBuildCache(TreeScope_Descendants, &wanted, &cache)) else { continue };
            let count = list.Length().unwrap_or(0);
            for i in 0..count {
                if elements.len() >= limit {
                    truncated = true;
                    break;
                }
                let Ok(e) = list.GetElement(i) else { continue };
                if e.CachedIsOffscreen().is_ok_and(|b| b.as_bool()) {
                    continue;
                }
                elements.push(e);
            }
        }
        Ok((elements, truncated))
    }
}

unsafe fn describe(e: &IUIAutomationElement, n: usize) -> Option<Value> {
    unsafe {
        let r = e.CachedBoundingRectangle().ok()?;
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        if w < 3 || h < 3 {
            return None;
        }
        let kind = e.CachedControlType().ok()?;
        let password = e.CachedIsPassword().is_ok_and(|b| b.as_bool());
        let mut name = trimmed(&read(e.CachedName()), 90);
        if name.is_empty() {
            name = trimmed(&read(e.CachedHelpText()), 90);
        }
        let editable = [UIA_EditControlTypeId, UIA_ComboBoxControlTypeId, UIA_SpinnerControlTypeId, UIA_SliderControlTypeId].contains(&kind);
        let mut v = json!({"n": n, "type": kind_name(kind), "name": name, "x": r.left, "y": r.top, "w": w, "h": h});
        if password {
            v["password"] = json!(true);
        } else if editable && let Some(value) = cached_text(e, UIA_ValueValuePropertyId) {
            let value = trimmed(&value, 80);
            if !value.is_empty() {
                v["value"] = json!(value);
            }
        }
        // Nameless things only add noise, unless you can type in them.
        if v["name"] == "" && !editable && kind != UIA_DocumentControlTypeId {
            let id = trimmed(&read(e.CachedAutomationId()), 40);
            if id.is_empty() || id.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            v["name"] = json!(id);
        }
        if let Some(state) = cached_number(e, UIA_ToggleToggleStatePropertyId) {
            v["on"] = json!(state == ToggleState_On.0 as i32);
        }
        if cached_number(e, UIA_SelectionItemIsSelectedPropertyId).is_some_and(|b| b != 0) {
            v["selected"] = json!(true);
        }
        if e.CachedHasKeyboardFocus().is_ok_and(|b| b.as_bool()) {
            v["focused"] = json!(true);
        }
        if e.CachedIsEnabled().is_ok_and(|b| !b.as_bool()) {
            v["disabled"] = json!(true);
        }
        Some(v)
    }
}

/// True if the control took the press. A button that opens a dialog can hold
/// the call until the dialog closes, so after a moment we stop waiting.
fn press_directly(element: IUIAutomationElement) -> bool {
    let (tell, told) = mpsc::channel();
    let element = Shared(element);
    std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let e = element.take();
        let done = if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            p.Invoke().is_ok()
        } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
            p.Toggle().is_ok()
        } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
            p.Select().is_ok()
        } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
            p.Expand().is_ok()
        } else {
            false
        };
        let _ = tell.send(done);
    });
    told.recv_timeout(Duration::from_millis(600)).unwrap_or(true)
}
