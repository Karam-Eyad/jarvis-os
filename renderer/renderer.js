const canvas = document.getElementById("orb");
const ctx = canvas.getContext("2d");
const stateLabel = document.getElementById("stateLabel");
const youLine = document.getElementById("youLine");
const toolLine = document.getElementById("toolLine");
const jarvisLine = document.getElementById("jarvisLine");

const STATE_LABELS = {
  sleeping: "",
  awake: "Listening…",
  thinking: "Thinking…",
  speaking: "",
};

// ---------- Voice activity detection tuning ----------
const START_LEVEL = 0.045; // lowest RMS that can count as speech
const NOISE_RATIO = 2.5; // speech must be this many times louder than the room's background
const SILENCE_MS = 800; // this much quiet ends a sentence
const MIN_SPEECH_MS = 350; // shorter blips are ignored
const MAX_SPEECH_MS = 15000;
const PREROLL_MS = 500; // keep audio from just before speech started

let state = "sleeping";
let level = 0; // smoothed loudness for the orb
let micLevel = 0;

function setState(next) {
  state = next;
  document.body.dataset.state = next;
  stateLabel.textContent = STATE_LABELS[next] ?? "";
  if (next === "sleeping") {
    youLine.textContent = "";
    toolLine.textContent = "";
    jarvisLine.textContent = "";
  }
}

// ---------- Always-on microphone ----------
let mic = null; // { stream, audioCtx, report } for the mic in use

function stopMic() {
  if (!mic) return;
  clearInterval(mic.report);
  mic.stream.getTracks().forEach((t) => t.stop());
  mic.audioCtx.close();
  mic = null;
}

async function startMic() {
  stopMic();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(2048, 1, 1);
  const rate = audioCtx.sampleRate;
  const chunkMs = (2048 / rate) * 1000;
  const track = stream.getAudioTracks()[0];
  window.jarvis.debug(`mic on: "${track?.label}" @ ${rate}Hz, audio ${audioCtx.state}`);

  // Every 5 s: loudest level heard, so START_LEVEL can be tuned from the log
  let peak = 0;
  let silentReports = 0;
  const report = setInterval(() => {
    window.jarvis.debug(`peak ${peak.toFixed(3)}, room ${noiseFloor.toFixed(3)}, starts at ${startLevel().toFixed(3)}`);
    silentReports = peak === 0 ? silentReports + 1 : 0;
    if (silentReports === 3) window.jarvis.debug(`mic "${track?.label}" gives pure silence: muted or unplugged?`);
    peak = 0;
  }, 5000);
  mic = { stream, audioCtx, report };

  const preroll = [];
  let noiseFloor = START_LEVEL / NOISE_RATIO; // slowly follows the room's background level
  let recording = null; // array of Float32Array while capturing
  let speechMs = 0;
  let quietMs = 0;

  processor.onaudioprocess = (e) => {
    const input = new Float32Array(e.inputBuffer.getChannelData(0));
    let sum = 0;
    for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
    const rms = Math.sqrt(sum / input.length);
    micLevel = Math.min(1, rms * 8);
    peak = Math.max(peak, rms);

    // Don't listen while Jarvis is thinking or talking (it would hear itself)
    const listening = state === "sleeping" || state === "awake";
    if (!listening) {
      recording = null;
      preroll.length = 0;
      return;
    }

    if (!recording) {
      preroll.push(input);
      while (preroll.length * chunkMs > PREROLL_MS) preroll.shift();
      if (rms > startLevel()) {
        recording = [...preroll];
        speechMs = 0;
        quietMs = 0;
        window.jarvis.speechStart(); // keeps Jarvis on screen while you're mid-sentence
      } else {
        noiseFloor = noiseFloor * 0.99 + rms * 0.01; // learn the background only between sentences
      }
      return;
    }

    recording.push(input);
    speechMs += chunkMs;
    quietMs = rms > startLevel() * 0.6 ? 0 : quietMs + chunkMs;

    if (quietMs >= SILENCE_MS || speechMs >= MAX_SPEECH_MS) {
      const clip = recording;
      recording = null;
      preroll.length = 0;
      if (speechMs - quietMs >= MIN_SPEECH_MS) {
        window.jarvis.sendSpeech(encodeWav(clip, rate));
      } else {
        window.jarvis.debug(`too short, skipped (${Math.round(speechMs - quietMs)}ms)`);
      }
    }
  };

  function startLevel() {
    return Math.max(START_LEVEL, noiseFloor * NOISE_RATIO);
  }

  source.connect(processor);
  processor.connect(audioCtx.destination); // required for the processor to run; outputs silence
}

// 16-bit mono WAV, which faster-whisper reads directly
function encodeWav(chunks, rate) {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, s) => [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, length * 2, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }
  return buffer;
}

// ---------- Events from the main process ----------
window.jarvis.on("state", setState);
window.jarvis.on("transcript", (text) => (youLine.textContent = text));
window.jarvis.on("tool", (name) => (toolLine.textContent = "⚙ " + name));
window.jarvis.on("reply", (text) => {
  toolLine.textContent = "";
  jarvisLine.textContent = text;
});
// ---------- Built-in Windows voice (a whole WAV file, rendered by tts_worker.ps1) ----------
window.jarvis.on("audio-wav", (b64) => {
  player = null; // drop the unused streaming player
  const audio = new Audio("data:audio/wav;base64," + b64);
  audio.onended = () => {
    window.jarvis.debug("finished speaking");
    window.jarvis.speechDone();
  };
  audio.play().catch((err) => {
    window.jarvis.debug("playback failed: " + err.message);
    window.jarvis.speechDone();
  });
});

// ---------- Streaming voice playback ----------
// mp3 chunks arrive while edge-tts is still speaking; MediaSource plays them as they come
let player = null;

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function pump() {
  if (!player || !player.buffer || player.buffer.updating) return;
  if (player.queue.length) player.buffer.appendBuffer(player.queue.shift());
  else if (player.ended && player.source.readyState === "open") player.source.endOfStream();
}

window.jarvis.on("audio-start", () => {
  const source = new MediaSource();
  const audio = new Audio();
  audio.src = URL.createObjectURL(source);
  player = { source, audio, buffer: null, queue: [], ended: false };
  const current = player;
  source.addEventListener("sourceopen", () => {
    current.buffer = source.addSourceBuffer("audio/mpeg");
    current.buffer.addEventListener("updateend", pump);
    pump();
  });
  audio.onended = () => {
    if (player === current) player = null;
    window.jarvis.speechDone();
  };
  audio.play().catch((err) => {
    window.jarvis.debug("playback failed: " + err.message);
    window.jarvis.speechDone();
  });
});

window.jarvis.on("audio-chunk", (b64) => {
  if (!player) return;
  player.queue.push(base64ToBytes(b64));
  pump();
});

window.jarvis.on("audio-end", () => {
  if (!player) return;
  player.ended = true;
  pump();
});

// ---------- Orb ----------
function resizeCanvas() {
  const size = canvas.clientWidth * devicePixelRatio;
  canvas.width = size;
  canvas.height = size;
}

function targetLevel(t) {
  if (state === "awake") return 0.1 + micLevel;
  if (state === "speaking") return 0.35 + 0.25 * Math.sin(t / 90) * Math.sin(t / 37);
  if (state === "thinking") return 0.15 + 0.1 * Math.sin(t / 160);
  return 0;
}

function draw(t) {
  level += (targetLevel(t) - level) * 0.15;
  const w = canvas.width;
  const cx = w / 2;
  const cy = w / 2;
  const unit = w / 320;
  const base = (70 + level * 30) * unit;
  const color = state === "thinking" ? "255,181,71" : "56,225,255";

  ctx.clearRect(0, 0, w, w);

  const glow = ctx.createRadialGradient(cx, cy, base * 0.2, cx, cy, base * 1.9);
  glow.addColorStop(0, `rgba(${color},${0.55 + level * 0.3})`);
  glow.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, base * 1.9, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(${color},0.95)`;
  ctx.lineWidth = 2 * unit;
  ctx.beginPath();
  for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.04) {
    const r = base + (Math.sin(a * 6 + t / 220) * level * 14 + Math.sin(a * 3 - t / 300) * 4) * unit;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    a === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.lineWidth = 1.5 * unit;
  for (let i = 0; i < 3; i++) {
    const r = base + (26 + i * 14) * unit;
    const start = (t / (900 - i * 250)) * (i % 2 ? -1 : 1);
    ctx.strokeStyle = `rgba(${color},${0.35 - i * 0.08})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, start, start + Math.PI * (0.6 + i * 0.3));
    ctx.stroke();
  }

  requestAnimationFrame(draw);
}

window.addEventListener("resize", resizeCanvas);
resizeCanvas();
setState("sleeping");
requestAnimationFrame(draw);
// Plugging or unplugging a headset changes the default mic: follow it
let deviceChangeTimer = null;
navigator.mediaDevices.addEventListener("devicechange", () => {
  clearTimeout(deviceChangeTimer);
  deviceChangeTimer = setTimeout(() => {
    window.jarvis.debug("audio devices changed, reopening the mic");
    startMic().catch((err) => window.jarvis.debug("mic failed: " + err.message));
  }, 800);
});

startMic().catch((err) => {
  window.jarvis.debug("mic failed: " + err.message);
  setState("awake");
  stateLabel.textContent = "Could not open the microphone: " + err.message;
});
