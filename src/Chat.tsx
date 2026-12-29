import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  Clock3,
  FilePlus2,
  FileText,
  FolderOpen,
  History,
  Plus,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import { s, ai } from './app'
import { emphasis } from './editor'
import { manuscriptText, splitTargets } from './check'
import { serviceKey } from './assistant'
import { Icon, time } from './ui'
import { skillIcon } from './Settings'
import { ReferenceDialog } from './Reference'
import { Attachments } from './Attachments'
import type { Scope } from './types'
import { marked } from 'marked'
import type { Token } from 'marked'
import { Fragment } from 'react'

export function rich(tokens: Token[]): React.ReactNode {
  return tokens.map((t, i) => {
    const children = 'tokens' in t && t.tokens ? rich(t.tokens) : 'text' in t ? String(t.text) : t.raw
    switch (t.type) {
      case 'strong':
        return <strong key={i}>{children}</strong>
      case 'em':
        return <em key={i}>{children}</em>
      case 'heading':
        return <h4 key={i}>{children}</h4>
      case 'paragraph':
        return <p key={i}>{children}</p>
      case 'list':
        return t.ordered ? <ol key={i}>{rich(t.items)}</ol> : <ul key={i}>{rich(t.items)}</ul>
      case 'list_item':
        return <li key={i}>{children}</li>
      case 'br':
        return <br key={i} />
      case 'code':
        return <pre key={i}>{t.text}</pre>
      case 'codespan':
        return <code key={i}>{t.text}</code>
      case 'space':
        return null
      default:
        return <Fragment key={i}>{children}</Fragment>
    }
  })
}
const scopes: Record<Scope, string> = { none: '仅对话', selection: '选区', document: '全文' }
type Picker = 'skill' | 'file' | 'model' | 'scope' | 'history' | null
export function Chat() {
  const [menu, setMenu] = useState<Picker>(null)
  const [choice, setChoice] = useState(0)
  const [query, setQuery] = useState('')
  const [ref, setRef] = useState<{ path: string; root: string } | true | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const menuEl = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const messages = ai.chat?.messages ?? []
  const text = ai.message
  const picker = menu === 'skill' || menu === 'file'
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  const hide = () => {
    setMenu(null)
    setChoice(0)
    setQuery('')
    if (menu && !picker) trigger.current?.focus()
    else focus()
  }
  const open = (v: Picker, button?: HTMLButtonElement) => {
    trigger.current = button ?? null
    setMenu(menu === v ? null : v)
    setChoice(0)
    setQuery('')
    if (!button) focus()
  }
  const popup = {
    role: 'menu',
    tabIndex: -1,
    ref: menuEl,
    onBlur: (e: React.FocusEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current) setMenu(null)
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Tab') return hide()
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
      if (!items.length) return
      const i = items.indexOf(e.target as HTMLButtonElement)
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : i + (e.key === 'ArrowDown' ? 1 : -1)
      items[(next + items.length) % items.length].focus()
    },
  }
  const set = (v: string) => {
    ai.message = v
    s.update()
  }
  const search = (s: string) => s.toLowerCase().includes(query.toLowerCase())
  const candidates =
    menu === 'skill'
      ? s.settings.skills
          .filter((p) => !p.disabled && search(p.name + ' ' + p.description))
          .map((p) => ({
            name: p.name,
            sub: p.description,
            icon: skillIcon(p.action),
            checked: ai.skill === p.id,
            on: () => {
              ai.skill = p.id
              s.update()
            },
          }))
      : menu === 'file'
        ? s.projectFiles
            .filter((path) => search(path))
            .slice(0, 30)
            .map((p) => ({
              name: p,
              sub: '',
              icon: FileText,
              checked: ai.files.some((f) => f.name === p),
              on: () => setRef({ path: p, root: s.project! }),
            }))
        : []
  const select = (i: number) => {
    const v = candidates[i]
    if (v) v.on()
    else if (menu === 'skill') {
      s.modal = 'skills'
      s.update()
    } else if (menu === 'file') setRef(true)
    if (/(^|\s)[/@][^/\n@]*$/.test(text)) set(text.replace(/[/@][^/\n@]*$/, ''))
    hide()
  }
  const skill = ai.currentSkill
  const batch = skill?.action === 'reply'
  const editing = skill?.action === 'polish' || skill?.action === 'review'
  const lost = !batch && ai.scope === 'selection' && !ai.selection
  const emptyRange = useMemo(() => {
    if (!editing || ai.scope === 'none' || lost) return false
    const range = ai.scope === 'selection' ? ai.selection! : { from: 0, to: s.text.length }
    return !splitTargets(manuscriptText(s.text), range).length
  }, [editing, ai.scope, lost, ai.selection, s.text])
  const needsScope = editing && (lost || ai.scope === 'none' || emptyRange)
  const blocked =
    !!ai.job || (!text.trim() && !skill) || needsScope || lost || (batch && !s.unresolved.length)
  const send = () => {
    if (blocked || menu) return
    hide()
    s.task(ai.chatSend())
  }
  useLayoutEffect(() => {
    if (input.current) {
      input.current.style.height = 'auto'
      input.current.style.height = Math.min(135, Math.max(58, input.current.scrollHeight)) + 'px'
    }
  }, [text])
  useLayoutEffect(() => {
    const el = input.current?.closest<HTMLElement>('.composer')
    if (!el) return
    const size = () =>
      el.style.setProperty('--menu-max', Math.max(78, el.getBoundingClientRect().top - 66) + 'px')
    const observer = new ResizeObserver(size)
    observer.observe(el)
    window.addEventListener('resize', size)
    size()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', size)
    }
  }, [])
  useLayoutEffect(() => {
    if (s.floating) return
    const selection = !batch && ai.scope === 'selection' ? ai.selection : null
    s.view.dispatch({ effects: emphasis.of(selection) })
    return () => {
      if (!s.floating) s.view.dispatch({ effects: emphasis.of(null) })
    }
  }, [ai.scope, ai.selection, s.floating, batch])
  useLayoutEffect(() => {
    following.current = true
  }, [ai.chatId])
  useLayoutEffect(() => {
    if (following.current && messages.length && end.current) end.current.scrollTop = end.current.scrollHeight
  }, [ai.chatId, messages.length, messages.at(-1)?.text])
  useLayoutEffect(() => {
    const el = menuEl.current
    if (!el || picker) return
    const target =
      el.querySelector<HTMLButtonElement>('button[aria-checked="true"]:enabled') ??
      el.querySelector<HTMLButtonElement>('button:enabled') ??
      el
    target.focus()
  }, [menu])
  useLayoutEffect(() => {
    menuEl.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
  }, [choice])
  const profile = s.profile
  const duplicate =
    profile && s.settings.profiles.some((p) => p.id !== profile.id && p.model === profile.model)
  const switched = ai.chat?.messages.length && profile && ai.chat.service !== serviceKey(profile)
  const history =
    menu === 'history'
      ? [
          ...ai.draftChats,
          ...s.review.chats.map((c) => ({ id: c.id, title: c.messages[0]?.text || '新对话' })),
        ]
      : []
  return (
    <aside
      className="panel chat"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menu && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault()
          e.stopPropagation()
          hide()
        }
      }}
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('.composer,.menu,.history-button')) setMenu(null)
      }}
    >
      <header>
        <h2 className="grow">AI 对话</h2>
        <Icon
          label="新对话"
          icon={Plus}
          onClick={() => {
            ai.newChat()
            hide()
          }}
        />
        <Icon
          className="history-button"
          label="对话历史"
          icon={History}
          aria-haspopup="menu"
          aria-expanded={menu === 'history'}
          onClick={(e) => open('history', e.currentTarget)}
        />
        <Icon
          label="收起对话"
          icon={X}
          onClick={() => {
            s.panel = null
            s.update()
          }}
        />
      </header>
      {menu === 'history' && (
        <div {...popup} className="menu chat-history" aria-label="对话历史">
          {!history.length && <span>暂无对话</span>}
          {history.map((c) => (
            <button
              key={c.id}
              role="menuitemradio"
              aria-checked={c.id === ai.chatId}
              title={c.title}
              onClick={() => {
                ai.newChat(c.id)
                hide()
              }}
            >
              <Clock3 />
              <span className="grow truncate">{c.title}</span>
              {ai.hasDraft(c.id) && <small className="green">草稿</small>}
              {c.id === ai.chatId && <Check />}
            </button>
          ))}
        </div>
      )}
      <div
        className="conversation"
        ref={end}
        onScroll={({ currentTarget: el }) => {
          following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 32
        }}
      >
        {!messages.length && !menu && (
          <div className="empty-panel">
            <Sparkles size={25} />
            <strong>
              {ai.scope === 'selection' && ai.selection ? '想讨论这段文字吗？' : '想从哪里开始？'}
            </strong>
            <div>
              {s.settings.skills
                .filter((v) => v.builtin && !v.disabled)
                .map((sk) => {
                  const Glyph = skillIcon(sk.action)
                  return (
                    <button
                      key={sk.id}
                      title={sk.name}
                      onClick={() => {
                        ai.skill = sk.id
                        s.update()
                        focus()
                      }}
                    >
                      <Glyph />
                      <span className="truncate">{sk.name}</span>
                    </button>
                  )
                })}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <article key={m.id} className={m.ai ? 'assistant' : 'human'}>
            {m.ai && (
              <div className="row byline">
                <span>
                  <Sparkles />
                </span>
                <strong className="grow truncate" title={m.author}>
                  {m.author}
                </strong>
                <small>{time(m.time)}</small>
              </div>
            )}
            {!m.ai && <div className="source-list">{[m.scope, ...(m.sources ?? [])].join(' · ')}</div>}
            {m.operations?.length ? (
              <details className="source-list">
                <summary>资料读取 · {m.operations.length}</summary>
                {m.operations.map((v, i) => (
                  <p key={i}>{v}</p>
                ))}
              </details>
            ) : null}
            <div className={m.error ? 'warning' : 'content'}>
              {m.ai ? (
                m.text ? (
                  rich(marked.lexer(m.text))
                ) : (
                  <span className="thinking">思考中…</span>
                )
              ) : (
                m.text
              )}
            </div>
            {m.refs?.map((id) => {
              const t = s.review.threads.find((t) => t.id === id)
              const mark = t ?? s.pending.find((x) => x.id === id)
              return mark && !mark.anchor.lost ? (
                <button
                  key={id}
                  className="go-to"
                  onClick={() => {
                    if (innerWidth < 970) s.panel = null
                    s.showMark(t ? 'thread' : 'tip', id, true)
                  }}
                >
                  {mark.anchor.quote}
                </button>
              ) : null
            })}
            {m.error && ai.chatRetry?.reply === m && (
              <button className="green" disabled={!!ai.job} onClick={() => s.task(ai.retry(ai.chatRetry))}>
                <RotateCcw />
                重试
              </button>
            )}
          </article>
        ))}
      </div>
      {switched ? <div className="switch-hint">下次发送将开启新对话，保留原记录。</div> : null}
      <div className="composer">
        {picker && (
          <div ref={menuEl} className="menu candidates">
            <div className="list-heading">{menu === 'skill' ? '我的技能' : '项目资料'}</div>
            {candidates.map(({ name, sub, icon: Glyph, on: _, checked }, i) => (
              <button
                key={name + i}
                className={choice === i ? 'chosen' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setChoice(i)}
                onClick={() => select(i)}
              >
                <Glyph />
                <span className="grow truncate">
                  {name}
                  {sub && <small>{sub}</small>}
                </span>
                {checked ? <Check /> : choice === i ? <span>↵</span> : null}
              </button>
            ))}
            <button
              className={choice === candidates.length ? 'chosen' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setChoice(candidates.length)}
              onClick={() => select(candidates.length)}
            >
              {menu === 'skill' ? (
                <>
                  <Settings2 />
                  管理技能
                </>
              ) : (
                <>
                  <FilePlus2 />
                  从本机选择…
                </>
              )}
            </button>
            {menu === 'file' && (
              <button
                onClick={() => {
                  hide()
                  s.task(s.chooseProject())
                }}
              >
                <FolderOpen />
                {s.project ? '更换资料目录' : '打开项目文件夹'}
              </button>
            )}
          </div>
        )}
        {menu === 'model' && (
          <div {...popup} className="menu model-picker" aria-label="模型">
            {s.settings.profiles.map((p) => (
              <button
                key={p.id}
                role="menuitemradio"
                aria-checked={p.id === s.settings.active}
                title={p.name + ' · ' + p.model}
                disabled={!!ai.job}
                onClick={() => {
                  s.task(s.setSettings({ ...s.settings, active: p.id }))
                  hide()
                }}
              >
                <span className="truncate grow">
                  {p.name} · {p.model}
                </span>
                {p.id === s.settings.active && <Check />}
              </button>
            ))}
            <button
              role="menuitem"
              onClick={() => {
                s.modal = 'settings'
                s.update()
                hide()
              }}
            >
              <SlidersHorizontal />
              管理模型
            </button>
          </div>
        )}
        {menu === 'scope' && (
          <div {...popup} className="menu scope-picker" aria-label="发送范围">
            {(['none', 'selection', 'document'] as Scope[]).map((scope) => (
              <button
                key={scope}
                role="menuitemradio"
                aria-checked={ai.scope === scope}
                disabled={
                  (scope === 'selection' && !ai.selection) || (scope === 'document' && !s.text.trim())
                }
                onClick={() => {
                  ai.scope = scope
                  s.update()
                  hide()
                }}
              >
                {scopes[scope]}
                {ai.scope === scope && <Check />}
              </button>
            ))}
            {ai.scope === 'selection' && (
              <button
                role="menuitemcheckbox"
                aria-checked={s.settings.nearby}
                onClick={() => s.task(s.setSettings({ ...s.settings, nearby: !s.settings.nearby }))}
              >
                参考本节邻段{s.settings.nearby && <Check />}
              </button>
            )}
            <button
              role="menuitem"
              disabled={blocked}
              onClick={() => {
                hide()
                s.task(ai.chatSend(true))
              }}
            >
              预览发送内容
            </button>
          </div>
        )}
        <div className="row scope-line">
          {batch ? (
            <span className="chip">全部未解决批注 · {s.unresolved.length} 条</span>
          ) : needsScope ? (
            <>
              <button
                className="chip"
                onClick={() => {
                  if (
                    emptyRange &&
                    (s.selection.empty ||
                      (ai.selection?.from === s.selection.from && ai.selection.to === s.selection.to))
                  ) {
                    s.view.focus()
                    s.notify('选区中没有可检查的正文，请重新选择')
                    return
                  }
                  if (!s.selection.empty) ai.select(s.selection)
                  else if (ai.selection) ai.scope = 'selection'
                  if (ai.scope === 'selection' && ai.selection) {
                    s.update()
                    focus()
                  } else {
                    s.view.focus()
                    s.notify('在正文中选取文字，然后点「引用选区」')
                  }
                }}
              >
                选取文字
              </button>
              <button
                className="chip"
                disabled={!s.text.trim() || (emptyRange && ai.scope === 'document')}
                onClick={() => {
                  ai.scope = 'document'
                  s.update()
                  focus()
                }}
              >
                全文
              </button>
            </>
          ) : (
            <button
              className="chip"
              aria-description="发送范围"
              aria-haspopup="menu"
              aria-expanded={menu === 'scope'}
              onClick={(e) => open('scope', e.currentTarget)}
            >
              {ai.scope === 'none' && ai.files.length
                ? '参考资料'
                : scopes[ai.scope] + (ai.scope === 'selection' && s.settings.nearby ? ' + 邻段' : '')}
              <ChevronDown />
            </button>
          )}
          {skill && (
            <button
              className="chip skill"
              aria-label={'移除技能 · ' + skill.name}
              title={'移除技能 · ' + skill.name}
              onClick={() => {
                ai.skill = ''
                s.update()
              }}
            >
              <span className="truncate">{skill.name}</span>
              <X />
            </button>
          )}
          {(batch || ai.scope !== 'none') && (
            <span className="truncate" title={s.path ?? s.name}>
              {s.name}
            </span>
          )}
        </div>
        {!batch && ai.scope === 'selection' && (
          <blockquote title={ai.selection?.quote}>
            {ai.selection?.quote || '选区已变化，请重新选择'}
          </blockquote>
        )}
        <Attachments
          key={ai.chatId}
          files={ai.files}
          onRemove={(i) => {
            ai.files.splice(i, 1)
            s.update()
          }}
        />
        <textarea
          id="question"
          placeholder="输入问题，/ 选技能，@ 引用资料"
          value={text}
          ref={input}
          onChange={(e) => {
            const val = e.target.value
            set(val)
            const match = val.match(/(?:^|\s)([/@])([^/@ \n]*)$/)
            setMenu(match ? (match[1] === '/' ? 'skill' : 'file') : null)
            setQuery(match?.[2] ?? '')
            setChoice(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (picker && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
              e.preventDefault()
              if (e.key === 'Enter') select(choice)
              else
                setChoice(
                  (choice + (e.key === 'ArrowDown' ? 1 : -1) + candidates.length + 1) %
                    (candidates.length + 1),
                )
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (!menu) send()
            }
          }}
        />
        <div className="row compose-tools">
          <button onClick={() => open('skill')}>
            <strong>/</strong>技能
          </button>
          <button onClick={() => open('file')}>
            <AtSign />
            文件
          </button>
          <span className="grow" />
          <button
            className="model"
            aria-description={profile && '选择模型'}
            title={profile ? profile.name + ' · ' + profile.model : '配置模型'}
            aria-haspopup={profile ? 'menu' : 'dialog'}
            aria-expanded={profile && menu === 'model'}
            onClick={(e) => {
              if (profile) open('model', e.currentTarget)
              else {
                s.modal = 'settings'
                s.update()
              }
            }}
          >
            <span className="truncate">
              {duplicate && profile.name + ' · '}
              {profile?.model || '配置模型'}
            </span>
            <ChevronDown />
          </button>
          {ai.job ? (
            <Icon label="停止" icon={Square} className="primary send" onClick={() => ai.stop()} />
          ) : (
            <Icon
              label="发送"
              title={
                emptyRange
                  ? '范围内没有可检查的正文'
                  : batch && !s.unresolved.length
                    ? '没有未解决的批注'
                    : '发送'
              }
              icon={ArrowUp}
              className="primary send"
              disabled={!!menu || blocked}
              onClick={send}
            />
          )}
        </div>
      </div>
      {ref && (
        <ReferenceDialog
          projectPath={ref === true ? undefined : ref}
          onClose={() => setRef(null)}
          onAdd={(f) => {
            ai.files.push(f)
            s.update()
          }}
        />
      )}
    </aside>
  )
}
