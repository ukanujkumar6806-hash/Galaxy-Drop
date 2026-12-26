//! Prints which UI Automation calls work. Run it when controls are not found.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() -> windows::core::Result<()> {
    use std::mem::ManuallyDrop;
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Variant::*;
    use windows::Win32::UI::Accessibility::*;
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        std::thread::sleep(std::time::Duration::from_secs(2));
        let a: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))?;
        let cache = a.CreateCacheRequest()?;
        for p in [UIA_NamePropertyId, UIA_ControlTypePropertyId, UIA_BoundingRectanglePropertyId, UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_HasKeyboardFocusPropertyId, UIA_IsPasswordPropertyId, UIA_AutomationIdPropertyId, UIA_HelpTextPropertyId, UIA_ValueValuePropertyId, UIA_ToggleToggleStatePropertyId, UIA_SelectionItemIsSelectedPropertyId] {
            println!("AddProperty {} {:?}", p.0, cache.AddProperty(p).map_err(|e| e.code()));
        }
        let number = |v: i32| VARIANT { Anonymous: VARIANT_0 { Anonymous: ManuallyDrop::new(VARIANT_0_0 { vt: VT_I4, wReserved1: 0, wReserved2: 0, wReserved3: 0, Anonymous: VARIANT_0_0_0 { lVal: v } }) } };
        let one = a.CreatePropertyCondition(UIA_ControlTypePropertyId, &number(UIA_ButtonControlTypeId.0 as i32));
        println!("CreatePropertyCondition {:?}", one.as_ref().map(|_| ()).map_err(|e| e.code()));
        if let Ok(one) = &one {
            println!("CreateOrCondition {:?}", a.CreateOrCondition(one, one).map(|_| ()).map_err(|e| e.code()));
        }
        println!("ControlViewCondition {:?}", a.ControlViewCondition().map(|_| ()).map_err(|e| e.code()));
        let root = a.ElementFromHandle(GetForegroundWindow());
        println!("ElementFromHandle {:?}", root.as_ref().map(|_| ()).map_err(|e| e.code()));
        if let (Ok(root), Ok(all)) = (root, a.CreateTrueCondition()) {
            let list = root.FindAllBuildCache(TreeScope_Descendants, &all, &cache);
            println!("FindAllBuildCache {:?}", list.as_ref().map(|l| l.Length()).map_err(|e| e.code()));
            if let Ok(list) = list {
                for i in 0..list.Length()?.min(20) {
                    let e = list.GetElement(i)?;
                    println!("  {:?} {:?} {:?}", e.CachedName(), e.CachedControlType(), e.CachedBoundingRectangle());
                }
            }
        }
    }
    Ok(())
}
