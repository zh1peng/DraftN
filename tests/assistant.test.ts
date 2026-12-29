import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChangeSet } from '@codemirror/state'
import type { Transaction } from '@codemirror/state'
import type { Session } from '../src/session'
import { Assistant, basic } from '../src/assistant'
import { request } from '../src/native'
import { emptyReview, stamp } from '../src/types'
import { anchor, remapReview, relocate } from '../src/anchors'
import { initialSettings } from '../src/defaults'
import { batches, parseFeedback, splitTargets } from '../src/check'

vi.mock('../src/native', () => ({ request: vi.fn(), cancel: vi.fn(async () => {}) }))
const req = vi.mocked(request)
const profile = {
  id: 'id',
  name: '测试',
  model: 'editor',
  url: 'http://127.0.0.1:19383/v1',
  stream: true,
  models: [],
}
function session(text: string) {
  const review = emptyReview()
  const s = {
    text,
    id: 'doc',
    review,
    profile,
    settings: initialSettings(),
    selection: { from: 0, to: text.length },
    update: vi.fn(),
    updateReview: vi.fn(),
    ask: vi.fn(async (..._args: unknown[]) => '发送'),
    notify: vi.fn(),
    task: vi.fn(),
    hideFloat: vi.fn(),
    get pending() {
      return review.suggestions.filter((v) => v.status === 'pending')
    },
    get unresolved() {
      return review.threads
    },
    addThread: vi.fn(),
    ignore: vi.fn((id: string) => {
      const item = review.suggestions.find((t) => t.id === id)
      if (item) item.status = 'ignored'
    }),
    showMark: vi.fn(),
    view: { dispatch: vi.fn() },
  }
  const ai = new Assistant(s as unknown as Session)
  function edit(from: number, to: number, insert: string) {
    const changes = ChangeSet.of({ from, to, insert }, s.text.length)
    s.text = s.text.slice(0, from) + insert + s.text.slice(to)
    s.review = remapReview(s.review, changes, s.text)
    ai.changed({ changes } as Transaction)
  }
  function note(q: string) {
    const from = text.indexOf(q)
    const t = {
      id: q,
      anchor: anchor(text, { from, to: from + q.length }),
      messages: [stamp('我', '旧讨论 ' + q)],
      resolved: false,
      original: q,
    }
    s.review.threads.push(t)
    return t
  }
  return { ai, s, edit, note }
}
const valid = JSON.stringify({
  items: [{ id: 'p1', original: 'remembered', replacement: 'recalled', kind: '用词', reason: '同义' }],
})
const call = (i = 0) => JSON.parse(req.mock.calls[i][3]!.at(-1)!.content)
beforeEach(() => {
  req.mockReset()
})

describe('Request scope and output safety', () => {
  it.each(['# New title', '  ### New title', 'New title\n========='])(
    'limits context to the new section when selecting part of %j',
    async (title) => {
      const { ai, s } = session('# PRIVATE_TITLE\n\nPRIVATE_LAST\n\n' + title + '\n\nNew section body.')
      const from = s.text.indexOf('title')
      ai.select({ from, to: from + 5 })
      ai.message = 'review'
      req.mockResolvedValue('OK')
      await ai.chatSend()
      expect(call().text).toBe('title')
      expect(call().context).toBe('小标题 · New title\nNew section body.')
      expect(s.ask.mock.calls[0][3]).not.toContain('PRIVATE')
    },
  )
  it('respects section boundaries even when the title is hidden from the model', async () => {
    const { ai, s } = session(
      '# PRIVATE_TITLE\n\nPRIVATE_LAST\n\n`PRIVATE_CODE`\n=========\n\nFirst\n\nSecond\n\nPRIVATE_NEXT\n-----',
    )
    const from = s.text.indexOf('Second')
    ai.select({ from, to: from + 6 })
    ai.message = 'review'
    req.mockResolvedValue('OK')
    await ai.chatSend()
    expect(call().context).toBe('First')
    expect(s.ask.mock.calls[0][3]).not.toContain('PRIVATE')
  })
  it('does not extend a selection spanning two sections into either section', async () => {
    const { ai, s } = session('# PRIVATE_TITLE\n\nPRIVATE_FIRST\n\nStart\n\n## New\n\nEnd\n\nPRIVATE_LAST')
    ai.select({ from: s.text.indexOf('Start'), to: s.text.indexOf('End') + 3 })
    ai.message = 'review'
    req.mockResolvedValue('OK')
    await ai.chatSend()
    expect(call().text).toBe('Start\n\n## New\n\nEnd')
    expect(call().context).toBeUndefined()
    expect(s.ask.mock.calls[0][3]).not.toContain('PRIVATE')
  })
  it('keeps a question and its attachments editable when their combined request is too long', async () => {
    const { ai, s } = session('Draft')
    const files = ['a', 'b'].map((name) => ({ name: name + '.md', content: name.repeat(15000) }))
    ai.message = 'my question'
    ai.files = files
    await ai.chatSend()
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/内容过长/))
    expect(s.ask).not.toHaveBeenCalled()
    expect(req).not.toHaveBeenCalled()
    expect(s.review.chats).toHaveLength(0)
    expect(ai.retryJob).toBeNull()
    expect(ai.message).toBe('my question')
    expect(ai.files).toEqual(files)
    ai.files = files.slice(0, 1)
    req.mockResolvedValue('OK')
    await ai.chatSend()
    expect(call().sources).toEqual(files.slice(0, 1))
    expect(ai.message).toBe('')
  })
  it('checks every serialized review batch before confirming or sending the first', async () => {
    const { ai, s } = session('a'.repeat(1750) + '\n\n' + '"'.repeat(1750))
    ai.scope = 'document'
    ai.skill = 'polish'
    ai.files = ['a', 'b'].map((name) => ({ name, content: name.repeat(12400) }))
    req.mockResolvedValue('{"items":[]}')
    await ai.chatSend()
    expect(req).not.toHaveBeenCalled()
    expect(s.ask).not.toHaveBeenCalled()
    expect(s.review.chats).toHaveLength(0)
    expect(ai.files).toHaveLength(2)
    expect(ai.skill).toBe('polish')
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/内容过长/))
  })
  it('preflights later discussions and leaves an oversized unsent reply out of its thread', async () => {
    const { ai, s, note } = session('First\n\nSecond')
    const first = note('First')
    const second = note('Second')
    second.messages.push(stamp('我', 'x'.repeat(28000)))
    const confirmed = vi.fn()
    req.mockResolvedValue('OK')
    await ai.start(basic('reply', 'none'))
    await ai.start({ ...basic('reply', 'selection'), thread: second, question: 'reply', confirmed })
    expect(req).not.toHaveBeenCalled()
    expect(s.ask).not.toHaveBeenCalled()
    expect(confirmed).not.toHaveBeenCalled()
    expect(first.messages).toHaveLength(1)
    expect(second.messages).toHaveLength(2)
    expect(ai.retryJob).toBeNull()
  })
  it('R09 · keeps the old wording when a shorter edit yields the same phrase', async () => {
    const { ai, s } = session('The initial interest remained.')
    const edit = (original: string, replacement: string) =>
      JSON.stringify({ items: [{ id: 'p1', original, replacement, reason: 'wording' }] })
    req
      .mockResolvedValueOnce(edit('initial interest', 'prior interest'))
      .mockResolvedValueOnce(edit('initial', 'prior'))
      .mockResolvedValueOnce(edit('initial', 'previous'))
    await ai.start(basic('polish', 'document'))
    const first = s.pending[0]
    await ai.alternate(first)
    expect(s.pending).toEqual([first])
    expect(s.review.suggestions).toHaveLength(1)
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/没有新的表达/))
    await ai.alternate(first)
    expect(first.status).toBe('ignored')
    expect(s.pending[0].replacement).toBe('previous')
  })
  it('R09 · an alternative keeps the author’s instructions, thread and confirmed sources, without duplicate entries', async () => {
    const { ai, s, note } = session('The participants remembered details.')
    const thread = note('remembered')
    note('details')
    const attachments = [{ name: 'methods.md', range: '第 2 行', content: 'PRIVATE_SAMPLE' }]
    req
      .mockResolvedValueOnce(valid)
      .mockResolvedValueOnce(valid)
      .mockResolvedValueOnce(valid.replace('recalled', 'retrieved'))
    await ai.start({
      ...basic('polish', 'selection'),
      thread,
      question: '保留限定语',
      attachments,
      skill: s.settings.skills[0],
    })
    const item = s.pending[0]
    s.ask.mockResolvedValueOnce('取消')
    await ai.alternate(item)
    expect(req).toHaveBeenCalledTimes(1)
    await ai.alternate(item)
    expect(s.pending).toEqual([item])
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/没有新的表达/))
    await ai.alternate(item)
    expect(call(2).instruction).toBe('保留限定语')
    expect(call(2).avoid).toBe('recalled')
    expect(call(2).discussion).toContain('旧讨论 remembered')
    expect(call(2).discussion).not.toContain('旧讨论 details')
    expect(call(2).sources).toEqual(attachments)
    expect(thread.messages).toHaveLength(2)
    expect(s.pending).toHaveLength(1)
    expect(s.pending[0]).toMatchObject({ thread: thread.id, skill: item.skill, replacement: 'retrieved' })
    expect(JSON.stringify(s.review)).not.toContain('PRIVATE_SAMPLE')
  })
  it('T05/T10 · only selected visible text, no hidden link, history, image, file or neighbor', async () => {
    const text =
      '# SECRET_TITLE\n\nSelected [phrase](PRIVATE_PATH) ![graph](SECRET_IMAGE) [![fig](SECRET_IMAGE.png)](outer) [`PRIVATE_CODE`](example).\n\nNEARBY'
    const { s, ai } = session(text)
    s.settings.nearby = false
    s.selection = { from: text.indexOf('Selected'), to: text.indexOf('NEARBY') - 2 }
    req.mockResolvedValue('{"items":[]}')
    await ai.start(basic('polish', 'selection'))
    expect(JSON.stringify(call())).toContain('phrase')
    expect(JSON.stringify(call())).not.toMatch(/SECRET|PRIVATE|NEARBY/)
  })
  it('T09 · revision preview includes the entire outgoing thread', async () => {
    const { s, ai, note } = session('Context marker. remembered here.')
    const thread = note('remembered')
    req.mockResolvedValue(valid)
    await ai.start({ ...basic('polish', 'selection'), thread })
    expect(s.ask.mock.calls[0][3]).toContain('旧讨论 remembered')
    expect(s.ask.mock.calls[0][3]).toContain('Context marker.')
    expect(call().discussion).toContain('旧讨论 remembered')
  })
  it('T14 · no overrides of protected content or other parts of a document', async () => {
    const { s, ai } = session('Keep $remembered$ or the formula.')
    req.mockResolvedValue(valid)
    await ai.start(basic('polish', 'selection'))
    expect(s.pending).toHaveLength(0)
    expect(parseFeedback(valid, splitTargets('Nothing else', { from: 0, to: 12 })).skipped).toBe(1)
    expect(() => parseFeedback('garbage', [])).toThrow()
  })
  it('T09 · does not send new content inserted during batch replies', async () => {
    const { ai, note, edit } = session('first item\n\nsecond item')
    note('first')
    note('second')
    req
      .mockImplementationOnce(async () => {
        edit(12, 12, 'PRIVATE_INSERT')
        return 'one'
      })
      .mockResolvedValue('two')
    await ai.start(basic('reply', 'none'))
    expect(JSON.stringify(req.mock.calls)).not.toContain('PRIVATE_INSERT')
  })
  it('T09/T10 · remembers evidence names and ranges, not the attachment body', async () => {
    const { ai, s, note } = session('remembered')
    const thread = note('remembered')
    const attachments = [{ name: 'methods.md', range: '第 2 行', content: 'PRIVATE_SAMPLE' }]
    req.mockResolvedValueOnce('response').mockResolvedValueOnce(valid)
    await ai.start({ ...basic('reply', 'selection'), thread, attachments })
    await ai.start({ ...basic('polish', 'selection'), attachments, skill: s.settings.skills[0] })
    expect(thread.messages.at(-1)?.sources).toEqual(['methods.md · 第 2 行'])
    expect(s.pending[0].sources).toEqual(['methods.md · 第 2 行'])
    expect(s.pending[0].skill).toBe('学术润色')
    expect(JSON.stringify(s.review)).not.toContain('PRIVATE_SAMPLE')
  })
  it('T09 · batch replies cannot silently change to an old document selection', async () => {
    const { ai, s, note } = session('First note.\n\nPRIVATE_BODY')
    note('First')
    ai.scope = 'document'
    ai.skill = 'reply'
    ai.message = '只批注，不改稿'
    req.mockResolvedValue('response')
    await ai.chatSend()
    expect(call().discussion).toContain('First')
    expect(JSON.stringify(call())).not.toContain('PRIVATE_BODY')
    expect(s.review.threads[0].messages).toHaveLength(2)
  })
  it('T20 · conversation language follows preferences; replacement language remains fixed', async () => {
    const { ai, s } = session('remembered')
    s.settings.language = 'English'
    req.mockResolvedValue(valid)
    await ai.start(basic('polish', 'selection'))
    const system = req.mock.calls[0][3]![0].content
    expect(system).toContain('English')
    expect(system).toContain('保持原文语言')
  })
})
describe('Asynchronous checks', () => {
  it('R06 · even a failed quick action rechecks the original neighboring text', async () => {
    const { ai, s, edit } = session('Old paragraph.\n\nremembered')
    s.selection = { from: s.text.indexOf('remembered'), to: s.text.length }
    req.mockRejectedValueOnce(new Error('暂不可用'))
    await ai.start(basic('polish', 'selection'))
    edit(0, 3, 'New')
    s.ask.mockResolvedValueOnce('取消')
    await ai.retry()
    expect(s.ask.mock.calls.at(-1)![3]).toContain('Old paragraph')
    expect(req).toHaveBeenCalledTimes(1)
  })
  it('R07 · retains drafts per conversation without sending or persisting attachments', async () => {
    const { ai, s, edit } = session('sample text')
    ai.newChat()
    req.mockResolvedValue('answer')
    ai.message = 'one'
    await ai.chatSend()
    const first = ai.chatId!
    ai.message = 'unsent reply'
    ai.files = [{ name: 'source.txt', content: 'PRIVATE_INPUT' }]
    ai.select({ from: 0, to: 6 })
    ai.newChat(first)
    expect(ai.message).toBe('unsent reply')
    ai.newChat()
    expect(ai.message).toBe('')
    expect(ai.files).toHaveLength(0)
    expect(ai.selection).toBeNull()
    ai.message = 'unsent new chat'
    edit(0, 6, 'sample changed')
    ai.newChat(first)
    expect(ai.message).toBe('unsent reply')
    expect(ai.files[0].content).toBe('PRIVATE_INPUT')
    expect(ai.selection).toBeNull()
    expect(ai.draftChats[0].title).toContain('unsent new chat')
    expect(JSON.stringify(s.review)).not.toMatch(/PRIVATE_INPUT|unsent/)
    ai.newChat(ai.draftChats[0].id)
    expect(ai.message).toBe('unsent new chat')
    expect(ai.files).toHaveLength(0)
    await ai.chatSend()
    expect(JSON.stringify(call(1))).not.toContain('PRIVATE_INPUT')
    expect(ai.draftChats).toHaveLength(0)
    ai.s.onReset()
    expect(ai.hasDraft(first)).toBe(false)
  })
  it('R06 · a failed message can only be resent from its own chat after confirmation', async () => {
    const { ai, s, edit } = session('initial interest')
    ai.select({ from: 0, to: s.text.length })
    ai.files = [{ name: 'methods.xlsx', range: '第 6 行', content: 'TEST_ONLY' }]
    ai.message = '核对结论'
    req.mockRejectedValueOnce(new Error('限流')).mockResolvedValue('已核对')
    await ai.chatSend()
    const chat = ai.chat!
    ai.newChat()
    edit(0, s.text.length, 'other factors')
    await ai.retry()
    expect(req).toHaveBeenCalledTimes(1)
    expect(s.ask).toHaveBeenCalledTimes(1)
    ai.message = '另一个问题'
    await ai.chatSend()
    expect(JSON.stringify(call(1))).not.toMatch(/initial interest|TEST_ONLY|核对结论/)
    ai.newChat(chat.id)
    s.ask.mockResolvedValueOnce('取消')
    await ai.retry()
    expect(req).toHaveBeenCalledTimes(2)
    expect(chat.messages.at(-1)?.error).toBe(true)
    expect(s.ask.mock.calls.at(-1)![1]).toContain('methods.xlsx')
    expect(s.ask.mock.calls.at(-1)![3]).toContain('initial interest')
    expect(s.ask.mock.calls.at(-1)![3]).toContain('TEST_ONLY')
    s.ask.mockResolvedValueOnce('重发')
    await ai.retry()
    expect(req).toHaveBeenCalledTimes(3)
    expect(call(2)).toEqual(call())
    expect(chat.messages.at(-1)?.text).toBe('已核对')
  })
  it('R06 · never falls back to a stale provider while confirming a retry', async () => {
    const { ai, s } = session('manuscript')
    ai.message = 'first'
    req.mockRejectedValueOnce(new Error('限流'))
    await ai.chatSend()
    s.ask.mockImplementationOnce(async () => {
      s.profile = { ...profile, id: 'changed' }
      return '重发'
    })
    await ai.retry()
    expect(req).toHaveBeenCalledTimes(1)
  })
  it('T07 · changed paragraphs cannot count as checked even with zero model findings', async () => {
    const { ai, s, edit } = session('First paragraph.\n\nSecond paragraph.')
    req.mockImplementationOnce(async () => {
      edit(0, 5, 'Updated')
      return '{"items":[]}'
    })
    await ai.start(basic('polish', 'document'))
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/1\/2.*修改.*重查/))
  })
  it('T07 · a previously checked paragraph edited while later batches run is flagged', async () => {
    const { ai, s, edit } = session('a'.repeat(1750) + '\n\n' + 'b'.repeat(1750))
    req.mockResolvedValueOnce('{"items":[]}').mockImplementationOnce(async () => {
      edit(0, 4, 'New')
      return '{"items":[]}'
    })
    await ai.start(basic('polish', 'document'))
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/1\/2.*修改.*重查/))
  })
  it('T07 · partitions without overlapping text', () => {
    const str = ('First sentence. 原句第二句。'.repeat(1000) + '\n').repeat(4)
    const groups = batches(splitTargets(str, { from: 0, to: str.length }))
    expect(groups.length).toBeGreaterThan(2)
    expect(
      groups
        .flat()
        .map((x) => x.text)
        .join('')
        .replace(/\s/g, ''),
    ).toBe(str.replace(/\s/g, ''))
  })
  it('T07 · stop then immediately retry never revives stale response', async () => {
    const { ai, s } = session('remembered')
    const late = Promise.withResolvers<string>(),
      next = Promise.withResolvers<string>()
    req.mockReturnValueOnce(late.promise).mockReturnValueOnce(next.promise)
    const one = ai.start(basic('polish', 'selection'))
    await vi.waitFor(() => expect(req).toHaveBeenCalledTimes(1))
    ai.stop()
    s.ask.mockResolvedValueOnce('重发')
    const two = ai.retry()
    late.resolve(valid)
    await one
    expect(s.pending).toHaveLength(0)
    next.resolve('{"items":[]}')
    await two
    expect(s.pending).toHaveLength(0)
  })
  it('T08 · editing changes target while awaiting response', async () => {
    const { ai, edit, s } = session('remembered')
    req.mockImplementationOnce(async () => {
      edit(0, 4, 'edited')
      return valid
    })
    await ai.start(basic('polish', 'selection'))
    expect(s.pending).toHaveLength(0)
  })
  it('T11 · switching profile does not forward history', async () => {
    const { ai, s } = session('new manuscript')
    ai.newChat()
    req.mockResolvedValue('response')
    ai.message = 'OLD_DISCUSSION'
    await ai.chatSend()
    s.profile = { ...profile, id: 'new', name: 'Gemini' }
    ai.message = 'a new question'
    await ai.chatSend()
    expect(JSON.stringify(req.mock.calls[1])).not.toContain('OLD_DISCUSSION')
  })
  it('T03 · cannot reattach a deleted repeated quote to its sibling', () => {
    const p = 'Our study reported the same effect in both groups.'
    const text = '# Section\n\n' + p + '\n\n' + p
    const from = text.lastIndexOf('same effect')
    expect(relocate('# Section\n\n' + p, anchor(text, { from, to: from + 11 })).lost).toBe(true)
  })
})
