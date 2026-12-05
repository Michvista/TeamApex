"""
Speak the Waka Go audio guides with YarnGPT (Nigerian-accented TTS).

    python3 -m venv .venv && . .venv/bin/activate
    pip install -r tools/audio/requirements.txt
    python tools/audio/generate_audio.py --out audio-out            # all languages
    python tools/audio/generate_audio.py --out audio-out --lang yo  # one language

Reads English and Pidgin scripts from backend/data/audio-guides/en.json and
Hausa, Yoruba and Igbo scripts from backend/data/i18n/<lang>.json. Only
entries a native speaker has reviewed ("reviewedBy" set) are spoken.
Writes <out>/<lang>/<topic>.wav (24 kHz) and <out>/manifest.json, which
`npm run media:register` loads into the database.

Model: saheedniyi/YarnGPT2 (Apache-2.0) with the WavTokenizer decoder (MIT).
First run downloads about 2 GB. A GPU is much faster; CPU works but takes
minutes per clip. YarnGPT has no Pidgin voice, so Pidgin uses a Nigerian
English voice.
"""
import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "backend", "data")

# YarnGPT language name and voice for each Waka Go language
VOICES = {
    "en": ("english", "idera"),
    "pcm": ("english", "jude"),
    "yo": ("yoruba", "folake"),
    "ig": ("igbo", "chioma"),
    "ha": ("hausa", "amina"),
}


def scripts():
    with open(os.path.join(DATA, "audio-guides", "en.json"), encoding="utf-8") as f:
        base = json.load(f)
    out = {"en": {t: (s, "in-house") for t, s in base["en"].items()},
           "pcm": {t: (s, "in-house") for t, s in base["pcm"].items()}}
    for lang in ("ha", "yo", "ig"):
        path = os.path.join(DATA, "i18n", f"{lang}.json")
        out[lang] = {}
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            guides = json.load(f).get("audioGuides", {})
        for topic, e in guides.items():
            if e.get("text") and e.get("reviewedBy"):
                out[lang][topic] = (e["text"], e["reviewedBy"])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--lang", action="append", choices=list(VOICES))
    args = ap.parse_args()

    from yarngpt import generate_speech  # heavy import, after arg parsing
    import torchaudio

    manifest_path = os.path.join(args.out, "manifest.json")
    manifest = []
    if os.path.exists(manifest_path):
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)

    all_scripts = scripts()
    for lang in args.lang or list(VOICES):
        yarn_lang, voice = VOICES[lang]
        items = all_scripts.get(lang, {})
        if not items:
            print(f"{lang}: no reviewed scripts, skipped", file=sys.stderr)
            continue
        os.makedirs(os.path.join(args.out, lang), exist_ok=True)
        for topic, (text, reviewer) in items.items():
            rel = f"{lang}/{topic}.wav"
            audio = generate_speech(text, speaker=voice, language=yarn_lang, max_length=4000)
            torchaudio.save(os.path.join(args.out, rel), audio, sample_rate=24000)
            seconds = round(audio.shape[-1] / 24000)
            manifest = [m for m in manifest if m["file"] != rel]
            manifest.append({"file": rel, "language": lang, "topic": topic, "durationS": seconds,
                             "voice": f"yarngpt:{voice}", "reviewedBy": reviewer})
            print(f"{rel}: {seconds}s")
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump(manifest, f, indent=2, ensure_ascii=False)


if __name__ == "__main__":
    main()
