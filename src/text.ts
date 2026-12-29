import { diffLines } from 'diff'
import type { Span } from './types'

export const normalize = (s: string) => s.replace(/\r\n?/g, '\n')
export function preserveEndings(base: string, edited: string) {
  const lines = base.match(/[^\r\n]*(?:\r\n?|\n|$)/g) ?? []
  const eol = base.match(/\r\n?|\n/)?.[0] ?? '\n'
  if (!base.includes('\r')) return edited
  if (!base.replaceAll(eol, '').match(/[\r\n]/)) return edited.replaceAll('\n', eol)
  let i = 0
  return diffLines(normalize(base), edited)
    .map((p) => {
      if (p.added) return p.value.replaceAll('\n', eol)
      const raw = lines.slice(i, i + p.count).join('')
      i += p.count
      return p.removed ? '' : raw
    })
    .join('')
}
export function countWords(text: string) {
  const cleaned = text.replace(/!\[.*?\]\([^)]+\)/g, '').replace(/\[([^\]]*)\]\([^)]+\)/g, '$1')
  return (
    cleaned.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Latin}\p{N}]+(?:[’'\-][\p{Script=Latin}\p{N}]+)*|[\p{L}&&[^\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]]+/gv,
    )?.length ?? 0
  )
}
export function trimSpan(s: string, { from, to }: Span) {
  const part = s.slice(from, to)
  return { from: from + part.length - part.trimStart().length, to: to - part.length + part.trimEnd().length }
}
