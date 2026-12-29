import { useState, useRef, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  AtSign,
  Bold,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  CornerDownLeft,
  Ellipsis,
  Feather,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareText,
  MessageSquareWarning,
  MessagesSquare,
  Pilcrow,
  Quote,
  RefreshCw,
  RotateCcw,
  Sigma,
  Sparkles,
  Square,
  Strikethrough,
  Table2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { diffWordsWithSpace } from 'diff'
import type { Format } from './editor'
import { format } from './editor'
import { s, ai } from './app'
import { Icon, Line, time } from './ui'
import type { Attachment, Span, Thread, Suggestion } from './types'
import { sameSpan, stamp, uid } from './types'
import { anchor } from './anchors'
import { Attachments } from './Attachments'
import { basic } from './assistant'
import { pick } from './native'
import { ReferenceDialog } from './Reference'
import { rich } from './Chat'
import { marked } from 'marked'
const formats: [Format, string, LucideIcon][] = [
  ['bold', '粗体  Ctrl+B', Bold],
  ['italic', '斜体  Ctrl+I', Italic],
  ['strike', '删除线', Strikethrough],
  ['paragraph', '正文', Pilcrow],
  ['heading1', '一级标题', Heading1],
  ['heading', '二级标题', Heading2],
  ['heading3', '三级标题', Heading3],
  ['list', '列表', List],
  ['quote', '引用', Quote],
  ['link', '链接', Link2],
  ['code', '行内代码', CodeXml],
  ['formula', '公式', Sigma],
  ['table', '表格', Table2],
  ['image', '插入图片', ImagePlus],
]
export async function insertPicture() {
  const path = await pick('image')
  if (path) await s.insertImage(path)
}

export function closeReview() {
  const id = s.floating?.ids?.[0]
  const trigger =
    id &&
    Array.from(s.view.contentDOM.querySelectorAll<HTMLButtonElement>('.annotation')).find(
      (b) => b.dataset.threads?.split(',').includes(id) && b.style.visibility !== 'hidden',
    )
  s.hideFloat()
  if (trigger) trigger.focus()
  else s.view.focus()
}

function Popover({ children, range, small = false }: { children: ReactNode; range: Span; small?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!,
      scroll = s.view.scrollDOM
    let frame = 0
    let initial = true
    const place = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!ref.current || range.to > s.view.state.doc.length) return
        const start = s.view.coordsAtPos(range.from, 1)
        const end = s.view.coordsAtPos(range.to, -1)
        const box = scroll.getBoundingClientRect()
        el.style.maxWidth = box.width - 24 + 'px'
        el.toggleAttribute('data-compact', box.width < 515)
        if ((!start && !end) || (end && end.bottom < box.top) || (start && start.top > box.bottom)) {
          el.style.visibility = 'hidden'
          return
        }
        const top = Math.max(box.top, start?.top ?? box.top)
        const bottom = Math.min(box.bottom, end?.bottom ?? box.bottom)
        const above = top - box.top,
          below = box.bottom - bottom
        const { width, height } = el.getBoundingClientRect()
        const upper = small ? above > height + 16 : below < height + 16 && above > below
        const target =
          start && end && Math.abs(start.top - end.top) < 5
            ? (start.left + end.right) / 2
            : (end ?? start)!.left
        let y = upper ? top - height - 9 : bottom + 9
        y = Math.max(box.top + 8, Math.min(box.bottom - height - 8, y))
        const x = Math.max(10, Math.min(box.right - width - 12, target - width / 2))
        el.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)'
        el.style.visibility = 'visible'
        if (initial) {
          initial = false
          el.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true })
        }
        el.style.setProperty('--tip', Math.min(width - 19, Math.max(19, target - x)) + 'px')
        el.dataset.side = upper ? 'above' : 'below'
      })
    }
    const observer = new ResizeObserver(place)
    observer.observe(el)
    observer.observe(scroll)
    scroll.addEventListener('scroll', place, { passive: true })
    place()
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', place)
      cancelAnimationFrame(frame)
    }
  }, [range, small])
  return (
    <div
      ref={ref}
      className={'float ' + (small ? 'mini' : '')}
      onMouseDown={(e) => {
        if ((e.target as Element).closest('button')) e.preventDefault()
      }}
    >
      {children}
    </div>
  )
}

function Choice({ range }: { range: Span }) {
  const [expanded, setExpanded] = useState(false)
  const [more, setMore] = useState(false)
  const toggle = () => s.task(s.setSettings({ ...s.settings, nearby: !s.settings.nearby }))
  return (
    <div className="choices">
      <div className="row">
        {s.rebind ? (
          <button className="green" onClick={() => s.attach(range)}>
            <Link2 />
            重新关联
          </button>
        ) : (
          <>
            <button onClick={() => ai.open(range)}>
              <Sparkles />
              {s.panel === 'chat' ? '引用选区' : '提问'}
            </button>
            <Line />
            <div className="split">
              <button
                className="green"
                aria-label="润色"
                title={s.settings.nearby ? '润色选区，参考邻段' : '仅润色选区'}
                onClick={() => s.task(ai.start(basic('polish', 'selection')))}
              >
                <Feather />
                {s.settings.nearby ? '润色 · 含邻段' : '润色'}
              </button>
              <Icon
                label="润色范围"
                size={14}
                icon={ChevronDown}
                className={expanded ? 'pressed' : ''}
                onClick={() => {
                  setExpanded(!expanded)
                  setMore(false)
                }}
              />
            </div>
            <Line />
            <button onClick={() => s.show({ type: 'compose', range })}>
              <MessageSquarePlus />
              批注
            </button>
            <Icon
              label="更多格式"
              icon={Ellipsis}
              className={more ? 'pressed' : ''}
              onClick={() => {
                setMore(!more)
                setExpanded(false)
              }}
            />
          </>
        )}
      </div>
      {expanded && (
        <div className="row extra">
          <button
            className={!s.settings.nearby ? 'pressed' : ''}
            onClick={() => {
              if (s.settings.nearby) toggle()
              setExpanded(false)
            }}
          >
            仅选区
          </button>
          <button
            className={s.settings.nearby ? 'pressed' : ''}
            onClick={() => {
              if (!s.settings.nearby) toggle()
              setExpanded(false)
            }}
          >
            选区和邻段
          </button>
        </div>
      )}
      {more && (
        <div className="row extra">
          {formats.map(([type, label, icon]) => (
            <Icon
              key={type}
              label={label}
              icon={icon}
              onClick={() => {
                s.hideFloat()
                if (type === 'image') s.task(insertPicture())
                else format(s.view, type)
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Sources({ names }: { names?: string[] }) {
  if (!names?.length) return null
  return (
    <details className="sources">
      <summary>附带资料 · {names.length}</summary>
      {names.map((name, i) => (
        <div key={i}>{name}</div>
      ))}
    </details>
  )
}

function SuggestionCard({ item }: { item: Suggestion }) {
  const [add, setAdd] = useState(false)
  const [files, setFiles] = useState<Attachment[]>([])
  const needsFiles = !!item.sources?.length && !ai.evidence.has(item.id)
  const diff = diffWordsWithSpace(item.anchor.quote, item.replacement)
  const short = item.anchor.quote.length + item.replacement.length < 44
  return (
    <div className="review-card">
      <div className="row card-head">
        <span className="blue-dot" />
        <span className="grow" title={[item.model, item.skill].filter(Boolean).join(' · ')}>
          {item.kind || '用词建议'}
        </span>
        <Icon label="关闭建议" icon={X} onClick={closeReview} />
      </div>
      <div className="card-text">
        <div className={'words ' + (short ? 'compact' : '')}>
          <div>
            {diff.map((part, i) =>
              part.added ? null : part.removed ? <del key={i}>{part.value}</del> : part.value,
            )}
          </div>
          {short ? <ArrowRight /> : <ArrowDown />}
          <div>
            {diff.map((part, i) =>
              part.removed ? null : part.added ? <ins key={i}>{part.value}</ins> : part.value,
            )}
          </div>
        </div>
        <p>{item.reason}</p>
        <Sources names={item.sources} />
        {needsFiles && (
          <>
            <Attachments files={files} onRemove={(i) => setFiles(files.filter((_, j) => i !== j))} />
            <button className="green" onClick={() => setAdd(true)}>
              <AtSign />
              重新引用资料
            </button>
          </>
        )}
        {item.thread && (
          <button className="green" onClick={() => s.showMark('thread', item.thread!, true)}>
            <MessageSquareText />
            原批注
          </button>
        )}
      </div>
      <div className="row card-foot">
        <button className="primary" onClick={() => s.accept(item.id)}>
          <Check />
          接受
        </button>
        <button onClick={() => s.ignore(item.id)}>忽略</button>
        <span className="grow" />
        <button
          disabled={!!ai.job}
          onClick={() => s.task(ai.alternate(item, needsFiles ? files : undefined))}
        >
          <RefreshCw />
          换一个
        </button>
      </div>
      {add && <ReferenceDialog onClose={() => setAdd(false)} onAdd={(f) => setFiles([...files, f])} />}
    </div>
  )
}

function ThreadCard({ thread, range }: { thread?: Thread; range: Span }) {
  const [key] = useState(
    () =>
      thread?.id ??
      [...ai.notes].find(([, d]) => d.range && !d.range.lost && sameSpan(d.range, range))?.[0] ??
      uid(),
  )
  const draft = ai.notes.get(key)
  const { text = '', files = [] } = draft ?? {}
  const setDraft = (text: string, files: Attachment[]) => {
    if (text || files.length)
      ai.notes.set(key, {
        text,
        files,
        range: thread ? undefined : (draft?.range ?? anchor(s.text, range)),
      })
    else ai.notes.delete(key)
    s.update()
  }
  const [add, setAdd] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight
  }, [thread?.messages.length])
  const ask = (revise = false, question = '') =>
    s.task(
      ai.start({
        ...basic(revise ? 'polish' : 'reply', 'selection'),
        thread,
        question,
        attachments: files,
        confirmed: () => setDraft('', []),
      }),
    )
  const submit = () => {
    if (!text.trim()) return
    if (thread) {
      if (/^@AI\b/i.test(text.trim())) ask(false, text.trim().slice(3).trim())
      else {
        thread.messages.push(stamp('我', text.trim()))
        s.updateReview()
        setDraft('', [])
      }
    } else {
      ai.notes.delete(key)
      const note = s.addThread(range, text.trim())
      s.showMark('thread', note.id)
    }
  }
  const working = !!ai.job && ai.job.input.thread?.id === thread?.id
  return (
    <div className="review-card thread">
      <div className="row card-head">
        <MessageSquareText className="amber" />
        <span className="grow">{thread ? '批注 · ' + thread.messages.length + ' 条消息' : '添加批注'}</span>
        {thread && (
          <button className="resolve" onClick={() => s.resolve(thread.id)}>
            {thread.resolved ? <RotateCcw /> : <Check />}
            {thread.resolved ? '重新打开' : '解决'}
          </button>
        )}
        <Icon label="关闭批注" icon={X} onClick={closeReview} />
      </div>
      {thread && (
        <div ref={body} className="card-text messages">
          {thread.messages.map((m) => (
            <article key={m.id}>
              <div className="row">
                <strong className={m.ai ? 'green' : ''} title={m.author}>
                  {m.ai ? 'AI 助手' : m.author}
                </strong>
                <small>{time(m.time)}</small>
              </div>
              {m.ai ? rich(marked.lexer(m.text)) : <p>{m.text}</p>}
              <Sources names={m.sources} />
            </article>
          ))}
        </div>
      )}
      <div className="reply-box">
        <Attachments
          files={files}
          onRemove={(i) =>
            setDraft(
              text,
              files.filter((_, index) => index !== i),
            )
          }
        />
        <textarea
          rows={thread ? 1 : 3}
          placeholder={thread ? '回复批注…' : '写下你的批注…'}
          data-initial-focus=""
          value={text}
          onChange={(e) => setDraft(e.target.value, files)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="row">
          {thread && !thread.resolved && (
            <>
              <Icon icon={AtSign} label="引用文件" onClick={() => setAdd(true)} />
              {working ? (
                <button onClick={() => ai.stop()}>
                  <Square />
                  停止
                </button>
              ) : (
                <>
                  <button className="green" onClick={() => ask(false, text.trim())} disabled={!!ai.job}>
                    <Sparkles />请 AI 回复
                  </button>
                  <button onClick={() => ask(true, text.trim())} disabled={!!ai.job}>
                    提出修订
                  </button>
                </>
              )}
            </>
          )}
          <span className="grow" />
          <button className="primary" disabled={!text.trim()} onClick={submit}>
            {thread ? (/^@AI\b/i.test(text.trim()) ? '问 AI' : '回复') : '保存批注'}
            <CornerDownLeft />
          </button>
        </div>
      </div>
      {add && <ReferenceDialog onClose={() => setAdd(false)} onAdd={(f) => setDraft(text, [...files, f])} />}
    </div>
  )
}

function NotesOnLine({ ids }: { ids: string[] }) {
  return (
    <div className="review-card line-notes" role="group" aria-label="本行批注">
      <div className="row card-head">
        <MessageSquareText className="amber" />
        <span className="grow">本行 {ids.length} 条批注</span>
        <Icon label="关闭批注" icon={X} onClick={closeReview} />
      </div>
      <div className="card-text">
        {ids.map((id, i) => {
          const thread = s.review.threads.find((t) => t.id === id)
          if (!thread) return null
          return (
            <button
              key={id}
              data-initial-focus={i === 0 ? '' : undefined}
              onClick={() => s.showMark('thread', id)}
            >
              <span className="row">
                <strong className="grow truncate">{thread.anchor.quote}</strong>
                <small>{thread.messages.length} 条消息</small>
              </span>
              <span className="truncate">{thread.messages.at(-1)?.text}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function Floating() {
  const f = s.floating
  if (!f) return null
  const { type, id, range } = f
  const suggestion = type === 'tip' ? s.pending.find((t) => t.id === id) : null
  const thread = type === 'thread' ? s.review.threads.find((t) => t.id === id) : undefined
  if ((type === 'tip' && !suggestion) || (type === 'thread' && !thread)) return null
  return (
    <Popover key={id || type} range={range} small={type === 'selection'}>
      {type === 'selection' ? (
        <Choice range={range} />
      ) : type === 'threads' ? (
        <NotesOnLine ids={f.ids!} />
      ) : suggestion ? (
        <SuggestionCard item={suggestion} />
      ) : (
        <ThreadCard range={range} thread={thread} />
      )}
    </Popover>
  )
}

export function Notes() {
  const [done, setDone] = useState(false)
  const [expanded, setExpanded] = useState('')
  const drafts = done ? [] : [...ai.notes].filter(([, draft]) => draft.range)
  const threads = s.review.threads
    .filter((t) => t.resolved === done)
    .sort((a, b) => a.anchor.from - b.anchor.from)
  return (
    <aside className="notes panel">
      <header>
        <h2 className="grow">批注</h2>
        <Icon
          label="收起批注"
          icon={X}
          onClick={() => {
            s.panel = null
            s.update()
          }}
        />
      </header>
      <div className="tabs row">
        <button className={!done ? 'pressed' : ''} onClick={() => setDone(false)}>
          未解决 {s.unresolved.length}
        </button>
        <button className={done ? 'pressed' : ''} onClick={() => setDone(true)}>
          已解决 {s.review.threads.length - s.unresolved.length}
        </button>
      </div>
      <div className="thread-list">
        {drafts.map(([key, draft]) => {
          const range = draft.range!
          return (
            <article key={key}>
              <button
                className="note-item"
                disabled={range.lost}
                onClick={() => {
                  if (innerWidth < 970) s.panel = null
                  s.view.dispatch({
                    selection: { anchor: range.from, head: range.to },
                    effects: s.scroll(range.from),
                  })
                  s.show({ type: 'compose', range })
                }}
              >
                <strong>{range.lost ? '草稿 · 原文已变化' : '批注草稿'}</strong>
                <blockquote>{range.quote}</blockquote>
              </button>
              <p className="unsent-note">{draft.text}</p>
              <div className="row actions">
                <button
                  onClick={() => {
                    ai.notes.delete(key)
                    s.update()
                  }}
                >
                  放弃草稿
                </button>
              </div>
            </article>
          )
        })}
        {!threads.length && !drafts.length && (
          <div className="empty-panel">
            <MessageSquare size={27} />
            <span>{done ? '没有已解决的批注' : '选中文字即可添加批注'}</span>
          </div>
        )}
        {threads.map((t) => (
          <article key={t.id}>
            <button
              className="note-item"
              onClick={() => {
                if (t.anchor.lost) setExpanded(expanded === t.id ? '' : t.id)
                else {
                  if (innerWidth < 970) s.panel = null
                  s.showMark('thread', t.id, true)
                }
              }}
            >
              <div className="row">
                {t.anchor.lost ? <MessageSquareWarning className="amber" /> : <MessageSquare />}
                <strong className="grow">
                  {t.anchor.lost ? '待重新定位' : t.messages[0].ai ? 'AI 助手' : '我'}
                </strong>
                <span>{t.messages.length}</span>
                {!t.anchor.lost && <ArrowUpRight />}
              </div>
              <blockquote className={expanded === t.id ? 'expanded' : ''}>{t.original}</blockquote>
              {expanded !== t.id && (
                <p>
                  {ai.notes.has(t.id)
                    ? '草稿 · ' + (ai.notes.get(t.id)?.text || '已附资料')
                    : t.messages.at(-1)?.text}
                </p>
              )}
            </button>
            {expanded === t.id && (
              <div className="lost-history messages">
                {t.messages.map((m) => (
                  <div key={m.id}>
                    <small>
                      {m.author} · {time(m.time)}
                    </small>
                    {m.ai ? rich(marked.lexer(m.text)) : <p>{m.text}</p>}
                    <Sources names={m.sources} />
                  </div>
                ))}
              </div>
            )}
            <div className="row actions">
              {t.anchor.lost && (
                <button
                  onClick={() => {
                    s.rebind = t.id
                    s.panel = null
                    s.notify('选中新的文字后点击「重新关联」')
                  }}
                >
                  <Link2 />
                  重新关联
                </button>
              )}
              <button onClick={() => s.resolve(t.id)}>
                {done ? <RotateCcw /> : <Check />}
                {done ? '重新打开' : '解决'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </aside>
  )
}
export function PolishControl() {
  const count = s.pending.length
  return (
    <div className="row polish-control">
      {count > 0 && (
        <>
          <Icon size={16} label="上一条建议" icon={ChevronUp} onClick={() => s.navigate(-1)} />
          <Icon size={16} label="下一条建议" icon={ChevronDown} onClick={() => s.navigate(1)} />
        </>
      )}
      <button
        onClick={() => {
          s.menu = s.menu === 'polish' ? null : 'polish'
          s.update()
        }}
      >
        <Feather className="blue" />
        润色建议{count > 0 && <b>{count}</b>}
      </button>
      {s.menu === 'polish' && (
        <div className="menu polish-menu">
          {count > 0 && (
            <button
              onClick={() => {
                s.menu = null
                s.navigate(1)
              }}
            >
              <MessagesSquare />
              查看待审建议 <span>{count}</span>
            </button>
          )}
          <button
            disabled={!s.text.trim() || !!ai.job}
            onClick={() => {
              s.menu = null
              s.update()
              s.task(ai.start(basic('polish', 'document')))
            }}
          >
            <Feather />
            检查全文
          </button>
        </div>
      )}
    </div>
  )
}
