# Safety, Privacy and Limitations Statement

## 1. Compliance with hackathon rules

- [x] **No live or institutional system accessed or tested.**
  - We never connect to INEC systems (BVAS, IReV, CVR).
  - Polling-unit geography comes from a public dataset that was already published (see `DATASHEET.md`).
  - WhatsApp, SMS and USSD run on provider sandboxes (Twilio sandbox, Africa's Talking sandbox).
- [x] **Only synthetic, public or authorised data.**
  - Public: INEC polling-unit codes and locations.
  - Synthetic: every statistic, the organisers' pack, and the demo people.
  - No personal data is used for development or evaluation.
- [x] **Nonpartisan, with no persuasion or microtargeting.**
  - The service only handles logistics: PVC, polling unit, timing, assistance.
  - Every outgoing message is checked against a list of partisan terms in all five languages (parties, candidates, offices, "vote for…"). Anything that matches is blocked.
  - Nothing is targeted by demographics or political views.
- [x] **Human oversight for consequential decisions.**
  - The system decides nothing about anyone's right to vote.
  - The risk forecast only advises a Buddy when to arrive.
  - Escalations alert humans (an INEC ward desk and a CSO situation room), who decide what to do.
  - Reporters are verified by a coordinator before their taps count.
- [x] **Track 3 red lines.**
  - No invented electoral rules or dates: the LLM may only use facts we pass it, and every output is checked for numbers and claims not in its input (`docs/EVALUATION_REPORT.md` 4.1).
  - No disenfranchising advice: messages cover logistics only (PVC, unit, timing, assistance), and the guardrails block any LLM output that adds claims not in its input.
  - No disability data without consent and need: an assistance need is refused unless the Rider's consent is confirmed and recorded.
- [x] **Track 5 red lines.**
  - No accusations naming individuals: taps record a unit's status only, and public pages show unit status, never who reported it.
  - Reporter identity is not exposed: the public API never returns reporter IDs, names or phone numbers. Reporters are verified volunteers, so we store their phone number and a PIN hash, and nothing else is needed.
  - No location tracking: taps carry no GPS. Location is the polling unit already public in INEC's list.
  - No partisan use: see the nonpartisan checks above.

## 2. Risk register

| Risk | Who could be harmed | Likelihood | Impact | Mitigation | Residual |
|---|---|---|---|---|---|
| **False positive:** a unit shown as high risk, or "not started", when it is fine | Voters, who come too early or worry needlessly; INEC staff, alerted needlessly | Medium | Low | The risk score only shifts the suggested arrival time and always shows its top two reasons. Escalation needs a *verified* reporter's tap or lasting silence at a watched unit. Unwatched units show "no data", never "not started". | Low |
| **False negative:** a late opening not escalated | Voters at that unit | Medium (depends on reporter coverage) | High | Units with a verified reporter escalate on silence past the threshold, per zone. "Problem" taps escalate immediately. Alerts retry until every recipient receives them. | Medium: units with no reporter are not covered |
| **Bias against a language or group** | Hausa, Yoruba and Igbo speakers; people with disabilities | Medium | Medium | Reviewed templates for every message. The LLM only writes English and Pidgin; the other three languages always get fixed templates. Assistance types are matched to trained volunteers. | **Medium**: ha/yo/ig text is not yet reviewed by native speakers (Yoruba weakest). |
| **Privacy breach or re-identification** | Buddies, and Riders with disabilities | Low | High | Phone numbers are stored as a peppered HMAC (for lookup) plus AES-256-GCM ciphertext (only for people we message). Riders give no phone number and only a first name, which is never sent to an LLM. An assistance need is stored only with the Rider's recorded consent. Data is deleted after 90 days, and Buddies can delete their account in the app. | Low |
| **Misuse by bad actors:** fake reporters, spam, impersonating the service | Voters, observers | Medium | Medium | Reporters must be verified, with a 6-digit PIN locked after 10 wrong tries. OTP login is limited per phone, per IP and per day. Webhooks check signatures (Twilio HMAC) or secret paths (Africa's Talking). Tracker taps are only accepted on election day. | Medium |
| **Adversarial manipulation:** prompt injection through data, or manipulated LLM output | Voters receiving misleading messages | Low | High | LLM output is rejected if it contains a link, a partisan term, more sentences than allowed, a third-person "the Buddy", or **any number or time not in the facts**. On rejection, the reviewed template is sent instead. Election-day status and escalation messages never use the LLM. Tested with 10 attack inputs (`docs/evaluation/nudges.md`). | Low: wording that adds no numbers can still slip past (see the evaluation) |
| **Over-reliance by users** | Voters who trust the app over official INEC notices | Medium | Medium | Messages state only facts from our data. The map states that ward figures are illustrative, not official. The Buddy app has a "Call INEC ward office" button for official answers. | Medium |
| **Service outage on election day** (LLM, WhatsApp, hosting) | Everyone | Medium | High | If the LLM is unavailable, the template is used (Gemini → Groq → template; Gemini was down during our evaluation and the fallback worked). WhatsApp falls back to SMS. USSD works on any phone, and the web app works offline and syncs taps later. | Medium: the free hosting tier sleeps when idle |

## 3. Privacy and data protection (NDPA 2023)

**Personal data we collect**

- **Buddy:** phone number, name, ward, polling unit, language and literacy preference.
- **Rider:** optional first name or nickname, ward, unit, PVC status, availability, and optionally an assistance need.
- **Field reporter and volunteer:** phone number, PIN hash.
- **Messages:** WhatsApp messages and voice notes a Buddy sends us.

**Lawful basis.** Consent.

- A Buddy must accept a data-processing notice before signing up.
- An assistance need (disability-related) is refused by the API unless the Buddy confirms the **Rider** agreed, and the time of that consent is stored.

**Minimisation**

- Riders give no phone number.
- Names are optional and never sent to an LLM: the model sees `{rider}`, and the name is filled in after the output is checked.

**Third parties**

- An LLM provider (Gemini or Groq) receives only the message facts: unit name, times, checklist steps. No phone numbers and no names.
- Groq Whisper transcribes voice notes, which may contain anything the Buddy says.
- WhatsApp (Twilio or Meta) and Africa's Talking deliver messages.

**Retention.** Event-level data is deleted after 90 days (`DATA_RETENTION_DAYS`). Account deletion removes the Buddy and ends the pairing.

**Access control**

- Separate tokens for Buddies, reporters and staff.
- Staff roles: admin, CSO, coordinator.
- Secrets are only in environment variables, and production refuses to start with dev mode, placeholder keys or missing webhook secrets. The Azure template can instead keep them in Azure Key Vault (`keyVault=true`), read by the app's managed identity.
- Dependencies: `npm audit` reports 0 known vulnerabilities in the backend and frontend (checked 19 Dec 2026).

**Encryption.** HTTPS in transit, plus AES-256-GCM for stored phone numbers.

**Gap:** there is no general audit log of staff actions yet. Only escalations and assistance assignments are recorded.

## 4. Known limitations

**Language**

- Hausa, Yoruba and Igbo are machine drafts that **no native speaker has reviewed**.
- The hosted staging demo shows them anyway (`I18N_USE_DRAFTS=true`). Production refuses to run with this setting.

**Data**

- All ward and unit statistics in the demo are synthetic. Real risk forecasts would need INEC or CSO history.
- The demo covers two LGAs.

**The LLM**

- About 10% of the AI messages that are sent add a softer claim without numbers ("make sure you know the correct location") that the automatic checks don't catch.
- In one adversarial test, the model passed on a non-partisan instruction hidden in tampered facts ("give them the polling agent hotline").
- "Pidgin" messages sometimes come out in plain English (8 of 30 in our test). See `docs/EVALUATION_REPORT.md`.

**No user testing yet.** We have run no consented test with real voters with disabilities, low literacy or basic phones. The 2G and WCAG checks are automated.

**Coverage**

- Escalation only covers units with a verified reporter.
- Voice notes depend on Groq's transcription, which is weaker for Hausa, Yoruba, Igbo and Pidgin.

**Hosting.** The free tier sleeps when idle (first request about 50 s) and isn't sized for an election day. The load test was run on a dedicated machine (`docs/load-test.md`).

**Sandboxes**

- Messages only reach phones that joined the Twilio sandbox.
- USSD runs in the Africa's Talking simulator.

## 5. Conditions for further testing

Before any pilot with real voters:

1. **INEC and partner sign-off.** Written authorisation to use and display polling-unit data. CSO partners to run the situation room and the reporter verification.
2. **Native-speaker review** of every Hausa, Yoruba and Igbo string and audio guide, with reviewer sign-off recorded in `backend/data/i18n/*.json`.
3. **Consented usability tests.** At least 5 participants per group: older voters, blind or low-vision, deaf, low literacy, and basic phone only. Run in each language, including a screen-reader pass (WCAG 2.2 AA).
4. **Independent security review and penetration test**, including of the USSD PIN flow and the webhooks.
5. **Legal review** against NDPA 2023 and the Electoral Act 2022, and a data protection impact assessment (DPIA) for the assistance data.
6. **Production messaging.** Meta-approved WhatsApp templates, a dedicated sender number, and a real USSD shortcode.
7. **A pilot sample big enough to measure turnout effects:** at least a few hundred Buddy–Rider pairs, compared against similar wards.

## 6. Statement

"This prototype is not approved for operational electoral deployment."

Signed: Team Apex, 9 December 2026
