import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { Session } from '../src/session'
import * as io from '../src/native'
import { stamp } from '../src/types'
import type { Draft, Review } from '../src/types'
import { anchor } from '../src/anchors'
import { Assistant } from '../src/assistant'
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))
vi.mock('../src/native', () => ({
  addImage: vi.fn(),
  imageUrl: vi.fn(),
  putRecord: vi.fn(),
  getRecord: vi.fn(),
  writeDoc: vi.fn(),
  diskVersion: vi.fn(),
  pick: vi.fn(),
  loadDoc: vi.fn(),
  filesIn: vi.fn(),
  claimDraft: vi.fn(),
}))
function setup() {
  const s = new Session()
  s.path = 'C:\\local\\paper.md'
  s.text = 'Original sentence.\n\nDo not change.'
  s.disk = { text: s.text, version: 'initial', bom: false }
  const state = EditorState.create({ doc: s.text, selection: { anchor: 0 } })
  const view = {
    state,
    setState: (state: EditorState) => {
      view.state = state
    },
    scrollDOM: { scrollTop: 0 },
    dispatch: (spec: Parameters<EditorState['update']>[0]) => {
      view.state = view.state.update(spec).state
      s.text = view.state.doc.toString()
    },
    focus: vi.fn(),
  }
  s.view = view as unknown as Session['view']
  s.notify = vi.fn()
  s.schedule = vi.fn()
  return s
}
beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  vi.resetAllMocks()
  vi.mocked(io.writeDoc).mockResolvedValue('next')
  vi.mocked(io.claimDraft).mockResolvedValue(true)
  vi.mocked(io.pick).mockResolvedValue('C:\\shared\\other.md')
  vi.mocked(io.getRecord).mockResolvedValue(null)
})
describe('Recovery and simultaneous review', () => {
  it.each(['保存', '放弃修改'])('detaches private recovery after a project draft (%s)', async (choice) => {
    const s = setup()
    const shared: Draft = {
      ...s.disk,
      id: 'project',
      project: 'C:\\project',
      path: 'C:\\project\\shared.md',
      text: 'shared edit',
      time: 1,
      review: s.review,
    }
    const local: Draft = {
      ...shared,
      id: 'personal',
      project: null,
      path: 'C:\\project\\paper.md',
      text: 'private edit',
      review: {
        ...s.review,
        chats: [{ id: 'private', service: 'test', messages: [stamp('我', 'private')] }],
      },
    }
    s.restoreList = [shared, local]
    s.ask = vi.fn().mockResolvedValueOnce('选择原项目').mockResolvedValueOnce(choice)
    vi.mocked(io.pick).mockResolvedValueOnce(shared.project)
    vi.mocked(io.filesIn).mockResolvedValueOnce(['shared.md'])
    vi.mocked(io.loadDoc).mockResolvedValue(s.disk)
    await s.recover(shared)
    expect(s.inProject).toBe(shared.project)
    await s.recover(local)
    expect(s.inProject).toBeNull()
    expect(s.projectFiles).toEqual([])
    expect(await s.save()).toBe(true)
    const reviewWrite = vi.mocked(io.putRecord).mock.calls.find(([key]) => key.startsWith('review:'))!
    expect(reviewWrite[0]).toBe('review:c:\\project\\paper.md')
    expect(reviewWrite[2]).toBeNull()
    expect(io.getRecord).not.toHaveBeenCalledWith('review:paper.md', shared.project)
  })
  it('only one window can recover a snapshot and stale discard cannot remove its newer draft', async () => {
    const a = setup()
    const b = setup()
    const draft: Draft = {
      ...a.disk,
      id: 'old',
      path: a.path,
      text: 'unsaved',
      project: null,
      review: a.review,
      time: 1,
    }
    a.restoreList = [draft]
    b.restoreList = [structuredClone(draft)]
    const entries = new Map([['draft:old', structuredClone(draft)]])
    vi.mocked(io.loadDoc).mockResolvedValue(a.disk)
    vi.mocked(io.claimDraft).mockImplementation(async (visible, nextId) => {
      const key = 'draft:' + visible.id
      if (JSON.stringify(entries.get(key)) !== JSON.stringify(visible)) return false
      entries.delete(key)
      if (nextId) entries.set('draft:' + nextId, { ...visible, id: nextId })
      return true
    })
    vi.mocked(io.putRecord).mockImplementation(async (key, data) => {
      if (data) entries.set(key, structuredClone(data) as Draft)
      else entries.delete(key)
    })
    await Promise.all([a.recover(draft), b.recover(b.restoreList[0])])
    expect(a.id).not.toBe(draft.id)
    expect(b.text).toBe(b.disk.text)
    expect(b.notify).toHaveBeenCalledWith(expect.stringMatching(/其他窗口/))
    expect(entries.get('draft:' + a.id)?.text).toBe(draft.text)
    b.restoreList = [structuredClone(entries.get('draft:' + a.id)!)]
    a.view.dispatch({ changes: { from: a.text.length, insert: ' from A' } })
    await a.flush()
    await b.recover(null)
    expect(entries.get('draft:' + a.id)?.text).toBe('unsaved from A')
    expect(entries.size).toBe(1)
  })
  it('retains the original disk version through two recoveries and a cancelled save', async () => {
    const first = setup()
    const draft: Draft = {
      ...first.disk,
      text: 'B',
      id: first.id,
      time: 1,
      project: null,
      path: first.path,
      review: first.review,
    }
    vi.mocked(io.loadDoc).mockResolvedValue({ text: 'C', version: 'external', bom: false })
    await first.recover(draft)
    first.ask = vi.fn(async () => '取消')
    expect(await first.save()).toBe(false)
    await first.flush()
    const again = vi.mocked(io.putRecord).mock.lastCall![1] as Draft
    expect(again.version).toBe('initial')
    const second = setup()
    await second.recover(again)
    expect(second.external).toBe(true)
    second.ask = vi.fn(async () => '取消')
    expect(await second.save()).toBe(false)
    expect(io.writeDoc).not.toHaveBeenCalled()
    vi.mocked(io.pick).mockResolvedValueOnce(second.path!.toUpperCase())
    expect(await second.save(true)).toBe(false)
    expect(io.writeDoc).not.toHaveBeenCalled()
    vi.mocked(io.diskVersion).mockResolvedValue(null)
    expect(await second.save(true)).toBe(true)
    expect(io.writeDoc).toHaveBeenCalledWith('C:\\shared\\other.md', 'B', false, null)
  })
  it('preserves staged images for an unnamed draft across claim and first save', async () => {
    const s = setup()
    const draft: Draft = {
      ...s.disk,
      id: 'old',
      path: null,
      version: null,
      text: '![样本](draft.assets/a.png)',
      time: 1,
      project: null,
      review: s.review,
    }
    s.restoreList = [draft]
    vi.mocked(io.imageUrl).mockResolvedValue('data:image/png;base64,YQ==')
    vi.mocked(io.addImage).mockResolvedValue('other.assets/figure-1.png')
    vi.mocked(io.diskVersion).mockResolvedValue(null)
    await s.recover(draft)
    expect(s.id).not.toBe(draft.id)
    expect(await s.save()).toBe(true)
    expect(io.imageUrl).toHaveBeenCalledWith(null, 'draft.assets/a.png')
    expect(io.addImage).toHaveBeenCalledWith('C:\\shared\\other.md', null, 'YQ==', 'png')
    expect(s.text).toBe('![样本](other.assets/figure-1.png)')
    expect(io.putRecord).toHaveBeenLastCalledWith('draft:' + s.id, null)
  })
  async function pair() {
    const first = setup()
    first.addThread({ from: 0, to: 8 }, 'original')
    const second = setup()
    let stored = { version: first.disk.version, review: structuredClone(first.review) }
    vi.mocked(io.loadDoc).mockResolvedValue(first.disk)
    vi.mocked(io.getRecord).mockImplementation(async (id) =>
      id === first.reviewKey ? structuredClone(stored) : null,
    )
    vi.mocked(io.putRecord).mockImplementation(async (key, data, _project, expected) => {
      if (!key.startsWith('review:')) return
      if (JSON.stringify(stored) !== expected) throw 'REVIEW_CONFLICT'
      stored = structuredClone(data as typeof stored)
    })
    await first.load(first.path!)
    await second.load(second.path!)
    return { first, second, saved: () => stored.review as Review }
  }
  it('closing a passive window never writes back an obsolete review', async () => {
    const { first, second, saved } = await pair()
    first.review.threads[0].messages.push(stamp('我', 'author A'))
    expect(await first.flush()).toBe(true)
    vi.mocked(io.putRecord).mockClear()
    expect(await second.leave()).toBe(true)
    expect(io.putRecord).not.toHaveBeenCalled()
    expect(saved().threads[0].messages.map((m) => m.text)).toEqual(['original', 'author A'])
  })
  it('two editors replying and starting new threads keep all messages exactly once', async () => {
    const { first, second, saved } = await pair()
    first.review.threads[0].messages.push(stamp('我', 'author A'))
    second.review.threads[0].messages.push(stamp('我', 'author B'))
    first.addThread({ from: 9, to: 17 }, 'note A')
    second.addThread({ from: 21, to: 24 }, 'note B')
    expect(await first.flush()).toBe(true)
    expect(await second.flush()).toBe(true)
    expect(second.notify).toHaveBeenCalledWith(expect.stringMatching(/合并/))
    expect(await second.flush()).toBe(true)
    first.review.threads[0].messages.push(stamp('我', 'follow up'))
    expect(await first.flush()).toBe(true)
    expect(saved().threads).toHaveLength(3)
    expect(
      saved()
        .threads[0].messages.map((m) => m.text)
        .sort(),
    ).toEqual(['author A', 'author B', 'follow up', 'original'])
  })
  it('typing while a merge is committing cannot lose the other editor’s reply on the next save', async () => {
    const { first, second, saved } = await pair()
    first.review.threads[0].messages.push(stamp('我', 'author A'))
    second.review.threads[0].messages.push(stamp('我', 'author B'))
    expect(await first.flush()).toBe(true)
    const read = vi.mocked(io.getRecord).getMockImplementation()!
    vi.mocked(io.getRecord).mockImplementationOnce(async (id) => {
      second.view.dispatch({ changes: { from: second.text.length, insert: ' New.' } })
      second.dirty = true
      return read(id)
    })
    await second.flush()
    expect(second.dirty).toBe(true)
    vi.mocked(io.diskVersion).mockResolvedValue('next')
    expect(await second.save()).toBe(true)
    expect(
      saved()
        .threads[0].messages.map((m) => m.text)
        .sort(),
    ).toEqual(['author A', 'author B', 'original'])
  })
  it('keeps disjoint discussion and status changes together', async () => {
    const { first, second, saved } = await pair()
    first.resolve(first.review.threads[0].id)
    second.review.threads[0].messages.push(stamp('我', 'question'))
    await first.flush()
    expect(await second.flush()).toBe(true)
    expect(saved().threads[0].resolved).toBe(true)
    expect(saved().threads[0].messages.at(-1)?.text).toBe('question')
    expect(second.review.threads[0].resolved).toBe(true)
  })
  it('reconciles a legacy draft without a snapshot against the current discussion', async () => {
    const { first, second, saved } = await pair()
    first.review.threads[0].messages.push(stamp('我', 'newer on disk'))
    expect(await first.flush()).toBe(true)
    second.review.threads[0].messages.push(stamp('我', 'older recovery'))
    const recovered = setup()
    await recovered.recover({
      ...second.disk,
      path: second.path,
      id: second.id,
      project: null,
      time: 1,
      review: second.review,
    })
    expect(await recovered.flush()).toBe(true)
    expect(
      saved()
        .threads[0].messages.map((m) => m.text)
        .sort(),
    ).toEqual(['newer on disk', 'older recovery', 'original'])
  })
  it('does not move a newer review to a stale copy of the manuscript', async () => {
    const { first, second, saved } = await pair()
    first.view.dispatch({ changes: { from: first.text.length, insert: ' Added information.' } })
    first.addThread({ from: first.text.length - 12, to: first.text.length }, 'new note')
    expect(await first.save()).toBe(true)
    vi.mocked(io.diskVersion).mockResolvedValue('next')
    second.review.threads[0].messages.push(stamp('我', 'local reply'))
    expect(await second.flush()).toBe(false)
    expect(second.external).toBe(true)
    expect(saved().threads[1].anchor.lost).toBeFalsy()
    expect((vi.mocked(io.putRecord).mock.lastCall![1] as Draft).review.threads[0].messages.at(-1)?.text).toBe(
      'local reply',
    )
  })
  it('a conflicting reattachment preserves the other window and leaves a recoverable local draft', async () => {
    const { first, second, saved } = await pair()
    first.review.threads[0].anchor = anchor(first.text, { from: 0, to: 17 })
    second.review.threads[0].anchor = anchor(second.text, { from: 20, to: second.text.length })
    expect(await first.flush()).toBe(true)
    expect(await second.flush()).toBe(false)
    expect(second.reviewError).toContain('另存为')
    expect(saved().threads[0].anchor.quote).toBe('Original sentence')
    const recovery = vi.mocked(io.putRecord).mock.lastCall![1] as Draft
    expect(recovery.review.threads[0].anchor.quote).toBe('Do not change.')
    const reopened = setup()
    await reopened.recover(recovery)
    expect(await reopened.flush()).toBe(false)
    expect(saved().threads[0].anchor.quote).toBe('Original sentence')
  })
})
describe('Safe image and document operations', () => {
  it('R08 · resumes at the next document position after dismissing or accepting a suggestion', () => {
    const s = setup()
    for (const word of ['Original', 'sentence', 'change']) {
      const from = s.text.indexOf(word)
      s.review.suggestions.push({
        id: word,
        anchor: anchor(s.text, { from, to: from + word.length }),
        status: 'pending',
        model: 'editor',
        reason: 'clarity',
        kind: 'style',
        replacement: 'revision',
      })
    }
    s.showMark('tip', 'sentence')
    s.ignore('sentence')
    s.navigate(1)
    expect(s.floating?.id).toBe('change')
    s.navigate(-1)
    expect(s.floating?.id).toBe('Original')
    s.review.suggestions[1].status = 'pending'
    s.review.suggestions.push({
      ...s.review.suggestions[1],
      id: 'second suggestion',
      replacement: 'different',
    })
    s.showMark('tip', 'second suggestion')
    s.ignore('second suggestion')
    s.navigate(1)
    expect(s.floating?.id).toBe('change')
    s.showMark('tip', 'sentence')
    s.hideFloat()
    s.navigate(-1)
    expect(s.floating?.id).toBe('Original')
    s.showMark('tip', 'sentence')
    const change = s.view.state.update({ changes: { from: 0, insert: 'Longer input before all three. ' } })
    s.view.setState(change.state)
    s.change(change)
    s.ignore('sentence')
    s.navigate(1)
    expect(s.floating?.id).toBe('change')
  })
  it('T11 · review keys keep the first character even under a drive root', () => {
    const s = setup()
    s.project = 'C:\\'
    expect(s.reviewKey).toBe('review:local\\paper.md')
    s.path = 'C:\\focal\\paper.md'
    expect(s.reviewKey).toBe('review:focal\\paper.md')
  })
  it('T18 · delayed image loads use the original insertion point', async () => {
    const s = setup()
    const loaded = Promise.withResolvers<string>()
    vi.mocked(io.addImage).mockReturnValue(loaded.promise)
    const task = s.insertImage('C:\\pic.png')
    s.view.dispatch({ selection: { anchor: 20, head: s.text.length } })
    loaded.resolve('paper.assets/a.png')
    await task
    expect(s.text).toBe('![](paper.assets/a.png)' + s.disk.text)
  })
  it('T18 · failed Save As leaves all source references untouched', async () => {
    const s = setup()
    s.text = '![](paper.assets/image.png)'
    s.view.dispatch({ changes: { from: 0, to: s.view.state.doc.length, insert: s.text } })
    vi.mocked(io.imageUrl).mockResolvedValue('data:image/png;base64,YQ==')
    vi.mocked(io.addImage).mockResolvedValue('other.assets/out.png')
    vi.mocked(io.writeDoc).mockRejectedValueOnce('read only')
    expect(await s.save(true)).toBe(false)
    expect(s.text).toBe('![](paper.assets/image.png)')
    expect(s.path).toBe('C:\\local\\paper.md')
  })
  it('T11 · does not silently move conversations into a project', async () => {
    const s = setup()
    s.review.chats = [{ id: 'a', service: 'old', messages: [stamp('我', 'private')] }]
    s.project = 'C:\\shared'
    s.ask = vi.fn(async () => '取消')
    await s.save(true)
    expect(s.ask).toHaveBeenCalled()
    expect(io.writeDoc).not.toHaveBeenCalled()
    expect(io.putRecord).not.toHaveBeenCalled()
  })
  it('T18 · repeated image drops produce distinct, Markdown-safe URLs', async () => {
    const s = setup()
    vi.mocked(io.addImage)
      .mockResolvedValueOnce('稿件 (2)#.assets/a.png')
      .mockResolvedValueOnce('稿件 (2)#.assets/b.png')
    await s.drop(['C:\\A\\图.png', 'C:\\B\\图.png'])
    expect(s.text).toContain('%282%29%23.assets/a.png')
    expect(s.text).toContain('%282%29%23.assets/b.png')
  })
  it('T17/T18 · missing or malformed image paths do not prevent saving text', async () => {
    const s = setup()
    const doc = '![](paper.assets/lost.png)\n![](figure%raw.png)\nManuscript'
    s.view.dispatch({ changes: { from: 0, to: s.text.length, insert: doc } })
    vi.mocked(io.imageUrl).mockRejectedValueOnce('not found')
    expect(await s.save(true)).toBe(true)
    expect(s.text).toBe(doc)
    expect(s.notify).toHaveBeenCalledWith(expect.stringMatching(/图片/))
  })
  it('T12 · disk success and review failure have different outcomes, retry retains the text', async () => {
    const s = setup()
    s.addThread({ from: 0, to: 8 }, 'comment')
    vi.mocked(io.putRecord).mockRejectedValueOnce('read only project')
    expect(await s.save()).toBe(false)
    expect(s.reviewError).toContain('read only')
    expect(s.disk.version).toBe('next')
    expect(io.putRecord).toHaveBeenLastCalledWith('draft:' + s.id, expect.objectContaining({ text: s.text }))
    expect(await s.flush()).toBe(true)
    expect(s.reviewError).toBe('')
  })
  it('T03/T06 · discard restores saved anchors and suggestions, keeps discussion', async () => {
    const s = setup()
    s.addThread({ from: 0, to: 8 }, 'comment')
    s.review.suggestions.push({
      id: 'edit',
      kind: 'style',
      status: 'pending',
      replacement: 'New',
      model: 'fixture',
      reason: 'Test',
      anchor: anchor(s.text, { from: 0, to: 8 }),
    })
    await s.flush()
    s.change(s.view.state.update({ changes: { from: 0, to: 8, insert: 'New' } }))
    s.review.threads[0].messages.push(stamp('我', 'follow-up'))
    await s.flush()
    s.ask = vi.fn(async () => '放弃修改')
    expect(await s.leave()).toBe(true)
    const saved = vi
      .mocked(io.putRecord)
      .mock.calls.filter((c) => c[0].startsWith('review:'))
      .at(-1)![1] as { review: Session['review'] }
    expect(saved.review.threads[0].anchor.lost).toBeFalsy()
    expect(saved.review.threads[0].messages).toHaveLength(2)
    expect(saved.review.suggestions[0].status).toBe('pending')
  })
  it('T08 · a delayed open cannot discard typing in the current manuscript', async () => {
    const s = setup()
    const delayed = Promise.withResolvers<Session['disk']>()
    vi.mocked(io.loadDoc).mockReturnValueOnce(delayed.promise)
    s.reset = vi.fn()
    const opening = s.load('C:\\other.md')
    s.view.dispatch({ changes: { from: 0, insert: 'recent ' } })
    delayed.resolve({ ...s.disk, text: 'second' })
    await opening
    expect(s.reset).not.toHaveBeenCalled()
    expect(s.text).toContain('recent ')
  })
  it.each(['question', 'reply', 'thread'])(
    'R07 · preserves a new %s while another file opens',
    async (what) => {
      const s = setup()
      const ai = new Assistant(s)
      ai.message = 'old input'
      s.ask = vi.fn(async () => '放弃输入')
      const started = Promise.withResolvers<void>()
      const loaded = Promise.withResolvers<Session['disk']>()
      vi.mocked(io.loadDoc).mockImplementationOnce(() => {
        started.resolve()
        return loaded.promise
      })
      const opening = s.open('C:\\other.md')
      await started.promise
      if (what === 'question') ai.message = 'new input'
      if (what === 'reply') ai.notes.set('t', { text: 'new reply', files: [] })
      if (what === 'thread') s.addThread({ from: 0, to: 8 }, 'new thread')
      loaded.resolve({ ...s.disk, text: 'other' })
      await opening
      expect(s.path).toBe('C:\\local\\paper.md')
      if (what === 'question') expect(ai.message).toBe('new input')
      if (what === 'reply') expect(ai.notes.get('t')?.text).toBe('new reply')
      if (what === 'thread') expect(s.review.threads[0].messages[0].text).toBe('new thread')
    },
  )
  it('T12 · external changes never throw away an unsent question', async () => {
    const s = setup()
    const ai = new Assistant(s)
    ai.message = 'question'
    s.reset = vi.fn()
    vi.mocked(io.diskVersion).mockResolvedValueOnce('external')
    vi.mocked(io.loadDoc).mockResolvedValue({ ...s.disk, text: 'other', version: 'external' })
    await s.checkDisk()
    expect(s.external).toBe(true)
    expect(s.reset).not.toHaveBeenCalled()
    expect(ai.message).toBe('question')
  })
})
