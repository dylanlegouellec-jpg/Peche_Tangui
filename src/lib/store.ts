import { db, loadSettings } from './db'
import { getSyncState, scheduleSync } from './sync'
import type { CatchItem, Mode, Settings, Spot, Trip } from './types'

const touch = () => scheduleSync()

/** Marque une modification locale : à envoyer, et toujours plus récente que la version précédente même si l'horloge du téléphone est fausse. */
const stamp = (prev?: { updatedAt?: number }) => ({ updatedAt: Math.max(Date.now(), (prev?.updatedAt ?? 0) + 1), dirty: 1 as const })

export const liveSpots = () => db.spots.toArray().then((l) => l.filter((s) => !s.deleted))

export async function addSpot(s: Pick<Spot, 'name' | 'lat' | 'lon'> & Partial<Pick<Spot, 'kind' | 'notes' | 'facing' | 'pin' | 'cams'>>) {
  await db.spots.add({ ...s, uid: crypto.randomUUID(), ...stamp() })
  touch()
}

export async function updateSpot(id: number, patch: Partial<Spot>) {
  await db.spots.update(id, { ...patch, ...stamp(await db.spots.get(id)) })
  touch()
}

export async function removeSpot(id: number) {
  await updateSpot(id, { deleted: true })
}

export async function saveSettings(patch: Partial<Settings>) {
  await db.settings.put({ key: 'main', value: { ...(await loadSettings()), ...patch }, ...stamp(await db.settings.get('main')) })
  touch()
}

/** Remplace la photo de profil (nouvel identifiant à chaque fois : les photos ne changent jamais une fois envoyées). */
export async function setAvatar(blob: Blob) {
  const old = (await loadSettings()).avatarUid
  const uid = crypto.randomUUID()
  await db.photos.add({ uid, tripUid: 'profile', blob, uploaded: 0 })
  if (old) await db.photos.delete(old)
  await saveSettings({ avatarUid: uid })
}

export interface NewTrip {
  date: number
  spot: Spot
  mode: Mode
  notes?: string
  catches: CatchItem[]
  photos: Blob[]
  snapshot?: Trip['snapshot']
  private?: boolean
}

export async function addTrip(t: NewTrip) {
  const uid = crypto.randomUUID()
  const photoUids = t.photos.map(() => crypto.randomUUID())
  await db.transaction('rw', db.trips, db.photos, async () => {
    await db.photos.bulkAdd(t.photos.map((blob, i) => ({ uid: photoUids[i], tripUid: uid, blob, uploaded: 0 as const })))
    await db.trips.add({ uid, ...stamp(), date: t.date, spotId: t.spot.id!, spotUid: t.spot.uid, spotName: t.spot.name, mode: t.mode, notes: t.notes, catches: t.catches, photoUids, snapshot: t.snapshot, private: t.private || undefined })
  })
  touch()
  return uid
}

/** Ajoute après coup les conditions du moment à une sortie déjà enregistrée. */
export async function setTripSnapshot(uid: string, snapshot: Trip['snapshot']) {
  const t = await db.trips.where('uid').equals(uid).first()
  if (!t?.id || t.deleted) return
  await db.trips.update(t.id, { snapshot, ...stamp(t) })
  touch()
}

export async function setTripPrivate(id: number, value: boolean) {
  await db.trips.update(id, { private: value || undefined, ...stamp(await db.trips.get(id)) })
  touch()
}

export async function removeTrip(id: number) {
  const trip = await db.trips.get(id)
  await db.transaction('rw', db.trips, db.photos, async () => {
    await db.trips.update(id, { deleted: true, ...stamp(trip) })
    // Photos de la sortie : supprimées ici (et sur le serveur à la prochaine synchro)
    if (trip?.photoUids.length) await db.photos.bulkDelete(trip.photoUids)
  })
  touch()
}

export const liveTrips = () => db.trips.orderBy('date').reverse().toArray().then((l) => l.filter((t) => !t.deleted))

export async function photoBlobs(uids: string[]): Promise<Blob[]> {
  const rows = await db.photos.bulkGet(uids)
  return rows.flatMap((r) => (r ? [r.blob] : []))
}

/** Télécharge toutes les données (spots, sorties, photos incluses) dans un fichier JSON. */
export async function exportBackup() {
  const toUrl = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.readAsDataURL(b) })
  const [spots, trips] = await Promise.all([liveSpots(), liveTrips()])
  const rows = await Promise.all(trips.map(async (t) => ({ ...t, photos: (await Promise.all((await db.photos.bulkGet(t.photoUids)).map(async (p) => (p ? { uid: p.uid, data: await toUrl(p.blob) } : null)))).filter(Boolean) })))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ spots, trips: rows, settings: await loadSettings() }, null, 1)], { type: 'application/json' }))
  a.download = `peche-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

const dataUrlToBlob = (url: string) => {
  const [head, b64] = url.split(',')
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: head.match(/data:([^;]+)/)?.[1] ?? 'image/jpeg' })
}

/**
 * Restaure un fichier de sauvegarde : ajoute les spots, sorties et photos absents ou supprimés depuis, et remplace ceux qui sont plus anciens que la sauvegarde.
 * Rien n'est effacé. Les éléments restaurés seront renvoyés sur le compte à la prochaine synchro.
 */
export async function importBackup(file: File): Promise<{ spots: number; trips: number; photos: number }> {
  let data: { spots?: Spot[]; trips?: (Trip & { photos?: (string | { uid: string; data: string })[] })[] }
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new Error('Ce fichier n’est pas une sauvegarde de l’appli')
  }
  if (!Array.isArray(data.spots) || !Array.isArray(data.trips)) throw new Error('Ce fichier n’est pas une sauvegarde de l’appli')
  // Photos décodées avant la transaction (la base locale n'accepte pas d'attente extérieure pendant une transaction)
  // Chaque photo porte son identifiant ; les anciennes sauvegardes n'avaient que l'ordre
  const photoRows = data.trips.flatMap((t) =>
    (t.photos ?? []).flatMap((p, i) => {
      const uid = typeof p === 'string' ? t.photoUids?.[i] : p?.uid
      const url = typeof p === 'string' ? p : p?.data
      return uid && typeof url === 'string' && url.startsWith('data:') ? [{ uid, tripUid: t.uid, blob: dataUrlToBlob(url), uploaded: 0 as const }] : []
    }),
  )
  // Sans compte connecté, on garde les dates d'origine : à la connexion, une version plus récente du compte l'emportera
  const online = getSyncState().loggedIn
  const mark = (x: { updatedAt: number }, local?: { updatedAt?: number }) => (online || local ? stamp(local ?? x) : { updatedAt: x.updatedAt, dirty: 1 as const })
  const count = { spots: 0, trips: 0, photos: 0 }
  await db.transaction('rw', db.spots, db.trips, db.photos, async () => {
    for (const s of data.spots!) {
      if (!s?.uid || typeof s.lat !== 'number') continue
      const { id: _id, ...rest } = s
      void _id
      const local = await db.spots.where('uid').equals(s.uid).first()
      if (local && !local.deleted && local.updatedAt >= s.updatedAt) continue
      if (local) await db.spots.put({ ...rest, id: local.id, deleted: undefined, ...mark(s, local) })
      else await db.spots.add({ ...rest, ...mark(s) })
      count.spots++
    }
    for (const t of data.trips!) {
      if (!t?.uid || typeof t.date !== 'number') continue
      const { id: _id, photos: _p, ...rest } = t
      void _id
      void _p
      const local = await db.trips.where('uid').equals(t.uid).first()
      if (local && !local.deleted && local.updatedAt >= t.updatedAt) continue
      const spot = await db.spots.where('uid').equals(t.spotUid).first()
      const row = { ...rest, spotId: spot?.id ?? rest.spotId, photoUids: rest.photoUids ?? [], catches: rest.catches ?? [], ...mark(t, local) }
      if (local) await db.trips.put({ ...row, id: local.id, deleted: undefined })
      else await db.trips.add(row)
      count.trips++
    }
    for (const p of photoRows) {
      if (await db.photos.get(p.uid)) {
        await db.photos.update(p.uid, { uploaded: 0 }) // elle a pu être effacée du serveur : on la renverra
        continue
      }
      await db.photos.add(p)
      count.photos++
    }
  })
  touch()
  return count
}
