import { StateEffect, StateField, EditorState, EditorSelection, Transaction } from '@codemirror/state'
import type { Range } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder, WidgetType } from '@codemirror/view'
import {
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  invertedEffects,
  isolateHistory,
  toggleTabFocusMode,
} from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { documentPath, rendering, sourceMode } from './render'
import { manuscriptText, markdown } from './check'
import type { Review, Span } from './types'

export const adoption = StateEffect.define<{ id: string; undo: boolean }>()
export const reviewMarks = StateEffect.define<Review>()
export const emphasis = StateEffect.define<Span | null>()
class Bubble extends WidgetType {
  constructor(readonly id: string) {
    super()
  }
  eq(w: Bubble) {
    return w.id === this.id
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'annotation'
    button.title = '查看批注'
    button.dataset.thread = this.id
    button.textContent = '1'
    return button
  }
  ignoreEvent(event: Event) {
    return event.type !== 'click'
  }
}
// Group the measured visual lines, not Markdown paragraphs. Hidden markers
// keep their position so they can separate when wrapping changes.
function groupNotes(view: EditorView) {
  const rows: { top: number; buttons: HTMLButtonElement[] }[] = []
  for (const button of view.contentDOM.querySelectorAll<HTMLButtonElement>('.annotation')) {
    const top = button.getBoundingClientRect().top
    const last = rows.at(-1)
    if (last && Math.abs(last.top - top) < 14) last.buttons.push(button)
    else rows.push({ top, buttons: [button] })
  }
  return rows
}
const noteLayout = EditorView.updateListener.of((update) => {
  if (
    !update.geometryChanged &&
    !update.viewportChanged &&
    !update.transactions.some((tr) => tr.effects.some((e) => e.is(reviewMarks) || e.is(sourceMode)))
  )
    return
  update.view.requestMeasure({
    key: groupNotes,
    read: groupNotes,
    write(rows) {
      for (const { buttons } of rows) {
        const [first] = buttons
        for (const b of buttons) b.style.visibility = b === first ? '' : 'hidden'
        first.dataset.threads = buttons.map((b) => b.dataset.thread).join(',')
        const n = String(buttons.length)
        if (first.textContent !== n) first.textContent = n
        first.title = '查看本行 ' + n + ' 条批注'
        first.setAttribute('aria-label', first.title)
      }
    },
  })
})
const marks = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    const effect = tr.effects.find((e) => e.is(reviewMarks))
    if (!effect) return value.map(tr.changes)
    const items: Range<Decoration>[] = []
    for (const t of effect.value.threads) {
      const a = t.anchor
      if (t.resolved || a.lost || a.to > tr.newDoc.length || a.from >= a.to) continue
      items.push(
        Decoration.mark({ class: 'mark-note', attributes: { 'data-thread': t.id } }).range(a.from, a.to),
      )
      items.push(Decoration.widget({ widget: new Bubble(t.id), side: 1 }).range(a.to))
    }
    for (const s of effect.value.suggestions) {
      const a = s.anchor
      if (s.status !== 'pending' || a.lost || a.to > tr.newDoc.length || a.from >= a.to) continue
      items.push(
        Decoration.mark({
          class: /语法|拼写|grammar|spelling/i.test(s.kind) ? 'mark-error' : 'mark-polish',
          attributes: { 'data-tip': s.id },
        }).range(a.from, a.to),
      )
    }
    return Decoration.set(items, true)
  },
  provide: (f) => EditorView.decorations.from(f),
})
const active = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    const effect = tr.effects.find((e) => e.is(emphasis))
    if (!effect) return value.map(tr.changes)
    const a = effect.value
    if (!a || a.from >= a.to || a.to > tr.newDoc.length) return Decoration.none
    return Decoration.set([Decoration.mark({ class: 'mark-active' }).range(a.from, a.to)])
  },
  provide: (f) => EditorView.decorations.from(f),
})
const phrases: Record<string, string> = {
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '行',
  Search: '搜索',
}
export type Format =
  | 'bold'
  | 'italic'
  | 'paragraph'
  | 'heading1'
  | 'heading'
  | 'heading3'
  | 'quote'
  | 'link'
  | 'formula'
  | 'image'
  | 'table'
  | 'list'
  | 'code'
  | 'strike'
export function format(view: EditorView, type: Format) {
  const { from, to } = view.state.selection.main
  if (type === 'paragraph' || type === 'heading1' || type === 'heading' || type === 'heading3') {
    const insert = { paragraph: '', heading1: '# ', heading: '## ', heading3: '### ' }[type]
    const doc = view.state.doc
    const source = doc.toString()
    const tree = view.state.field(rendering, false)?.tree ?? markdown.parse(source)
    const text = manuscriptText(source, tree)
    const last = doc.lineAt(to > from ? to - 1 : to).number
    const changes = []
    for (let n = doc.lineAt(from).number; n <= last; n++) {
      const line = doc.line(n)
      if (!text.slice(line.from, line.to).trim()) continue
      const block = tree.topNode.childAfter(line.from)
      if (!block || !/^(?:Paragraph$|ATXHeading|SetextHeading)/.test(block.name)) continue
      if (block.name.startsWith('SetextHeading')) {
        const underline = doc.lineAt(block.to)
        if (underline.number !== n + 1 || block.from < line.from) continue
        changes.push({ from: line.to, to: underline.to, insert: '' })
      }
      const prefix = /^( {0,3})(#{1,6}(?:[ \t]+|$))?/.exec(line.text)!
      if ((prefix[2] ?? '') !== insert)
        changes.push({ from: line.from + prefix[1].length, to: line.from + prefix[0].length, insert })
    }
    if (changes.length)
      view.dispatch({ changes, annotations: isolateHistory.of('full'), scrollIntoView: true })
    view.focus()
    return
  }
  const text = view.state.sliceDoc(from, to)
  const markers: Record<typeof type, [string, string, string]> = {
    bold: ['**', '**', '粗体'],
    italic: ['*', '*', '斜体'],
    quote: ['> ', '', '引用'],
    link: ['[', '](https://)', '链接'],
    formula: ['$', '$', 'x^2'],
    image: ['![', ']()', '图片说明'],
    table: ['\n\n| ', ' | B |\n| --- | --- |\n| 1 | 2 |\n\n', 'A'],
    list: ['- ', '', '列表'],
    code: ['\x60', '\x60', '代码'],
    strike: ['~~', '~~', '删除线'],
  }
  const [left, right, initial] = markers[type]
  const wrap =
    right &&
    from >= left.length &&
    view.state.sliceDoc(from - left.length, from) === left &&
    view.state.sliceDoc(to, to + right.length) === right
  const body = text || initial
  const start = wrap ? from - left.length : from + left.length
  view.dispatch({
    changes: wrap
      ? { from: start, to: to + right.length, insert: text }
      : { from, to, insert: left + body + right },
    selection: EditorSelection.single(start, start + body.length),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  })
  view.focus()
}
function continueList(v: EditorView) {
  const s = v.state.selection.main
  if (!s.empty || v.composing) return false
  const line = v.state.doc.lineAt(s.from)
  const m = /^(\s*)([-*+>]|(\d+)\.)\s+(.*)$/.exec(line.text)
  if (!m || s.from !== line.to) return false
  const next = m[1] + (m[3] ? Number(m[3]) + 1 + '.' : m[2]) + ' '
  const insert = m[4] ? '\n' + next : ''
  const from = m[4] ? s.from : line.from
  v.dispatch({
    changes: { from, to: s.from, insert },
    selection: { anchor: from + insert.length },
    userEvent: 'input',
  })
  return true
}
export interface Hooks {
  paste: (file: File) => void
  change: (tr: Transaction) => void
  mark: (type: 'thread' | 'tip', id: string) => void
  notes: (ids: string[]) => void
  selection: () => void
  clear: () => void
}
export function editorState(doc: string, path: string | null, h: Hooks, raw = false) {
  const state = EditorState.create({
    doc,
    extensions: [
      EditorState.phrases.of(phrases),
      EditorView.contentAttributes.of({
        'aria-label': '论文正文',
        spellcheck: 'false',
        autocapitalize: 'off',
      }),
      history(),
      search({ top: true }),
      rendering,
      marks,
      noteLayout,
      active,
      EditorView.lineWrapping,
      placeholder('开始写作…'),
      invertedEffects.of((tr) =>
        tr.effects.flatMap((e) =>
          e.is(adoption) ? [adoption.of({ id: e.value.id, undo: !e.value.undo })] : [],
        ),
      ),
      keymap.of([
        {
          key: 'Mod-b',
          run: (v) => {
            format(v, 'bold')
            return true
          },
        },
        {
          key: 'Mod-i',
          run: (v) => {
            format(v, 'italic')
            return true
          },
        },
        { key: 'Enter', run: continueList },
        ...historyKeymap,
        ...searchKeymap,
        // Draft[n] owns Ctrl+Shift+K and Ctrl+M, including in source mode.
        ...defaultKeymap.filter(({ run }) => run !== deleteLine && run !== toggleTabFocusMode),
      ]),
      EditorView.domEventHandlers({
        click(e) {
          const button = (e.target as Element).closest<HTMLElement>('.annotation')
          if (!button) return false
          h.notes((button.dataset.threads ?? button.dataset.thread!).split(','))
          return true
        },
        paste(e) {
          const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'))
          if (!file) return false
          e.preventDefault()
          h.paste(file)
          return true
        },
        mousedown(e) {
          if (e.button === 0) h.clear()
          return false
        },
        mouseup(e, v) {
          if (e.button !== 0) return false
          const target = (e.target as Element).closest<HTMLElement>('[data-thread],[data-tip]')
          requestAnimationFrame(() => {
            if (v.state.selection.main.empty && target) {
              if (target.dataset.tip) h.mark('tip', target.dataset.tip)
              else if (target.dataset.thread) h.mark('thread', target.dataset.thread)
            } else h.selection()
          })
          return false
        },
        keyup(e, v) {
          if (
            !e.isComposing &&
            !v.state.selection.main.empty &&
            (e.key.startsWith('Arrow') ||
              ['Home', 'End', 'PageUp', 'PageDown'].includes(e.key) ||
              (e.ctrlKey && e.key.toLowerCase() === 'a'))
          )
            h.selection()
          return false
        },
      }),
    ],
  })
  return state.update({ effects: [documentPath.of(path), sourceMode.of(raw)] }).state
}
export function makeEditor(parent: HTMLElement, h: Hooks) {
  return new EditorView({
    parent,
    state: editorState('', null, h),
    dispatchTransactions(trs, view) {
      view.update(trs)
      for (const tr of trs) if (tr.docChanged || tr.selection) h.change(tr)
    },
  })
}
