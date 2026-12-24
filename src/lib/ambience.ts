import { useSyncExternalStore } from 'react'
import { sunTimes } from './astro'

/** Conditions affichées en ce moment (spot et heure choisis) : elles pilotent le fond animé. */
export interface Ambience {
  wave: number // m
  waveDir: number | null // ° d'où vient la houle
  period: number | null // s
  wind: number // km/h
  windDir: number | null // ° d'où vient le vent
  rain: number // mm/h
  cloud: number // %
  phase: 'dawn' | 'day' | 'dusk' | 'night'
}

let state: Ambience = { wave: 0.6, waveDir: 270, period: 8, wind: 12, windDir: 270, rain: 0, cloud: 30, phase: phaseNow() }
const listeners = new Set<() => void>()

function phaseNow(): Ambience['phase'] {
  // Vrai lever et coucher du soleil dans le Morbihan, en attendant les prévisions
  const now = Date.now() / 1000
  const sun = sunTimes(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' }), 47.6, -3.15)
  if (!sun) return 'day'
  return Math.abs(now - sun.sunrise) <= 3600 ? 'dawn' : Math.abs(now - sun.sunset) <= 3600 ? 'dusk' : now > sun.sunrise && now < sun.sunset ? 'day' : 'night'
}

export function setAmbience(p: Partial<Ambience>) {
  const next = { ...state, ...p }
  if (JSON.stringify(next) === JSON.stringify(state)) return
  state = next
  listeners.forEach((l) => l())
}
export const getAmbience = () => state
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export const useAmbience = () => useSyncExternalStore(subscribe, getAmbience)
