export type Mode = 'bord' | 'plongee'

export interface Spot {
  id?: number
  uid: string
  updatedAt: number
  /** 1 = modifié ici, à envoyer au serveur ; 0 = déjà envoyé. */
  dirty?: 0 | 1
  deleted?: boolean
  name: string
  lat: number
  lon: number
  notes?: string
  /** Nature du fond / du lieu, pour l'icône et les infos du marqueur. */
  kind?: SpotKind
  /** Cap (°) vers lequel le spot fait face à la mer, ex. 225 = face au sud-ouest ; absent = spot en pleine mer ou inconnu. */
  facing?: number
  /** Webcams ajoutées à la main pour ce spot (image en direct, live YouTube ou page web). */
  cams?: MyCam[]
  /** Webcams Windy choisies pour ce spot, dans l'ordre d'affichage (identifiants). Absent = les plus proches automatiquement ; vide = aucune. */
  windyCams?: string[]
  /** Simple marqueur personnel (coin à homard, bon coin…) : posé sur la carte, sans prévisions. */
  pin?: boolean
  example?: boolean
}

export interface MyCam {
  name: string
  url: string
}

export type SpotKind = 'roche' | 'sable' | 'epave' | 'port' | 'plage' | 'autre' | 'homard' | 'crabe' | 'poisson'

export const SPOT_KINDS: Record<SpotKind, string> = {
  roche: '🪨 Roche',
  sable: '🏖️ Sable',
  epave: '⚓ Épave',
  port: '🏗️ Port / digue',
  plage: '🌊 Plage',
  autre: '📍 Autre',
  homard: '🦞 Coin à homard',
  crabe: '🦀 Coin à crabes',
  poisson: '🐟 Bon coin poisson',
}

/** Natures proposées selon qu'il s'agit d'un spot avec prévisions ou d'un simple marqueur. */
export const SPOT_KIND_CHOICES: SpotKind[] = ['roche', 'sable', 'epave', 'port', 'plage', 'autre']
export const PIN_KIND_CHOICES: SpotKind[] = ['homard', 'crabe', 'poisson', 'roche', 'epave', 'autre']
export const kindEmoji = (k?: SpotKind) => (k ? SPOT_KINDS[k].split(' ')[0] : '📍')

export interface HourPoint {
  ts: number // unix secondes
  wave: number | null // m
  wavePeriod: number | null // s
  seaTemp: number | null // °C
  seaLevel: number | null // m
  wind: number | null // km/h
  gust: number | null // km/h
  pressure: number | null // hPa
  precip: number | null // mm
  isDay: boolean
  temp?: number | null // °C, air
  feels?: number | null // °C, ressenti
  cloud?: number | null // %
  windDir?: number | null // ° d'où vient le vent
  vis?: number | null // m, visibilité atmosphérique
  uv?: number | null
  pop?: number | null // % probabilité de pluie
  waveDir?: number | null // ° d'où vient la houle
  current?: number | null // km/h (modèle, large)
  currentDir?: number | null // ° vers où va le courant
  /** Front thermique autour du spot : plus fort écart de température de l'eau entre deux mailles voisines (°C/km, Copernicus). */
  front?: number | null
  curSrc?: 'cmems' // le courant vient de Copernicus (sinon Open-Meteo)
  waveSrc?: 'cmems'
}

export interface Sun {
  sunrise: number
  sunset: number
}

export interface Forecast {
  spotId: number
  lat?: number
  lon?: number
  /** Vrai si la partie mer (houle, marées) n'a pas pu être chargée : on retente vite. */
  noSea?: boolean
  fetchedAt: number
  hours: HourPoint[]
  sun: Sun[]
}

export interface Tide {
  ts: number
  type: 'haute' | 'basse'
  height: number
}

export interface Factor {
  label: string
  value: number // 0..1
  weight: number
  note: string
}

export interface HourScore {
  ts: number
  score: number
  factors: Factor[]
  warnings: string[]
}

export interface CatchItem {
  species: string
  /** Nombre de prises de cette espèce (1 si absent). */
  count?: number
  /** Taille (la plus grande s'il y en a plusieurs). */
  sizeCm?: number
  /** Poids total de la ligne. */
  weightKg?: number
}

/** Clé de comparaison d'une espèce : « Bar », « bar » et « BAR  » sont la même. */
export const speciesKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
/** Nombre de prises d'une ligne (1 par défaut). */
export const qty = (c: { count?: number }) => Math.max(1, Math.round(c.count ?? 1))
/** Nombre total de prises d'une sortie. */
export const totalCatches = (list: { count?: number }[]) => list.reduce((n, c) => n + qty(c), 0)
/** « 6 × Araignée de mer 14 cm » */
export const catchLabel = (c: { species: string; count?: number; sizeCm?: number; weightKg?: number }, withWeight = false) =>
  `${qty(c) > 1 ? `${qty(c)} × ` : ''}${c.species}${c.sizeCm ? ` ${c.sizeCm} cm` : ''}${withWeight && c.weightKg ? ` · ${c.weightKg} kg` : ''}`

export interface Trip {
  id?: number
  uid: string
  updatedAt: number
  dirty?: 0 | 1
  deleted?: boolean
  date: number // ms
  spotId: number
  spotUid: string
  spotName: string
  mode: Mode
  notes?: string
  /** Sortie cachée à mes amis. */
  private?: boolean
  catches: CatchItem[]
  photoUids: string[]
  snapshot?: { airTemp?: number | null; wind: number | null; wave: number | null; seaTemp: number | null; pressure: number | null; score: number | null }
}

export type Theme = 'auto' | 'dark' | 'light'
export type WindUnit = 'kmh' | 'kt'

export interface Settings {
  theme: Theme
  windUnit: WindUnit
  defaultMode: Mode
  defaultSpotUid?: string
  /** Opacité du fond de la barre d'onglets, en % (20–100). */
  tabOpacity: number
  /** Affiche le classement « Où aller ? » sur l'écran principal (désactivé par défaut). */
  showRanking?: boolean
  /** Nombre de jours de prévisions affichés (la rangée de jours et la liste). */
  forecastDays: number
  firstName?: string
  lastName?: string
  /** Identifiant de la photo de profil (table photos). */
  avatarUid?: string
  /** Style visuel : océan vivant, verre liquide ou carnet de bord. */
  look?: Look
  /** Niveau d'animation : complètes, légères (transitions seulement) ou aucune. */
  motion?: Motion
  /** Effets activables un par un. */
  fx?: Partial<Fx>
}

export type Look = 'ocean' | 'glass' | 'logbook'
export type Motion = 'full' | 'light' | 'off'
export interface Fx {
  /** Fond animé (mer, verre ou carte marine). */
  background: boolean
  /** Effets au toucher (bioluminescence, ondes, encre). */
  touch: boolean
  /** Animation au démarrage de l'appli. */
  splash: boolean
  /** Célébration des prises et des records. */
  celebrate: boolean
}
export const DEFAULT_FX: Fx = { background: true, touch: false, splash: true, celebrate: true }

export const DEFAULT_SETTINGS: Settings = { theme: 'auto', windUnit: 'kmh', defaultMode: 'bord', tabOpacity: 92, forecastDays: 8 }

export interface PhotoRow {
  uid: string
  tripUid: string
  blob: Blob
  uploaded: 0 | 1
}
