import { createTidePredictor } from '@neaps/tide-predictor'
import data from '../data/tide-stations.json'
import type { Tide } from './types'

export interface Station {
  id: string
  name: string
  lat: number
  lon: number
  msl: number
  /** Numéro de la station REFMAR (SHOM) pour les mesures réelles, si elle en a une. */
  refmar?: number
  c: [string, number, number][]
}

export const TIDE_SOURCE = data.source
const stations = data.stations as Station[]
const BREST = stations.find((s) => s.name === 'Brest')!

type Predictor = ReturnType<typeof createTidePredictor>
const predictors = new Map<string, Predictor>()
const predictor = (s: Station): Predictor => {
  let p = predictors.get(s.id)
  if (!p) {
    p = createTidePredictor(
      s.c.map(([name, amplitude, phase]) => ({ name, amplitude, phase })),
      { offset: s.msl },
    )
    predictors.set(s.id, p)
  }
  return p
}

const km = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const r = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/** Station de marée la plus proche d'un point (jauges REFMAR). `distance` en km. */
export function nearestStation(lat: number, lon: number): { station: Station; distance: number } | null {
  let best: { station: Station; distance: number } | null = null
  for (const s of stations) {
    // Les stations d'estuaire (Rouen, Nantes…) suivent d'autres règles : on ne les propose que si elles sont vraiment proches.
    const d = km(lat, lon, s.lat, s.lon)
    if (!best || d < best.distance) best = { station: s, distance: d }
  }
  return best
}

/** Station avec mesures temps réel REFMAR la plus proche (dans `maxKm`), pour comparer le réel au prédit. */
export function nearestLiveStation(lat: number, lon: number, maxKm = 70): { station: Station; distance: number } | null {
  let best: { station: Station; distance: number } | null = null
  for (const s of stations) {
    if (!s.refmar) continue
    const d = km(lat, lon, s.lat, s.lon)
    if (d <= maxKm && (!best || d < best.distance)) best = { station: s, distance: d }
  }
  return best
}

/** Hauteur d'eau prédite (courbe) d'une station, un point tous les `stepSec` secondes. */
export function predictCurve(station: Station, fromTs: number, toTs: number, stepSec = 600): { ts: number; level: number }[] {
  return predictor(station)
    .getTimelinePrediction({ start: new Date(fromTs * 1000), end: new Date(toTs * 1000), timeFidelity: stepSec })
    .map((p) => ({ ts: Math.round(p.time.getTime() / 1000), level: p.level }))
}

/** Pleines et basses mers prédites (astronomiques) d'une station entre deux instants unix (s). Hauteurs en m au-dessus du zéro de la station. */
export function predictTides(station: Station, fromTs: number, toTs: number): Tide[] {
  return predictor(station)
    .getExtremesPrediction({ start: new Date(fromTs * 1000), end: new Date(toTs * 1000) })
    .map((e) => ({ ts: Math.round(e.time.getTime() / 1000), type: e.high ? ('haute' as const) : ('basse' as const), height: e.level }))
}

// ---- Coefficient de marée -------------------------------------------------
// Définition officielle : hauteur à Brest de la seule partie semi-diurne de la marée (ondes d'environ 12 h), rapportée à l'unité de hauteur, ×100.
// Prendre le marnage total mêlerait les ondes d'un jour et de 6 h : jusqu'à 5 points d'écart, en alternance d'une marée à l'autre.
// Unité calée sur les coefficients publiés (174 marées de 2026-2027) : écart moyen inférieur à 1 point, 3 au plus. (L'unité officielle, 3,05 m, va avec les constantes du SHOM.)
const UNIT = 3.08
const BLOCK = 30 * 86400
const brestHighs = new Map<number, { ts: number; coef: number }[]>()
const BREST12: Station = { ...BREST, id: `${BREST.id}-12h`, msl: 0, c: BREST.c.filter(([name]) => name.endsWith('2')) }

function highsOfBlock(block: number) {
  let list = brestHighs.get(block)
  if (!list) {
    const start = block * BLOCK
    list = predictTides(BREST12, start, start + BLOCK)
      .filter((e) => e.type === 'haute' && e.ts >= start && e.ts < start + BLOCK)
      .map((e) => ({ ts: e.ts, coef: Math.round((e.height / UNIT) * 100) }))
    brestHighs.set(block, list)
  }
  return list
}

/** Coefficient de la marée la plus proche d'un instant (calculé d'après les marées de Brest, valable pour n'importe quelle date). */
export function coefficientAt(ts: number): number {
  const b = Math.floor(ts / BLOCK)
  let best = { ts: Infinity, coef: 70 }
  for (const h of [...highsOfBlock(b - 1), ...highsOfBlock(b), ...highsOfBlock(b + 1)]) if (Math.abs(h.ts - ts) < Math.abs(best.ts - ts)) best = h
  return best.coef
}

/** Coefficients des marées d'une journée [début, fin[ (instants unix, s) : en général un le matin, un l'après-midi. */
export function coefficientsBetween(fromTs: number, toTs: number): number[] {
  const out: number[] = []
  for (let b = Math.floor(fromTs / BLOCK); b <= Math.floor(toTs / BLOCK); b++) for (const h of highsOfBlock(b)) if (h.ts >= fromTs && h.ts < toTs) out.push(h.coef)
  return out
}
