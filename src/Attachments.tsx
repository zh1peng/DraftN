import { useState } from 'react'
import { Paperclip, X } from 'lucide-react'
import { Icon, Modal } from './ui'
import type { Attachment } from './types'

export function Attachments({ files, onRemove }: { files: Attachment[]; onRemove: (i: number) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState<Attachment>()
  if (!files.length) return null
  return (
    <div className="chips">
      {(expanded ? files : files.slice(0, 1)).map((file, i) => {
        const label = [file.name, file.range].filter(Boolean).join(' · ')
        return (
          <div className="row" key={i}>
            <div className="row chip attachment">
              <button
                aria-label={'查看 · ' + label}
                aria-haspopup="dialog"
                title={'查看 · ' + label}
                onClick={() => setPreview(file)}
              >
                <Paperclip />
                <span className="truncate" dir="rtl">
                  <bdi dir="ltr">{file.name}</bdi>
                </span>
                {file.range && (
                  <span className="truncate file-range" dir="rtl">
                    <bdi dir="ltr">{file.range}</bdi>
                  </span>
                )}
              </button>
              <Icon icon={X} label={'移除 · ' + label} onClick={() => onRemove(i)} />
            </div>
            {i === 0 && files.length > 1 && (
              <button className="chip" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? '收起' : '另 ' + (files.length - 1) + ' 份'}
              </button>
            )}
          </div>
        )
      })}
      {preview && (
        <Modal title="查看引用" onClose={() => setPreview(undefined)}>
          <div className="dialog-body">
            <strong>{preview.name}</strong>
            {preview.range && <p>{preview.range}</p>}
            <pre>{preview.content}</pre>
          </div>
        </Modal>
      )}
    </div>
  )
}
