import type { VercelRequest, VercelResponse } from './_lib/http.js'

const PHENOMENA: Record<string, string> = {
  '1': 'vent violent',
  '2': 'pluie-inondation',
  '3': 'orages',
  '4': 'crues',
  '5': 'neige-verglas',
  '6': 'canicule',
  '7': 'grand froid',
  '8': 'avalanches',
  '9': 'vagues-submersion',
}
const COLORS = ['', 'vert', 'jaune', 'orange', 'rouge']

interface Item {
  phenomenon_id?: string
  phenomenon_max_color_id?: number
}
interface Domain {
  domain_id?: string
  max_color_id?: number
  phenomenon_items?: Item[]
}
interface Period {
  echeance?: string
  timelaps?: { domain_ids?: Domain[] }
}

/**
 * GET ?dep=56 : vigilance météo officielle du jour et de demain pour un département (API Météo-France, clé gratuite).
 * La clé se met dans la variable d'environnement METEOFRANCE_API_KEY ; sans clé, la réponse est { configured: false }.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Un retour à la ligne ou des guillemets collés avec la clé suffisent à la faire refuser : on nettoie.
  const key = process.env.METEOFRANCE_API_KEY?.trim().replace(/^['"]|['"]$/g, '')
  if (!key) return void res.json({ configured: false })
  // Départements de métropole uniquement (évite des variantes inutiles qui contourneraient le cache)
  const raw = String(req.query.dep ?? '56').replace(/\D/g, '').slice(0, 2)
  const dep = raw.length === 2 ? raw : '56'
  try {
    const r = await fetch('https://public-api.meteofrance.fr/public/DPVigilance/v1/cartevigilance/encours', { headers: { apikey: key, accept: 'application/json' }, signal: AbortSignal.timeout(20000) })
    if (!r.ok) {
      // Message d'erreur de Météo-France (ne contient jamais la clé) pour comprendre un refus
      // Détail dans les journaux du serveur seulement (ne contient jamais la clé)
      console.error(`Météo-France HTTP ${r.status}, clé de ${key.length} caractères :`, (await r.text().catch(() => '')).slice(0, 300))
      return void res.status(502).json({ configured: true, error: `Météo-France HTTP ${r.status}` })
    }
    const j = (await r.json()) as { product?: { periods?: Period[] } }
    const days = (j.product?.periods ?? []).map((p) => {
      // Un département a deux « domaines » : le département (vent, pluie, orages…) et sa façade maritime « <dep>10 » (vagues-submersion).
      const domains = (p.timelaps?.domain_ids ?? []).filter((x) => x.domain_id === dep || x.domain_id === `${dep}10`)
      const items = domains
        .flatMap((d) => d.phenomenon_items ?? [])
        .filter((i) => (i.phenomenon_max_color_id ?? 1) >= 2)
        .map((i) => ({ phenomenon: PHENOMENA[i.phenomenon_id ?? ''] ?? `phénomène ${i.phenomenon_id}`, level: i.phenomenon_max_color_id ?? 2, color: COLORS[i.phenomenon_max_color_id ?? 2] }))
        .sort((a, b) => b.level - a.level)
      const level = Math.max(1, ...domains.map((d) => d.max_color_id ?? 1), ...items.map((i) => i.level))
      return { when: p.echeance === 'J1' ? 'demain' : "aujourd'hui", level, color: COLORS[level], items }
    })
    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600')
    res.json({ configured: true, dep, days })
  } catch {
    res.status(502).json({ configured: true, error: 'Vigilance indisponible' })
  }
}
