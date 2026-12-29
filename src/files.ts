import { readFile } from './native'
import { fileName, uid } from './types'
import type { Skill } from './types'
export interface SelectionFile {
  name: string
  unit: '页' | '行'
  sheets: { name?: string; first: number; lines: string[] }[]
}
export async function openReference(path: string, project: string | null): Promise<SelectionFile> {
  const name = project ? path : fileName(path)
  const body = await readFile(path, project)
  if (/\.pdf$/i.test(name)) {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    const data = Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
    const task = pdfjs.getDocument({
      data,
      disableFontFace: true,
      useSystemFonts: true,
      isOffscreenCanvasSupported: false,
    })
    try {
      const pdf = await task.promise
      const pages = []
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i)
        const text = await page.getTextContent()
        pages.push(
          text.items
            .map((v) => ('str' in v ? v.str + (v.hasEOL ? '\n' : ' ') : ''))
            .join('')
            .trim(),
        )
        page.cleanup()
      }
      if (!pages.some(Boolean)) throw new Error('这份 PDF 没有可提取的文字，请使用文字版')
      return { name, sheets: [{ first: 1, lines: pages }], unit: '页' }
    } finally {
      await task.destroy()
    }
  }
  if (/\.xlsx$/i.test(name)) {
    return { name, sheets: JSON.parse(body), unit: '行' }
  }
  if (!body.trim()) throw new Error('所选文件没有可读取的文字')
  const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/)
  return { name, sheets: [{ first: 1, lines }], unit: '行' }
}

export function referenceRange(file: SelectionFile, index: number, lo: number, hi: number) {
  const { first, lines, name } = file.sheets[index]
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < first || hi < lo || hi >= first + lines.length)
    return { error: '请选择有效范围', content: '' }
  let content = ''
  let readable = false
  for (let n = lo; n <= hi; n++) {
    const text = lines[n - first]
    if (text.trim()) readable = true
    const label = file.unit === '页' ? '第 ' + n + ' 页\n' : n + '  '
    content += (n === lo ? '' : '\n') + label + text
    if (content.length > 20000)
      return { error: '引用超过 20,000 字符，请缩小范围', content: content.slice(0, 20000) }
  }
  if (!readable) return { error: '所选范围没有文字', content: '' }
  const range = (name ? name + ' · ' : '') + '第 ' + lo + (hi === lo ? '' : '–' + hi) + ' ' + file.unit
  return { content, attachment: { name: file.name, range, content } }
}

export function importSkill(content: string, path: string): Skill {
  const metadata = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  const info = metadata?.[1] ?? ''
  const read = (key: string) =>
    new RegExp('^' + key + ':\\s*(.+)$', 'm')
      .exec(info)?.[1]
      .trim()
      .replace(/^["']|["']$/g, '')
  const instructions = content.slice(metadata?.[0].length ?? 0).trim()
  if (!instructions) throw new Error('技能没有指令')
  const name = read('name') || instructions.match(/^#\s+(.+)/m)?.[1] || fileName(path).replace(/\.md$/i, '')
  return { id: uid(), name, description: read('description') || '本地技能', instructions, action: 'chat' }
}
