const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("jarvis", {
  sendSpeech: (wavArrayBuffer) => ipcRenderer.send("speech", wavArrayBuffer),
  speechDone: () => ipcRenderer.send("speech-done"),
  speechStart: () => ipcRenderer.send("speech-start"),
  debug: (message) => ipcRenderer.send("debug", String(message)),
  on: (channel, handler) => {
    const allowed = ["state", "transcript", "reply", "tool", "audio-start", "audio-chunk", "audio-end", "audio-wav"];
    if (allowed.includes(channel)) ipcRenderer.on(channel, (_e, payload) => handler(payload));
  },
});
