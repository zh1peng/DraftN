export interface Span {
  from: number
  to: number
}
export interface Anchor extends Span {
  quote: string
  before: string
  after: string
  section: string
  count: number
  lost?: boolean
}
export interface Entry {
  id: string
  author: string
  text: string
  time: number
  ai?: boolean
  sources?: string[]
}
export interface Thread {
  id: string
  original: string
  anchor: Anchor
  messages: Entry[]
  resolved: boolean
}
export type Status = 'pending' | 'accepted' | 'ignored' | 'stale'
export interface Suggestion {
  id: string
  anchor: Anchor
  replacement: string
  reason: string
  kind: string
  status: Status
  thread?: string
  model: string
  sources?: string[]
  skill?: string
  skillId?: string
  instruction?: string
}
export interface Review {
  threads: Thread[]
  suggestions: Suggestion[]
  chats: Chat[]
}
export interface Message extends Entry {
  operations?: string[]
  scope?: string
  refs?: string[]
  error?: boolean
}
export interface Chat {
  id: string
  messages: Message[]
  service: string
}
export interface Profile {
  id: string
  name: string
  url: string
  model: string
  stream: boolean
  models: string[]
  tools?: boolean
}
export interface Skill {
  id: string
  name: string
  description: string
  instructions: string
  action: 'polish' | 'review' | 'reply' | 'chat'
  builtin?: boolean
  disabled?: boolean
}
export interface Settings {
  profiles: Profile[]
  active: string
  language: string
  skills: Skill[]
  nearby: boolean
}
export interface Attachment {
  name: string
  content: string
  range?: string
}
export type Scope = 'selection' | 'document' | 'none'
export interface Disk {
  text: string
  version: string | null
  bom: boolean
}
export interface Draft extends Disk {
  id: string
  path: string | null
  review: Review
  reviewBase?: string | null
  time: number
  project: string | null
}
export const uid = () => crypto.randomUUID()
export const emptyReview = (): Review => ({ threads: [], suggestions: [], chats: [] })
export const fileName = (s: string) => s.split(/[\\/]/).pop() || s
export const docName = (path: string | null) => (path ? fileName(path) : '未命名.md')
export const stamp = (author: string, text: string, ai = false): Entry => ({
  id: uid(),
  author,
  text,
  ai,
  time: Date.now(),
})
export const sameSpan = (a: Span, b: Span) => a.from === b.from && a.to === b.to
export const overlaps = (a: Span, b: Span) => a.from < b.to && a.to > b.from
