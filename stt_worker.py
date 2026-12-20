"""Speech-to-text worker. Reads one JSON request per line on stdin:
{"path": "clip.wav", "model": "tiny" | "small"}
and prints one JSON line {"text": ...} per request on stdout.
Models load once, the first time they are asked for."""
import json
import os
import sys

from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

SAMPLE_RATE = 16000
WAKE_SECONDS = 2.5  # the wake word comes first, so the wake check only needs the start

# Run with -I, which ignores PYTHONIOENCODING, so force UTF-8 here or Arabic text crashes the print
sys.stdout.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8")

# "tiny" is fast enough for both on this PC; set WHISPER_MODEL=base for more accuracy
WAKE_MODEL = os.environ.get("WHISPER_WAKE_MODEL") or "tiny"
COMMAND_MODEL = os.environ.get("WHISPER_MODEL") or "tiny"
# Fixed language skips detection (faster). "auto" detects it on every clip.
language = os.environ.get("WHISPER_LANG") or "en"
if language == "auto":
    language = None
WAKE_HINT = "Jarvis"

models = {}


def get_model(kind):
    name = WAKE_MODEL if kind == "wake" else COMMAND_MODEL
    if name not in models:
        models[name] = load_model(name)
    return models[name]


def load_model(name):
    options = {"device": "cpu", "compute_type": "int8", "cpu_threads": os.cpu_count() or 4}
    try:
        # Cached copy first: startup never waits on the network
        return WhisperModel(name, local_files_only=True, **options)
    except Exception:
        return WhisperModel(name, **options)  # first use: download it


get_model("wake")
get_model("command")
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        request = json.loads(line)
        kind = request.get("kind", "command")
        audio = decode_audio(request["path"], sampling_rate=SAMPLE_RATE)
        if kind == "wake":
            audio = audio[: int(SAMPLE_RATE * WAKE_SECONDS)]
        segments, _info = get_model(kind).transcribe(
            audio,
            language=language,
            vad_filter=True,
            beam_size=1,
            hotwords=WAKE_HINT,  # spells the wake word consistently; as initial_prompt it got the word dropped
            condition_on_previous_text=False,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        print(json.dumps({"text": text}, ensure_ascii=False), flush=True)
    except Exception as exc:  # report and keep serving
        print(json.dumps({"error": str(exc)}), flush=True)
