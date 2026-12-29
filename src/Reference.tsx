import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { Modal } from './ui'
import { pick } from './native'
import { openReference, referenceRange } from './files'
import type { SelectionFile } from './files'
import type { Attachment } from './types'
export function ReferenceDialog({
  projectPath,
  onClose,
  onAdd,
}: {
  projectPath?: { path: string; root: string }
  onClose: () => void
  onAdd: (attachment: Attachment) => void
}) {
  const [file, setFile] = useState<SelectionFile>()
  const [error, setError] = useState('')
  const [lo, setLo] = useState('')
  const [hi, setHi] = useState('')
  const [index, setIndex] = useState(0)
  const selectSheet = (doc: SelectionFile, i: number) => {
    const sheet = doc.sheets[i]
    setIndex(i)
    setLo(String(sheet.first))
    setHi(String(sheet.first + sheet.lines.length - 1))
  }
  useEffect(() => {
    const open = async () => {
      const path = projectPath?.path ?? (isTauri() ? await pick('reference') : null)
      if (!path) {
        onClose()
        return
      }
      const doc = await openReference(path, projectPath?.root ?? null)
      selectSheet(doc, 0)
      setFile(doc)
    }
    void open().catch((e) => setError(String(e).replace(/^Error: /, '')))
  }, [])
  const sheet = file?.sheets[index]
  const last = sheet && sheet.first + sheet.lines.length - 1
  const selection = file && referenceRange(file, index, Number(lo), Number(hi))
  return (
    <Modal title="引用文件" onClose={onClose} cls="reference">
      <div className="dialog-body">
        {error ? (
          <p className="warning">{error}</p>
        ) : !file || !sheet ? (
          '正在读取…'
        ) : (
          <>
            <strong>{file.name}</strong>
            {sheet.name && (
              <div className="row ranges">
                <select
                  className="grow"
                  aria-label="工作表"
                  value={sheet.name}
                  title={sheet.name}
                  onChange={(e) => selectSheet(file, e.target.selectedIndex)}
                >
                  {file.sheets.map(({ name }) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="row ranges">
              <input
                className="grow"
                type="number"
                min={sheet.first}
                max={last}
                aria-label="起始"
                value={lo}
                onChange={(e) => setLo(e.target.value)}
              />
              至
              <input
                className="grow"
                type="number"
                min={sheet.first}
                max={last}
                aria-label="结束"
                value={hi}
                onChange={(e) => setHi(e.target.value)}
              />
              <small>
                {sheet.name ? '可选 ' + sheet.first + '–' + last : '共 ' + sheet.lines.length} {file.unit}
              </small>
            </div>
            {/\.(csv|tsv|xlsx)$/i.test(file.name) && Number(lo) > sheet.first && (
              <p className="clamp">首行参考（未引用）　{sheet.lines[0]}</p>
            )}
            {selection?.content && <pre>{selection.content}</pre>}
            {selection?.error && <p className="warning">{selection.error}</p>}
          </>
        )}
      </div>
      <div className="dialog-actions">
        <button
          className="primary"
          disabled={!selection?.attachment}
          onClick={() => {
            if (selection?.attachment) onAdd(selection.attachment)
            onClose()
          }}
        >
          引用
        </button>
        <button onClick={onClose}>取消</button>
      </div>
    </Modal>
  )
}
