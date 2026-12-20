"""Text-to-speech worker (edge-tts). Starts once, then reads one JSON request per line:
{"id": 1, "text": "...", "voice": "ar-JO-TaimNeural"}
and streams back JSON lines {"id": 1, "chunk": "<base64 mp3>"} ... {"id": 1, "done": true}
so playback can start before the whole reply has been synthesized."""
import asyncio
import base64
import json
import sys

import edge_tts

sys.stdout.reconfigure(encoding="utf-8")
sys.stdin.reconfigure(encoding="utf-8")


def emit(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


async def speak(request):
    try:
        async for part in edge_tts.Communicate(request["text"], request["voice"]).stream():
            if part["type"] == "audio":
                emit({"id": request["id"], "chunk": base64.b64encode(part["data"]).decode("ascii")})
        emit({"id": request["id"], "done": True})
    except Exception as exc:  # report and keep serving
        emit({"id": request["id"], "error": str(exc)})


async def main():
    emit({"ready": True})
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if line:
            await speak(json.loads(line))


asyncio.run(main())
