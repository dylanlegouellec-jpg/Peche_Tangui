import type { VercelRequest, VercelResponse } from './_lib/http.js'
import { db, ensureSchema, fail, guard, userOf } from './_lib/core.js'

interface Doc {
  uid: string
  data: Record<string, unknown>
  updatedAt: number
  deleted?: boolean
}

const TABLES = ['spots', 'trips'] as const

/**
 * POST { since, spots, trips, settings? } : enregistre les modifications locales (la plus récente gagne)
 * et renvoie tout ce qui a changé côté serveur depuis `since`.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!(await guard(req, res, 'POST'))) return
  try {
    await ensureSchema()
    const user = userOf(req)
    const body = (req.body ?? {}) as { since?: number; spots?: Doc[]; trips?: Doc[]; settings?: { data: unknown; updatedAt: number } }
    const since = Number(body.since) || 0
    const now = Date.now()
    const sent: Record<(typeof TABLES)[number], string[]> = { spots: [], trips: [] }
    const client = await db().connect()
    try {
      await client.query('begin')
      for (const t of TABLES) {
        // Une seule version par identifiant (la plus récente), envoyée en une seule requête
        const docs = new Map<string, Doc>()
        for (const d of body[t] ?? []) {
          if (typeof d.uid !== 'string' || d.uid.length > 64 || !Number.isFinite(d.updatedAt)) continue
          if ((docs.get(d.uid)?.updatedAt ?? -1) < d.updatedAt) docs.set(d.uid, d)
        }
        sent[t] = [...docs.keys()]
        if (!docs.size) continue
        await client.query(
          `insert into ${t} (uid, data, updated_at, synced_at, deleted, user_id)
           select uid, coalesce(data, '{}'), updated_at, $2, coalesce(deleted, false), $3 from jsonb_to_recordset($1::jsonb) as x(uid text, data jsonb, updated_at bigint, deleted boolean)
           on conflict (user_id, uid) do update set data = excluded.data, updated_at = excluded.updated_at, synced_at = excluded.synced_at, deleted = excluded.deleted
           where ${t}.updated_at < excluded.updated_at`,
          [JSON.stringify([...docs.values()].map((d) => ({ uid: d.uid, data: d.data ?? {}, updated_at: Math.round(d.updatedAt), deleted: !!d.deleted }))), now, user],
        )
      }
      if (body.settings && typeof body.settings.updatedAt === 'number') {
        const saved = await client.query(
          `insert into app_settings (id, data, updated_at, synced_at, user_id) values (1, $1, $2, $3, $4)
           on conflict (user_id) do update set data = excluded.data, updated_at = excluded.updated_at, synced_at = excluded.synced_at
           where app_settings.updated_at < excluded.updated_at`,
          [JSON.stringify(body.settings.data ?? {}), body.settings.updatedAt, now, user],
        )
        // Ancienne photo de profil remplacée : elle ne sert plus
        const avatar = (body.settings.data as { avatarUid?: unknown } | null)?.avatarUid
        if (saved.rowCount && typeof avatar === 'string') await client.query("delete from photos where user_id = $1 and trip_uid = 'profile' and uid <> $2", [user, avatar])
      }
      // Photos des sorties réellement supprimées (une suppression plus ancienne qu'une modification est refusée : on garde alors les photos)
      if (sent.trips.length) await client.query('delete from photos p using trips t where t.user_id = p.user_id and t.uid = p.trip_uid and t.deleted and p.user_id = $1', [user])
      await client.query('commit')
    } catch (e) {
      await client.query('rollback')
      throw e
    } finally {
      client.release()
    }

    // On renvoie aussi l'état serveur de ce qui vient d'être envoyé : si une version plus récente existait, l'appareil la récupère
    const pull = async (t: (typeof TABLES)[number]) =>
      (await db().query(`select uid, data, updated_at, deleted from ${t} where user_id = $2 and (synced_at > $1 or uid = any($3))`, [since, user, sent[t]])).rows.map((r) => ({ uid: r.uid, data: r.data, updatedAt: Number(r.updated_at), deleted: r.deleted }))
    const s = await db().query('select data, updated_at from app_settings where user_id = $2 and synced_at > $1', [since, user])
    res.json({
      // marge de 3 min : couvre une synchro longue d'un autre appareil ; relire est inoffensif (la plus récente gagne)
      cursor: now - 180_000,
      spots: await pull('spots'),
      trips: await pull('trips'),
      settings: s.rowCount ? { data: s.rows[0].data, updatedAt: Number(s.rows[0].updated_at) } : null,
    })
  } catch (e) {
    fail(res, e)
  }
}
