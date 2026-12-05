# Audio guides (YarnGPT)

Spoken versions of the five voter guides (PVC collection, finding your unit, what to bring, the queue, your rights) in English, Pidgin, Hausa, Yoruba and Igbo, for Riders who cannot read.

1. Make sure the scripts are reviewed (see `backend/data/i18n/README.md`). Unreviewed Hausa, Yoruba or Igbo scripts are skipped.
2. Generate: `python tools/audio/generate_audio.py --out audio-out` (setup in the script header).
3. **Listen to every clip** with a native speaker. TTS can mispronounce names and tone.
4. Convert to a smaller format if you like (`ffmpeg -i x.wav -c:a libopus -b:a 24k x.ogg`; WhatsApp plays OGG/Opus and MP3), upload the folder to your storage or CDN, then:
   `cd backend && npm run media:register -- --manifest ../audio-out/manifest.json --base-url https://cdn.example.org/wakago-audio`

The Buddy app and WhatsApp flows then send the right clip in the Rider's language through `/v1/media`.
