import { useCallback, useEffect, useState } from 'react'

/** Direction vers laquelle pointe le téléphone, d'après sa boussole interne. Tout reste sur l'appareil. */
export type HeadingState = 'off' | 'waiting' | 'on' | 'denied' | 'missing'

interface IOSOrientationEvent extends DeviceOrientationEvent {
  /** iPhone : cap du haut de l'appareil (°, sens horaire depuis le nord). */
  webkitCompassHeading?: number
  /** iPhone : marge d'erreur en degrés, négative si la boussole n'est pas calibrée. */
  webkitCompassAccuracy?: number
}

const KEY = 'peche-heading'
const rad = Math.PI / 180
const remembered = () => {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}
const remember = (on: boolean) => {
  try {
    if (on) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    /* stockage indisponible */
  }
}

/**
 * Cap (0–360°) d'après les angles alpha/beta/gamma (Android) et la rotation de l'écran.
 * On additionne « haut de l'écran » et « dos du téléphone » : le résultat est juste à plat comme tenu droit devant soi.
 */
export function headingFrom(alpha: number, beta: number, gamma: number, screenAngle = 0): number {
  const [sa, ca, sb, cb, sg, cg] = [alpha, beta, gamma].flatMap((d) => [Math.sin(d * rad), Math.cos(d * rad)])
  const [st, ct] = [Math.sin(screenAngle * rad), Math.cos(screenAngle * rad)]
  // Axes de l'appareil projetés au sol (est, nord)
  const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg]
  const y = [-cb * sa, cb * ca]
  const back = [-(ca * sg + sa * sb * cg), -(sa * sg - ca * sb * cg)]
  const e = ct * y[0] + st * x[0] + back[0]
  const n = ct * y[1] + st * x[1] + back[1]
  return (Math.atan2(e, n) / rad + 360) % 360
}

export function useHeading() {
  const [state, setState] = useState<HeadingState>('off')
  const [heading, setHeading] = useState<number | null>(null)
  const [poor, setPoor] = useState(false)

  /** `asked` : vient d'un toucher (l'iPhone n'affiche sa demande d'autorisation que dans ce cas). */
  const start = useCallback(async (asked: boolean) => {
    if (typeof DeviceOrientationEvent === 'undefined') return asked ? setState('missing') : undefined
    const ask = (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission
    if (ask) {
      try {
        if ((await ask.call(DeviceOrientationEvent)) !== 'granted') return asked ? setState('denied') : undefined
      } catch {
        return asked ? setState('denied') : undefined // sans toucher, l'iPhone refuse : le bouton reste affiché
      }
    }
    remember(true)
    setState('waiting')
  }, [])
  const stop = useCallback(() => {
    remember(false)
    setState('off')
    setHeading(null)
  }, [])

  useEffect(() => {
    if (remembered()) void start(false)
  }, [start])

  const listening = state === 'waiting' || state === 'on'
  useEffect(() => {
    if (!listening) return
    let shown: number | null = null
    let sx = 0
    let sy = 0
    const on = (ev: Event) => {
      const e = ev as IOSOrientationEvent
      const angle = screen.orientation?.angle ?? 0
      let h: number
      if (e.webkitCompassHeading != null) {
        h = e.webkitCompassHeading + angle
        setPoor((e.webkitCompassAccuracy ?? 0) < 0 || (e.webkitCompassAccuracy ?? 0) > 25)
      } else if (e.alpha != null && e.beta != null && e.gamma != null && (e.absolute || ev.type === 'deviceorientationabsolute')) h = headingFrom(e.alpha, e.beta, e.gamma, angle)
      else return // orientation relative : le nord est inconnu, mieux vaut ne rien afficher
      // Lissage circulaire : l'aiguille ne tremble pas
      const k = shown == null ? 1 : 0.25
      sx += (Math.sin(h * rad) - sx) * k
      sy += (Math.cos(h * rad) - sy) * k
      const smooth = (Math.atan2(sx, sy) / rad + 360) % 360
      if (shown != null && Math.abs(((smooth - shown + 540) % 360) - 180) < 1) return
      shown = smooth
      setHeading(smooth)
      setState('on')
    }
    window.addEventListener('deviceorientationabsolute', on)
    window.addEventListener('deviceorientation', on)
    const t = setTimeout(() => shown == null && setState('missing'), 4000)
    return () => {
      clearTimeout(t)
      window.removeEventListener('deviceorientationabsolute', on)
      window.removeEventListener('deviceorientation', on)
    }
  }, [listening])

  return { state, heading, poor, start: () => void start(true), stop }
}

/** D'où vient le vent par rapport à la direction où l'on regarde. */
export function windSide(windFrom: number, heading: number): string {
  const d = ((((windFrom - heading) % 360) + 540) % 360) - 180
  return Math.abs(d) <= 45 ? 'vent de face' : Math.abs(d) >= 135 ? 'vent dans le dos' : d > 0 ? 'vent de la droite' : 'vent de la gauche'
}
