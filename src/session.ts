import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { EditorSelection } from '@codemirror/state'
import { Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { adoption, emphasis, editorState, makeEditor, reviewMarks } from './editor'
import type { Hooks } from './editor'
import { sourceMode, documentPath } from './render'
import { anchor, refreshAnchors, relocate, remapReview, restoreReview, reviewForDisk } from './anchors'
import { diffLines } from 'diff'
import { parser, GFM } from '@lezer/markdown'
import { countWords, normalize, preserveEndings, trimSpan } from './text'
import { docName, emptyReview, fileName, stamp, uid } from './types'
import type { Span, Review, Settings, Draft, Disk, Thread, Entry } from './types'
import { initialSettings } from './defaults'
import * as native from './native'
import sample from '../examples/manuscript.md?raw'

export type Floating = {
  type: 'selection' | 'compose' | 'thread' | 'tip' | 'format' | 'threads'
  range: Span
  id?: string
  ids?: string[]
}
export type Dialog = {
  title: string
  body: string
  choices: string[]
  detail?: string
  resolve: (answer: string) => void
}
type RecordData = { version: string | null; review: Review }
const reviewConflict = '另一窗口也修改了审阅记录。无法自动合并，请将本窗口另存为新稿。'
// Reconcile by stable IDs. Keep live message objects used by running AI requests.
function mergeReview(local: Review, remote: Review, base: Review) {
  type Row = { id: string; messages?: Entry[] }
  const apply: (() => void)[] = []
  function rows<T extends Row>(ours: T[], theirs: T[], before: T[]) {
    const known = new Map(ours.map((item) => [item.id, item]))
    const previous = new Map(before.map((item) => [item.id, item]))
    const fields = (item?: T) => JSON.stringify(item && { ...item, messages: undefined })
    for (const item of theirs) {
      const current = known.get(item.id)
      const old = previous.get(item.id)
      if (!current) {
        if (!old) apply.push(() => ours.push(item))
        else if (JSON.stringify(old) !== JSON.stringify(item)) throw new Error(reviewConflict)
        continue
      }
      if (current.messages && item.messages) {
        rows(current.messages, item.messages, old?.messages ?? [])
        apply.push(() => current.messages!.sort((a, b) => a.time - b.time))
      }
      if (fields(item) === fields(current) || fields(item) === fields(old)) continue
      if (fields(current) !== fields(old)) throw new Error(reviewConflict)
      const { messages: _, ...metadata } = item
      apply.push(() => Object.assign(current, metadata))
    }
  }
  rows(local.threads, remote.threads, base.threads)
  rows(local.chats, remote.chats, base.chats)
  rows(local.suggestions, remote.suggestions, base.suggestions)
  for (const change of apply) change()
}
const blank = (): Disk => ({ text: '', version: null, bom: false })
const clean = (s: string) => s.replaceAll('/', '\\').toLowerCase()
const belongs = (p: string, root: string) => clean(p).startsWith(clean(root).replace(/\\$/, '') + '\\')
const recordKey = (path: string, root: string | null) =>
  'review:' + clean(root ? path.slice(root.length).replace(/^[/\\]/, '') : path)
const imgExt = (s: string) => s.toLowerCase().split('.').pop()!
const imagePath = (s: string) =>
  s
    .split('/')
    .map((x) => encodeURIComponent(x).replaceAll('(', '%28').replaceAll(')', '%29'))
    .join('/')
export class Session {
  view!: EditorView
  settings: Settings = initialSettings()
  path: string | null = null
  project: string | null = null
  projectFiles: string[] = []
  id: string = uid()
  disk = blank()
  text = ''
  words = 0
  dirty = false
  saving = false
  raw = false
  ready = false
  external = false
  review: Review = emptyReview()
  panel: 'chat' | 'notes' | null = null
  modal: 'settings' | 'skills' | null = null
  menu: 'file' | 'polish' | 'outline' | null = null
  floating: Floating | null = null
  private lastTip?: { id: string; pos: number }
  dialog: Dialog | null = null
  restoreList: Draft[] = []
  toast = ''
  toastAction?: () => void
  toastLabel = ''
  reviewError = ''
  recoveryError = ''
  rebind = ''
  private timer?: number
  private changesTimer?: number
  private countTimer?: number
  private savingQueue: Promise<void> = Promise.resolve()
  private checking = false
  private loadSequence = 0
  private reviewRevision = 0
  private diskReview: Review = emptyReview()
  private reviewBase: string | null = null
  private originalVersion?: string | null
  private recovering = false
  private listeners = new Set<() => void>()
  private number = 0
  private closed = false
  private hooks: Hooks = {
    paste: (file) => this.task(this.insertImage(file)),
    mark: (type, id) => this.showMark(type, id),
    notes: (ids) => {
      const range = this.unresolved.find((t) => t.id === ids[0])?.anchor
      if (!range) return
      if (ids.length === 1) this.showMark('thread', ids[0])
      else this.show({ type: 'threads', ids, range })
    },
    change: (tr) => this.change(tr),
    selection: () => this.selected(),
    clear: () => this.hideFloat(),
  }
  version = () => this.number
  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => {
      this.listeners.delete(callback)
    }
  }
  update = () => {
    this.number++
    this.listeners.forEach((f) => f())
  }
  task = (p: Promise<unknown>) => {
    void p.catch(this.error)
  }
  error = (e: unknown) => this.notify(String(e))
  notify = (text: string, action?: () => void, label = '') => {
    this.toast = text
    this.toastAction = action
    this.toastLabel = label
    clearTimeout(this.timer)
    this.timer = window.setTimeout(
      () => {
        this.toast = ''
        this.update()
      },
      action ? 8000 : 4600,
    )
    this.update()
  }
  ask = (title: string, body: string, choices: string[], detail?: string) =>
    new Promise<string>((resolve) => {
      if (this.dialog) {
        resolve('取消')
        return
      }
      this.dialog = {
        title,
        body,
        choices,
        detail,
        resolve: (answer) => {
          this.dialog = null
          this.update()
          resolve(answer)
        },
      }
      this.update()
    })
  get selection() {
    return this.view.state.selection.main
  }
  get pending() {
    return this.review.suggestions
      .filter((s) => s.status === 'pending' && !s.anchor.lost)
      .sort((a, b) => a.anchor.from - b.anchor.from)
  }
  get unresolved() {
    return this.review.threads.filter((t) => !t.resolved)
  }
  get profile() {
    return this.settings.profiles.find((p) => p.id === this.settings.active)
  }
  get name() {
    return docName(this.path)
  }
  get inProject() {
    return this.path && this.project && belongs(this.path, this.project) ? this.project : null
  }
  get reviewKey() {
    return recordKey(this.path ?? this.id, this.inProject)
  }
  get hasReview() {
    return this.review.threads.length + this.review.suggestions.length + this.review.chats.length > 0
  }
  onReset = () => {}
  beforeLeave = () => {}
  hasConversationDraft = () => false
  hasUnsentInput = () => false
  inputSnapshot = () => ''
  onChange = (_tr: Transaction) => {}
  async init(parent: HTMLElement) {
    this.view = makeEditor(parent, this.hooks)
    const win = getCurrentWindow()
    const unclose = await win.onCloseRequested((e) => {
      e.preventDefault()
      this.task(this.close())
    })
    const undrop = await win.onDragDropEvent((e) => {
      if (e.payload.type !== 'drop' || this.dialog || this.modal) return
      const paths = e.payload.paths
      this.task(this.drop(paths))
    })
    try {
      this.settings = (await native.getRecord<Settings>('settings')) ?? this.settings
      this.restoreList = await native.recoveries()
      const file = await invoke<string | null>('initial_file')
      if (file) await this.load(file)
    } catch (e) {
      this.error(e)
    }
    this.ready = true
    this.update()
    this.view.focus()
    const interval = setInterval(() => {
      if (this.path && !this.saving && !document.hidden) this.task(this.checkDisk())
    }, 3200)
    const focus = () => this.task(this.checkDisk())
    window.addEventListener('focus', focus)
    return () => {
      unclose()
      undrop()
      this.view.destroy()
      clearInterval(interval)
      window.removeEventListener('focus', focus)
    }
  }
  async close() {
    if (this.closed || this.dialog || this.saving) return
    if (!(await this.leave())) return
    this.closed = true
    this.onReset()
    await getCurrentWindow().destroy()
  }
  async setSettings(settings: Settings) {
    await native.putRecord('settings', settings)
    this.settings = settings
    this.update()
  }
  change(tr: Transaction) {
    if (tr.docChanged) {
      if (this.lastTip) this.lastTip.pos = tr.changes.mapPos(this.lastTip.pos, -1)
      if (!this.dirty) this.diskReview = this.review
      const effect = tr.effects.find((e) => e.is(adoption))
      this.text = tr.newDoc.toString()
      this.dirty = this.text !== normalize(this.disk.text)
      this.review = remapReview(this.review, tr.changes, this.text, effect?.value.id, effect?.value.undo)
      if (!this.dirty && this.hasReview) this.review = reviewForDisk(this.review, this.diskReview, this.text)
      this.onChange(tr)
      this.floating = null
      this.paint()
      this.schedule()
      clearTimeout(this.countTimer)
      this.countTimer = window.setTimeout(() => {
        this.words = countWords(this.text)
        this.update()
      }, 180)
    } else if (tr.selection && this.floating?.type !== 'compose') this.floating = null
    this.update()
  }
  paint() {
    this.view.dispatch({ effects: [reviewMarks.of(this.review), emphasis.of(this.floating?.range ?? null)] })
  }
  schedule() {
    clearTimeout(this.changesTimer)
    this.changesTimer = window.setTimeout(() => this.task(this.flush()), 420)
  }
  private async saveReview(review: Review) {
    const { id, reviewKey, reviewBase, inProject, disk } = this
    const record = { review, version: disk.version }
    const snapshot = JSON.stringify(record)
    if (snapshot === reviewBase) return
    const current = () => this.id === id && this.reviewKey === reviewKey && this.inProject === inProject
    try {
      await native.putRecord(reviewKey, record, inProject, reviewBase)
      if (current()) this.reviewBase = snapshot
    } catch (e) {
      if (String(e) !== 'REVIEW_CONFLICT') throw e
      const remote = await native.getRecord<RecordData>(reviewKey, inProject)
      if (
        remote &&
        remote.version !== disk.version &&
        this.path &&
        (await native.diskVersion(this.path)) !== disk.version
      ) {
        if (current()) this.external = true
        throw new Error(reviewConflict)
      }
      if (!remote || !current() || disk !== this.disk) throw new Error(reviewConflict)
      const prior = reviewBase ? (JSON.parse(reviewBase) as RecordData).review : emptyReview()
      const incoming = restoreReview(remote.review, normalize(disk.text), remote.version === disk.version)
      mergeReview(review, incoming, prior)
      const merged = JSON.stringify(record)
      try {
        await native.putRecord(reviewKey, record, inProject, JSON.stringify(remote))
      } catch (retry) {
        if (String(retry) === 'REVIEW_CONFLICT') throw new Error(reviewConflict)
        throw retry
      }
      if (!current()) return
      // If typing resumed during the write, the new draft must still reconcile with this merge.
      if (!this.dirty && disk === this.disk) {
        mergeReview(this.review, incoming, prior)
        this.reviewBase = merged
        this.paint()
      }
      this.notify('已合并另一窗口的审阅记录')
    }
  }
  async flush() {
    clearTimeout(this.changesTimer)
    this.changesTimer = undefined
    const work = async () => {
      const { path, id, disk, text, dirty, inProject, hasReview } = this
      const review = structuredClone(refreshAnchors(this.review, text))
      const draft: Draft = {
        id,
        path,
        review,
        reviewBase: this.reviewBase,
        project: inProject,
        text,
        bom: disk.bom,
        version: this.originalVersion === undefined ? disk.version : this.originalVersion,
        time: Date.now(),
      }
      const pending = dirty || (!path && hasReview)
      try {
        if (path && hasReview && !dirty) await this.saveReview(review)
        this.reviewError = ''
      } catch (e) {
        this.reviewError = e instanceof Error ? e.message : String(e)
        if (this.reviewError.includes(reviewConflict))
          this.notify(reviewConflict, () => this.task(this.save(true)), '另存为')
      }
      try {
        await native.putRecord('draft:' + id, pending || this.reviewError ? draft : null)
        this.recoveryError = ''
      } catch (e) {
        this.recoveryError = String(e)
      }
      this.update()
    }
    this.savingQueue = this.savingQueue.then(work, work)
    await this.savingQueue
    return !(this.reviewError || this.recoveryError)
  }
  // File I/O may finish after the author has resumed editing the old manuscript.
  private trackEdits() {
    const { id, reviewRevision } = this
    const doc = this.view.state.doc
    const input = this.inputSnapshot()
    return () =>
      id === this.id &&
      doc === this.view.state.doc &&
      reviewRevision === this.reviewRevision &&
      input === this.inputSnapshot()
  }
  async leave() {
    if (this.saving) return false
    if (
      this.hasUnsentInput() &&
      (await this.ask('还有未发送的内容', '离开这篇稿件会清除未提交的批注、对话草稿和待发送的附件。', [
        '返回稿件',
        '放弃输入',
      ])) !== '放弃输入'
    )
      return false
    if (this.dirty || (!this.path && this.hasReview)) {
      const answer = await this.ask('保存对「' + this.name + '」的修改？', '放弃后将清除这份未保存的草稿。', [
        '保存',
        '放弃修改',
        '取消',
      ])
      if (answer === '保存') {
        this.beforeLeave()
        const input = this.inputSnapshot()
        const rev = this.reviewRevision
        return (await this.save()) && input === this.inputSnapshot() && rev === this.reviewRevision
      }
      if (answer !== '放弃修改') return false
      this.beforeLeave()
      const unchanged = this.trackEdits()
      clearTimeout(this.changesTimer)
      await this.savingQueue
      if (!unchanged()) return false
      if (this.path && this.hasReview) {
        const review = reviewForDisk(this.review, this.diskReview, normalize(this.disk.text))
        await this.saveReview(structuredClone(review))
      }
      if (!unchanged()) return false
      await native.putRecord('draft:' + this.id, null)
      return unchanged()
    }
    this.beforeLeave()
    const unchanged = this.trackEdits()
    await this.savingQueue
    if (!this.recoveryError && !this.reviewError && !this.changesTimer) return unchanged()
    if (await this.flush()) return unchanged()
    return (
      (await this.ask('仍有记录未保存', this.reviewError || this.recoveryError, ['仍然离开', '取消'])) ===
      '仍然离开'
    )
  }
  reset(
    path: string | null,
    disk: Disk,
    review: Review = emptyReview(),
    text = normalize(disk.text),
    id: string = uid(),
  ) {
    clearTimeout(this.changesTimer)
    this.changesTimer = undefined
    this.onReset()
    this.path = path
    this.disk = disk
    this.reviewBase = null
    this.originalVersion = undefined
    this.review = review
    this.text = text
    this.words = countWords(text)
    this.diskReview = emptyReview()
    this.id = id
    this.lastTip = undefined
    this.floating = null
    this.panel = null
    this.menu = null
    this.external = false
    this.rebind = ''
    this.dirty = text !== normalize(disk.text)
    this.reviewError = ''
    this.recoveryError = ''
    this.view.setState(editorState(text, path, this.hooks, this.raw))
    this.paint()
    this.view.scrollDOM.scrollTop = 0
    this.view.focus()
    this.update()
    this.task(getCurrentWindow().setTitle(this.name + ' · Draft[n]'))
  }
  async load(path: string) {
    const ticket = ++this.loadSequence
    const unchanged = this.trackEdits()
    const current = () => ticket === this.loadSequence && unchanged()
    const disk = await native.loadDoc(path)
    if (!current()) {
      this.notify('稿件已变化，已取消打开')
      return
    }
    const root = this.project && belongs(path, this.project) ? this.project : null
    let record: RecordData | null = null
    let reviewBase: string | null = null
    let failure = ''
    try {
      record = await native.getRecord<RecordData>(recordKey(path, root), root)
      if (record) reviewBase = JSON.stringify(record)
      if (!record && root) {
        const local = await native.getRecord<RecordData>(recordKey(path, null))
        if (
          local &&
          current() &&
          (await this.ask('将本机审阅记录带入项目？', '项目中的批注和对话会随项目文件夹一起分享。', [
            '带入项目',
            '仅打开正文',
          ])) === '带入项目'
        )
          record = local
      }
    } catch (e) {
      failure = String(e)
    }
    if (!current()) {
      this.notify('稿件已变化，已取消打开')
      return
    }
    this.reset(
      path,
      disk,
      record
        ? restoreReview(record.review, normalize(disk.text), record.version === disk.version)
        : emptyReview(),
    )
    this.reviewBase = reviewBase
    if (record && !reviewBase) this.schedule()
    if (failure) {
      this.reviewError = failure
      this.update()
    }
  }
  async open(file?: string) {
    this.menu = null
    this.update()
    const path = file ?? (await native.pick('open'))
    if (path && (await this.leave())) await this.load(path)
  }
  async create(example = false) {
    this.menu = null
    this.update()
    if (await this.leave()) {
      this.reset(null, blank(), emptyReview(), example ? sample : '')
      if (example) this.schedule()
    }
  }
  async chooseProject() {
    this.menu = null
    this.update()
    const folder = await native.pick('project')
    if (!folder) return
    const list = await native.filesIn(folder)
    if (this.path && belongs(this.path, folder) && this.hasReview) {
      const key = recordKey(this.path, folder)
      const existing = await native.getRecord<RecordData>(key, folder)
      if (existing) {
        if (
          (await this.ask('项目已有这篇稿件的审阅记录', '请保存当前稿件后重新打开，使用项目中的记录。', [
            '重新打开',
            '取消',
          ])) !== '重新打开' ||
          !(await this.leave())
        )
          return
        this.project = folder
        this.projectFiles = list
        await this.load(this.path)
        return
      }
      if (
        (await this.ask('将审阅记录带入项目？', '分享项目文件夹时，批注和对话也会一起分享。', [
          '带入项目',
          '取消',
        ])) !== '带入项目'
      )
        return
    }
    const previous = this.inProject
    this.project = folder
    if (previous !== this.inProject) this.reviewBase = null
    this.projectFiles = list
    if (this.inProject && !this.hasReview) {
      const existing = await native.getRecord<RecordData>(this.reviewKey, folder)
      if (existing) {
        this.reviewBase = JSON.stringify(existing)
        this.review = restoreReview(
          existing.review,
          this.text,
          existing.version === this.disk.version && !this.dirty,
        )
        this.paint()
      }
    }
    this.schedule()
    this.notify('项目 · ' + fileName(folder))
  }
  async recover(draft: Draft | null) {
    if (this.recovering) return
    this.recovering = true
    try {
      await this.restoreDraft(draft)
    } finally {
      this.recovering = false
    }
  }
  private async restoreDraft(draft: Draft | null) {
    const item = this.restoreList[0]
    const claim = async (visible: Draft, nextId: string | null) => {
      const claimed = await native.claimDraft(visible, nextId)
      if (this.restoreList[0] === item) this.restoreList = this.restoreList.slice(1)
      if (!claimed) this.notify('草稿已在其他窗口处理或更新，未更改其内容')
      this.update()
      return claimed
    }
    if (draft) {
      if (!(await this.leave())) return
      let detached = false
      let project: string | null = null
      let files: string[] = []
      if (draft.project && draft.path && belongs(draft.path, draft.project)) {
        const action = await this.ask(
          '恢复项目稿件',
          '请重新选择项目目录以关联批注和对话。也可以作为新稿恢复并另存。\n' + draft.project,
          ['选择原项目', '作为新稿恢复', '取消'],
        )
        if (action === '取消') return
        if (action === '选择原项目') {
          const root = await native.pick('project')
          if (!root) return
          if (clean(root) !== clean(draft.project)) {
            await this.ask('项目目录不一致', '请选择原项目，或作为新稿恢复。', ['返回'])
            return
          }
          files = await native.filesIn(root)
          project = root
        } else detached = true
      }
      let disk = blank()
      if (draft.path)
        try {
          disk = await native.loadDoc(draft.path)
        } catch {
          this.notify('找不到原文件，请将草稿另存为')
        }
      const id = uid()
      if (!(await claim(draft, id))) return
      this.project = project
      this.projectFiles = files
      this.reset(draft.path, disk, draft.review, draft.text, id)
      this.reviewBase = draft.reviewBase ?? null
      if (draft.path && !detached && disk.version) {
        if (draft.version !== disk.version) {
          this.originalVersion = draft.version
          this.external = true
          this.update()
        }
        try {
          const saved = await native.getRecord<RecordData>(this.reviewKey, this.inProject)
          if (saved)
            this.diskReview = restoreReview(
              saved.review,
              normalize(disk.text),
              saved.version === disk.version,
            )
        } catch (e) {
          this.reviewError = String(e)
        }
      }
      if (detached || (!disk.version && draft.path)) {
        const changes = await this.migrateImages(null)
        if (changes.length) this.view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) })
        this.reset(null, blank(), this.review, this.text, id)
      }
      this.schedule()
    } else if (item) await claim(item, null)
    this.update()
  }
  async save(as = false): Promise<boolean> {
    if (this.saving) return false
    this.menu = null
    if (this.external && !as) return this.conflict()
    this.saving = true
    this.update()
    try {
      const choose = as || !this.path
      const path = choose ? await native.pick('save', this.path ? this.name : 'manuscript.md') : this.path
      if (!path) return false
      if (this.external && this.path && clean(path) === clean(this.path)) {
        this.notify('原文件已变更，请使用其他文件名')
        return false
      }
      let copyOnly = false
      if (path !== this.path) {
        const root = this.project && belongs(path, this.project) ? this.project : null
        const target = recordKey(path, root)
        const existing = await native.getRecord<RecordData>(target, root)
        if (existing || (root && root !== this.inProject && this.hasReview)) {
          const question = existing ? '目标已有审阅记录' : '将审阅记录带入项目？'
          const detail = existing
            ? '此文件已有独立的批注和对话。请选择其他文件名，或仅保存正文副本。'
            : '批注、建议和聊天记录会随项目文件夹一起分享。仅保存副本将保留当前编辑窗口。'
          const answer = await this.ask(
            question,
            detail,
            existing ? ['仅保存副本', '取消'] : ['带入项目', '仅保存副本', '取消'],
          )
          if (answer === '取消') return false
          copyOnly = answer === '仅保存副本'
        }
      }
      let expected = this.disk.version
      if (choose && path !== this.path) expected = await native.diskVersion(path)
      const original = this.view.state
      const changes = path === this.path ? [] : await this.migrateImages(path)
      const text = original.changes(changes).apply(original.doc).toString()
      const content = preserveEndings(this.disk.text, text)
      const version = await native.writeDoc(path, content, this.disk.bom, expected)
      if (copyOnly) {
        this.notify('正文副本已保存，当前编辑稿未切换')
        return false
      }
      if (changes.length) {
        if (this.view.state.doc !== original.doc) {
          this.notify('副本已写入。编辑区有更新，已保留原稿路径。')
          return false
        }
        this.view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) })
      }
      if (path !== this.path) this.reviewBase = null
      this.originalVersion = undefined
      this.path = path
      this.disk = { text: content, bom: this.disk.bom, version }
      if (this.text === text) this.diskReview = this.review
      this.dirty = this.text !== text
      this.external = false
      this.view.dispatch({ effects: documentPath.of(path) })
      this.task(getCurrentWindow().setTitle(this.name + ' · Draft[n]'))
      return (await this.flush()) && !this.dirty
    } catch (e) {
      if (String(e) === 'CONFLICT') {
        this.external = true
        this.saving = false
        return this.conflict()
      }
      this.notify('保存失败 · ' + String(e), () => this.task(this.save(true)), '另存为')
      return false
    } finally {
      this.saving = false
      this.update()
    }
  }
  async checkDisk() {
    const { path, id } = this
    if (!path || this.checking || this.saving || this.external || this.dialog) return
    this.checking = true
    try {
      const version = await native.diskVersion(path)
      if (version !== this.disk.version) await this.savingQueue
      if (id !== this.id || this.saving || version === this.disk.version) return
      const busy = () =>
        this.dirty ||
        this.changesTimer ||
        this.reviewError ||
        this.recoveryError ||
        this.hasConversationDraft() ||
        this.floating?.type === 'compose' ||
        this.floating?.type === 'thread' ||
        this.modal ||
        this.dialog ||
        this.view.composing
      if (busy() || !version) {
        this.external = true
        this.update()
        return
      }
      const disk = await native.loadDoc(path)
      if (this.id !== id || this.saving) return
      if (busy()) {
        this.external = true
        this.update()
        return
      }
      const scroll = this.view.scrollDOM.scrollTop
      const pos = this.selection.head
      const base = this.reviewBase
      this.reset(path, disk, restoreReview(this.review, normalize(disk.text), false))
      this.reviewBase = base
      this.view.dispatch({ selection: { anchor: Math.min(pos, this.text.length) } })
      this.view.scrollDOM.scrollTop = scroll
      this.notify('已更新外部修改')
    } catch {
      this.external = true
      this.update()
    } finally {
      this.checking = false
    }
  }
  async conflict(): Promise<boolean> {
    if (!this.path) return this.save(true)
    const answer = await this.ask('磁盘上的稿件已更改', '你的修改仍保留在编辑区。请选择如何处理。', [
      '另存为',
      '查看差异',
      '重新载入',
      '取消',
    ])
    if (answer === '另存为') return this.save(true)
    if (answer === '查看差异') {
      const disk = await native.loadDoc(this.path)
      const diff = diffLines(normalize(disk.text), this.text)
        .filter((s) => s.added || s.removed)
        .map((s) => (s.added ? '+ ' : '− ') + s.value)
        .join('\n')
      await this.ask(
        '稿件差异',
        '− 磁盘内容　+ 编辑区内容',
        ['返回'],
        diff || '文字相同，文件格式或编码已变化。',
      )
      return this.conflict()
    }
    if (
      answer === '重新载入' &&
      (await this.ask(
        '放弃本地修改？',
        this.hasUnsentInput() ? '重新载入会放弃编辑区修改和未发送的内容。' : '重新载入将保留磁盘上的版本。',
        ['放弃并载入', '取消'],
      )) === '放弃并载入'
    ) {
      const unchanged = this.trackEdits()
      const disk = await native.loadDoc(this.path)
      await this.savingQueue
      if (unchanged()) await native.putRecord('draft:' + this.id, null)
      if (!unchanged()) {
        this.notify('稿件已变化，已取消重新载入')
        return false
      }
      const base = this.reviewBase
      this.reset(this.path, disk, restoreReview(this.review, normalize(disk.text), false))
      this.reviewBase = base
      return !this.hasReview || this.flush()
    }
    return false
  }
  async drop(paths: string[]) {
    for (const path of paths) {
      if (/\.(md|markdown|txt|mdown)$/i.test(path)) {
        await this.open(path)
        break
      }
      await this.insertImage(path)
    }
  }
  async insertImage(file: File | string) {
    const { id, path, text } = this
    const { from, to } = this.selection
    const ext = typeof file === 'string' ? imgExt(file) : file.type.split('/')[1]
    let b64: string | null = null
    if (typeof file !== 'string') {
      b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject('图片读取失败')
        reader.readAsDataURL(file)
      })
    }
    if (id !== this.id || path !== this.path) return
    const relative = await native.addImage(path, typeof file === 'string' ? file : null, b64, ext)
    if (id !== this.id || path !== this.path) return
    if (text !== this.text) {
      this.notify('稿件已变化，请重新插入图片')
      return
    }
    const value = '![](' + imagePath(relative) + ')'
    this.view.dispatch({
      changes: { from, to, insert: value },
      selection: { anchor: from + value.length },
      scrollIntoView: true,
      annotations: isolateHistory.of('full'),
    })
    this.view.focus()
  }
  async migrateImages(path: string | null) {
    const folder = (this.path ? this.name.replace(/\.[^.]+$/, '') : 'draft') + '.assets/'
    const changes = []
    const original = this.text
    const refs: Span[] = []
    parser
      .configure(GFM)
      .parse(original)
      .iterate({
        enter({ name, node }) {
          if (name === 'Image') {
            const url = node.getChild('URL')
            if (url) refs.push({ from: url.from, to: url.to })
          }
        },
      })
    const copied = new Map<string, string>()
    let missing = 0
    for (const { from, to } of refs) {
      let rel = original.slice(from, to).replace(/^<|>$/g, '')
      try {
        rel = decodeURIComponent(rel)
      } catch {
        /* Keep literal percent characters in old filenames. */
      }
      if (!rel.startsWith(folder)) continue
      if (copied.has(rel)) {
        changes.push({ from, to, insert: copied.get(rel)! })
        continue
      }
      let image: string
      try {
        image = await native.imageUrl(this.path, rel)
      } catch {
        missing++
        continue
      }
      const next = await native.addImage(path, null, image.split(',')[1], imgExt(rel))
      const insert = imagePath(next)
      copied.set(rel, insert)
      changes.push({ from, to, insert })
    }
    if (original !== this.text) throw new Error('稿件已修改，请再次保存')
    if (missing) this.notify(missing + ' 张图片无法复制，已保留原引用')
    return changes
  }
  toggleSource() {
    this.raw = !this.raw
    this.view.dispatch({ effects: sourceMode.of(this.raw), scrollIntoView: true })
    this.view.focus()
    this.menu = null
    this.update()
  }
  hideFloat() {
    this.floating = null
    this.menu = null
    this.view.dispatch({ effects: emphasis.of(null) })
    this.update()
  }
  show(f: Floating) {
    this.floating = f
    this.view.dispatch({ effects: emphasis.of(f.range) })
    this.update()
  }
  selected() {
    const range = trimSpan(this.text, this.selection)
    if (range.from >= range.to || this.view.composing || this.dialog || this.modal) return
    this.show({ type: 'selection', range })
  }
  showMark(type: 'thread' | 'tip', id: string, scroll = false) {
    const item =
      type === 'thread' ? this.review.threads.find((t) => t.id === id) : this.pending.find((t) => t.id === id)
    if (!item || item.anchor.lost) return
    if (type === 'tip') this.lastTip = { id, pos: item.anchor.from }
    if (scroll)
      this.view.dispatch({
        selection: EditorSelection.cursor(item.anchor.from),
        effects: this.scroll(item.anchor.from),
      })
    this.show({ type, id, range: item.anchor })
  }
  scroll(pos: number) {
    return EditorView.scrollIntoView(pos, { y: 'center' })
  }
  navigate(delta: number) {
    const list = this.pending
    if (!list.length) return
    const last = this.lastTip
    const current = list.findIndex((t) => t.id === last?.id)
    let next = current < 0 ? -1 : (current + delta + list.length) % list.length
    if (current < 0 && last) {
      const order = this.review.suggestions
      const previous = order.findIndex((t) => t.id === last.id)
      const compare = (t: (typeof list)[number]) => t.anchor.from - last.pos || order.indexOf(t) - previous
      next = delta > 0 ? list.findIndex((t) => compare(t) > 0) : list.findLastIndex((t) => compare(t) < 0)
    }
    this.showMark('tip', (list[next] ?? (delta > 0 ? list[0] : list[list.length - 1])).id, true)
  }
  updateReview() {
    this.reviewRevision++
    this.paint()
    this.schedule()
    this.update()
  }
  addThread(range: Span, text: string, author = '我', ai = false) {
    const a = anchor(this.text, range)
    const thread: Thread = {
      id: uid(),
      anchor: a,
      original: a.quote,
      resolved: false,
      messages: [stamp(author, text, ai)],
    }
    this.review.threads.push(thread)
    this.updateReview()
    return thread
  }
  resolve(id: string) {
    const thread = this.review.threads.find((t) => t.id === id)
    if (!thread) return
    thread.resolved = !thread.resolved
    this.floating = null
    this.updateReview()
  }
  attach(range: Span) {
    const thread = this.review.threads.find((t) => t.id === this.rebind)
    this.rebind = ''
    if (!thread) return
    thread.anchor = anchor(this.text, range)
    this.updateReview()
    this.showMark('thread', thread.id)
  }
  accept(id: string) {
    const s = this.pending.find((s) => s.id === id)
    if (!s) return
    if (
      relocate(this.text, s.anchor, true).lost ||
      this.text.slice(s.anchor.from, s.anchor.to) !== s.anchor.quote
    ) {
      s.status = 'stale'
      this.hideFloat()
      this.updateReview()
      this.notify('这句话已修改，请重新检查')
      return
    }
    const { from, to } = s.anchor
    this.view.dispatch({
      changes: { from, to, insert: s.replacement },
      selection: { anchor: from + s.replacement.length },
      effects: adoption.of({ id, undo: false }),
      annotations: isolateHistory.of('full'),
    })
    this.view.focus()
  }
  ignore(id: string) {
    const item = this.pending.find((s) => s.id === id)
    if (item) item.status = 'ignored'
    this.floating = null
    this.updateReview()
    this.view.focus()
  }
}
