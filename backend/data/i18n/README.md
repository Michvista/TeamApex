# Hausa, Yoruba and Igbo translations

Each `<lang>.json` holds three groups: message `templates` (WhatsApp `wa` and SMS `sms`), tracker `statusLabels`, and `audioGuides` scripts.

## Workflow

1. **Draft:** `npm run i18n:translate` (needs `GROQ_API_KEY`). Groq drafts every missing entry. Drafts are checked automatically: placeholders unchanged, no partisan terms, SMS text plain A-Z only. Failures are skipped and listed.
2. **Review (required):** a native speaker reads each draft, fixes it, and fills in `"reviewedBy": "<name>"` and `"reviewedAt": "<date>"`. Machine translation of Yoruba, Igbo and Hausa is often wrong in tone marks, word choice and politeness, so this step is not optional.
3. **Use:** on the next restart, reviewed entries replace the built-in text, but only if the `{placeholders}` match the English. Unreviewed drafts are ignored.
4. **Audio:** reviewed `audioGuides` are spoken with YarnGPT (`tools/audio/`), then registered with `npm run media:register`.

Re-running the translator never touches reviewed entries. Use `--force` to re-draft unreviewed ones.

After template text changes, regenerate the Meta list (`npm run -s templates:meta > ../docs/whatsapp-templates.md`) and resubmit changed templates to Meta.
