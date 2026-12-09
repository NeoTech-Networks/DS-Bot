// [2026-12-09 local] A show_view card as IM text says everything it shows, not the
// one-line history summary that cut answers off at 40 characters.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { viewCardText } from '../src/host/parts.js'
import { APP_PANEL, optionDescriptions, viewImText } from '../src/host/im/view-text.js'

const ANSWER = [
  '> 💬 **You asked:** "were any of your backlinks lost this month for the client site?"',
  '',
  'Yes. Two backlinks were lost in November, both from directory pages that were taken down.',
  '',
  'Neither link was one of the strong ones, so rankings should not move.',
].join('\n')

test('a display-only answer comes through whole, where the summary cut it at 40 characters', () => {
  const card = { title: '', view: { type: 'stack', children: [{ type: 'text', text: ANSWER }] } }
  assert.match(viewCardText(card), /^\[View card\]\ntext: > 💬/)
  assert.ok(!viewCardText(card).includes('strong ones'), 'the summary drops the answer (the reported fault)')
  assert.equal(viewImText(card), ANSWER)
})

test('every display component is written in full, one blank line apart', () => {
  const view = {
    type: 'stack',
    children: [
      { type: 'text', text: 'Two links were lost.' },
      { type: 'row', children: [
        { type: 'metric', label: 'Lost', value: 2, caption: 'this month' },
        { type: 'metric', label: 'Kept', value: 41 },
      ] },
      { type: 'table', columns: [{ key: 'd', label: 'Domain' }, { key: 's', label: 'Status' }], rows: [['bizlist.example', 'removed'], ['citydir.example', 'removed']] },
      { type: 'chart', categories: ['Oct', 'Nov'], series: [{ name: 'Links', values: [43, 41] }], unit: 'links', caption: 'Referring links' },
      { type: 'progress', label: 'Outreach', percent: 40 },
      { type: 'callout', tone: 'info', text: 'Nothing needs doing from you.' },
      { type: 'sources', items: [{ label: 'Backlink report', url: 'https://example.com/report' }] },
    ],
  }
  assert.equal(viewImText({ title: 'Backlinks', view }), [
    '**Backlinks**',
    'Two links were lost.',
    '**Lost:** 2 (this month)',
    '**Kept:** 41',
    '- Domain: bizlist.example; Status: removed\n\n- Domain: citydir.example; Status: removed',
    '**Links:** Oct 43 links, Nov 41 links\n\nReferring links',
    'Outreach: 40%',
    'Nothing needs doing from you.',
    '- Backlink report: https://example.com/report',
  ].join('\n\n'))
})

test('formulas show what they give with the inputs as the Bot set them', () => {
  const view = {
    type: 'stack',
    children: [
      { type: 'number', id: 'seats', label: 'Seats', value: 12 },
      { type: 'metric', label: 'Monthly', value: { '=': 'seats * 5' } },
    ],
  }
  assert.equal(viewImText({ title: '', view }), 'Seats: 12\n\n**Monthly:** 60')
  assert.equal(viewImText({ title: '', view }, { controls: false }), '**Monthly:** 60', 'a card leaves the inputs to its reply text')
})

test('only what the card shows: no answer controls, no form values, no sandboxed markup', () => {
  const view = {
    type: 'stack',
    children: [
      { type: 'text', text: 'Send the draft?' },
      { type: 'html', html: '<p>INTERNAL MARKUP</p>', summary: 'A preview of the draft' },
      { type: 'form', id: 'f', fields: [{ id: 'note', label: 'Note', value: 'PREFILLED SECRET' }] },
      { type: 'options', id: 'pick', options: [{ label: 'Send', description: 'Goes out now.' }, { label: 'Hold' }] },
      { type: 'confirm', id: 'ok', confirmLabel: 'Yes' },
    ],
  }
  const text = viewImText({ title: 'Draft', view }, { controls: false })
  assert.equal(text, `**Draft**\n\nSend the draft?\n\n${APP_PANEL}`)
  for (const hidden of ['INTERNAL MARKUP', 'A preview of the draft', 'PREFILLED SECRET', 'Goes out now.', 'Yes']) assert.ok(!text.includes(hidden), hidden)
})

test('a view the tool would refuse gives no text, and a title alone stays a title', () => {
  assert.equal(viewImText({ title: 'Broken', view: { type: 'nope' } }), '')
  assert.equal(viewImText({ title: 'Only a title', view: { type: 'stack', children: [{ type: 'confirm', id: 'c' }] } }), '**Only a title**')
})

test('long text is never clipped, up to what show_view itself accepts', () => {
  // show_view takes at most 2,000 characters a text and 8 KB a card.
  const part = from => Array.from({ length: 40 }, (_, index) => `Paragraph ${from + index}. It has two sentences.`).join('\n\n')
  const parts = [part(1), part(41), part(81)]
  assert.ok(parts.every(text => text.length <= 2000))
  const view = { type: 'stack', children: parts.map(text => ({ type: 'text', text })) }
  assert.equal(viewImText({ title: '', view }), parts.join('\n\n'))
})

test('option descriptions are found by label in nested layouts', () => {
  const view = { type: 'stack', children: [{ type: 'row', children: [
    { type: 'options', id: 'pick', options: [{ label: 'Ask both (Recommended)', description: 'Two short emails.' }, { label: 'Skip', description: '  ' }] },
  ] }] }
  assert.deepEqual([...optionDescriptions(view)], [['Ask both (Recommended)', 'Two short emails.']])
})
