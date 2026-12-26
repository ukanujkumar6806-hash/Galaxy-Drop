# Swoop

Tell your Windows PC what to do, by voice or by typing, and watch it happen.

Swoop is a free, open-source desktop agent. It looks at your screen, then clicks, types, scrolls and drags in your apps for you. It can also draw on the screen to show you where something is. You choose the AI behind it.

![Swoop circling a menu and answering a question](docs/drawing.png)

Swoop is an independent project. It is not made by or connected to OpenAI, Anthropic or Google, and shares no code or artwork with their apps.

> **Early version.** Read [what is not proven yet](#what-is-tested-and-what-is-not-proven-yet) before relying on it.

## Start

1. Run `Swoop-Setup-0.1.0.exe`. You can get the newest one from the latest green run under **Actions**, at the bottom of its page (you need to be signed in to GitHub). The installer is not signed yet, so Windows may show a blue warning. Choose **More info**, then **Run anyway**.
2. In Settings, pick an AI and paste your API key. With Ollama or LM Studio on your own PC you need no key.
3. For voice, choose **Download voice** once (250 MB). It works offline after that. English only for now.
4. Press **Ctrl + Shift + Space** and say or type what you want.

Things to try:

- "Open Notepad and write a shopping list with milk, eggs and bread"
- "Search YouTube for lo-fi music"
- "Where do I change the font size?"
- "Make this window use half the screen"

## You stay in charge

- **Stop:** press Esc twice, say "stop", press the shortcut, or use the Stop button.
- **Take over:** move the mouse or type, and Swoop pauses. Press Continue when you are ready.
- **Change your mind:** say or type more while it works.
- **Approval:** Swoop asks before it sends, posts, buys, deletes, installs or runs commands. You can make it ask before every action.
  ![Swoop asking before it deletes a note](docs/approval.png)
- **Passwords:** Swoop refuses to type into password fields.

These checks are done by Swoop itself as well as by the AI. They read button names and window titles, so they can miss an unusual one. AI also makes mistakes, and a web page or email can try to trick it. Do not leave it alone with your bank.

## What leaves your PC

While Swoop works on a request, it sends pictures of your screen, a list of the buttons in the front window and any text you have selected to the AI you chose. Nothing is sent at other times. Each AI company has its own rules on how long it keeps data. Claude Opus 5.6 needs 30-day data retention.

Your voice is turned into text on your PC. Sound is never sent or saved. API keys are locked with your Windows account. There is no tracking.

## What is tested, and what is not proven yet

Every change is tested on a real Windows machine, with the installed app and a pretend AI: opening programs, typing, pressing menus and buttons by name, spotting password fields, asking for approval, stopping, drawing, and doing what a recorded voice says.

Not proven yet:

- How well each real AI model does, and how fast it feels.
- A real microphone, different accents and noisy rooms.
- Display scaling such as 125% or 150%, and more than one monitor.

Known limits:

- Windows run as administrator cannot be controlled. Windows blocks it, and Swoop tells you.
- Games and some full-screen apps ignore this kind of input.
- Protected video shows as black in its pictures.

## Build it yourself

You need Node 22.18 or later and Rust with the `x86_64-pc-windows-gnu` target.

```sh
npm install
npm run helper   # the small Windows program that sees, clicks and types
npm start        # run from source
npm test         # quick tests
npm run dist     # make the installer in release/
```

On Windows, `node test/helper.live.mjs` and `node test/app.live.mjs` drive real programs from start to finish, with a pretend AI.

| Folder | What is in it |
| --- | --- |
| `helper/` | Rust. Screen pictures, mouse, keyboard, button list, and noticing when you take over |
| `src/main/agent/` | The loop, the tools the AI can use, and the safety rules |
| `src/main/providers/` | Connections to Claude, GPT, and everything that speaks Chat Completions |
| `src/main/voice*.ts` | Speech to text |
| `src/ui/` | The bar, the drawings and Settings |

## Licence

MIT. Parts by others are listed in [THIRD-PARTY.md](THIRD-PARTY.md).
