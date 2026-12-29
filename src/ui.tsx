import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, ButtonHTMLAttributes } from 'react'
import type { LucideIcon } from 'lucide-react'
import { X } from 'lucide-react'
import { s } from './app'
export function Icon({
  icon: Glyph,
  label,
  size = 18,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <button type="button" className={'icon ' + className} aria-label={label} title={label} {...props}>
      <Glyph size={size} aria-hidden="true" />
    </button>
  )
}
export const Line = () => <i className="divider" aria-hidden />
export function Modal({
  title,
  onClose,
  children,
  cls = '',
}: {
  title: string
  onClose: () => void
  children: ReactNode
  cls?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={'dialog ' + cls}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="dialog-shell">
        <header>
          <h2>{title}</h2>
          <Icon label="关闭" onClick={onClose} icon={X} />
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Prompt() {
  const ask = s.dialog
  if (ask)
    return (
      <Modal title={ask.title} onClose={() => ask.resolve('取消')} cls="prompt">
        <div className="dialog-body">
          <p>{ask.body}</p>
          {ask.detail && (
            <details open={ask.title === '稿件差异' || ask.title === '重发原任务？'}>
              <summary>查看内容</summary>
              <pre>{ask.detail}</pre>
            </details>
          )}
        </div>
        <div className="dialog-actions">
          {ask.choices.map((label, i) => (
            <button className={i === 0 ? 'primary' : ''} key={label} onClick={() => ask.resolve(label)}>
              {label}
            </button>
          ))}
        </div>
      </Modal>
    )
  const draft = s.restoreList[0]
  if (draft)
    return (
      <Modal
        title="发现未保存的草稿"
        onClose={() => {
          s.restoreList = s.restoreList.slice(1)
          s.update()
        }}
        cls="prompt"
      >
        <div className="dialog-body">
          <p>
            {draft.path || '未命名.md'} · {new Date(draft.time).toLocaleString()}
          </p>
          <pre>{draft.text.slice(0, 240)}</pre>
        </div>
        <div className="dialog-actions">
          <button className="primary" onClick={() => s.task(s.recover(draft))}>
            恢复草稿
          </button>
          <button onClick={() => s.task(s.recover(null))}>放弃草稿</button>
        </div>
      </Modal>
    )
}
export const time = (value: number) =>
  new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
