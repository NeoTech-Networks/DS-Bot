// Memory gauge: the host's heap, sampled on a timer, so a host that runs out of
// memory leaves its own climb on disk.
//
// The DSH host runs on Electron's Node, whose heap is capped near 4 GB and cannot be
// raised from a plugin. Samples go to their own small log, not to diagnostics, so a
// day of samples cannot push real errors out of the diagnostics report; crossing the
// warning level is a diagnostics warning.
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getHeapStatistics } from 'node:v8'

const EVERY_MS = 10 * 60_000
const WARN_BYTES = 2.5 * 1024 ** 3
// While the heap stays above the warning level, warn again this often, not every sample.
const REWARN_MS = 60 * 60_000
const LOG_MAX_BYTES = 256 * 1024
const MB = 1024 ** 2

// Sessions the host holds attached, where the Session store shows a count.
export function loadedSessions(sessions) {
  if (sessions === null || sessions === undefined) return undefined
  if (Number.isSafeInteger(sessions.size)) return sessions.size
  for (const name of ['list', 'values', 'keys']) {
    if (typeof sessions[name] !== 'function') continue
    try {
      const found = sessions[name]()
      if (Array.isArray(found)) return found.length
      if (found !== null && typeof found === 'object' && typeof found[Symbol.iterator] === 'function') return Array.from(found).length
    } catch {
      return undefined
    }
  }
  return undefined
}

export function sample({ heap = getHeapStatistics(), rss = process.memoryUsage.rss(), sessions } = {}) {
  const loaded = loadedSessions(sessions)
  return {
    time: Date.now(),
    heapUsedMb: Math.round(heap.used_heap_size / MB),
    heapTotalMb: Math.round(heap.total_heap_size / MB),
    heapCapMb: Math.round(heap.heap_size_limit / MB),
    rssMb: Math.round(rss / MB),
    ...(loaded === undefined ? {} : { loadedSessions: loaded }),
  }
}

// Whether this sample warns, given when the last warning went out (0 for none).
export function shouldWarn(entry, lastWarnAt, warnBytes = WARN_BYTES) {
  if (entry.heapUsedMb * MB < warnBytes) return false
  return lastWarnAt === 0 || entry.time - lastWarnAt >= REWARN_MS
}

export function install(rt) {
  const { ctx, home } = rt
  const config = rt.config ?? {}
  const everyMs = config.memoryWatchEveryMs ?? EVERY_MS
  const warnBytes = config.memoryWatchWarnBytes ?? WARN_BYTES
  const logPath = join(home, 'logs', 'memory.jsonl')
  let writing = Promise.resolve()
  let lastWarnAt = 0
  let stopped = false

  const write = (entry) => {
    writing = writing.then(async () => {
      if (stopped) return
      await mkdir(join(home, 'logs'), { recursive: true })
      const size = await stat(logPath).then(info => info.size, () => 0)
      if (size > LOG_MAX_BYTES) await rename(logPath, `${logPath}.1`)
      await appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8')
    }).catch(() => {})
    return writing
  }

  const tick = () => {
    let entry
    try {
      entry = sample({ sessions: ctx?.sessions })
    } catch {
      return Promise.resolve()
    }
    if (shouldWarn(entry, lastWarnAt, warnBytes)) {
      lastWarnAt = entry.time
      rt.warn?.('ds-bot: the host is using %d MB of its %d MB memory limit (%s Sessions loaded); it stops when the limit is reached',
        entry.heapUsedMb, entry.heapCapMb, entry.loadedSessions ?? 'unknown')
    } else if (entry.heapUsedMb * MB < warnBytes) {
      lastWarnAt = 0
    }
    return write(entry)
  }

  ctx?.effect?.(() => {
    void tick()
    const timer = setInterval(() => { void tick() }, everyMs)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      stopped = true
    }
  }, 'ds-bot: memory gauge')

  Object.assign(rt, { memorySample: tick })
}
