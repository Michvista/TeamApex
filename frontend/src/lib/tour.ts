/**
 * The guided demo tour: /guide lists the steps, and a small bar on each page shows the current step
 * with Back / Next, so a first-time visitor (or a judge) can walk the whole journey without getting lost.
 */
export interface TourStep { path: string; title: string; who: string; todo: string; see: string }

export const TOUR: TourStep[] = [
  {
    path: '/map',
    title: 'Check an area',
    who: 'Any voter',
    todo: 'Tap a ward on the map, or pick one from the list. Then open a polling unit.',
    see: "The ward's readiness (red, amber or green), why it scores that way, and each polling unit's live status.",
  },
  {
    path: '/buddy',
    title: 'Be a Buddy',
    who: 'A volunteer helping one neighbour vote',
    todo: 'Under "Demo logins", tap "Emeka (demo Buddy)", then Continue. The code fills itself in.',
    see: "Emeka's Rider, when to leave and what to bring on election day, the PVC checklist and his messages. To sign up a new Buddy instead, tap \"New Buddy sign-up\".",
  },
  {
    path: '/reporter',
    title: 'Report from a polling unit',
    who: 'An accredited observer or corps member at the unit',
    todo: 'Tap "Demo reporter (Ukpor I)", then Continue. Tap "Voting started" (or any status).',
    see: 'The tap is saved straight away, even offline. Every Buddy whose Rider votes at this unit is told.',
  },
  {
    path: '/unit/04-15-13-001',
    title: 'See the update',
    who: 'Any voter',
    todo: 'Look at the live status for Umuezeani Village Hall I.',
    see: "It now shows the reporter's tap and when it was made. Emeka's Buddy page shows the same status.",
  },
  {
    path: '/staff',
    title: 'Situation room',
    who: 'An INEC ward desk or CSO observer team',
    todo: 'Tap "Demo CSO desk", then Continue.',
    see: 'Units that reported a problem, or have not started by the deadline, appear under "Needs attention". Tip: tap "Problem" on the reporter page to create one.',
  },
]

const KEY = 'wakago.tour'

export const tour = {
  get(): number | null {
    try {
      const v = sessionStorage.getItem(KEY)
      return v === null ? null : Number(v)
    } catch { return null }
  },
  set(step: number | null) {
    try {
      if (step === null) sessionStorage.removeItem(KEY)
      else sessionStorage.setItem(KEY, String(step))
    } catch { /* private mode: the tour simply isn't remembered */ }
  },
}
