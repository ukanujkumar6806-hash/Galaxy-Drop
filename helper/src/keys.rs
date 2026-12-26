//! Turns "ctrl+shift+t" into Windows virtual key codes.

/// One key press: the modifiers to hold, then the key to tap.
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Combo {
    pub modifiers: Vec<u16>,
    pub key: Option<u16>,
}

const CTRL: u16 = 0xA2;
const SHIFT: u16 = 0xA0;
const ALT: u16 = 0xA4;
const WIN: u16 = 0x5B;

fn modifier(name: &str) -> Option<u16> {
    Some(match name {
        "ctrl" | "control" | "cmd" | "command" => CTRL,
        "shift" => SHIFT,
        "alt" | "option" => ALT,
        "win" | "windows" | "super" | "meta" => WIN,
        _ => return None,
    })
}

fn named(name: &str) -> Option<u16> {
    Some(match name {
        "enter" | "return" => 0x0D,
        "tab" => 0x09,
        "esc" | "escape" => 0x1B,
        "space" => 0x20,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" | "page_up" => 0x21,
        "pagedown" | "pgdn" | "page_down" => 0x22,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        "printscreen" | "prtsc" => 0x2C,
        "apps" | "contextmenu" => 0x5D,
        "capslock" => 0x14,
        "volumeup" => 0xAF,
        "volumedown" => 0xAE,
        "volumemute" | "mute" => 0xAD,
        "playpause" | "mediaplaypause" => 0xB3,
        "nexttrack" | "medianext" => 0xB0,
        "prevtrack" | "mediaprevious" => 0xB1,
        "browserback" => 0xA6,
        "browserforward" => 0xA7,
        "plus" => 0xBB,
        "minus" => 0xBD,
        "comma" => 0xBC,
        "period" | "dot" => 0xBE,
        "slash" => 0xBF,
        "semicolon" => 0xBA,
        "quote" => 0xDE,
        "backslash" => 0xDC,
        "backquote" | "backtick" => 0xC0,
        "bracketleft" => 0xDB,
        "bracketright" => 0xDD,
        _ => return None,
    })
}

fn single(name: &str) -> Option<u16> {
    let mut chars = name.chars();
    let (first, rest) = (chars.next()?, chars.next());
    if rest.is_none() {
        return Some(match first {
            'a'..='z' => first.to_ascii_uppercase() as u16,
            '0'..='9' => first as u16,
            '=' => 0xBB,
            '-' => 0xBD,
            ',' => 0xBC,
            '.' => 0xBE,
            '/' => 0xBF,
            ';' => 0xBA,
            '\'' => 0xDE,
            '\\' => 0xDC,
            '`' => 0xC0,
            '[' => 0xDB,
            ']' => 0xDD,
            _ => return None,
        });
    }
    if first == 'f' {
        let n: u16 = name[1..].parse().ok()?;
        if (1..=24).contains(&n) {
            return Some(0x70 + n - 1);
        }
    }
    None
}

pub fn parse(combo: &str) -> Result<Combo, String> {
    let lower = combo.trim().to_lowercase();
    if lower.is_empty() {
        return Err("no key given".into());
    }
    // "ctrl++" means Ctrl and the plus key.
    let lower = if lower == "+" {
        "plus".to_string()
    } else if let Some(head) = lower.strip_suffix("++") {
        format!("{head}+plus")
    } else {
        lower
    };
    let mut modifiers = Vec::new();
    let mut key = None;
    for part in lower.split('+').map(str::trim) {
        if let Some(m) = modifier(part) {
            if !modifiers.contains(&m) {
                modifiers.push(m);
            }
            continue;
        }
        let vk = named(part)
            .or_else(|| single(part))
            .ok_or_else(|| format!("unknown key \"{part}\" in \"{combo}\""))?;
        if key.replace(vk).is_some() {
            return Err(format!("\"{combo}\" has more than one main key; send them one at a time"));
        }
    }
    Ok(Combo { modifiers, key })
}

/// Keys on the grey cluster need the extended flag, or apps see the numpad ones.
pub fn is_extended(vk: u16) -> bool {
    matches!(vk, 0x21..=0x28 | 0x2C..=0x2E | 0x5B..=0x5D | 0xA6..=0xB7)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combos() {
        assert_eq!(parse("Ctrl+Shift+T").unwrap(), Combo { modifiers: vec![CTRL, SHIFT], key: Some(0x54) });
        assert_eq!(parse("enter").unwrap(), Combo { modifiers: vec![], key: Some(0x0D) });
        assert_eq!(parse("win").unwrap(), Combo { modifiers: vec![WIN], key: None });
        assert_eq!(parse("alt+f4").unwrap().key, Some(0x73));
        assert_eq!(parse("ctrl++").unwrap().key, Some(0xBB));
        assert_eq!(parse("ctrl+-").unwrap().key, Some(0xBD));
    }

    #[test]
    fn rejects_nonsense() {
        assert!(parse("").is_err());
        assert!(parse("ctrl+banana").is_err());
        assert!(parse("a+b").is_err());
        assert!(parse("f25").is_err());
    }
}
