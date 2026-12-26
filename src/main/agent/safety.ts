// Decides, in code, when a person must say yes. The model can ask for approval
// itself, but nothing here depends on the model behaving well.

export interface Target {
  type: string;
  name: string;
  password?: boolean;
}
export interface Place {
  exe: string;
  title: string;
  /** What the action lands on, nearest first. Empty when unknown. */
  targets: Target[];
}
export type Verdict = { kind: 'ok' } | { kind: 'ask'; what: string } | { kind: 'never'; why: string };

const ok: Verdict = { kind: 'ok' };
const ask = (what: string): Verdict => ({ kind: 'ask', what });
const never = (why: string): Verdict => ({ kind: 'never', why });

const RISKY =
  /\b(send|submit|post|publish|tweet|delete|erase|remove|discard|don.?t save|empty recycle bin|pay|buy|purchase|place (?:your )?order|order now|subscribe|donate|transfer|withdraw|book now|confirm|uninstall|install|format|factory reset|reset this pc|unfriend|deactivate|close account|revoke|bhejen|enviar|senden|envoyer|löschen|supprimer|eliminar)\b|भेजें|हटाएं/i;
const PRESSABLE = new Set(['button', 'link', 'menu item', 'split button', 'other']);

const TERMINALS = /^(windowsterminal|wt|cmd|powershell|powershell_ise|pwsh|conhost|openconsole|wsl|wslhost|bash|mintty|putty|alacritty|wezterm-gui|regedit)\.exe$/i;
const CHAT_APPS = /^(whatsapp(\.root)?|slack|teams|ms-teams|discord|telegram|signal|messenger|zoom|skype|line|viber|wechat)\.exe$/i;
const BROWSERS = /^(chrome|msedge|firefox|brave|opera|vivaldi|arc|zen)\.exe$/i;
const CHAT_SITES = /\b(whatsapp|messenger|slack|discord|telegram|teams|instagram|linkedin|google chat|messages)\b/i;
const PROGRAMS = /\.(exe|msi|msix|appx|bat|cmd|com|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|scr|reg|lnk|url|jar|py|cpl|msc|inf|dll)$/i;

export const isChat = (place: Place) => CHAT_APPS.test(place.exe) || (BROWSERS.test(place.exe) && CHAT_SITES.test(place.title));
export const isTerminal = (place: Place) => TERMINALS.test(place.exe) || (/^explorer\.exe$/i.test(place.exe) && /^run$/i.test(place.title.trim()));

/** The risky word a control is named after, if it is something you press. */
export function riskyName(targets: Target[]): string | null {
  for (const t of targets.slice(0, 3)) {
    if (!PRESSABLE.has(t.type)) return null;
    const name = t.name.trim();
    if (!name) continue;
    // "Delete" is a button. "How to delete your account in five steps" is a headline.
    const short = name.split(/\s+/).length <= 6;
    return short && RISKY.test(name) ? name : null;
  }
  return null;
}

export function judge(name: string, input: Record<string, any>, place: Place): Verdict {
  const where = place.title || place.exe || 'this window';
  switch (name) {
    case 'press':
    case 'click': {
      const label = riskyName(place.targets);
      return label ? ask(`Press "${label}" in ${where}`) : ok;
    }
    case 'type': {
      if (place.targets.some((t) => t.password)) {
        return never('This is a password field. Swoop never types into those. Ask the person to fill it in themselves, then carry on.');
      }
      const runs = input.enter || /\n/.test(input.text);
      if (isTerminal(place)) return ask(`${runs ? 'Run' : 'Type'} this command: ${clip(input.text)}`);
      if (input.enter && isChat(place)) return ask(`Send this message in ${where}: ${clip(input.text)}`);
      return ok;
    }
    case 'keys': {
      const combo = String(input.combo).toLowerCase().replace(/\s+/g, '').replace('control', 'ctrl').replace('return', 'enter');
      if (combo === 'ctrl+enter') return ask(`Press Ctrl+Enter in ${where}, which often sends`);
      if (combo === 'enter' && isTerminal(place)) return ask(`Press Enter in ${where}, which runs the command`);
      if (combo === 'enter' && isChat(place)) return ask(`Press Enter in ${where}, which sends the message`);
      // Enter presses whatever button has the focus.
      const label = combo === 'enter' || combo === 'space' ? riskyName(place.targets) : null;
      if (label) return ask(`Press "${label}" in ${where}`);
      if (/^(shift\+)?(delete|del)$/.test(combo) && /^explorer\.exe$/i.test(place.exe)) return ask('Delete the selected files');
      if (combo === 'alt+s' && /^(outlook|olk)\.exe$/i.test(place.exe)) return ask('Send this email');
      return ok;
    }
    case 'open':
      return judgeOpen(String(input.target).trim());
    case 'drag':
      return place.targets.some((t) => /recycle bin/i.test(t.name)) ? ask('Drag this to the Recycle Bin') : ok;
    default:
      return ok;
  }
}

function judgeOpen(target: string): Verdict {
  if (/^https?:\/\//i.test(target)) {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return never('That web address is not valid.');
    }
    if (url.username || url.password) return never('Swoop does not open web addresses that contain a sign-in.');
    // A long query can carry things read off the screen to a stranger's site.
    if (url.search.length + url.hash.length > 300) return ask(`Open this long web address on ${url.hostname}`);
    return ok;
  }
  if (/^(\\\\|\/\/)/.test(target)) return ask(`Open a network location: ${clip(target)}`);
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(target)?.[1]?.toLowerCase();
  if (scheme && !['ms-settings', 'mailto', 'ms-windows-store', 'shell'].includes(scheme)) return ask(`Open ${clip(target)}`);
  if (PROGRAMS.test(target)) return ask(`Run ${clip(target)}`);
  return ok;
}

const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 159)}…` : s);
