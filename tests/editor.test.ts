import { EditorState, type TransactionSpec } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { expect, it } from 'vitest'
import { format } from '../src/editor'
import { outline } from '../src/render'

function editor(doc: string, anchor: number, head: number) {
  const view = {
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: [history()] }),
    dispatch(tr: TransactionSpec) {
      view.state = view.state.update(tr).state
    },
    focus() {},
  }
  return view as unknown as EditorView
}

it('R13 · converts whole lines from a partial selection and replaces existing heading levels', () => {
  const original = '前言\n这项研究仍然无法排除其他解释。\n结果'
  const at = original.indexOf('仍然')
  const view = editor(original, at, at + 4)
  format(view, 'heading')
  expect(view.state.doc.toString()).toBe(original.replace('这项', '## 这项'))
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('仍然无法')
  format(view, 'heading1')
  expect(view.state.doc.toString()).toBe(original.replace('这项', '# 这项'))
  format(view, 'heading3')
  expect(view.state.doc.toString()).toBe(original.replace('这项', '### 这项'))
  format(view, 'paragraph')
  expect(view.state.doc.toString()).toBe(original)
  undo({
    state: view.state,
    dispatch: (tr) => {
      ;(view as { state: EditorState }).state = tr.state
    },
  })
  expect(view.state.doc.toString()).toBe(original.replace('这项', '### 这项'))
})

it('R13 · a backwards selection ending at a line start excludes that line and preserves blank lines', () => {
  const original = '  ## A\n\nB\nC'
  const view = editor(original, original.indexOf('C'), original.indexOf('A'))
  format(view, 'heading1')
  expect(view.state.doc.toString()).toBe('  # A\n\n# B\nC')
})

it('Lists real section starts and ignores front matter, quotations and fenced examples', () => {
  const doc =
    '---\n# author\n---\n# 题目\n\n> ## 引用\n\n~~~md\n### 不要跳到这里\n~~~\n\n## 研究方法 ##\n\n### 指标'
  const sections = outline(EditorState.create({ doc }))
  expect(sections.map((s) => [s.level, s.title])).toEqual([
    [1, '题目'],
    [2, '研究方法'],
    [3, '指标'],
  ])
  expect(sections[1].from).toBe(doc.indexOf('## 研究方法'))
})

it('R13 · formatting a large selection leaves metadata, code, tables and equations alone', () => {
  const doc =
    '---\ntitle: F\n---\n\n正文\n\n~~~\n# example\n~~~\n\nA | B\n--- | ---\nx | y\n\n$$\nx = 3\n$$\n\n结束'
  const view = editor(doc, 0, doc.length)
  format(view, 'heading')
  expect(view.state.doc.toString()).toBe(doc.replace('正文', '## 正文').replace('结束', '## 结束'))
})

it('R13 · navigates underlined headings and converts them without stray separators', () => {
  const view = editor('Study\n=====\n\nResults\n-------\n\nText.', 14, 19)
  expect(outline(view.state).map((h) => h.title)).toEqual(['Study', 'Results'])
  format(view, 'heading3')
  expect(view.state.doc.toString()).toBe('Study\n=====\n\n### Results\n\nText.')
  format(view, 'paragraph')
  expect(view.state.doc.toString()).toBe('Study\n=====\n\nResults\n\nText.')
})
