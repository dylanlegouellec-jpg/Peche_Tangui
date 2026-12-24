import { fetchChlorophyll } from './chloro'
import { fetchCmems, mergeCmems } from './cmems'
import { findTides, loadForecast } from './forecast'
import { buildHistory } from './insights'
import { bestWindows, dayKey, scoreSeries, type HistoryAdjust, type Window } from './scoring'
import { liveTrips } from './store'
import { nearestStation, predictTides } from './tides'
import type { HourPoint, HourScore, Mode, Spot, Trip, WindUnit } from './types'

export interface SpotDay {
  spot: Spot
  /** Score moyen du meilleur créneau du jour (0–100). */
  score: number
  start: number
  end: number
  /** Jour sans houle ni marée dans la prévision : score partiel. */
  partial: boolean
}

/** Attend une donnée facultative au plus `ms` : un service lent ou en panne ne doit pas bloquer le calcul. */
const soon = <T,>(p: Promise<T | null>, ms: number) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))])

/** Scores heure par heure d'un spot, avec les mêmes données que l'écran du jour (Copernicus, satellite, marées, orientation, historique). */
async function spotScores(spot: Spot, mode: Mode, unit: WindUnit, history?: HistoryAdjust | null): Promise<{ hours: HourPoint[]; series: HourScore[] } | null> {
  const [res, cm, chl] = await Promise.all([loadForecast(spot), soon(fetchCmems(spot.lat, spot.lon), 8000), soon(fetchChlorophyll(spot.lat, spot.lon), 3000)])
  if (!res) return null
  const f = mergeCmems(res.forecast, cm)
  const st = nearestStation(spot.lat, spot.lon)
  const tides = st && st.distance < 120 ? predictTides(st.station, f.hours[0].ts - 43200, f.hours[f.hours.length - 1].ts + 43200) : findTides(f.hours)
  return { hours: f.hours, series: scoreSeries(f, tides, mode, 0, unit, { facing: spot.facing, chl: chl ?? undefined, history: history ?? undefined }) }
}

/** Conditions et score au moment d'une sortie (null si hors des prévisions chargées). */
export async function tripSnapshot(spot: Spot, mode: Mode, ms: number, spots: Spot[]): Promise<Trip['snapshot'] | null> {
  const r = await spotScores(spot, mode, 'kmh', buildHistory(await liveTrips(), spots, mode))
  const h = r?.hours.find((x) => Math.abs(x.ts - ms / 1000) <= 1800)
  if (!r || !h) return null
  return { airTemp: h.temp ?? null, wind: h.wind, wave: h.wave, seaTemp: h.seaTemp, pressure: h.pressure, score: r.series.find((s) => s.ts === h.ts)?.score ?? null }
}

/** Score de chaque jour d'un spot, d'après les prévisions déjà en cache (ou téléchargées). */
export async function spotDays(spot: Spot, mode: Mode, unit: WindUnit, history?: HistoryAdjust | null): Promise<Map<string, Window & { partial: boolean }> | null> {
  const r = await spotScores(spot, mode, unit, history)
  if (!r) return null
  const withSea = new Set(r.hours.filter((h) => h.wave != null).map((h) => dayKey(h.ts)))
  // Les heures déjà passées ne comptent plus
  const now = Date.now() / 1000
  return new Map(bestWindows(r.series.filter((s) => s.ts >= now - 3600)).map((w) => [w.key, { ...w, partial: !withSea.has(w.key) }]))
}

/** Tous les spots classés pour un jour : le meilleur en premier. */
export async function rankSpots(spots: Spot[], mode: Mode, unit: WindUnit, key: string): Promise<SpotDay[]> {
  const history = buildHistory(await liveTrips(), spots, mode)
  const all = await Promise.all(spots.map(async (spot) => ({ spot, days: await spotDays(spot, mode, unit, history) })))
  const out: SpotDay[] = []
  for (const { spot, days } of all) {
    const w = days?.get(key)
    if (w) out.push({ spot, score: w.avg, start: w.start, end: w.end, partial: w.partial })
  }
  return out.sort((a, b) => b.score - a.score)
}
