/**
 * Waka Go icon set: hand-drawn SVGs on a 24px grid, 2px round strokes,
 * coloured by `currentColor`. No emoji anywhere in the UI.
 */
import type { ReactNode, SVGProps } from 'react'
import type { UnitStatus } from '../lib/api'

type P = SVGProps<SVGSVGElement> & { size?: number }

function Svg({ size = 24, children, ...rest }: P & { children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false" {...rest}>
      {children}
    </svg>
  )
}

/** Buddy + Rider: a big figure and a small one, shoulder to shoulder. */
export const IconPair = (p: P) => (
  <Svg {...p}>
    <circle cx="9" cy="7.5" r="3.2" />
    <path d="M3 20.5c0-3.6 2.7-6.5 6-6.5s6 2.9 6 6.5" />
    <circle cx="17.5" cy="9.5" r="2.4" />
    <path d="M15.6 14.6c.6-.2 1.2-.3 1.9-.3 2.5 0 4.5 2.4 4.5 5.5" />
  </Svg>
)

export const IconMap = (p: P) => (
  <Svg {...p}>
    <path d="M9 4 3 6.2v13.6L9 18l6 2 6-2.2V4.2L15 6 9 4Z" />
    <path d="M9 4v14M15 6v14" />
  </Svg>
)

export const IconPin = (p: P) => (
  <Svg {...p}>
    <path d="M12 21.5s-7-6.1-7-11.6a7 7 0 0 1 14 0c0 5.5-7 11.6-7 11.6Z" />
    <circle cx="12" cy="9.8" r="2.6" />
  </Svg>
)

/** Situation room: a broadcast mast. */
export const IconBroadcast = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="11" r="1.8" />
    <path d="M8.6 14.4a4.8 4.8 0 0 1 0-6.8M15.4 7.6a4.8 4.8 0 0 1 0 6.8M5.8 17.2a8.8 8.8 0 0 1 0-12.4M18.2 4.8a8.8 8.8 0 0 1 0 12.4M12 13v8" />
  </Svg>
)

export const IconBox = (p: P) => (
  <Svg {...p}>
    <path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9Z" />
    <path d="m3 7.5 9 4.5 9-4.5M12 12v9M7.5 5.2l9 4.6" />
  </Svg>
)

/** BVAS: the handheld accreditation device, with a tick on screen. */
export const IconDevice = (p: P) => (
  <Svg {...p}>
    <rect x="5.5" y="2.5" width="13" height="19" rx="2.6" />
    <path d="m9 11 2.2 2.2L15.2 9M10.5 18h3" />
  </Svg>
)

export const IconBallot = (p: P) => (
  <Svg {...p}>
    <path d="M8.5 11V4a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v7" />
    <path d="m10.5 6.8 1.3 1.3 2-2.3" />
    <path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8Z" />
    <path d="M7 15h10" />
  </Svg>
)

export const IconAlert = (p: P) => (
  <Svg {...p}>
    <path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4.5M12 17.3h.01" />
  </Svg>
)

export const IconHourglass = (p: P) => (
  <Svg {...p}>
    <path d="M6 3h12M6 21h12M7 3c0 4.2 5 5.4 5 9s-5 4.8-5 9M17 3c0 4.2-5 5.4-5 9s5 4.8 5 9" />
  </Svg>
)

export const IconCheck = (p: P) => (
  <Svg {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></Svg>
)

export const IconArrowLeft = (p: P) => (
  <Svg {...p}><path d="M19 12H5M11 6l-6 6 6 6" /></Svg>
)

export const IconArrowRight = (p: P) => (
  <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>
)

export const IconArrowUpRight = (p: P) => (
  <Svg {...p}><path d="M7 17 17 7M8 7h9v9" /></Svg>
)

export const IconChevronDown = (p: P) => (
  <Svg {...p}><path d="m6 9 6 6 6-6" /></Svg>
)

export const IconWifi = (p: P) => (
  <Svg {...p}><path d="M2 8.8a15 15 0 0 1 20 0M5 12.4a10 10 0 0 1 14 0M8.5 15.9a5 5 0 0 1 7 0M12 19.5h.01" /></Svg>
)

export const IconWifiOff = (p: P) => (
  <Svg {...p}><path d="M2 8.8a15 15 0 0 1 4.3-2.7M10.7 5.1A15 15 0 0 1 22 8.8M5 12.4a10 10 0 0 1 4.4-2.3M16.3 10.5a10 10 0 0 1 2.7 1.9M8.5 15.9a5 5 0 0 1 7 0M12 19.5h.01M3 3l18 18" /></Svg>
)

export const IconPhone = (p: P) => (
  <Svg {...p}>
    <path d="M8.2 3.5 6 3.2a2 2 0 0 0-2.2 1.6C3 10.9 10.6 20.5 19.2 20.2a2 2 0 0 0 1.6-1.9l-.1-2.4a1.6 1.6 0 0 0-1.2-1.5l-3-.8a1.6 1.6 0 0 0-1.6.5l-1 1.1a11 11 0 0 1-5.3-5.3l1.1-1a1.6 1.6 0 0 0 .5-1.6l-.8-3a1.6 1.6 0 0 0-1.2-1.3Z" />
  </Svg>
)

export const IconClock = (p: P) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></Svg>
)

export const IconMessage = (p: P) => (
  <Svg {...p}><path d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9.5L5 21v-3.5A1.5 1.5 0 0 1 3.5 16V6A1.5 1.5 0 0 1 5 4.5Z" /><path d="M8 9.5h8M8 12.8h5" /></Svg>
)

export const IconLogout = (p: P) => (
  <Svg {...p}><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></Svg>
)

export const IconShield = (p: P) => (
  <Svg {...p}><path d="M12 3 20 6v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3Z" /><path d="m9 12 2 2 4-4" /></Svg>
)

/** The PVC: a voter card with photo and lines. */
export const IconCard = (p: P) => (
  <Svg {...p}><rect x="2.5" y="5.5" width="19" height="13" rx="2.2" /><circle cx="8.3" cy="11.2" r="2" /><path d="M5.5 15.5c.6-1.2 1.6-1.8 2.8-1.8s2.2.6 2.8 1.8M13.5 10h4.5M13.5 13h3" /></Svg>
)

export const IconHome = (p: P) => (
  <Svg {...p}><path d="M3.5 10.5 12 3.5l8.5 7M5.5 9v11h13V9" /><path d="M10 20v-5.5h4V20" /></Svg>
)

export const IconRoute = (p: P) => (
  <Svg {...p}><circle cx="6" cy="18.5" r="2.5" /><circle cx="18" cy="5.5" r="2.5" /><path d="M8.5 18.5H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5" /></Svg>
)

export const IconSend = (p: P) => (
  <Svg {...p}><path d="M21 3 10 14M21 3l-6.5 18-4.5-7-7-4.5L21 3Z" /></Svg>
)

export const IconRefresh = (p: P) => (
  <Svg {...p}><path d="M20.5 12a8.5 8.5 0 0 1-15.2 5.2M3.5 12A8.5 8.5 0 0 1 18.7 6.8M19 3v4h-4M5 21v-4h4" /></Svg>
)

export const IconSpeaker = (p: P) => (
  <Svg {...p}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></Svg>
)

export const IconInfo = (p: P) => (
  <Svg {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6h.01" /></Svg>
)

const STATUS_ICON: Record<UnitStatus, (p: P) => ReactNode> = {
  unknown: IconHourglass,
  materials_arrived: IconBox,
  bvas_ok: IconDevice,
  voting_started: IconBallot,
  problem: IconAlert,
}

export function StatusIcon({ status, ...p }: P & { status: UnitStatus }) {
  const I = STATUS_ICON[status] ?? IconHourglass
  return <I {...p} />
}

/** Logo mark: a W-shaped route ("waka") ending at a yellow stop. */
export function LogoMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden focusable="false">
      <rect width="64" height="64" rx="16" fill="var(--indigo)" />
      <path d="M13 20.5 20 44l7-16.5L34 44l7-23.5" fill="none" stroke="var(--paper)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="50" cy="42" r="6" fill="var(--sun)" />
    </svg>
  )
}

/** Hero art: home to the polling unit along a dashed route, one stop per phase. */
export function JourneyArt() {
  return (
    <svg className="journey" viewBox="0 0 360 120" role="img" aria-label="From home to the polling unit: Carry, Waka, Stay">
      <path className="journey-road" d="M34 78 C 90 18, 130 18, 180 60 S 280 104, 326 46" />
      <path className="journey-dash" d="M34 78 C 90 18, 130 18, 180 60 S 280 104, 326 46" />
      {/* Carry: home */}
      <g transform="translate(14 58)">
        <circle cx="20" cy="20" r="20" className="journey-stop" />
        <path d="M11 21 20 13l9 8M13.5 19.5V28h13v-8.5" className="journey-glyph" />
      </g>
      {/* Waka: clock */}
      <g transform="translate(160 40)">
        <circle cx="20" cy="20" r="20" className="journey-stop" />
        <circle cx="20" cy="20" r="9" className="journey-glyph" />
        <path d="M20 15v5l3.5 2.2" className="journey-glyph" />
      </g>
      {/* Stay: ballot box */}
      <g transform="translate(306 26)">
        <circle cx="20" cy="20" r="20" className="journey-stop journey-stop-end" />
        <path d="M11 19h18v9H11zM16.5 19v-6.5h7V19M15 23.5h10" className="journey-glyph journey-glyph-end" />
      </g>
      <text x="34" y="116" className="journey-label">Carry</text>
      <text x="180" y="98" className="journey-label">Waka</text>
      <text x="326" y="82" className="journey-label">Stay</text>
    </svg>
  )
}
