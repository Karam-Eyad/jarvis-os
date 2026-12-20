import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, session, Tray } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import "dotenv/config";

import { createTranscriber } from "./stt.js";
import { createBrain } from "./brain.js";
import { createSpeaker } from "./tts.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// How Whisper may spell the wake word
const WAKE_WORD = /\b(jarvis|jarvas|jarvus|jarves|jervis|gervis|jarvi)\b/i;
const WAKE_CLIP_SECONDS = 3.3; // the wake check reads 2.5 s, and the last 0.8 s of a clip is silence: no speech is missed
const AWAKE_MS = 8000; // after "Jarvis" alone: how long it waits for the command
const FOLLOW_UP_MS = 10000; // after a reply: you can keep talking without the wake word

let win;
let tray;
let transcriber;
let speaker;
let brain;
let state = "sleeping"; // sleeping | awake | thinking | speaking
let sleepTimer = null;
let transcribing = false;

// Everything Jarvis hears and decides goes to jarvis.log, so a silent failure can be traced
const LOG_FILE = path.join(here, "..", "jarvis.log");
function log(...parts) {
  const line = `[${new Date().toLocaleTimeString("en-GB")}] ${parts.join(" ")}\n`;
  fs.appendFile(LOG_FILE, line, () => {});
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function setState(next) {
  if (next !== state) log("state", state, "->", next);
  state = next;
  send("state", next);
}

function stayAwake(ms) {
  clearTimeout(sleepTimer);
  setState("awake");
  sleepTimer = setTimeout(() => setState("sleeping"), ms);
}

// While you're talking (or Whisper is still writing what you said) Jarvis must not hide
function holdAwake() {
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => setState("sleeping"), 30000); // safety net if a clip never arrives
}

function createWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: false, // shows in the taskbar while it runs
    hasShadow: false,
    show: false,
    title: "Jarvis",
    icon: path.join(here, "..", "assets", "jarvis.ico"),
    // focusable stays on: on Windows, focusable:false also hides the taskbar button
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // keep the mic running while hidden behind other windows
    },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setIgnoreMouseEvents(true); // clicks always go to the apps underneath
  win.once("ready-to-show", () => win.showInactive()); // appear without taking the keyboard
  // Minimizing is undone so the mic keeps running; focus is handed straight back
  win.on("minimize", () => {
    win.restore();
    win.blur();
  });
  win.on("focus", () => win.blur());
  win.loadFile(path.join(here, "..", "renderer", "index.html"));
}

// Returns the command said after the wake word ("" if only the wake word), or null if no wake word.
function commandAfterWakeWord(text) {
  const match = text.match(WAKE_WORD);
  if (!match) return null;
  return text
    .slice(match.index + match[0].length)
    .replace(/^[\s,.!?:;-]+/, "")
    .trim();
}

async function handleSpeech(wavBuffer) {
  const seconds = (wavBuffer.byteLength / 2 / 48000).toFixed(1);
  if (state !== "sleeping" && state !== "awake") {
    log("clip ignored, busy:", state);
    return;
  }
  // One clip at a time: queuing background noise made replies 20 s late
  if (transcribing) {
    log("clip dropped, whisper busy");
    if (state === "awake") stayAwake(FOLLOW_UP_MS);
    return;
  }
  const wasAwake = state === "awake";

  const file = path.join(os.tmpdir(), `jarvis-${Date.now()}.wav`);
  fs.writeFileSync(file, Buffer.from(wavBuffer));
  const timed = async (label, fn) => {
    const started = Date.now();
    const text = await fn();
    log(`${label} (~${seconds}s clip, ${Date.now() - started}ms):`, JSON.stringify(text));
    return text;
  };

  let text;
  transcribing = true;
  try {
    if (!wasAwake) {
      // Asleep: the fast model only checks for the wake word
      const heard = await timed("wake check", () => transcriber.wake(file));
      const rest = heard ? commandAfterWakeWord(heard) : null;
      if (rest === null) return;
      if (!hasWords(rest)) {
        send("transcript", heard);
        stayAwake(AWAKE_MS); // "Jarvis" alone: show up and wait for the command
        return;
      }
      setState("thinking"); // show up right away while the command is written out properly
      if (Number(seconds) <= WAKE_CLIP_SECONDS) {
        text = heard; // the quick check already covered the whole clip, no second pass needed
      }
    }
    if (text === undefined) text = await timed("command", () => transcriber.command(file));
  } catch (err) {
    log("stt error:", err.message);
    if (wasAwake) stayAwake(FOLLOW_UP_MS);
    else setState("sleeping");
    return;
  } finally {
    transcribing = false;
    fs.rm(file, { force: true }, () => {});
  }

  const command = text ? (commandAfterWakeWord(text) ?? text) : "";
  if (!hasWords(command)) {
    stayAwake(wasAwake ? FOLLOW_UP_MS : AWAKE_MS); // nothing to do yet: keep listening
    return;
  }
  send("transcript", text);
  await runCommand(command);
}

function hasWords(text) {
  return text.replace(/[^\p{L}\p{N}]/gu, "").length >= 2;
}

async function runCommand(command) {
  clearTimeout(sleepTimer);
  setState("thinking");
  try {
    const reply = await brain.ask(command, (toolName) => send("tool", toolName));
    log("reply:", JSON.stringify(reply));
    send("reply", reply);
    setState("speaking");
    const started = Date.now();
    let first = true;
    send("audio-start");
    const { wav } = await speaker.speak(reply, (chunk) => {
      if (first) log(`voice: first audio after ${Date.now() - started}ms`);
      first = false;
      send("audio-chunk", chunk);
    });
    if (wav) {
      log(`voice: windows audio ready after ${Date.now() - started}ms`);
      send("audio-wav", wav);
    } else {
      send("audio-end"); // renderer finishes playing, then reports back with speech-done
    }
    // Safety net: never stay stuck in "speaking" if playback doesn't report back
    sleepTimer = setTimeout(() => stayAwake(FOLLOW_UP_MS), 60000);
    return;
  } catch (err) {
    log("error:", err.message);
    send("reply", "Something went wrong: " + err.message);
  }
  stayAwake(FOLLOW_UP_MS);
}

// The window is invisible, so the tray icon next to the clock is how you wake or quit Jarvis
function createTray() {
  const icon = nativeImage.createFromPath(path.join(here, "..", "assets", "jarvis.png")).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("Jarvis: say \"Jarvis\"");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Wake Jarvis", click: () => stayAwake(AWAKE_MS) },
      { type: "separator" },
      { label: "Quit Jarvis", click: () => app.quit() },
    ]),
  );
  tray.on("click", () => stayAwake(AWAKE_MS));
}

// Only one Jarvis at a time; opening the shortcut again just wakes it
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) app.quit();
app.on("second-instance", () => stayAwake(AWAKE_MS));

app.setAppUserModelId("com.karam.jarvis"); // taskbar groups it as Jarvis, not Electron

app.whenReady().then(() => {
  if (!isFirstInstance) return;
  createTray();
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));

  transcriber = createTranscriber(log);
  speaker = createSpeaker(log);
  brain = createBrain(log);
  createWindow();

  ipcMain.on("speech", (_e, wavBuffer) => handleSpeech(wavBuffer));
  ipcMain.on("speech-done", () => stayAwake(FOLLOW_UP_MS));
  ipcMain.on("speech-start", () => {
    if (state === "awake") holdAwake();
  });
  ipcMain.on("debug", (_e, message) => log("renderer:", message));
  log("---- Jarvis started, key", process.env.ANTHROPIC_API_KEY ? "found" : "MISSING");

  // Backup if the room is too noisy for the wake word
  globalShortcut.register("CommandOrControl+Space", () => (state === "sleeping" ? stayAwake(AWAKE_MS) : setState("sleeping")));
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  transcriber?.close();
  speaker?.close();
});

app.on("window-all-closed", () => app.quit());
