import { ChangeSet, EditorState } from '@codemirror/state'
import { history, undo, redo } from '@codemirror/commands'
import { describe, it, expect } from 'vitest'
import { anchor, relocate, remapReview } from '../src/anchors'
import { editTableCell, rendering, tableCells } from '../src/render'
import { emptyReview, stamp } from '../src/types'
import { normalize, preserveEndings, countWords } from '../src/text'

const before = '# One\n\nSame sentence.\n\n# Two\n\nSame sentence.\n\nSecond conclusion.'
const from = before.lastIndexOf('Same')
const a = anchor(before, { from, to: from + 14 })
const review = {
  ...emptyReview(),
  threads: [{ id: 't', original: a.quote, anchor: a, messages: [stamp('我', '检查')], resolved: false }],
  suggestions: [
    {
      id: 's',
      anchor: a,
      replacement: 'Revised.',
      reason: 'reason',
      kind: '表达',
      model: 'local',
      status: 'pending' as const,
    },
  ],
}
describe('T02 · Markdown fidelity', () => {
  it.each(['\n', '\r\n', '\r'])('preserves untouched text and %j', (eol) => {
    const base = [
      '---',
      'title:  Paper',
      '---',
      '',
      '# Manuscript',
      '汉字 $p<0.05$ [@Cite].[^1]',
      '**old** text',
      '| Left | n |',
      '| :--- | --: |',
      '| x | 1 |',
      '',
      '[^1]: note',
      '',
    ].join(eol)
    const after = preserveEndings(base, normalize(base).replace('old', 'new'))
    expect(after).toEqual(base.replace('old', 'new'))
  })
  it('keeps unchanged lines even with mixed endings', () => {
    const s = 'A\r\nB\nC\r\n'
    expect(preserveEndings(s, 'D\nB\nC\n')).toBe('D\r\nB\nC\r\n')
  })
  it('counts bilingual text without markdown formatting', () =>
    expect(countWords('## Hello world 研究 ![x](a.png)')).toBe(4))
})
describe('T02 · table editing', () => {
  const source = '组别 | 样本量\n--- | ---:\n重看 | 40\n初看 | 35'
  it.each(['> ', '> > '])('R02 · keeps %s outside quoted cells across edits', (quote) => {
    for (const body of [
      source,
      source
        .split('\n')
        .map((line) => '| ' + line + ' |')
        .join('\n'),
    ]) {
      const quoted = body
        .split('\n')
        .map((line) => quote + line)
        .join('\n')
      const state = EditorState.create({ doc: quoted, extensions: rendering })
      const table = state.field(rendering).decorations.iter()
      while (table.value && !table.value.spec.widget?.raw) table.next()
      const raw = table.value!.spec.widget.raw
      expect(tableCells(raw)[2].map((cell) => cell.value)).toEqual(['重看', '40'])
      let next = state
      for (const [row, col, value] of [
        [2, 1, '47'],
        [3, 0, '对照组'],
      ] as const) {
        const edit = editTableCell(next.sliceDoc(table.from), row, col)
        for (const input of ['', value]) {
          const { from, to, insert } = edit(input)
          next = next.update({ changes: { from: table.from + from, to: table.from + to, insert } }).state
          expect(next.field(rendering).tree!.toString()).toContain('Table(')
          expect(tableCells(next.sliceDoc(table.from))[row][col].value).toBe(input)
        }
      }
      expect(next.doc.toString()).toBe(quoted.replace('40', '47').replace('初看', '对照组'))
    }
  })
  function type(raw: string, row: number, col: number, ...steps: string[]) {
    const edit = editTableCell(raw, row, col)
    let state = EditorState.create({ doc: raw, extensions: rendering })
    for (const value of steps) {
      state = state.update({ changes: edit(value) }).state
      const table = state.field(rendering).tree!.topNode.firstChild!
      expect(table.name).toBe('Table')
      expect(table.to).toBe(state.doc.length)
      expect(tableCells(state.doc.toString())[row][col].value).toBe(value.trim())
    }
    return state.doc.toString()
  }
  it.each([source, source.replace(/^(.+)$/gm, '| $1 |'), source.replaceAll(' ', '')])(
    'keeps the column and spacing while clearing and retyping in %j',
    (raw) => {
      let text = type(raw, 2, 1, '', '4', '47')
      text = type(text, 3, 0, '', '对', '对照', '对照组')
      text = type(text, 0, 0, '', '组', '组 ', '组 别', '组 别 ', '组 别 A')
      text = type(text, 0, 1, '', 'N')
      expect(text).toBe(
        raw.replace('40', '47').replace('初看', '对照组').replace('组别', '组 别 A').replace('样本量', 'N'),
      )
    },
  )
  it('keeps blank edge cells unambiguous after reopening and filling them separately', () => {
    let text = type(source, 2, 0, '')
    text = type(text, 2, 1, '')
    expect(tableCells(text)[2].map((v) => v.value)).toEqual(['', ''])
    text = type(text, 2, 1, '47')
    text = type(text, 2, 0, '对照')
    expect(tableCells(text)[2].map((v) => v.value)).toEqual(['对照', '47'])
    expect(text.split('\n')[3]).toBe('初看 | 35')
  })
  it('retains the table when a first-column value starts like a list or a heading', () => {
    const text = type(source, 2, 0, '-', '-1', '-1.2')
    expect(text).toBe(source.replace('重看', '-1.2'))
    expect(type(source, 0, 0, '#', '# 组别')).toContain('|# 组别 | 样本量')
    expect(type(text, 2, 0, '>', '> 10')).toContain('|> 10 | 40')
    expect(type(text, 2, 0, '< 0.05')).toBe(source.replace('重看', '< 0.05'))
  })
  it('handles escaped pipes and backslashes without splitting or merging columns', () => {
    const text = type(source, 2, 0, '甲|乙', '甲\\|乙')
    expect(tableCells(text)[2].map((v) => v.value)).toEqual(['甲\\|乙', '40'])
    const compact = type('a|b\n---|---\nx|1', 2, 0, 'x\\')
    expect(tableCells(compact)[2].map((v) => v.value)).toEqual(['x\\', '1'])
    expect(tableCells('x\\\\|1')[0].map((v) => v.value)).toEqual(['x\\\\', '1'])
  })
  it('undoes and redoes a clear and refill without changing the opposite column', () => {
    let state = EditorState.create({ doc: source, extensions: history() })
    const edit = editTableCell(source, 2, 1)
    for (const value of ['', '4', '47'])
      state = state.update({ changes: edit(value), userEvent: 'input.type' }).state
    const dispatch = (tr: ReturnType<typeof state.update>) => (state = tr.state)
    expect(undo({ state, dispatch })).toBe(true)
    expect(state.doc.toString()).toBe(source)
    expect(redo({ state, dispatch })).toBe(true)
    expect(state.doc.toString()).toBe(source.replace('40', '47'))
  })
})
describe('T03/T04 · repeated anchors', () => {
  it('maps the second instance through insertions', () => {
    const text = 'First.\n\n' + before
    const next = remapReview(review, ChangeSet.of({ from: 0, insert: 'First.\n\n' }, before.length), text)
    expect(next.threads[0].anchor.from).toBe(text.lastIndexOf('Same'))
    expect(next.suggestions[0].anchor.from).toBe(text.lastIndexOf('Same'))
  })
  it('does not bind to the only surviving duplicate', () => {
    const text = before.slice(0, before.indexOf('# Two'))
    expect(relocate(text, a).lost).toBe(true)
    const next = remapReview(
      review,
      ChangeSet.of({ from: text.length, to: before.length }, before.length),
      text,
    )
    expect(next.threads[0].anchor.lost).toBe(true)
    expect(next.threads[0].original).toBe('Same sentence.')
    expect(next.suggestions[0].status).toBe('stale')
  })
  it('relocates after sections swap using evidence', () => {
    const text = '# Two\n\nSame sentence.\n\nSecond conclusion.\n\n# One\n\nSame sentence.'
    expect(relocate(text, a).from).toBe(text.indexOf('Same'))
  })
  it('does not guess when the context is identical', () => {
    expect(relocate('Same sentence.\n\nSame sentence.', a).lost).toBe(true)
  })
})
describe('T06 · adoption', () => {
  it('applies and undoes with thread intact', () => {
    const change = ChangeSet.of({ from: a.from, to: a.to, insert: 'Revised.' }, before.length)
    const text = before.slice(0, a.from) + 'Revised.' + before.slice(a.to)
    const next = remapReview(review, change, text, 's')
    expect(next.threads[0].anchor.quote).toBe('Revised.')
    expect(next.suggestions[0].status).toBe('accepted')
    const old = remapReview(
      next,
      ChangeSet.of({ from, to: from + 8, insert: a.quote }, text.length),
      before,
      's',
      true,
    )
    expect(old.threads[0].anchor.quote).toBe(a.quote)
    expect(old.suggestions[0].status).toBe('pending')
  })
})
