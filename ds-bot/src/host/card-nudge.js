// The card nudge: a manager Bot's reply that asks Steve to decide must come with a card.
//
// The rule already sits in the Bots' instructions and is still missed, so it is
// checked when the turn is about to stop. A Main Bot whose reply in its own chat
// asks for a decision (or proposes a change) with no card gets one message back
// telling it to post the card. The reply itself is never held or changed: the chat
// apps send it as written, and a [PASS] answer to the nudge is never shown.
//
// Left alone: bot-to-bot turns, API runs, group and task Sessions, sub-agent Bots,
// a turn that already carded, and a chat with a card still waiting. At most one
// nudge per turn. Any error here leaves the turn to end as it would have.
//
// Off switch, read on every turn, no restart: <home>/card-nudge.json holding
// {"enabled": false}. A file that cannot be read as JSON also turns it off.
// Every nudge is logged in <home>/logs/card-gate.log.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { logGate } from './card-gate.js'
import { REPLY_KIND, isPassSentinelText } from './constants.js'

export const NUDGE_TEXT = 'Card check: your reply asks Steve to decide, or proposes a change, and no card is up. If it needs his yes or a choice, post the card now with ask_user (2 to 4 options, your recommendation marked, and Hold) and write nothing else. Do not repeat your reply; it reaches him as written. If nothing needs his decision, answer [PASS].'

const ASKS = [
  /\bneeds? your (yes|approval|ok(ay)?|decision|choice|go[- ]?ahead)\b(?!\s+later)/i,
  /\bpending (your )?approval\b/i,
  /\b(waiting|awaiting)( on| for)? your (yes|approval|decision|go[- ]?ahead|answer|choice)\b/i,
  /\b(do you want|would you like|want me to|shall I|should I)\b/i,
  /\b(say|reply|answer)( with)? ["'*]*(yes|go|approve|proceed)\b/i,
  /\bwhich (option|one|would you|do you|should)\b/i,
  /(^|[.!?:] |\n)\**(I['’]d (add|recommend|suggest|propose|go with)|I (recommend|suggest|propose)(?! leaving (it|them) (as|alone))|My recommendation)\b/,
]
// "no decision needs your yes", "nothing is waiting on your approval"
const NEGATED = /\b(no|not|nothing|none|without|never|don['’]t|doesn['’]t)\b[^.!?\n]{0,30}$/i
// Reports between Bots, which have their own decision route.
const BOT_REPORT = /^\s*[*_]*(DECISION|RESULT|FINAL|W\d+)\b|^[ \t]*[*_`]*Board[*_`]*:/m

/** The phrase that makes a reply an ask, or undefined. Quoted lines do not count. */
export function asksForDecision(text) {
  const value = String(text ?? '')
  if (BOT_REPORT.test(value)) return undefined
  const own = value.split('\n').filter(line => !line.trimStart().startsWith('>')).join('\n')
  for (const pattern of ASKS) {
    for (const match of own.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      if (!NEGATED.test(own.slice(Math.max(0, match.index - 40), match.index))) return match[0].trim()
    }
  }
  return undefined
}

export function nudgeOn(home) {
  try {
    return JSON.parse(readFileSync(join(home, 'card-nudge.json'), 'utf8'))?.enabled !== false
  } catch (error) {
    return error?.code === 'ENOENT'
  }
}

const CARD_TOOLS = new Set(['ask_user', 'show_view'])
const fromSteve = source => source?.kind === REPLY_KIND
  || (source?.kind === 'user' && !String(source.rpcId ?? '').startsWith('api:'))

export function install(rt) {
  const { ctx } = rt
  const turns = new Map()

  ctx.on('session/event', (session, event) => {
    try {
      const id = session?.id
      if (event?.type === 'turn/start') turns.set(id, { text: '', card: false, api: false, steve: false, nudged: false })
      const seen = turns.get(id)
      if (seen === undefined) return
      if (event.type === 'user/message') {
        const source = event.data?.source
        if (fromSteve(source)) seen.steve = true
        else if (source?.kind === 'user') seen.api = true
      } else if (event.type === 'assistant/message') {
        const text = (event.data?.message?.content ?? []).filter(part => part?.type === 'text').map(part => part.text).join('\n').trim()
        if (text !== '' && !isPassSentinelText(text)) seen.text = text
      } else if ((event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && CARD_TOOLS.has(event.data?.name)) {
        seen.card = true
      } else if (event.type === 'turn/end') {
        turns.delete(id)
      }
    } catch (error) {
      rt.warn?.('ds-bot: card nudge could not read a turn: %s', error?.message ?? error)
    }
  })

  ctx.on('agent/turn-stopping', ({ agent }) => {
    try {
      const id = agent?.session?.id
      const seen = turns.get(id)
      if (seen === undefined || seen.card || seen.nudged || (seen.api && !seen.steve)) return
      const botId = rt.chatOwners?.get(id)
      if (botId === undefined || !rt.isMain?.(botId) || rt.taskOwners?.has(id) || rt.groupOwners?.has(id)) return
      const entry = rt.live?.get(id)
      // Work another Bot sent is answered to that Bot, not to Steve.
      if (entry?.info?.role === 'request' && entry.info.audience !== 'user') return
      if ((rt.state.exchangeTurns?.[id] ?? []).includes(entry?.turn)) return
      for (const chat of new Set([id, botId])) {
        if (rt.own(rt.state.questions, chat) !== undefined || rt.own(rt.state.views, chat) !== undefined) return
      }
      const asked = asksForDecision(seen.text)
      if (asked === undefined || !nudgeOn(rt.home)) return
      seen.nudged = true
      agent.steer(createUserMessage({
        content: [{ type: 'text', text: NUDGE_TEXT }],
        source: { kind: 'tool-jobs', form: 'notice', summary: 'Card check' },
      }))
      void logGate(rt, { bot: rt.botOf?.(botId)?.name ?? botId, tool: 'card-nudge', outcome: 'nudged', title: asked })
    } catch (error) {
      rt.warn?.('ds-bot: card nudge skipped: %s', error?.message ?? error)
    }
  })
}
