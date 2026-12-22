// An order another program sent through the API is answered to that program, so
// its answer does not also go to the user's chat. Everything unclear still goes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const FOR_STEVE_MARKER = '[for-steve]'
const DEFAULT_KEYS = ["Steve's Claude"]
const ASKS = /\b(tell|message|send|show|report|reply|answer|notify|update|ask)\b[^.\n]{0,40}?\bSteve\b/gi
const NEGATED = /(\bdo not|\bdon't|\bnever|\bno need to)\s+(\w+\s+(and|or)\s+)?$/i
const NEEDS_STEVE = /\bneeds?\s+(Steve|your)\b|\byour\s+(yes|approval|confirmation)\b/i

// How bots say they are stuck.
const STUCK = /RESULT:\s*(blocked|needs)|can['\u2019]t do|\bblocked\b|\bstuck\b/i

export const needsSteve = text => NEEDS_STEVE.test(text) || STUCK.test(text)

export function asksToReachSteve(text) {
  if (text.includes(FOR_STEVE_MARKER)) return true
  return [...text.matchAll(ASKS)].some(match => !NEGATED.test(text.slice(Math.max(0, match.index - 30), match.index)))
}

// A message's content is a string or a list of blocks.
export const messageText = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(block => block?.text ?? '').join(' ') : ''

// 'quiet', or why this message keeps the turn's answer going to the chat.
export function classifySource(source, text, keyIds) {
  const rpcId = source?.rpcId
  if (source?.kind !== 'user' || typeof rpcId !== 'string' || !rpcId.startsWith('api:')) return 'not an API order'
  if (!keyIds.has(rpcId.split(':')[1])) return 'another key'
  if (asksToReachSteve(text)) return 'asks for the user'
  return 'quiet'
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

// The ids of the keys whose orders are answered quietly. Empty when switched off
// by im/quiet.json ({"enabled": false}) or when anything cannot be read.
export function quietKeyIds(home) {
  let names = DEFAULT_KEYS
  try {
    const settings = readJson(join(home, 'im', 'quiet.json'))
    if (settings.enabled !== true) return new Set()
    if (Array.isArray(settings.keys)) names = settings.keys
  } catch (error) {
    if (error?.code !== 'ENOENT') return new Set()
  }
  try {
    return new Set(readJson(join(home, 'api-tokens.json')).filter(key => names.includes(key.name)).map(key => key.keyId))
  } catch {
    return new Set()
  }
}
