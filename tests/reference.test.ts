import { describe, expect, it, vi } from 'vitest'
import { Assistant } from '../src/assistant'
import { Session } from '../src/session'
import { openReference, referenceRange } from '../src/files'
import { readFile, request } from '../src/native'

vi.mock('../src/native', () => ({ readFile: vi.fn(), request: vi.fn() }))

const sheets = [
  { name: 'Results', first: 5, lines: ['Header', 'PUBLIC_METHOD', '\t', '  ', '', 'PRIVATE_NOTE'] },
  { name: '2', first: 47, lines: ['名称\t人数', '重看\t47'] },
]

async function workbook() {
  vi.mocked(readFile).mockResolvedValueOnce(JSON.stringify(sheets))
  return openReference('sample.xlsx', null)
}

describe('Reference ranges', () => {
  it('keeps Excel coordinates, sheet order and only the selected text', async () => {
    const file = await workbook()
    expect(file.sheets[0].first).toBe(5)
    const selected = referenceRange(file, 0, 6, 6)
    expect(selected.attachment).toEqual({
      name: 'sample.xlsx',
      range: 'Results · 第 6 行',
      content: '6  PUBLIC_METHOD',
    })
    expect(selected.content).toBe(selected.attachment?.content)
    expect(referenceRange(file, 0, 10, 10).content).toBe('10  PRIVATE_NOTE')
    expect(referenceRange(file, 1, 47, 48).attachment).toEqual({
      name: 'sample.xlsx',
      range: '2 · 第 47–48 行',
      content: '47  名称\t人数\n48  重看\t47',
    })
  })

  it('confirms and sends the selected Excel row, then stores its coordinates without the data', async () => {
    const s = new Session()
    s.settings.profiles = [
      { id: 'mock', name: '测试', model: 'local', url: 'http://127.0.0.1/v1', stream: false, models: [] },
    ]
    s.settings.active = 'mock'
    s.updateReview = vi.fn()
    s.hideFloat = vi.fn()
    const ai = new Assistant(s)
    ai.message = '核对材料'
    ai.files = [referenceRange(await workbook(), 0, 6, 6).attachment!]
    vi.mocked(request).mockResolvedValueOnce('已核对')
    const sending = ai.chatSend()
    const source = 'sample.xlsx · Results · 第 6 行'
    expect(s.dialog?.body).toContain(source)
    expect(s.dialog?.detail).toContain(source + '\n6  PUBLIC_METHOD')
    expect(s.dialog?.detail).not.toMatch(/PRIVATE_NOTE|Header/)
    s.dialog!.resolve('发送')
    await sending
    const payload = JSON.parse(vi.mocked(request).mock.lastCall![3]!.at(-1)!.content)
    expect(payload.sources).toEqual([
      { name: 'sample.xlsx', range: 'Results · 第 6 行', content: '6  PUBLIC_METHOD' },
    ])
    expect(ai.chat?.messages[0].sources).toEqual([source])
    expect(JSON.stringify(s.review)).not.toMatch(/PUBLIC_METHOD|PRIVATE_NOTE|Header/)
  })

  it('rejects blank, reversed, fractional or out-of-sheet ranges', async () => {
    const file = await workbook()
    for (const [lo, hi] of [
      [7, 9],
      [6, 5],
      [5.5, 6],
      [5, 6.5],
      [1, 6],
      [10, 11],
    ]) {
      const result = referenceRange(file, 0, lo, hi)
      expect(result.attachment).toBeUndefined()
      expect(result.error).toBeTruthy()
      expect(result.content).toBe('')
    }
    expect(referenceRange(file, 0, 6, 10).content).toContain('\n10  PRIVATE_NOTE')
  })

  it('preserves text and PDF numbering, without auto-including the header', async () => {
    vi.mocked(readFile).mockResolvedValueOnce('\uFEFFgroup,n\r\nA,15\r\nB,10')
    const csv = await openReference('results.csv', null)
    expect(referenceRange(csv, 0, 2, 2).attachment).toEqual({
      name: 'results.csv',
      range: '第 2 行',
      content: '2  A,15',
    })
    const pages = { name: 'study.pdf', unit: '页' as const, sheets: [{ first: 1, lines: ['one', 'two'] }] }
    expect(referenceRange(pages, 0, 2, 2).attachment?.content).toBe('第 2 页\ntwo')
  })

  it('does not attach a truncated selection', async () => {
    vi.mocked(readFile).mockResolvedValueOnce('x'.repeat(20000))
    const text = await openReference('sample.md', null)
    const result = referenceRange(text, 0, 1, 1)
    expect(result.content).toHaveLength(20000)
    expect(result.attachment).toBeUndefined()
    expect(result.error).toContain('20,000')
  })
})
