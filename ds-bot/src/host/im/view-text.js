// [2026-12-09 local] A show_view card as readable chat text, for IM. viewCardText is
// the one-line history summary (40 characters a component, 8 components), so an
// answer a Bot put in a view reached Telegram cut mid-sentence. This writes every
// display component in full, with formulas worked out from the inputs as the Bot
// set them, and one blank line between components.
import { asText, checkShownView, inputDefault, resolve, viewScope } from '../../deep-view/core.js'

export const APP_PANEL = '(An interactive panel: open this card in the app to see it.)'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function percentOf(node, value) {
  if (node.percent !== undefined) return Number(value(node.percent)) || 0
  const max = Number(value(node.max)) || 0
  return max > 0 ? ((Number(value(node.value)) || 0) / max) * 100 : 0
}

// `controls: false` leaves out the inputs, for a card whose own reply text already
// lists them with their defaults. Answer controls (options, confirm, form, submit)
// are never written here: the card's pick list or !card text carries them.
export function viewImText({ title, view } = {}, { controls = true } = {}) {
  const shown = checkShownView(title, view)
  if (shown.error !== undefined) return ''
  const lookup = viewScope(shown.view)
  const value = item => asText(resolve(item, lookup, ''))
  const parts = []
  const visit = (node) => {
    if (!isRecord(node)) return
    switch (node.type) {
      case 'stack': case 'row':
        for (const child of Array.isArray(node.children) ? node.children : []) visit(child)
        return
      case 'text': case 'callout':
        parts.push(value(node.text))
        return
      case 'metric': {
        const caption = node.caption === undefined ? '' : value(node.caption)
        parts.push(`**${asText(node.label)}:** ${value(node.value)}${caption === '' ? '' : ` (${caption})`}`)
        return
      }
      case 'table': {
        const columns = Array.isArray(node.columns) ? node.columns : []
        const rows = (Array.isArray(node.rows) ? node.rows : []).map(row => `- ${columns
          .map((column, index) => `${asText(column?.label ?? column?.key)}: ${value(Array.isArray(row) ? row[index] : undefined)}`)
          .join('; ')}`)
        parts.push(rows.join('\n\n'))
        return
      }
      case 'chart': {
        const unit = node.unit ? ` ${node.unit}` : ''
        const categories = Array.isArray(node.categories) ? node.categories : []
        const lines = (Array.isArray(node.series) ? node.series : []).map(series => {
          const values = Array.isArray(series?.values) ? series.values : []
          const pairs = categories.map((label, index) => `${asText(label)} ${value(values[index])}${unit}`).join(', ')
          return series?.name ? `**${asText(series.name)}:** ${pairs}` : pairs
        })
        if (node.caption !== undefined) lines.push(value(node.caption))
        parts.push(lines.join('\n\n'))
        return
      }
      case 'progress': {
        const label = node.label === undefined ? '' : value(node.label)
        const amount = node.valueLabel !== undefined ? value(node.valueLabel) : `${Math.round(percentOf(node, value))}%`
        parts.push(label === '' ? amount : `${label}: ${amount}`)
        return
      }
      case 'sources':
        parts.push((Array.isArray(node.items) ? node.items : [])
          .filter(item => isRecord(item) && item.label)
          .map(item => `- ${asText(item.label)}${item.url ? `: ${asText(item.url)}` : ''}`).join('\n\n'))
        return
      // A fixed notice: the markup is not chat text, and the summary is only the
      // frame's accessible title in the app, never drawn on the card.
      case 'html':
        parts.push(APP_PANEL)
        return
      case 'slider': case 'number': case 'choice': case 'toggle': {
        if (!controls) return
        const raw = inputDefault(node)
        const shownValue = node.type === 'toggle' ? (raw === true ? 'on' : 'off')
          : node.type === 'choice' ? ((node.options ?? []).find(option => (option?.value ?? option?.label) === raw)?.label ?? asText(raw))
            : `${asText(raw)}${node.unit ? ` ${node.unit}` : ''}`
        parts.push(`${asText(node.label)}: ${shownValue}`)
        return
      }
      default:
    }
  }
  visit(shown.view)
  const body = parts.filter(part => part.trim() !== '').join('\n\n')
  if (shown.title === '') return body
  return body === '' ? `**${shown.title}**` : `**${shown.title}**\n\n${body}`
}

// The description each single-select option carries, by label, for a card's pick list.
export function optionDescriptions(view) {
  const out = new Map()
  const visit = (node) => {
    if (!isRecord(node)) return
    if (node.type === 'stack' || node.type === 'row') {
      for (const child of Array.isArray(node.children) ? node.children : []) visit(child)
      return
    }
    if (node.type !== 'options') return
    for (const option of Array.isArray(node.options) ? node.options : []) {
      if (isRecord(option) && typeof option.label === 'string' && typeof option.description === 'string' && option.description.trim() !== '') {
        out.set(option.label, option.description.trim())
      }
    }
  }
  visit(view)
  return out
}
