"""Локальный синтез русской речи: Silero v5 CIS base + RUAccent.

Процесс запускается приложением один раз, держит модель в памяти и отвечает
на JSON-строки stdin. Один запрос обрабатывается за раз — так параллельные
вычисления не конкурируют за CPU, а очередь ограничивает Node.

Протокол:
    -> {"id": 1, "text": "Текст с разметкой ударений или без"}
    <- {"id": 1, "ok": true, "wav": "/tmp/vane-tts/tts-123-1.wav", "ms": 320}
    <- {"id": 1, "ok": false, "error": "..."}
    <- {"ready": true, "load_ms": 480, "accent_ms": 1200}

Служебные режимы (для проверок и подготовки образа):
    python worker.py --prepare          загрузить всё и выйти (код 0)
    python worker.py --accent "текст"   напечатать текст с ударениями (JSON)
    python worker.py --synth "текст"    синтезировать и напечатать путь к WAV
"""
import hashlib
import json
import os
import sys
import time
import traceback
import wave

from ru_terms import prepare_for_speech as _prepare

MODEL_PATH = os.environ.get("TTS_MODEL", "/opt/tts/models/v5_cis_base_nostress.pt")
SPEAKER = os.environ.get("TTS_SPEAKER", "ru_ekaterina")
RATE = int(os.environ.get("TTS_RATE", "48000"))
THREADS = int(os.environ.get("TTS_THREADS", "4"))
TMP_DIR = os.environ.get("TTS_TMP_DIR", "/tmp/vane-tts")
OMOGRAPH = os.environ.get("RUACCENT_OMOGRAPH", "turbo3.1")
ACCENT_WORKDIR = os.environ.get("RUACCENT_WORKDIR", "/opt/tts/ruaccent")

MODEL_SHA256 = os.environ.get("TTS_MODEL_SHA256", "")


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def ms(start):
    return round((time.time() - start) * 1000)


def load_silero(path):
    """Загрузить Silero: TorchScript или torch.package (официальный .pt)."""
    import torch

    try:
        return torch.jit.load(path, map_location="cpu")
    except Exception:  # noqa: BLE001
        from torch.package import PackageImporter

        return PackageImporter(path).load_pickle("tts_models", "model")


def load_accent():
    from ruaccent import RUAccent

    accent = RUAccent()
    accent.load(
        omograph_model_size=OMOGRAPH,
        use_dictionary=True,
        workdir=ACCENT_WORKDIR,
    )
    return accent


def synth(model, accent, text):
    """Разметить ударения и синтезировать WAV. Возвращает (путь, сек)."""
    accented = accent.process_all(_prepare(text))

    audio = model.apply_tts(text=accented, speaker=SPEAKER, sample_rate=RATE)
    data = (audio.detach().float().clamp(-1, 1) * 32767).to(
        __import__("torch").int16
    ).numpy()

    os.makedirs(TMP_DIR, exist_ok=True)
    path = os.path.join(TMP_DIR, f"tts-{os.getpid()}-{time.time_ns()}.wav")

    with wave.open(path, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(data.tobytes())

    return path, round(len(data) / RATE, 2), accented


def verify_model(path):
    """Сверить контрольную сумму весов, если она задана."""
    if not MODEL_SHA256:
        return
    if not os.path.exists(path):
        raise FileNotFoundError(path)

    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)

    actual = digest.hexdigest().upper()
    if actual != MODEL_SHA256.upper():
        raise RuntimeError(f"model sha256 mismatch: {actual}")


def prepare():
    import torch

    torch.set_num_threads(THREADS)
    torch.set_grad_enabled(False)

    start = time.time()
    verify_model(MODEL_PATH)
    model = load_silero(MODEL_PATH)
    load_ms = ms(start)

    start = time.time()
    load_accent()
    accent_ms = ms(start)

    emit({"ready": True, "load_ms": load_ms, "accent_ms": accent_ms})


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "--expand":
        texts = sys.argv[2:]
        emit({"expanded": [_prepare(text) for text in texts]})
        return

    if len(sys.argv) > 2 and sys.argv[1] == "--accent":
        accent = load_accent()
        texts = sys.argv[2:]
        emit({"accented": [accent.process_all(_prepare(text)) for text in texts]})
        return

    if len(sys.argv) > 2 and sys.argv[1] == "--synth":
        import torch

        torch.set_num_threads(THREADS)
        torch.set_grad_enabled(False)
        verify_model(MODEL_PATH)
        model = load_silero(MODEL_PATH)
        accent = load_accent()
        path, seconds, accented = synth(model, accent, sys.argv[2])
        emit({"wav": path, "seconds": seconds, "accented": accented})
        return

    import torch

    torch.set_num_threads(THREADS)
    torch.set_grad_enabled(False)

    start = time.time()
    try:
        verify_model(MODEL_PATH)
        model = load_silero(MODEL_PATH)
        load_ms = ms(start)

        start = time.time()
        accent = load_accent()
        accent_ms = ms(start)
    except Exception as err:  # noqa: BLE001
        emit({"fatal": str(err)})
        traceback.print_exc(file=sys.stderr)
        sys.exit(1)

    emit({"ready": True, "load_ms": load_ms, "accent_ms": accent_ms})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
            request_id = int(request.get("id"))
            text = request.get("text") or ""
        except Exception as err:  # noqa: BLE001
            emit({"ok": False, "error": f"bad request: {err}"})
            continue

        start = time.time()
        try:
            path, seconds, accented = synth(model, accent, text)
            emit(
                {
                    "id": request_id,
                    "ok": True,
                    "wav": path,
                    "ms": ms(start),
                    "seconds": seconds,
                    "accented": accented,
                }
            )
        except Exception as err:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            emit({"id": request_id, "ok": False, "error": str(err)})


if __name__ == "__main__":
    if os.environ.get("TTS_PREPARE") == "1" or "--prepare" in sys.argv:
        prepare()
    else:
        main()
