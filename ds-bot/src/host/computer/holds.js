// The hand-overs a Bot is waiting on. Kept on disk, so a restart does not drop
// the card (and the person's only sign that the Bot is waiting).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// What the file may hand back. Anything else is logged and left out, never shown.
const usable = (botId, hold, reasons) => /^[\w-]{1,100}$/.test(botId)
  && reasons.includes(hold.reason)
  && typeof (hold.note ?? '') === 'string' && (hold.note ?? '').length <= 500

const KEPT_FIELDS = ['id', 'by', 'reason', 'note', 'callId', 'at']
const COPY_LINES = 50
const COPY_BYTES = 64 * 1024

// One line for a left-out card: known fields only, and no long values.
const copyLine = (botId, hold) => JSON.stringify({
  botId: String(botId).slice(0, 100),
  hold: Object.fromEntries(KEPT_FIELDS
    .filter(name => ['string', 'number'].includes(typeof hold?.[name]))
    .map(name => [name, typeof hold[name] === 'string' ? hold[name].slice(0, 500) : hold[name]])),
})

export function persistedHolds(file, warn, reasons) {
  const holds = new Map()
  if (file === undefined) return holds
  // The next save drops a card that was left out, so a copy is kept to recover it from.
  // Each card once, the newest last; the oldest go when the file is full.
  const keepCopy = (botId, hold) => {
    try {
      const copy = `${file}.left-out`
      let lines = []
      try {
        lines = readFileSync(copy, 'utf8').split('\n').filter(Boolean)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      const line = copyLine(botId, hold)
      if (lines.includes(line)) return
      lines = [...lines, line].slice(-COPY_LINES)
      while (lines.length > 1 && Buffer.byteLength(`${lines.join('\n')}\n`) > COPY_BYTES) lines.shift()
      writeFileSync(copy, `${lines.join('\n')}\n`)
    } catch (error) {
      warn('ds-bot: a left-out hand-over could not be copied: %s', error)
    }
  }
  try {
    for (const [botId, hold] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
      // Only a Bot's own hand-over: a plain takeover must not stay on after a restart.
      if (hold?.by !== 'bot' && hold?.fromBot !== true) continue
      if (usable(botId, hold, reasons)) holds.set(botId, hold)
      else {
        keepCopy(botId, hold)
        warn('ds-bot: a saved hand-over for %s was not usable and was left out (copy in %s.left-out)', String(botId).slice(0, 100), file)
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') warn('ds-bot: the waiting hand-overs could not be brought back: %s', error)
  }
  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(holds)))
      renameSync(`${file}.tmp`, file)
    } catch (error) {
      warn('ds-bot: the waiting hand-overs were not saved: %s', error)
    }
  }
  const set = holds.set.bind(holds)
  const remove = holds.delete.bind(holds)
  holds.set = (botId, hold) => {
    set(botId, hold)
    save()
    return holds
  }
  holds.delete = (botId) => {
    const had = remove(botId)
    if (had) save()
    return had
  }
  holds.drop = (botId) => {
    keepCopy(botId, holds.get(botId))
    holds.delete(botId)
  }
  return holds
}
