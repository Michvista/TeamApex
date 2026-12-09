# Problem statement

**Track 3: Inclusive and Multilingual Electoral/Civic Technology.** Problem statements 3B (low-bandwidth channels) and 3C (assistive interfaces), with parts of 3A (voter information in five languages, text and voice) and 3D (step-by-step guidance on registration and finding a polling unit). It also overlaps with Track 5 (election-day observation and escalation).

## Who

Nigerian voters most likely to be left out on election day:

- older voters;
- people with disabilities;
- first-time voters;
- people with low literacy, a basic phone or weak network coverage.

For each one, a trusted neighbour or relative, the **Buddy**, commits to bringing them, the **Rider**, to vote. The Rider needs no smartphone and gives no phone number.

## The pain

Getting someone to vote in Nigeria involves several steps that each have a deadline:

- collecting the PVC (Permanent Voter Card);
- confirming the polling unit, which may have moved;
- knowing whether the unit is likely to open late;
- finding out on the day whether voting has actually started.

The official information exists, but it is spread out. It is mostly in English, mostly online, and it does not reach the person who needs it at the right moment.

The organisers' synthetic survey (`data/synthetic/accessibility_barriers_survey_synthetic.csv`, 500 fictional respondents) shows the shape of the problem. These numbers are illustrative only:

- **Barriers are spread out.** No single barrier dominates the answers: distance (15%), physical access (15%), no braille or large print (12%), no ID documents (12%), language (12%), safety (12%) and information gaps (11%).
- **Many want a language other than English.** 74% prefer Pidgin, Hausa, Yoruba or Igbo (or another language).
- **Confidence is low.** 38% rate their confidence in finding election information at 2 or less out of 5.
- **Disability is common.** 40% report a disability. For them the top barriers are physical access, distance and the lack of accessible formats.
- **Connectivity is weak.** In the organisers' synthetic polling-unit file, 18% of units have no network and 23% only 2G.

## What breaks today

- **Information doesn't arrive in time.** A voter misses the PVC collection deadline, or goes to a unit that moved, because no one told them in a language and channel they use.
- **Late openings go unnoticed.** On the day, a unit opens hours late and voters go home. Nobody outside the unit knows until it's too late to escalate.
- **Assistance isn't planned.** A blind, deaf or mobility-impaired voter has no plan for help at the unit.

## Why it matters

Turnout gaps fall hardest on the groups above. Each one weakens the inclusiveness and credibility of the result.

Waka Go is strictly non-partisan logistics. It never says who to vote for. Its only job is to make sure a person who wants to vote can:

- collect their card,
- find their unit,
- get the help they need,
- and know when voting starts.

## Our approach in one line

Pair each at-risk voter with one Buddy, and send that Buddy short, checked messages in their language. The channel is WhatsApp, SMS, USSD or an offline web app. The messages walk them through the PVC checklist, the polling-unit risk forecast and the live status on election day. Late openings are escalated automatically to observers.
