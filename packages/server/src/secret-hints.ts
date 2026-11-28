// INV-7i: how the desktop masks a key it was never told — one only the key vault registered (or a secret variable of
// the server's environment), with no secret-looking name, flag or format to give it away. The server hands the
// renderer salted SHA-256 hashes of those values and their lengths, never the values; the renderer hashes the words
// it is about to show (only words of those lengths) and masks a match. The salt is new each time the server starts,
// so a hash is no use anywhere else. Not reachable from a phone (the gateway's allow-list has no such route); the
// phone gets text the server already masked.
import { createHash, randomBytes } from 'node:crypto'
import { knownSecretValues } from '@ode/core'

export interface SecretHintsResponse {
  salt: string
  /** the lengths of the hidden values (only words this long are hashed) */
  lengths: number[]
  /** sha256(salt + value), hex */
  hashes: string[]
}

const SALT = randomBytes(16).toString('hex')
export const hintHash = (salt: string, value: string) => createHash('sha256').update(salt + value, 'utf8').digest('hex')

/** INV-7j: shorter values get no hint at all (no hash, no length): with the salt in hand, a 6–8 digit code or a short
 * password could be found from its hash by trying them all offline; those stay masked by the key-format rules only */
export const HINT_MIN_LENGTH = 16

export function secretHints(salt = SALT, all: string[] = knownSecretValues()): SecretHintsResponse {
  const values = all.filter((v) => v.length >= HINT_MIN_LENGTH)
  return { salt, lengths: [...new Set(values.map((v) => v.length))].sort((a, b) => a - b), hashes: [...new Set(values.map((v) => hintHash(salt, v)))] }
}
