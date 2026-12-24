import { db, DEFAULT_SPOTS } from './db'
import type { Spot, Trip } from './types'

const LS = { token: 'peche-token', email: 'peche-email', cursor: 'peche-cursor', lastPush: 'peche-last-push', lastSync: 'peche-last-sync' }
const read = (k: string) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const write = (k: string, v: string | null) => {
  try {
    if (v == null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  } catch {
    /* stockage indisponible */
  }
}

export interface SyncState {
  loggedIn: boolean
  email: string | null
  status: 'idle' | 'syncing' | 'error' | 'offline'
  last: number | null
  error?: string
}
// Compte auquel appartiennent les données de ce téléphone (gardé après déconnexion, pour ne jamais mélanger deux comptes).
const OWNER = 'peche-owner'
if (read(LS.token) && read(LS.email) && !read(OWNER)) write(OWNER, read(LS.email))

let state: SyncState = { loggedIn: !!read(LS.token), email: read(LS.email), status: 'idle', last: Number(read(LS.lastSync)) || null }
const listeners = new Set<() => void>()
const set = (p: Partial<SyncState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}
export const getSyncState = () => state
export const getSyncDebug = () => ({ cursor: Number(read(LS.cursor)) || null, lastPush: Number(read(LS.lastPush)) || null })
export const subscribeSync = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

export async function api<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
  const token = read(LS.token)
  const r = await fetch(`/api/${path}`, {
    method,
    signal: AbortSignal.timeout(45_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  })
  if (r.status === 401 && token && read(LS.token) === token) {
    // Session expirée : on repart de zéro pour la prochaine connexion (un autre compte ne doit pas reprendre le curseur de celui-ci)
    for (const k of [LS.token, LS.cursor, LS.lastPush]) write(k, null)
    set({ loggedIn: false, email: null, status: 'idle' })
  }
  if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `Erreur ${r.status}`)
  return r.json()
}

/** Retire de ce téléphone les données d'un autre compte (elles restent sauvegardées dans ce compte-là) et remet les spots de départ. */
async function clearLocalData() {
  await db.transaction('rw', db.spots, db.trips, db.photos, db.settings, async () => {
    await Promise.all([db.spots.clear(), db.trips.clear(), db.photos.clear(), db.settings.delete('main')])
    await db.spots.bulkAdd(DEFAULT_SPOTS.map((s) => ({ ...s, updatedAt: 1 })))
  })
}

async function signedIn(res: { token: string; email?: string }, email: string) {
  const account = (res.email ?? email).toLowerCase()
  const owner = read(OWNER)
  session++ // une synchro encore en cours pour l'ancien compte ne doit plus rien écrire
  if (current) await current.catch(() => undefined)
  if (owner && owner.toLowerCase() !== account) {
    const lost = await pendingCount()
    const ok = confirm(lost ? `ATTENTION : ${lost} élément(s) de ${owner} (sorties, spots ou photos) n’ont jamais été envoyés et seront PERDUS si tu continues. Pour les garder, annule, reconnecte-toi avec ${owner} et attends la pastille verte. Continuer quand même ?` : `Ce téléphone contient les données de ${owner}. Elles vont être retirées de ce téléphone (elles restent sauvegardées dans son compte) avant de charger celles de ${account}. Continuer ?`)
    if (!ok) throw new Error('Connexion annulée')
    await clearLocalData()
  }
  if (!owner) {
    // Premier compte sur ce téléphone : les réglages déjà enregistrés dans le compte l'emportent sur ceux d'ici
    const s = await db.settings.get('main')
    if (s) await db.settings.put({ ...s, updatedAt: 1, dirty: 1 })
  }
  write(OWNER, account)
  write(LS.cursor, null)
  write(LS.lastPush, null)
  write(LS.token, res.token)
  write(LS.email, res.email ?? email)
  set({ loggedIn: true, email: res.email ?? email, error: undefined })
  await syncNow()
}

export const login = (email: string, password: string) => api<{ token: string; email?: string }>('auth', { action: 'login', email, password }).then((r) => signedIn(r, email))
/** Création de compte avec un code d'invitation. */
export const signup = (email: string, password: string, code: string) => api<{ token: string; email?: string }>('auth', { action: 'setup', email, password, code }).then((r) => signedIn(r, email))
/** Crée un code d'invitation à usage unique, valable 14 jours. */
export const createInvite = () => api<{ code: string; expiresAt: number }>('auth', { action: 'invite' })

export const authToken = () => read(LS.token)

/** Change le mot de passe ; les autres appareils sont déconnectés, celui-ci reste connecté. */
export async function changePassword(current: string, next: string) {
  const r = await api<{ token: string }>('auth', { action: 'password', password: current, newPassword: next })
  write(LS.token, r.token)
}

/** Déconnecte tous les autres appareils (en cas de téléphone perdu ou de mot de passe partagé). */
export async function revokeOtherDevices() {
  const r = await api<{ token: string }>('auth', { action: 'revoke' })
  write(LS.token, r.token)
}

/** Supprime définitivement le compte et tout ce qu'il contient sur le serveur. Les données de ce téléphone sont conservées. */
export async function deleteAccount(password: string) {
  await api('auth', { action: 'delete', password })
  Object.values(LS).forEach((k) => write(k, null))
  write(OWNER, null)
  session++
  // Tout est à renvoyer si un nouveau compte est créé plus tard sur ce téléphone
  await db.transaction('rw', db.spots, db.trips, db.photos, db.settings, async () => {
    await db.spots.toCollection().modify({ dirty: 1 })
    await db.trips.toCollection().modify({ dirty: 1 })
    await db.photos.toCollection().modify({ uploaded: 0 })
    await db.settings.where('key').equals('main').modify({ dirty: 1 })
  })
  set({ loggedIn: false, email: null, status: 'idle', last: null, error: undefined })
}

export async function logout() {
  // Dernière synchro pour ne rien perdre (sans bloquer si le réseau manque)
  const flush = async () => {
    await syncNow()
    await syncNow()
  }
  await Promise.race([flush().catch(() => undefined), new Promise((r) => setTimeout(r, 12_000))])
  session++
  again = false
  Object.values(LS).forEach((k) => write(k, null))
  set({ loggedIn: false, email: null, status: 'idle', last: null, error: undefined })
}

interface Doc {
  uid: string
  data: Record<string, unknown>
  updatedAt: number
  deleted?: boolean
}
const toDoc = <T extends { id?: number; uid: string; updatedAt: number; deleted?: boolean }>(x: T): Doc => {
  const { id: _id, dirty: _dirty, uid, updatedAt, deleted, ...data } = x as T & { dirty?: 0 | 1 }
  void _id
  void _dirty
  return { uid, updatedAt, deleted, data }
}

const blobToBase64 = (b: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader()
    r.onload = () => res((r.result as string).split(',')[1])
    r.onerror = rej
    r.readAsDataURL(b)
  })

/** Photos introuvables sur le serveur, à ne pas redemander à chaque synchro. */
const missing = new Set<string>()
let current: Promise<void> | null = null
let again = false
/** Change à chaque connexion ou déconnexion : une synchro commencée avant s'arrête sans rien écrire. */
let session = 0

/** À envoyer : marqué comme modifié, ou (anciennes données sans marqueur) plus récent que le dernier envoi. */
const isPending = (x: { dirty?: 0 | 1; updatedAt?: number }, lastPush: number) => (x.dirty == null ? (x.updatedAt ?? 0) > lastPush : x.dirty === 1)

/** Nombre d'éléments de ce téléphone jamais envoyés (hors spots de départ non modifiés). */
async function pendingCount() {
  const rows = [...(await db.spots.toArray()), ...(await db.trips.toArray())].filter((x) => x.dirty === 1 && x.updatedAt > 1)
  return rows.length + (await db.photos.where('uploaded').equals(0).count())
}

/** Envoie les modifications locales, récupère celles du serveur (la plus récente gagne), puis synchronise les photos. */
export function syncNow(): Promise<void> {
  if (current) {
    again = true
    return current
  }
  if (!read(LS.token)) return Promise.resolve()
  if (!navigator.onLine) {
    set({ status: 'offline' })
    return Promise.resolve()
  }
  current = runSync().finally(() => {
    current = null
    if (again) {
      again = false
      setTimeout(() => void syncNow(), 500)
    }
  })
  return current
}

async function runSync() {
  const mine = session
  const check = () => {
    if (mine !== session) throw new Error('Compte changé pendant la synchro')
  }
  set({ status: 'syncing', error: undefined })
  try {
    const startedAt = Date.now()
    const lastPush = Number(read(LS.lastPush)) || 0
    const spots = (await db.spots.toArray()).filter((s) => isPending(s, lastPush))
    const trips = (await db.trips.toArray()).filter((t) => isPending(t, lastPush))
    const sRow = await db.settings.get('main')

    // Photos d'abord, pour que le serveur les ait quand une sortie arrive.
    // Une photo qui échoue ne bloque pas le reste : elle sera retentée à la prochaine synchro.
    let failed = 0
    for (const p of await db.photos.where('uploaded').equals(0).toArray()) {
      check()
      try {
        await api('photo', { uid: p.uid, tripUid: p.tripUid, data: await blobToBase64(p.blob) })
        await db.photos.update(p.uid, { uploaded: 1 })
      } catch (e) {
        if (!read(LS.token)) throw e // session expirée : inutile de continuer
        failed++
        console.warn(`Photo ${p.uid} non envoyée :`, e)
      }
    }

    const res = await api<{ cursor: number; spots: Doc[]; trips: Doc[]; settings: { data: unknown; updatedAt: number } | null }>('sync', {
      since: Number(read(LS.cursor)) || 0,
      spots: spots.map(toDoc),
      trips: trips.map(toDoc),
      settings: sRow?.updatedAt && isPending(sRow, lastPush) ? { data: sRow.value, updatedAt: sRow.updatedAt } : undefined,
    })

    check()
    await db.transaction('rw', db.spots, db.trips, db.settings, db.photos, async () => {
      // Envoyé : on retire le marqueur, sauf si l'élément a encore été modifié pendant l'envoi
      const spotsSent = new Map(spots.map((s) => [s.uid, s.updatedAt]))
      const tripsSent = new Map(trips.map((t) => [t.uid, t.updatedAt]))
      await db.spots.toCollection().modify((s) => void (spotsSent.get(s.uid) === s.updatedAt || s.dirty == null ? (s.dirty = 0) : 0))
      await db.trips.toCollection().modify((t) => void (tripsSent.get(t.uid) === t.updatedAt || t.dirty == null ? (t.dirty = 0) : 0))
      if (sRow) await db.settings.where('key').equals('main').modify((x) => void (x.updatedAt === sRow.updatedAt ? (x.dirty = 0) : 0))
      for (const d of res.spots) {
        const local = await db.spots.where('uid').equals(d.uid).first()
        if (local && local.updatedAt >= d.updatedAt) continue
        const row = { ...(d.data as Omit<Spot, 'uid' | 'updatedAt'>), uid: d.uid, updatedAt: d.updatedAt, deleted: d.deleted, dirty: 0 as const }
        if (local) await db.spots.put({ ...row, id: local.id })
        else await db.spots.add(row)
      }
      for (const d of res.trips) {
        const local = await db.trips.where('uid').equals(d.uid).first()
        if (local && local.updatedAt >= d.updatedAt) continue
        const data = d.data as Omit<Trip, 'uid' | 'updatedAt'>
        const spot = data.spotUid ? await db.spots.where('uid').equals(data.spotUid).first() : undefined
        // Valeurs par défaut : une sortie incomplète ne doit pas bloquer toute la synchro
        const row = { ...data, catches: data.catches ?? [], photoUids: data.photoUids ?? [], spotId: spot?.id ?? data.spotId, uid: d.uid, updatedAt: d.updatedAt, deleted: d.deleted, dirty: 0 as const }
        if (d.deleted) await db.photos.where('tripUid').equals(d.uid).delete() // supprimée sur un autre appareil
        if (local) await db.trips.put({ ...row, id: local.id })
        else await db.trips.add(row)
      }
      const own = await db.settings.get('main')
      if (res.settings && (own?.updatedAt ?? 0) < res.settings.updatedAt) await db.settings.put({ key: 'main', value: res.settings.data, updatedAt: res.settings.updatedAt, dirty: 0 })
    })

    // Photos reçues d'un autre appareil : sorties et photo de profil.
    const fetchPhoto = async (uid: string, tripUid: string) => {
      if (missing.has(uid) || (await db.photos.get(uid))) return
      check()
      const r = await fetch(`/api/photo?uid=${encodeURIComponent(uid)}`, { headers: { Authorization: `Bearer ${read(LS.token)}` } }).catch(() => null)
      const blob = r?.ok ? await r.blob() : null
      check()
      if (blob) await db.photos.put({ uid, tripUid, blob, uploaded: 1 })
      else if (r?.status === 404) missing.add(uid) // absente du serveur : on ne la redemande plus pendant cette session
    }
    for (const t of await db.trips.toArray()) {
      if (!t.deleted) for (const uid of t.photoUids) await fetchPhoto(uid, t.uid)
    }
    const avatarUid = ((await db.settings.get('main'))?.value as { avatarUid?: string } | undefined)?.avatarUid
    if (avatarUid) await fetchPhoto(avatarUid, 'profile')

    check()
    write(LS.cursor, String(res.cursor))
    write(LS.lastPush, String(startedAt))
    write(LS.lastSync, String(Date.now()))
    console.info(`Synchro ok : ${spots.length} spot(s) et ${trips.length} sortie(s) envoyés, ${res.spots.length + res.trips.length} reçu(s)`)
    set(failed ? { status: 'error', error: `${failed} photo${failed > 1 ? 's' : ''} non envoyée${failed > 1 ? 's' : ''}, nouvel essai à la prochaine synchro`, last: Date.now() } : { status: 'idle', last: Date.now() })
  } catch (e) {
    if (mine !== session) return // déconnecté ou autre compte : rien à signaler
    console.warn('Synchro échouée :', e)
    set({ status: navigator.onLine ? 'error' : 'offline', error: e instanceof Error ? e.message : String(e) })
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
export function scheduleSync() {
  clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), 1500)
}

/** Synchronisation automatique : au lancement, au retour du réseau, au retour sur l'appli, puis toutes les 5 min. */
export function startAutoSync() {
  const run = () => void syncNow()
  window.addEventListener('online', run)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && run())
  setInterval(run, 5 * 60 * 1000)
  run()
}
