import { locate } from './anchors'
import { trimSpan } from './text'
import { parser, GFM } from '@lezer/markdown'
import type { Span } from './types'

export interface Target extends Span {
  id: string
  text: string
  original?: string
  paragraph: number
  changed?: boolean
}
export interface Feedback {
  range: Span
  kind: string
  replacement: string
  reason: string
  comment: boolean
}
export const markdown = parser.configure(GFM)
// Replace omitted content with spaces to preserve source offsets, including UTF-16 pairs.
export function manuscriptText(source: string, tree = markdown.parse(source)) {
  const chars = source.split('')
  const hide = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' '
  }
  const front = source.match(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?=\n|$)/)
  if (front) hide(0, front[0].length)
  tree.iterate({
    enter({ name, from, to, node }) {
      if (
        /^(CodeBlock|FencedCode|InlineCode|Image|HTMLBlock|HTMLTag|URL|LinkReference|LinkTitle|EmphasisMark|StrikethroughMark|Autolink|CommentBlock)$/.test(
          name,
        )
      ) {
        hide(from, to)
        return false
      }
      if (name === 'Link') {
        const url = node.getChild('URL')
        if (url) {
          hide(from, from + 1)
          hide(url.from - 2, to)
        } else hide(from, to)
      }
    },
  })
  for (const m of source.matchAll(
    /^\$\$[ \t]*\n?[\s\S]*?\n?[ \t]*\$\$[ \t]*$|(?<![\\$])\$[^$\n]+\$|\[\^[^\]]+\]|\[[^\]\n]*@[^\]\n]+\]|\\(?:cite\w*|ref|label)\{[^}]+\}/gm,
  ))
    hide(m.index!, m.index! + m[0].length)
  return chars.join('')
}
export function splitTargets(full: string, range: Span, budget = 1800): Target[] {
  const output: Target[] = []
  let fenced = '',
    lineNo = 0
  const header = full.match(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?=\n|$)/)?.[0].length ?? 0
  const lines = full.matchAll(/[^\n]+/g)
  for (const m of lines) {
    const start = m.index!,
      end = start + m[0].length
    if (start >= range.to) break
    if (start < header) continue
    const raw = m[0].trim()
    const token = raw.match(/^(?:\x60{3,}|~{3,}|\$\$)/)?.[0]
    if (token) {
      if (fenced === token) fenced = ''
      else if (!fenced && raw.indexOf(token, token.length) < 0) fenced = token
      continue
    }
    if (end <= range.from || fenced || /^(?:!\[|\|.*\||[-_:| ]+$|\[\^[^\]]+\]:)/.test(raw)) continue
    let { from, to } = trimSpan(full, { from: Math.max(start, range.from), to: Math.min(end, range.to) })
    if (from === start) from += /^(?:#{1,6}|[-+*>]|\d+\.)\s+/.exec(full.slice(from, to))?.[0].length ?? 0
    if (from >= to) continue
    lineNo++
    while (from < to) {
      let stop = Math.min(to, from + budget)
      if (stop < to) {
        const piece = full.slice(from, stop)
        const breaks = Array.from(piece.matchAll(/[。？！；]|[.!?;](?=\s)/g))
        const last = breaks.at(-1)?.index ?? piece.lastIndexOf(' ')
        if (last > 0) stop = from + last + 1
        else if (/[\uD800-\uDBFF]/.test(piece.at(-1)!)) stop--
      }
      const part = trimSpan(full, { from, to: stop })
      if (part.to > part.from)
        output.push({
          ...part,
          id: 'p' + (output.length + 1),
          paragraph: lineNo,
          text: full.slice(part.from, part.to),
        })
      from = stop
    }
  }
  return output
}
export function batches(targets: Target[], limit = 3500) {
  const result: Target[][] = []
  let size = 0
  for (const t of targets) {
    const cost = t.text.length + 30
    if (!result.length || size + cost > limit) {
      result.push([])
      size = 0
    }
    result[result.length - 1].push(t)
    size += cost
  }
  return result
}
export function nearby(full: string, range: Span, tree = markdown.parse(full)) {
  let sectionStart = 0,
    sectionEnd = full.length,
    title = ''
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^(ATX|Setext)Heading/.test(node.name)) continue
    if (node.from > range.from) {
      // A selection spanning sections has no single section to expand.
      if (node.from < range.to) return ''
      sectionEnd = node.from
      break
    }
    sectionStart = node.to
    title = full
      .slice(node.from, node.to)
      .replace(/^#+|[ \t]+#+[ \t]*$|\n[ \t]*[=-]+[ \t]*$/g, '')
      .trim()
  }
  const start = full.lastIndexOf('\n', range.from - 1)
  const end = full.indexOf('\n', Math.max(range.to, sectionStart))
  const before = full.slice(sectionStart, Math.max(0, start)).trimEnd().split('\n').at(-1) ?? ''
  const after =
    end < 0
      ? ''
      : full
          .slice(end + 1, sectionEnd)
          .trimStart()
          .split('\n')[0]
  return [
    title && '小标题 · ' + title,
    ...[before, after].filter((x) => x && !x.startsWith('#') && !x.startsWith('---')),
  ]
    .filter(Boolean)
    .join('\n')
}
function protectedTokens(s: string) {
  return (
    s
      .match(
        /\$[^$\n]*\$|\x60[^\x60]*\x60|!?\[[^\]\n]*\](?:\([^)]+\))?|\\[a-zA-Z]+|(?:[<>≤≥=±] *)?[+-]?(?:\d*\.)?\d+(?:\s*(?:%|ms|s|cm|kg|mg|mm|Hz|mL|°C|g|m)(?![a-z]))?|\b(?:no|never|not|neither|without|non[-\w]*|significant(?:ly)?|insignificant|caus(?:e[sd]?|al|ing)|led to|results? in|may|might|could|[ptFrβ])\b|显著|因果|可能|导致|造成|未|无|不|[α-ω]|[*_~#|\n]/gi,
      )
      ?.join('·') ?? ''
  )
}
export function unsafeChange(a: string, b: string) {
  return (
    protectedTokens(a) !== protectedTokens(b) ||
    /[<>{}\[\]\x60$\\\n]/.test(b) ||
    /^([#>*-]|\d+\.)\s/.test(b) ||
    (/\p{Script=Han}/u.test(a) !== /\p{Script=Han}/u.test(b) && b.length > 1)
  )
}
export function parseFeedback(raw: string, targets: Target[], onlyNotes = false) {
  const input = raw
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
    .replace(/\s*\x60\x60\x60$/, '')
  let data
  try {
    data = JSON.parse(input)
  } catch {
    throw new Error('模型未按要求返回审阅结果，请重试或换用支持结构化输出的模型')
  }
  const rows = Array.isArray(data) ? data : data?.items
  if (!Array.isArray(rows)) throw new Error('审阅结果缺少 items 列表')
  const feedback: Feedback[] = []
  let skipped = 0
  for (const row of rows) {
    const target = targets.find((t) => t.id === row?.id)
    const original = row?.original
    const replacement = row?.replacement
    const reason = row?.reason
    if (
      !target ||
      target.changed ||
      typeof original !== 'string' ||
      !original.trim() ||
      typeof reason !== 'string' ||
      !reason.trim()
    ) {
      skipped++
      continue
    }
    const hits = locate(target.text, original)
    if (hits.length !== 1) {
      skipped++
      continue
    }
    const from = target.from + hits[0],
      to = from + original.length
    if (target.original && target.original.slice(hits[0], hits[0] + original.length) !== original) {
      skipped++
      continue
    }
    const isNote = onlyNotes || row.type === 'comment'
    if (!isNote && (typeof replacement !== 'string' || !replacement.trim() || replacement === original)) {
      skipped++
      continue
    }
    const sensitive = !isNote && unsafeChange(original, replacement)
    const kind = typeof row.kind === 'string' ? row.kind.slice(0, 20) : '学术表达'
    feedback.push({
      range: { from, to },
      kind,
      comment: isNote || sensitive,
      replacement: isNote ? '' : replacement,
      reason: sensitive ? '请核对原意或受保护的内容。' + reason + ' 建议措辞：' + replacement : reason,
    })
  }
  return { feedback, skipped }
}
