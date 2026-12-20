# Jarvis OS

A voice assistant that lives on your Windows desktop. It stays hidden until you say **"Jarvis"**, then a glowing orb appears over your screen, listens, thinks with Claude, acts on your PC, and answers out loud. English only.

> "Jarvis, open the calculator." → the calculator opens and Jarvis says "Opening calculator."

## How it works

```
mic → voice activity detection (window) → faster-whisper (local) → Claude + tools → Windows voice
```

- **Always-on mic, nothing leaves your PC until you say the wake word.** The wake word is checked locally with Whisper `tiny`.
- **Brain:** Claude (`claude-haiku-5-5`) with three tools: `open_app`, `organize_desktop`, `set_volume`.
- **Voice:** the built-in Windows voice, rendered to a WAV file and played by the window (works offline).
- **UI:** a full-screen, transparent, click-through Electron window. A tray icon wakes or quits it.

## Requirements

- Windows 10/11
- Node.js 18+
- Python 3.10+ with `faster-whisper`: `pip install faster-whisper`
- An Anthropic API key
- A working microphone (an external or headset mic is the safest choice)

## Setup

```powershell
git clone https://github.com/<your-user>/jarvis-os.git
cd jarvis-os
npm install
copy .env.example .env
```

Open `.env` and set `ANTHROPIC_API_KEY=` (or run `ant auth login` once instead). Then start it:

```powershell
npm start
```

The first start loads the Whisper models (a few seconds; `tiny` is downloaded on first use). When the log says `whisper ready`, say **"Jarvis"**.

Optional: create a desktop shortcut that runs `node_modules\electron\dist\electron.exe .` in the project folder. Launching it again while Jarvis is running just wakes it.

## Using it

- Say **"Jarvis"** to wake it, or say it all at once: "Jarvis, set the volume to 30."
- After it answers you have 10 seconds to keep talking without the wake word.
- `Ctrl+Space` wakes or sleeps it (handy in a noisy room). Tray icon: click to wake, right-click to quit.
- Everything it hears and decides is written to `jarvis.log`, with the time of each step.

## Tools

| Tool | What it does |
|---|---|
| `open_app` | Opens an app or a project folder (in VS Code), **only** names listed in `config/apps.json`. Add your own there; personal entries (like your project folders) go in `config/apps.local.json`, which is git-ignored and merged on top. |
| `organize_desktop` | Sorts loose Desktop files into folders by type. It shows the plan first and moves nothing until you say "yes". An undo list is saved to `undo-log.json`. |
| `set_volume` | Sets the system volume (0 to 100). |

## Settings (`.env`)

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Claude access |
| `WHISPER_WAKE_MODEL` | `tiny` | Model for the wake-word check |
| `WHISPER_MODEL` | `tiny` | Model for commands. `base` or `small` are more accurate but slower, and are downloaded on first use. |
| `WHISPER_LANG` | `en` | `auto` detects the language on every clip |
| `GROQ_API_KEY` + `GROQ_COMMANDS=1` | off | Transcribe commands in the cloud with Groq (`whisper-large-v3-turbo`). Off by default: on a weak connection the upload can time out. Falls back to local Whisper if it fails. |
| `TTS_ENGINE` | `windows` | `edge` uses Microsoft's neural voice (needs a stable connection and `pip install edge-tts`) |
| `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID` | — | Use an ElevenLabs voice instead |

## Speed notes

Typical time from your last word to the start of the reply: about 4 to 5 seconds on a decent connection. Most of it is the Claude call, so it follows your network. Simple actions (open an app, set the volume) skip the second Claude call and answer immediately.

## Troubleshooting

- **It never wakes up:** check `jarvis.log`. If it says `peak 0.000` the microphone is giving pure silence (muted, unplugged, or the wrong default device). Plug in another mic; Jarvis follows device changes.
- **Wakes on every noise, or does not hear you:** tune `START_LEVEL` in `renderer/renderer.js`.
- **Stuck on "Whisper is still loading":** wait for `whisper ready` in the log.
- **An app does not open:** add it to `config/apps.json`. Some apps need a URI (`calculator:` instead of `calc`).
- **Testing without a mic:** run `electron.exe . --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=clip.wav%noloop` with a WAV that has a few seconds of silence at the start.

## Files

| File | Purpose |
|---|---|
| `src/main.js` | Transparent window, wake logic, wiring |
| `src/brain.js` | Claude and the tool loop |
| `src/tools.js` | The tools |
| `src/stt.js`, `stt_worker.py` | Speech to text (local faster-whisper, optional Groq) |
| `src/tts.js`, `tts_worker.ps1`, `tts_worker.py` | Voice: Windows (default), edge-tts, ElevenLabs |
| `renderer/` | The orb, the HUD, mic capture and voice detection |
| `config/apps.json` | Apps and projects Jarvis may open (`apps.local.json` for your own, git-ignored) |

## Roadmap

More tools (search, music, window layout), and a fast intent router in front of Claude for instant actions.
