// The hand-overs a Bot is waiting on. Kept on disk, so a restart does not drop
// the card (and the person's only sign that the Bot is waiting).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function persistedHolds(file, warn) {
  const holds = new Map()
  if (file === undefined) return holds
  try {
    for (const [botId, hold] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
      // Only a Bot's own hand-over: a plain takeover must not stay on after a restart.
      if (hold?.by === 'bot' || hold?.fromBot === true) holds.set(botId, hold)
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
  return holds
}
