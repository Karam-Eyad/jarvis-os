import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(here, "..", "stt_worker.py");

// One long-lived Python process, so the Whisper model loads only once.
export function createTranscriber(log = console.error) {
  const proc = spawn("python", ["-I", WORKER], {
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stderr.on("data", (d) => log("[stt]", String(d).trim()));
  proc.on("error", (err) => log("[stt] could not start python:", err.message));
  proc.on("exit", (code) => log("[stt] worker exited", code));
  const lines = readline.createInterface({ input: proc.stdout });
  const waiting = [];
  let ready = false;

  lines.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // ignore stray library output
    }
    if (msg.ready) {
      ready = true;
      log("[stt] whisper ready");
      return;
    }
    const next = waiting.shift();
    if (!next) return;
    if (msg.error) next.reject(new Error(msg.error));
    else next.resolve(msg.text);
  });

  function local(file, kind) {
    if (!ready) return Promise.reject(new Error("Whisper is still loading, try again in a few seconds"));
    return new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      proc.stdin.write(JSON.stringify({ path: file, kind }) + "\n");
    });
  }

  return {
    // kind "wake": quick local check for the wake word. Audio never leaves the PC.
    wake: (file) => local(file, "wake"),
    // kind "command": what you asked. Local by default (about 1 s). Groq only with GROQ_COMMANDS=1:
    // on a weak connection the upload timed out and added 8 s to every command.
    async command(file) {
      if (process.env.GROQ_API_KEY && process.env.GROQ_COMMANDS === "1") {
        try {
          return await transcribeWithGroq(file);
        } catch (err) {
          log("[stt] groq failed, using local whisper:", err.message);
        }
      }
      return local(file, "command");
    },
    close() {
      proc.kill();
    },
  };
}

async function transcribeWithGroq(file) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(file)], { type: "audio/wav" }), "clip.wav");
  form.append("model", "whisper-large-v3-turbo");
  form.append("prompt", "Jarvis.");
  const language = process.env.WHISPER_LANG || "en";
  if (language !== "auto") form.append("language", language);

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`Groq ${res.status}`);
  return ((await res.json()).text || "").trim();
}
