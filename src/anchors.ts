import type { ChangeDesc } from '@codemirror/state'
import type { Span, Anchor, Review } from './types'
import { sameSpan } from './types'

export function locate(text: string, quote: string) {
  const positions: number[] = []
  if (quote)
    for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + quote.length)) positions.push(i)
  return positions
}
export function heading(text: string, pos: number) {
  const start = text.lastIndexOf('\n', pos - 1)
  return Array.from(text.slice(0, start < 0 ? 0 : start).matchAll(/^#{1,6}[ \t]+(.+)$/gm)).at(-1)?.[1] ?? ''
}
export function anchor(text: string, { from, to }: Span): Anchor {
  const quote = text.slice(from, to)
  return {
    from,
    to,
    quote,
    before: text.slice(Math.max(0, from - 48), from),
    after: text.slice(to, to + 48),
    section: heading(text, from),
    count: locate(text, quote).length,
  }
}
function sideScore(old: string, fresh: string, backward = false) {
  let score = 0
  for (let i = 0; i < Math.min(old.length, fresh.length); i++) {
    const at = backward ? -1 - i : i
    if (old.at(at) !== fresh.at(at)) break
    if (!/\s/.test(old.at(at)!)) score++
  }
  return score
}
// Reopen after an external edit only when there is an unambiguous match.
export function relocate(text: string, a: Anchor, sameVersion = false): Anchor {
  if (a.lost) return a
  const lost = { ...a, lost: true }
  if (sameVersion && text.slice(a.from, a.to) === a.quote) return a
  const positions = locate(text, a.quote)
  if (!positions.length || positions.length > 250 || positions.length < a.count) return lost
  if (a.count === 1 && positions.length === 1)
    return anchor(text, { from: positions[0], to: positions[0] + a.quote.length })
  const matches = positions
    .map((from) => {
      const to = from + a.quote.length
      const left = sideScore(a.before, text.slice(Math.max(0, from - 48), from), true)
      const right = sideScore(a.after, text.slice(to, to + 48))
      const section = a.section && heading(text, from) === a.section ? 6 : 0
      return { from, to, score: left + right + section, left, right, section }
    })
    .sort((x, y) => y.score - x.score)
  const best = matches[0]
  if (best.score < 6 || best.score - (matches[1]?.score ?? 0) < 4) return lost
  return anchor(text, best)
}

export function restoreReview(review: Review, text: string, sameVersion: boolean): Review {
  return {
    ...review,
    threads: review.threads.map((t) => ({ ...t, anchor: relocate(text, t.anchor, sameVersion) })),
    suggestions: review.suggestions.map((s) => {
      if (s.status !== 'pending') return s
      const a = relocate(text, s.anchor, sameVersion)
      return { ...s, anchor: a, status: a.lost ? 'stale' : 'pending' }
    }),
  }
}

// On discard, undo text-dependent changes but retain separate decisions and discussion.
export function reviewForDisk(review: Review, saved: Review, text: string): Review {
  const result = restoreReview(review, text, false)
  for (const thread of result.threads) {
    const original = saved.threads.find((t) => t.id === thread.id)
    if (thread.anchor.lost && original && !original.anchor.lost) thread.anchor = original.anchor
  }
  result.suggestions = result.suggestions.map((item) => {
    const original = saved.suggestions.find((t) => t.id === item.id)
    if (original?.status === 'pending' && item.status !== 'ignored') return original
    if (
      !original &&
      item.status === 'accepted' &&
      !text.slice(item.anchor.from, item.anchor.to).includes(item.replacement)
    )
      return { ...item, status: 'stale' }
    return item
  })
  return result
}
export function refreshAnchors(review: Review, text: string): Review {
  const refresh = (a: Anchor) => (a.lost ? a : anchor(text, a))
  return {
    ...review,
    threads: review.threads.map((t) => ({ ...t, anchor: refresh(t.anchor) })),
    suggestions: review.suggestions.map((t) =>
      t.status === 'pending' ? { ...t, anchor: refresh(t.anchor) } : t,
    ),
  }
}

export function remap(a: Anchor, changes: ChangeDesc, text: string, allowInside: boolean): Anchor {
  if (a.lost) return a
  let from = changes.mapPos(a.from, 1),
    to = changes.mapPos(a.to, -1)
  let full = false,
    touched = false
  changes.iterChangedRanges((lo, hi) => {
    if (lo <= a.from && hi >= a.to) full = true
    if (lo < a.to && hi > a.from) touched = true
  })
  if (full || (!allowInside && touched) || from >= to) return { ...a, lost: true }
  if (!touched && text.slice(from, to) !== a.quote) return { ...a, lost: true }
  if (touched && allowInside) {
    from = changes.mapPos(a.from, -1)
    to = changes.mapPos(a.to, 1)
  }
  return {
    ...a,
    from,
    to,
    quote: text.slice(from, to),
    before: text.slice(Math.max(0, from - 48), from),
    after: text.slice(to, to + 48),
  }
}
export function remapReview(
  review: Review,
  changes: ChangeDesc,
  text: string,
  accepted?: string,
  undo = false,
): Review {
  const change = accepted ? review.suggestions.find((s) => s.id === accepted) : null
  const selected = change?.anchor
  const moved = (a: Anchor) =>
    change && selected && sameSpan(a, selected)
      ? anchor(text, { from: changes.mapPos(a.from, -1), to: changes.mapPos(a.to, 1) })
      : remap(a, changes, text, true)
  return {
    ...review,
    threads: review.threads.map((t) => ({ ...t, anchor: moved(t.anchor) })),
    suggestions: review.suggestions.map((s) => {
      if (s.id === accepted) {
        const a = moved(s.anchor)
        return { ...s, anchor: a, status: undo ? 'pending' : 'accepted' }
      }
      if (s.status === 'ignored' || s.status === 'stale') return s
      const a = remap(s.anchor, changes, text, false)
      return { ...s, anchor: a, status: a.lost && s.status === 'pending' ? 'stale' : s.status }
    }),
  }
}
