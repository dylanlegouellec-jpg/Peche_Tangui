import type { IncomingMessage, ServerResponse } from 'node:http'

/** Requête et réponse telles que Vercel les fournit aux fonctions (évite d'installer @vercel/node pour deux types). */
export type VercelRequest = IncomingMessage & {
  query: Partial<Record<string, string | string[]>>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any
}
export type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse
  json: (body: unknown) => VercelResponse
  send: (body: unknown) => VercelResponse
}
