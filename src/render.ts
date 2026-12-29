import { StateEffect, StateField, EditorSelection } from '@codemirror/state'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import { parser, GFM } from '@lezer/markdown'
import { TreeFragment } from '@lezer/common'
import type { Tree, ChangedRange } from '@lezer/common'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { imageUrl } from './native'
import type { Span } from './types'

export const sourceMode = StateEffect.define<boolean>()
export const documentPath = StateEffect.define<string | null>()
export const refreshView = StateEffect.define<null>()
const md = parser.configure(GFM)
const frontMatter = /^---\n[\s\S]*?\n(?:---|\.\.\.)(?=\n|$)/

export function outline(state: EditorState) {
  const text = state.doc.toString()
  const tree = state.field(rendering, false)?.tree ?? md.parse(text)
  const start = text.match(frontMatter)?.[0].length ?? 0
  const sections: { from: number; level: number; title: string }[] = []
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.from < start || !/^(ATX|Setext)Heading/.test(node.name)) continue
    const title = text
      .slice(node.from, node.to)
      .replace(/^#+|[ \t]+#+[ \t]*$|\n[ \t]*[=-]+[ \t]*$/g, '')
      .trim()
    if (title) sections.push({ from: node.from, level: Number(node.name.at(-1)), title })
  }
  return sections
}
function edit(view: EditorView, dom: HTMLElement, offset: number, length: number) {
  const pos = view.posAtDOM(dom) + offset
  view.dispatch({ selection: EditorSelection.single(pos, pos + length) })
  view.focus()
}
class Formula extends WidgetType {
  constructor(
    readonly value: string,
    readonly block: boolean,
    readonly offset: number,
  ) {
    super()
  }
  eq(other: Formula) {
    return this.value === other.value && this.block === other.block && this.offset === other.offset
  }
  toDOM(view: EditorView) {
    const span = document.createElement(this.block ? 'div' : 'span')
    span.className = this.block ? 'formula display' : 'formula'
    span.title = '编辑公式'
    span.setAttribute('aria-label', this.value)
    try {
      katex.render(this.value, span, {
        displayMode: this.block,
        trust: false,
        throwOnError: true,
        strict: 'ignore',
        maxSize: 18,
        maxExpand: 500,
      })
    } catch {
      span.classList.add('invalid')
      span.textContent = '公式有误 · ' + this.value
    }
    span.onclick = () => edit(view, span, this.offset, this.value.length)
    return span
  }
}

export function parseImage(raw: string) {
  const m = /^!\[([^\]]*)\]\(\s*(?:<([^>]+)>|(.+?))(?:\s+["'][^"']*["'])?\s*\)$/.exec(raw)
  if (!m) return null
  const path = m[2] || m[3]
  try {
    return { alt: m[1], path: decodeURIComponent(path) }
  } catch {
    return { alt: m[1], path }
  }
}
class Picture extends WidgetType {
  constructor(
    readonly raw: string,
    readonly path: string | null,
    readonly block: boolean,
  ) {
    super()
  }
  eq(other: Picture) {
    return this.raw === other.raw && this.path === other.path && this.block === other.block
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement(this.block ? 'figure' : 'span')
    const img = document.createElement('img')
    const src = parseImage(this.raw)!
    wrap.className = 'picture'
    wrap.title = '编辑图片说明和路径'
    wrap.onclick = () => edit(view, wrap, 2, src.alt.length)
    const missing = () => {
      wrap.classList.add('invalid')
      wrap.textContent = '图片无法读取 · ' + (src.alt || src.path)
      view.requestMeasure()
    }
    img.alt = src.alt
    img.onload = () => view.requestMeasure()
    img.onerror = missing
    img.draggable = false
    wrap.append(img)
    if (this.block && src.alt) {
      const caption = document.createElement('figcaption')
      caption.textContent = src.alt
      wrap.append(caption)
    }
    imageUrl(this.path, src.path)
      .then((url) => {
        img.src = url
      })
      .catch(missing)
    return wrap
  }
}

export function tableCells(raw: string) {
  const lines = raw.split('\n')
  // Lezer starts the widget after the first line's quote marks. Other lines
  // retain them, and the delimiter row gives the nesting depth.
  const depth = lines[1]?.match(/>/g)?.length ?? 0
  const quoted = depth ? new RegExp('^(?:[ \\t]*>){' + depth + '}') : null
  let offset = 0
  return lines.map((line, index) => {
    const start = index && quoted ? (quoted.exec(line)?.[0].length ?? 0) : 0
    let from = start
    const cells: (Span & { value: string; rowStart: number })[] = []
    for (let i = start; i <= line.length; i++) {
      if (line[i] === '\\' && i + 1 < line.length) {
        i++
        continue
      }
      if (i !== line.length && line[i] !== '|') continue
      const content = line.slice(from, i)
      const value = content.trim()
      if (value || (from > start && i < line.length)) {
        const pad = value ? content.length - content.trimStart().length : Math.ceil(content.length / 2)
        const position = offset + from + pad
        cells.push({
          rowStart: offset + start,
          from: position,
          to: position + value.length,
          value: value.replace(
            /(\\+)\|/g,
            (_, slashes: string) => '\\'.repeat((slashes.length - 1) / 2) + '|',
          ),
        })
      }
      from = i + 1
    }
    offset += line.length + 1
    return cells
  })
}

// Keep the edit anchored while the cell is empty, including during IME composition.
export function editTableCell(raw: string, row: number, col: number) {
  const { from, to, rowStart } = tableCells(raw)[row][col]
  const prefix = raw.slice(rowStart, from)
  const newline = raw.indexOf('\n', to)
  const suffix = raw.slice(to, newline < 0 ? undefined : newline)
  let end = to
  return (text: string) => {
    let insert = text
      .replace(/\r?\n/g, ' ')
      .replace(/(\\*)\|/g, (_, slashes: string) => '\\'.repeat(slashes.length * 2 + 1) + '|')
    // Keep empty edge cells and Markdown block markers inside the table.
    if (!insert.trim()) insert = (prefix.trim() ? '' : '|') + (suffix.trim() ? '' : '|')
    else if (!prefix.trim() && md.parse(prefix + insert + suffix).topNode.firstChild?.name !== 'Paragraph')
      insert = '|' + insert
    if (suffix.startsWith('|') && insert.endsWith('\\')) insert += ' '
    const change = { from, to: end, insert }
    end = from + insert.length
    return change
  }
}

class Table extends WidgetType {
  constructor(readonly raw: string) {
    super()
  }
  eq(other: Table) {
    return other.raw === this.raw
  }
  updateDOM(dom: HTMLElement) {
    return dom.contains(document.activeElement) && dom.dataset.content === this.raw
  }
  toDOM(view: EditorView) {
    const wrapper = document.createElement('div')
    wrapper.className = 'paper-table'
    wrapper.dataset.content = this.raw
    const table = document.createElement('table')
    const rows = tableCells(this.raw)
    for (const [r, row] of rows.entries()) {
      if (r === 1) continue
      const tr = table.insertRow()
      for (const [c, cell] of row.entries()) {
        const el = document.createElement(r === 0 ? 'th' : 'td')
        const align = rows[1][c]?.value || ''
        el.style.textAlign = align.endsWith(':') ? (align.startsWith(':') ? 'center' : 'right') : 'left'
        el.contentEditable = 'plaintext-only'
        el.spellcheck = false
        el.textContent = cell.value
        let change: ReturnType<typeof editTableCell> | undefined
        el.onblur = () => {
          change = undefined
          const saved = (el.textContent || '').trim().replace(/\r?\n/g, ' ')
          if (saved !== el.textContent) el.textContent = saved
        }
        el.oninput = () => {
          const original = wrapper.dataset.content!
          change ??= editTableCell(original, r, c)
          const { from, to, insert } = change(el.textContent || '')
          const start = view.posAtDOM(wrapper)
          wrapper.dataset.content = original.slice(0, from) + insert + original.slice(to)
          view.dispatch({
            changes: { from: start + from, to: start + to, insert },
            userEvent: 'input.type',
          })
        }
        el.onkeydown = (e) => {
          if (e.isComposing) return
          if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
            e.preventDefault()
            window.getSelection()?.selectAllChildren(el)
            return
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault()
            const cells = Array.from(wrapper.querySelectorAll<HTMLElement>('[contenteditable]'))
            const target =
              cells[cells.indexOf(el) + (e.shiftKey ? -1 : 1) * (e.key === 'Enter' ? row.length : 1)]
            if (target) target.focus()
            else edit(view, wrapper, e.shiftKey ? 0 : wrapper.dataset.content!.length, 0)
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            edit(view, wrapper, wrapper.dataset.content!.length, 0)
          }
        }
        tr.append(el)
      }
    }
    wrapper.append(table)
    const raw = document.createElement('button')
    raw.textContent = '</>'
    raw.title = '编辑表格源码'
    raw.className = 'table-source'
    raw.onclick = () => edit(view, wrapper, 1, 0)
    wrapper.append(raw)
    return wrapper
  }
}

class SymbolMark extends WidgetType {
  constructor(readonly char: string) {
    super()
  }
  eq(other: SymbolMark) {
    return other.char === this.char
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'md-symbol'
    el.textContent = this.char
    return el
  }
}

interface Rendered {
  raw: boolean
  path: string | null
  decorations: DecorationSet
  atomic: DecorationSet
  tree?: Tree
  interactive?: Span[]
}
function render(
  state: EditorState,
  raw: boolean,
  path: string | null,
  previous?: Tree,
  changes: ChangedRange[] = [],
): Rendered {
  if (raw) return { raw, path, decorations: Decoration.none, atomic: Decoration.none }
  const text = state.doc.toString()
  const main = state.selection.main
  const cursor = main.empty ? main.head : -1
  const items: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  function replace(from: number, to: number, widget?: WidgetType, block = false) {
    if (from >= to) return
    const d = Decoration.replace({ widget, block, inclusive: false }).range(from, to)
    items.push(d)
    atomic.push(d)
  }
  const mark = (from: number, to: number, cls: string) => {
    if (to > from) items.push(Decoration.mark({ class: cls }).range(from, to))
  }
  const line = (from: number, cls: string) =>
    items.push(Decoration.line({ class: cls }).range(state.doc.lineAt(from).from))
  const interactive: Span[] = []
  const active = (from: number, to: number) => {
    interactive.push({ from, to })
    return (cursor > from && cursor < to) || (!main.empty && main.from > from && main.to < to)
  }
  const ranges: Span[] = []
  const head = text.match(frontMatter)
  if (head) {
    ranges.push({ from: 0, to: head[0].length })
    mark(0, head[0].length, 'md-front')
  }
  const tree =
    previous && !changes.length
      ? previous
      : md.parse(text, previous ? TreeFragment.applyChanges(TreeFragment.addTree(previous), changes) : [])
  tree.iterate({
    enter({ name, from, to }) {
      if (name === 'FencedCode' || name === 'CodeBlock' || name === 'InlineCode') {
        ranges.push({ from, to })
        mark(from, to, 'md-code')
        return false
      }
      if (name === 'Table') {
        ranges.push({ from, to })
        if (!active(from, to)) replace(from, to, new Table(text.slice(from, to)), true)
        else mark(from, to, 'md-code')
        return false
      }
      if (name === 'Image') {
        const value = text.slice(from, to)
        if (parseImage(value)) {
          ranges.push({ from, to })
          const l = state.doc.lineAt(from)
          if (!active(from, to))
            replace(
              from,
              to,
              new Picture(value, path, l.from === from && l.to === to),
              l.from === from && l.to === to,
            )
        }
        return false
      }
    },
  })
  ranges.sort((a, b) => a.from - b.from)
  let at = 0
  const inside = (from: number, to: number) => {
    while (at < ranges.length && ranges[at].to <= from) at++
    return at < ranges.length && ranges[at].from < to
  }
  const math: Span[] = []
  for (const m of text.matchAll(
    /^\$\$[ \t]*\n?([\s\S]*?)\n?[ \t]*\$\$[ \t]*$|(?<![\\$])\$([^\s$](?:[^\n$]*?[^\s$])?)\$(?!\$)/gm,
  )) {
    const from = m.index!,
      to = from + m[0].length
    if (inside(from, to)) continue
    const block = m[1] !== undefined
    const value = block ? m[1] : m[2]
    math.push({ from, to })
    if (!active(from, to)) replace(from, to, new Formula(value, block, m[0].indexOf(value)), block)
    else mark(from, to, 'md-code')
  }
  ranges.push(...math)
  ranges.sort((a, b) => a.from - b.from)
  at = 0
  tree.iterate({
    enter({ name, from, to, node }) {
      if (name === 'Document') return
      if (/^(Table|FencedCode|CodeBlock|Image|InlineCode)$/.test(name)) return false
      if (inside(from, from + 1) && ranges[at].to >= to) return false
      if (/^(ATX|Setext)Heading/.test(name)) {
        line(from, 'md-h' + name.at(-1))
      } else if (name === 'HeaderMark') {
        interactive.push({ from, to: to + 2 })
        if (cursor <= from || cursor > to + 1) replace(from, text[to] === ' ' ? to + 1 : to)
      } else if (name === 'StrongEmphasis') mark(from, to, 'md-bold')
      else if (name === 'Emphasis') mark(from, to, 'md-italic')
      else if (name === 'Strikethrough') mark(from, to, 'md-strike')
      else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
        if (!active(node.parent!.from, node.parent!.to)) replace(from, to)
      } else if (name === 'Link') {
        const url = node.getChild('URL')
        if (url) {
          mark(from, to, 'md-link')
          if (!active(from, to)) {
            replace(from, from + 1)
            replace(url.from - 2, to)
          }
        }
        return false
      } else if (name === 'QuoteMark') {
        line(from, 'md-quote')
        replace(from, text[to] === ' ' ? to + 1 : to)
      } else if (name === 'ListMark' && /^[-+*]$/.test(text.slice(from, to)))
        replace(from, to, new SymbolMark('•'))
      else if (name === 'HorizontalRule') mark(from, to, 'md-rule')
    },
  })
  return {
    raw,
    path,
    tree,
    interactive,
    decorations: Decoration.set(items, true),
    atomic: Decoration.set(atomic, true),
  }
}
export const rendering = StateField.define<Rendered>({
  create: (s) => render(s, false, null),
  update(value, tr) {
    let { raw, path } = value
    let force = false
    for (const effect of tr.effects) {
      if (effect.is(sourceMode)) raw = effect.value
      if (effect.is(documentPath)) path = effect.value
      if (effect.is(refreshView)) force = true
    }
    if (!tr.docChanged && raw === value.raw && path === value.path && !force) {
      if (!tr.selection) return value
      const a = tr.startState.selection.main,
        b = tr.selection.main
      const crosses = value.interactive?.some(
        ({ from, to }) => (a.from > from && a.to < to) !== (b.from > from && b.to < to),
      )
      if (!crosses) return value
    }
    const changes: ChangedRange[] = []
    if (tr.docChanged)
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => changes.push({ fromA, toA, fromB, toB }))
    return render(tr.state, raw, path, value.tree, changes)
  },
  provide: (field) => [
    EditorView.decorations.from(field, (x) => x.decorations),
    EditorView.atomicRanges.of((v) => v.state.field(field).atomic),
  ],
})
