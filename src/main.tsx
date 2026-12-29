import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { openSearchPanel } from '@codemirror/search'
import { EditorView } from '@codemirror/view'
import { Sigma, Table2 } from 'lucide-react'
import { format } from './editor'
import { outline } from './render'
import { redo, undo } from '@codemirror/commands'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  CodeXml,
  FilePenLine,
  FilePlus2,
  FolderOpen,
  FolderSearch,
  ImagePlus,
  ListTree,
  MessageSquare,
  MessageSquareText,
  Minus,
  PenLine,
  RefreshCw,
  RotateCcw,
  Save,
  SaveAll,
  Search,
  Settings as Cog,
  Square,
  Sparkles,
  X,
} from 'lucide-react'
import { s, ai } from './app'
import { Floating, Notes, PolishControl, closeReview, insertPicture } from './Review'
import { Chat } from './Chat'
import { Settings, Skills } from './Settings'
import { Icon, Line, Prompt } from './ui'
import mark from './mark.svg'
import './style.css'

const win = getCurrentWindow()
function toggleChat() {
  if (s.panel === 'chat') {
    s.panel = null
    s.update()
    s.view.focus()
  } else {
    const composing = ai.message.trim() || ai.files.length || ai.skill
    ai.open(composing || s.selection.empty ? undefined : s.selection)
  }
}
function keyboard(e: KeyboardEvent) {
  if (
    !s.ready ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.defaultPrevented ||
    document.querySelector('dialog[open]')
  )
    return
  if (e.key === 'Escape') {
    if (s.menu) {
      if (s.menu === 'outline') document.querySelector<HTMLButtonElement>('.title')?.focus()
      s.menu = null
      s.update()
    } else if (s.floating) closeReview()
    else if (s.rebind) {
      s.rebind = ''
      s.update()
    } else if (s.panel) togglePanel(null)
    return
  }
  if (!e.ctrlKey && !e.metaKey) return
  const key = e.key.toLowerCase()
  if (key === 's') s.task(s.save(e.shiftKey))
  else if (key === 'o') s.task(s.open())
  else if (key === 'n') s.task(s.create())
  else if (key === 'f') openSearchPanel(s.view)
  else if (key === 'k' && e.shiftKey && (s.view.hasFocus || (e.target as Element).id === 'question'))
    toggleChat()
  else if (e.code === 'Slash' && e.shiftKey) s.toggleSource()
  else if (key === 'm' && !e.shiftKey && s.view.hasFocus && !s.selection.empty)
    s.show({ type: 'compose', range: s.selection })
  else if (key === ',' && !e.shiftKey) {
    s.modal = 'settings'
    s.update()
  } else if ((key === 'z' || key === 'y') && (e.target as Element)?.closest('.paper-table')) {
    const cell = (e.target as Element).closest('td, th') as HTMLTableCellElement | null
    const at = cell && s.view.posAtDOM(cell.closest('.paper-table')!)
    const row = cell?.closest('tr')?.rowIndex
    const column = cell?.cellIndex
    const apply = e.shiftKey || key === 'y' ? redo : undo
    apply(s.view)
    if (cell && !cell.isConnected && row !== undefined && column !== undefined) {
      const table = Array.from(s.view.contentDOM.querySelectorAll('.paper-table'))
        .find((el) => s.view.posAtDOM(el) === at)
        ?.querySelector('table')
      const target = table?.rows[row]?.cells[column]
      if (target) {
        target.focus()
        window.getSelection()?.collapse(target, target.childNodes.length)
      } else s.view.focus()
    }
  } else return
  e.preventDefault()
}
function togglePanel(panel: 'notes' | null) {
  s.panel = s.panel === panel ? null : panel
  s.hideFloat()
  s.view.focus()
}
function FileMenu() {
  const close = () => {
    s.menu = null
    s.update()
  }
  return (
    <div className="menu file-menu">
      <button onClick={() => s.task(s.create())}>
        <FilePlus2 />
        新建稿件<kbd>Ctrl+N</kbd>
      </button>
      <button onClick={() => s.task(s.open())}>
        <FolderOpen />
        打开文件<kbd>Ctrl+O</kbd>
      </button>
      <button onClick={() => s.task(s.chooseProject())}>
        <FolderSearch />
        打开项目文件夹
      </button>
      <button onClick={() => s.task(s.create(true))}>
        <FilePenLine />
        打开示例稿
      </button>
      <hr />
      <button onClick={() => s.task(s.save())}>
        <Save />
        保存<kbd>Ctrl+S</kbd>
      </button>
      <button onClick={() => s.task(s.save(true))}>
        <SaveAll />
        另存为<kbd>Ctrl+Shift+S</kbd>
      </button>
      <hr />
      <button
        onClick={() => {
          close()
          s.task(insertPicture())
        }}
      >
        <ImagePlus />
        插入图片
      </button>
      <button
        onClick={() => {
          close()
          format(s.view, 'formula')
        }}
      >
        <Sigma />
        插入公式
      </button>
      <button
        onClick={() => {
          close()
          format(s.view, 'table')
        }}
      >
        <Table2 />
        插入表格
      </button>
      <button
        onClick={() => {
          close()
          openSearchPanel(s.view)
        }}
      >
        <Search />
        查找<kbd>Ctrl+F</kbd>
      </button>
      <button onClick={() => s.toggleSource()}>
        <CodeXml />
        {s.raw ? '返回排版视图' : '查看源码'}
      </button>
    </div>
  )
}
function Outline() {
  const sections = outline(s.view.state)
  const active = sections.findLastIndex((h) => h.from <= s.selection.head)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current!
    const item = el.querySelectorAll('button')[Math.max(active, 0)]
    ;(item ?? el).focus()
  }, [])
  return (
    <div
      className="menu outline"
      ref={list}
      role="menu"
      tabIndex={-1}
      aria-label="本篇目录"
      onBlur={(e) => {
        if (
          !e.currentTarget.contains(e.relatedTarget) &&
          !(e.relatedTarget as Element | null)?.closest('.title')
        ) {
          s.menu = null
          s.update()
        }
      }}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        const items = [...e.currentTarget.querySelectorAll('button')]
        if (!items.length) return
        e.preventDefault()
        const i = items.indexOf(e.target as HTMLButtonElement)
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : i + (e.key === 'ArrowUp' ? -1 : 1)
        items[(next + items.length) % items.length].focus()
      }}
    >
      <small>本篇目录</small>
      {sections.length ? (
        sections.map(({ from, level, title }, i) => (
          <button
            key={from}
            role="menuitem"
            title={title}
            tabIndex={-1}
            aria-current={i === active ? 'location' : undefined}
            style={{ paddingLeft: 10 + 15 * (level - 1), fontWeight: level === 1 ? 600 : 400 }}
            onClick={() => {
              s.hideFloat()
              s.view.dispatch({
                selection: { anchor: from },
                effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 32 }),
              })
              s.view.focus()
            }}
          >
            <span className="truncate">{title}</span>
          </button>
        ))
      ) : (
        <p>选中文字，在「更多格式」中设置标题。</p>
      )}
    </div>
  )
}
function TitleBar() {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="row left-tools">
        <button
          className="brand"
          title="文件菜单"
          aria-label="文件菜单"
          onClick={() => {
            s.menu = s.menu === 'file' ? null : 'file'
            s.update()
          }}
        >
          <img src={mark} alt="" />
          <strong>
            Draft<span>[n]</span>
          </strong>
          <ChevronDown size={13} />
        </button>
        <Line />
        <Icon icon={FolderOpen} label="打开文件  Ctrl+O" onClick={() => s.task(s.open())} />
        {s.menu === 'file' && <FileMenu />}
      </div>
      <button
        className="title"
        aria-label="章节目录"
        aria-haspopup="menu"
        aria-expanded={s.menu === 'outline'}
        disabled={!s.ready}
        title={(s.path ?? s.name) + ' · 章节目录'}
        onClick={() => {
          s.menu = s.menu === 'outline' ? null : 'outline'
          s.update()
        }}
      >
        <ListTree size={15} />
        <span>{s.name}</span>
        {s.dirty && <i className="dirty" />}
        <ChevronDown size={13} />
      </button>
      {s.menu === 'outline' && <Outline />}
      <div className="row right-tools">
        <button
          className={s.panel === 'notes' ? 'pressed' : ''}
          title={s.unresolved.length ? s.unresolved.length + ' 条未解决批注' : '批注'}
          aria-label="批注"
          onClick={() => togglePanel('notes')}
        >
          {s.unresolved.length ? <MessageSquareText /> : <MessageSquare />}
          {s.unresolved.length || null}
        </button>
        <button
          className={'chat-trigger ' + (s.panel === 'chat' ? 'pressed' : '')}
          title="AI 对话  Ctrl+Shift+K"
          onClick={toggleChat}
        >
          <Sparkles />
          AI 对话
        </button>
        <Icon
          icon={Cog}
          label="设置"
          onClick={() => {
            s.modal = 'settings'
            s.update()
          }}
        />
        <Line />
        <div className="windows row">
          <Icon icon={Minus} label="最小化" onClick={() => s.task(win.minimize())} />
          <Icon icon={Square} size={14} label="最大化或还原" onClick={() => s.task(win.toggleMaximize())} />
          <Icon icon={X} label="关闭窗口" onClick={() => s.task(s.close())} />
        </div>
      </div>
    </header>
  )
}
function Status() {
  return (
    <footer className="status row">
      <span className="count">{s.words.toLocaleString()} 字</span>
      <Line />
      <button
        className="source"
        title={s.raw ? '返回排版视图' : '查看 Markdown 源码'}
        onClick={() => s.toggleSource()}
      >
        {s.raw ? (
          <>
            <CodeXml />
            源码
          </>
        ) : (
          'Markdown'
        )}
      </button>
      {s.rebind && (
        <button
          className="green"
          onClick={() => {
            s.rebind = ''
            s.update()
          }}
        >
          取消重新关联
          <X />
        </button>
      )}
      <span className="grow" />
      {ai.job ? (
        <div className="row progress">
          <span className="truncate">{ai.progress}</span>
          <Icon icon={Square} label="停止任务" size={13} onClick={() => ai.stop()} />
        </div>
      ) : ai.retryJob ? (
        <div className="row progress">
          <span className="truncate" title={ai.progress}>
            {ai.progress}
          </span>
          <Icon
            icon={RotateCcw}
            label="重试剩余任务"
            size={14}
            onClick={() => s.task(ai.retry(ai.retryJob))}
          />
          <Icon
            icon={X}
            size={14}
            label="关闭状态"
            onClick={() => {
              ai.retryJob = null
              s.update()
            }}
          />
        </div>
      ) : null}
      <PolishControl />
      <Line />
      {s.external ? (
        <button className="warning" onClick={() => s.task(s.conflict())}>
          <RefreshCw />
          文件已变更
        </button>
      ) : (
        <button className="save" onClick={() => s.task(s.save())} title="保存  Ctrl+S">
          {s.saving ? <RefreshCw className="spin" /> : s.dirty || !s.path ? <PenLine /> : <Check />}
          {s.saving ? '保存中' : s.dirty ? '未保存' : s.path ? '已保存' : '新稿'}
        </button>
      )}
      {(s.reviewError || s.recoveryError) && (
        <button
          className="warning"
          title={s.reviewError || s.recoveryError}
          onClick={() => s.task(s.flush())}
        >
          {s.reviewError ? '审阅未保存' : '草稿未保存'}
          <RefreshCw />
        </button>
      )}
    </footer>
  )
}
function App() {
  useSyncExternalStore(s.subscribe, s.version)
  const parent = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const init = s.init(parent.current!)
    init.catch(s.error)
    return () => {
      void init.then((f) => f())
    }
  }, [])
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      const el = e.target as Element
      if (!s.view || el.closest('dialog,.float,.polish-control,.toast')) return
      if (s.menu && !el.closest('.menu,.brand,.title,.polish-control')) {
        s.menu = null
        s.update()
      }
      if (s.floating && !el.closest('.cm-content,.float,.mark-note,.mark-polish,.mark-error')) s.hideFloat()
    }
    window.addEventListener('keydown', keyboard)
    document.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('keydown', keyboard)
      document.removeEventListener('pointerdown', outside)
    }
  }, [])
  return (
    <>
      <TitleBar />
      <main>
        <div className={'paper ' + (s.raw ? 'source-mode' : '')}>
          <div className="editor-host" ref={parent} />
          {s.ready && !s.path && !s.text && !s.hasReview && (
            <button className="try-sample" onClick={() => s.task(s.create(true))}>
              <FilePenLine />
              试写示例
            </button>
          )}
        </div>
        {s.panel === 'chat' ? <Chat /> : s.panel === 'notes' ? <Notes /> : null}
      </main>
      <Status />
      {s.ready && <Floating />}
      {s.toast && (
        <div className="toast row" role="status">
          <span>{s.toast}</span>
          {s.toastAction && (
            <button
              onClick={() => {
                s.toastAction?.()
                s.toast = ''
                s.update()
              }}
            >
              {s.toastLabel}
              <ArrowUpRight />
            </button>
          )}
          <Icon
            icon={X}
            label="关闭提示"
            size={15}
            onClick={() => {
              s.toast = ''
              s.update()
            }}
          />
        </div>
      )}
      {s.modal === 'settings' ? <Settings /> : s.modal === 'skills' ? <Skills /> : null}
      <Prompt />
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
