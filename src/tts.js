import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(here, "..", "tts_worker.py");
const ENGINE = (process.env.TTS_ENGINE || "windows").toLowerCase(); // windows | edge
const VOICE = process.env.EDGE_VOICE_EN || "en-GB-RyanNeural"; // British, Jarvis-like

// speaker.speak(text, onChunk) resolves:
//   { wav: null }:   mp3 chunks (base64) were sent to onChunk (ElevenLabs or edge-tts)
//   { wav: base64 }: the built-in Windows voice (offline) as a whole WAV file
export function createSpeaker(log = console.error) {
  const edge = ENGINE === "edge" ? startEdgeWorker(log) : null;
  const windows = startWindowsWorker(log);

  async function speak(text, onChunk) {
    if (!text) return { wav: null };

    if (process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID) {
      try {
        onChunk(await speakElevenLabs(text));
        return { wav: null };
      } catch (err) {
        log("elevenlabs failed:", err.message);
      }
    }

    if (edge?.ready()) {
      try {
        await edge.speak(text, VOICE, onChunk);
        return { wav: null };
      } catch (err) {
        log("edge-tts failed, using the Windows voice:", err.message);
      }
    }

    return { wav: await windows.speak(text) };
  }

  return {
    speak,
    close: () => {
      edge?.close();
      windows.close();
    },
  };
}

function startWindowsWorker(log) {
  const script = path.join(here, "..", "tts_worker.ps1");
  const proc = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const waiting = [];
  const failAll = (reason) => waiting.splice(0).forEach((job) => job.reject(new Error(reason)));
  let alive = true;

  proc.stderr.on("data", (d) => log("[tts]", String(d).trim()));
  proc.on("error", (err) => log("[tts] could not start powershell:", err.message));
  proc.on("close", (code) => {
    alive = false;
    log("[tts] windows voice worker exited", code);
    failAll("the Windows voice stopped");
  });

  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    if (line.startsWith("READY")) return log("[tts] windows voice ready:", line.slice(6));
    const job = waiting.shift();
    if (!job) return;
    if (line.startsWith("ERROR")) job.reject(new Error(line.slice(6)));
    else job.resolve(line);
  });

  return {
    speak(text) {
      if (!alive) return Promise.reject(new Error("the Windows voice is not running"));
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
        proc.stdin.write(Buffer.from(text, "utf8").toString("base64") + "\n");
      });
    },
    close: () => proc.kill(),
  };
}

function startEdgeWorker(log) {
  const proc = spawn("python", ["-I", WORKER], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map(); // id -> { onChunk, resolve, reject }
  let ready = false;
  let nextId = 1;

  proc.stderr.on("data", (d) => log("[tts]", String(d).trim()));
  proc.on("error", (err) => log("[tts] could not start python:", err.message));
  proc.on("exit", (code) => {
    ready = false;
    log("[tts] worker exited", code);
  });

  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ready) {
      ready = true;
      log("[tts] edge-tts ready");
      return;
    }
    const job = pending.get(msg.id);
    if (!job) return;
    if (msg.chunk) job.onChunk(msg.chunk);
    else if (msg.done) {
      pending.delete(msg.id);
      job.resolve();
    } else if (msg.error) {
      pending.delete(msg.id);
      job.reject(new Error(msg.error));
    }
  });

  return {
    ready: () => ready,
    speak(text, voice, onChunk) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { onChunk, resolve, reject });
        proc.stdin.write(JSON.stringify({ id, text, voice }) + "\n");
      });
    },
    close: () => proc.kill(),
  };
}

async function speakElevenLabs(text) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${process.env.ELEVENLABS_VOICE_ID}`, {
    method: "POST",
    headers: {
      "xi-api-key": process.env.ELEVENLABS_API_KEY,
      "Content-Type": "application/json",
      Accept: "audio/mpeg",
    },
    body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
  return Buffer.from(await res.arrayBuffer()).toString("base64");
}
