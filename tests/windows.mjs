import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { checkSafety, openWindow, state as readState } from './windows-safety.mjs'
import { checkChat, checkNotes, checkReading } from './windows-workflows.mjs'
import { createServer as vite } from 'vite'

// Each run owns its debug profiles, sample files and loopback service.
if (process.platform !== 'win32') throw Error('Run the desktop test on Windows with WebView2.')
const home = await fs.mkdtemp(path.join(tmpdir(), 'draftn-test-'))
const file = path.join(home, '新稿 ABC.md')
const newline = '\r\n'
const initial = [
  '\uFEFF---',
  'title: Test',
  '---',
  '',
  '# Memory study',
  '',
  'First remembered section. [@Key]',
  '',
  '## Results',
  '',
  'Our subjects remembered more.',
  '',
  'The protected value is $p=0.04$.',
  '',
  '| Input | n |',
  '|:---|---:|',
  '| Control | 22 |',
  '',
  '$$',
  '\\Delta = 2',
  '$$',
  '',
  '[^1]: text',
  '',
].join(newline)
await fs.writeFile(file, initial)
let mode = 'normal',
  attempt = 0
const calls = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const args = JSON.parse(body || '{}')
  calls.push({ path: req.url, body: args })
  if (!req.headers.authorization?.startsWith('Bearer fixture-')) {
    res.writeHead(401)
    res.end()
    return
  }
  if (req.url.endsWith('/models')) {
    if (mode === 'list-failed') {
      res.writeHead(404)
      res.end()
      return
    }
    if (mode === 'list-delay') await delay(1600)
    res.end(JSON.stringify({ data: [{ id: 'local-editor' }, { id: 'alt' }] }))
    return
  }
  const msg = args.messages.at(-1).content
  if (mode === 'limited') {
    res.writeHead(429)
    res.end()
    return
  }
  if (args.tools) {
    const read = args.messages.at(-1).role !== 'tool'
    const fn = read
      ? { name: 'read_reference', arguments: JSON.stringify({ index: mode === 'deny' ? 9 : 0 }) }
      : {
          name: 'submit_review',
          arguments: JSON.stringify({
            items: [{ id: 'p1', original: 'External', reason: '确认补充证据。' }],
          }),
        }
    res.end(
      JSON.stringify({
        choices: [
          { message: { role: 'assistant', tool_calls: [{ id: 'read1', type: 'function', function: fn }] } },
        ],
      }),
    )
    return
  }
  if (mode === 'delay' || (mode === 'partial' && ++attempt === 2)) await delay(1400)
  if (res.destroyed) return
  const data = msg.startsWith('{') ? JSON.parse(msg) : {}
  const target = data.targets?.find((t) => t.text.includes('remembered'))
  const english = args.messages[0].content.includes('English')
  const reply = english ? 'Consider self-selection.' : '请注意自选偏差。'
  let result = data.targets
    ? JSON.stringify({
        items: target
          ? [
              {
                id: target.id,
                original: mode === 'outside' ? 'out of scope' : 'remembered',
                replacement: data.avoid ? 'retrieved' : 'recalled',
                kind: '用词',
                reason: reply,
                type: 'edit',
              },
            ]
          : [],
      })
    : reply
  if (mode === 'malformed') result = 'not-json'
  if (!args.stream) {
    res.end(JSON.stringify({ choices: [{ message: { content: result } }] }))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const chunks =
    mode === 'reading'
      ? Array.from({ length: 36 }, (_, i) => '第 ' + (i + 1) + ' 段。参与者可以自行选择观看次数。\n\n')
      : result.match(/.{1,10}/gu)
  for (const chunk of chunks) {
    if (mode === 'reading') await delay(70)
    if (res.destroyed) return
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: chunk } }] }) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/v1'
let web, page, dialog, terminate
const errors = []
const line = (label) => console.log('PASS  ' + label)
async function launch() {
  const app = await openWindow(home, file, errors)
  page = app.page
  terminate = app.terminate
  dialog = page.locator('dialog[open]').last()
}
try {
  if (!process.env.DRAFTN_USE_DEV_SERVER) {
    web = await vite({ server: { host: '127.0.0.1', port: 1420, strictPort: true, watch: null, hmr: false } })
    await web.listen()
  }
  await checkSafety(home, errors, line)
  await launch()
  const wait = async () => {
    await page.locator('.title').filter({ hasText: '新稿 ABC.md' }).waitFor()
  }
  const btn = (label, root = page) => root.getByRole('button', { name: label, exact: true }).first()
  const click = (label, root) => btn(label, root).click()
  const key = (k) => page.keyboard.press(k)
  const state = () => readState(page)
  const choose = async (word, last = true) => {
    await page.evaluate(
      ([word, last]) => {
        const s = window.testSession
        const from = last ? s.text.lastIndexOf(word) : s.text.indexOf(word)
        if (from < 0) throw Error('Missing word ' + word)
        s.view.dispatch({ selection: { anchor: from, head: from + word.length }, scrollIntoView: true })
        s.selected()
      },
      [word, last],
    )
    await page.locator('.choices').waitFor()
  }
  const idle = async () => page.waitForFunction(() => !window.testAI.job)
  await wait()
  await state()
  const client = await page.context().newCDPSession(page)
  await page.locator('.formula.display').waitFor()
  const original = await state()
  for (const raw of [false, true]) {
    if (raw) await key('Control+Shift+Slash')
    for (const lines of [0, 1, 3]) {
      await page.locator('.cm-line').filter({ hasText: 'Our subjects' }).first().click()
      await key('Home')
      if (lines) await key('Shift+End')
      for (let i = 1; i < lines; i++) await key('Shift+ArrowDown')
      await key('Control+Shift+k')
      assert.equal(await state(), original, 'The AI shortcut must never delete the selected lines')
      await page.locator('#question').waitFor()
      if (lines) await page.locator('.composer blockquote').filter({ hasText: 'Our subjects' }).waitFor()
      await key('Control+Shift+k')
      if (lines) {
        await key('Control+m')
        await page.locator('.reply-box textarea:focus').waitFor()
        await key('Escape')
        assert.ok(await page.evaluate(() => window.testSession.view.hasFocus))
      }
      assert.equal(await state(), original)
      assert.equal(await page.evaluate(() => window.testSession.dirty), false)
    }
    if (raw) await key('Control+Shift+Slash')
  }
  await page.locator('.md-h2').click()
  line('R01: chat and annotation shortcuts preserve the document in both views')
  await choose('subjects')
  await click('更多格式')
  await click('二级标题')
  assert.ok((await state()).includes('## Our subjects'))
  await click('章节目录')
  await page.locator('.outline button').filter({ hasText: 'Our subjects' }).click()
  assert.equal(
    await page.evaluate(() => window.testSession.selection.head),
    (await state()).indexOf('## Our subjects'),
  )
  await key('Control+z')
  assert.equal(await state(), original)
  await click('章节目录')
  await key('Escape')
  assert.equal(await page.locator('.title').evaluate((el) => el === document.activeElement), true)
  line('R13: heading level applies to the whole line, section picker navigates, single undo restores text')
  await checkNotes(page, line)
  await page.evaluate((file) => window.testSession.open(file), file)
  await wait()
  await page.locator('.paper-table').hover()
  const raw = await page.locator('.table-source').boundingBox()
  const header = await page.locator('th').last().boundingBox()
  assert.ok(
    raw.y + raw.height <= header.y || raw.x >= header.x + header.width,
    'Table control covers the header',
  )
  await page.locator('.md-h2').click()
  await key('Control+Shift+Slash')
  await page.locator('.source-mode').waitFor()
  await key('Control+Shift+Slash')
  await page.locator('.formula.display').waitFor()
  assert.equal(await page.locator('td').first().textContent(), 'Control')
  await page.locator('td').first().click()
  await key('End')
  await page.keyboard.insertText(' group')
  await page.locator('.formula.display').click()
  await page.keyboard.insertText('x^2')
  await page.locator('.md-h2').click()
  assert.ok(await page.evaluate(() => window.testSession.dirty))
  await key('Control+s')
  await page.waitForFunction(() => !window.testSession.dirty)
  const edited = initial.replace('Control |', 'Control group |').replace('\\Delta = 2', 'x^2')
  assert.equal(await fs.readFile(file, 'utf8'), edited)
  line('T02/T17: byte-preserving table and math edits, BOM, CRLF, front matter, footnotes')
  await key('Control+End')
  for (const text of ['zh', 'zhong', '中文'])
    await client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  await client.send('Input.insertText', { text: '中文，English.' })
  assert.ok((await state()).endsWith('中文，English.'))
  await key('Control+z')
  assert.ok(!(await state()).includes('中文'))
  await key('Control+y')
  await delay(850)
  assert.equal(await fs.readFile(file, 'utf8'), edited)
  await terminate()
  await delay(450)
  await launch()
  await click('恢复草稿')
  await page.locator('.cm-line').filter({ hasText: '中文，English.' }).waitFor()
  assert.ok((await state()).endsWith('中文，English.'))
  await key('Control+s')
  await delay(320)
  assert.equal(await fs.readFile(file, 'utf8'), edited + '中文，English.')
  line('T01/T19: WebView2 composition, undo, redo, kill process, relaunch, restore and explicit save')
  await choose('remembered')
  await click('批注', page.locator('.choices'))
  await page.locator('.reply-box textarea').fill('原文的第二处')
  await page.locator('.md-h2').click()
  await choose('remembered')
  await click('批注', page.locator('.choices'))
  assert.equal(await page.locator('.reply-box textarea').inputValue(), '原文的第二处')
  await click('保存批注')
  await key('Escape')
  await page.evaluate(() => {
    const s = window.testSession
    s.view.dispatch({ changes: { from: s.text.indexOf('# Memory study'), insert: 'Intro\n\n' } })
  })
  await key('Control+s')
  await delay(500)
  await page.reload()
  await wait()
  await state()
  assert.equal(
    await page.evaluate(() => window.testSession.review.threads[0].anchor.from),
    (await state()).lastIndexOf('remembered'),
  )
  assert.equal(calls.length, 0)
  line('T03/T05: second repeated phrase, reload, no requests while editing')
  await click('设置')
  await click('自定义')
  await page.getByPlaceholder('服务名称').fill('本机测试')
  await page.getByPlaceholder('https://…/v1').fill(base)
  await page.getByPlaceholder('输入密钥').fill('fixture-' + crypto.randomUUID())
  await click('获取模型列表')
  await click('local-editor')
  await click('测试连接')
  await page.getByText('连接成功').waitFor()
  await page.getByLabel('选段润色时参考邻段').uncheck()
  await click('保存设置')
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal(calls.length, 2)
  assert.equal(JSON.stringify(calls).includes('remembered'), false)
  await page.reload()
  await wait()
  await state()
  assert.equal(await page.evaluate(() => window.testSession.profile.model), 'local-editor')
  line('T11/T15: model discovery, probe without manuscript, profile survives reload')
  await choose('remembered')
  await click('润色')
  await click('发送', dialog)
  await idle()
  const data = JSON.parse(calls.at(-1).body.messages.at(-1).content)
  assert.equal(data.targets[0].text, 'remembered')
  assert.equal(data.context, undefined)
  await click('下一条建议')
  await click('接受')
  assert.match(await state(), /subjects recalled/)
  await key('Control+z')
  assert.match(await state(), /subjects remembered/)
  await click('下一条建议')
  await click('换一个')
  await page.getByText('retrieved', { exact: true }).waitFor()
  const count = calls.length
  await click('忽略')
  assert.equal(calls.length, count)
  line('T05/T06: selected text only, review, accept, undo, alternate and ignore')
  await page.locator('.annotation').first().click()
  const field = page.locator('.reply-box textarea')
  await field.fill('请核对方法')
  await page.locator('.md-h2').click()
  await page.locator('.annotation').first().click()
  assert.equal(await field.inputValue(), '请核对方法')
  await click('请 AI 回复')
  await click('取消', dialog)
  assert.equal(await field.inputValue(), '请核对方法')
  await click('请 AI 回复')
  await click('发送', dialog)
  await idle()
  assert.equal(await page.locator('.messages article').count(), 3)
  await field.fill('请保留观察性限定语')
  await click('提出修订')
  await click('发送', dialog)
  await idle()
  assert.equal(await page.evaluate(() => window.testSession.pending.length), 1)
  await click('下一条建议')
  await click('换一个')
  await click('发送', dialog)
  await idle()
  const alternate = JSON.parse(calls.at(-1).body.messages.at(-1).content)
  assert.equal(alternate.instruction, '请保留观察性限定语')
  assert.match(alternate.discussion, /请核对方法/)
  assert.equal(alternate.avoid, 'recalled')
  await click('原批注')
  assert.equal(await page.locator('.messages article').count(), 4)
  line('R09: alternatives keep the author request and link back to the original discussion')
  await click('解决')
  await click('批注')
  await page.getByText(/^已解决 1/).click()
  await click('重新打开')
  await click('收起批注')
  line('T04/T09: reply cancellation, reply history, revision, resolve and reopen')
  await click('下一条建议')
  await click('忽略')
  await click('AI 对话')
  await page.locator('#question').fill('/')
  assert.ok(await btn('发送').isDisabled())
  await key('Escape')
  await page.locator('#question').fill('Discuss the design')
  await click('发送')
  await click('发送', dialog)
  await idle()
  await page.locator('.assistant .content').filter({ hasText: '自选偏差' }).waitFor()
  await click('新对话')
  await page.locator('#question').fill('Save this draft')
  await click('收起对话')
  await choose('subjects')
  await click('AI 对话')
  assert.equal(
    await page.evaluate(() => window.testAI.scope),
    'none',
    'Reopening a draft must not silently quote another passage',
  )
  assert.equal(await page.locator('#question').inputValue(), 'Save this draft')
  assert.equal(await page.locator('.conversation article').count(), 0)
  await click('对话历史')
  await page.locator('.chat-history button').filter({ hasText: 'Discuss the design' }).click()
  assert.equal(await page.locator('#question').inputValue(), '')
  await page.locator('#question').fill('Another question')
  await click('对话历史')
  await page.locator('.chat-history button').filter({ hasText: 'Discuss the design' }).click()
  assert.equal(await page.locator('#question').inputValue(), 'Another question')
  await page.locator('#question').fill('')
  await click('对话历史')
  await page.locator('.chat-history button').filter({ hasText: 'Save this draft' }).click()
  assert.equal(await page.locator('#question').inputValue(), 'Save this draft')
  await key('Control+n')
  await click('返回稿件', dialog)
  assert.equal(await page.locator('#question').inputValue(), 'Save this draft')
  await page.locator('#question').fill('')
  line('R07: unsent annotations, replies and questions survive lookup, dismissal and conversation changes')
  await click('收起对话')
  line('T10/T11: picker guards, blank chat isolation, streaming, chat draft')
  mode = 'limited'
  await page.evaluate(() => {
    const s = window.testSession,
      ai = window.testAI
    const from = s.text.indexOf('remembered')
    ai.newChat()
    ai.files = [{ name: 'study.xlsx', range: 'Results · 第 6 行', content: '6  PUBLIC_METHOD' }]
    ai.open({ from, to: from + 10 })
  })
  await page.locator('#question').fill('请核对原始方法')
  await click('发送')
  await dialog
    .getByText(/study.xlsx.*第 6 行/)
    .first()
    .waitFor()
  await click('发送', dialog)
  await idle()
  const failed = calls.length
  await click('新对话')
  await page.evaluate(() => {
    const s = window.testSession
    const from = s.text.indexOf('remembered')
    s.view.dispatch({ changes: { from, to: from + 10, insert: 'other factors' } })
  })
  assert.equal(await page.getByRole('button', { name: /重试/ }).count(), 0)
  await click('对话历史')
  await page.locator('.chat-history button').filter({ hasText: '请核对原始方法' }).click()
  await click('重试', page.locator('.conversation'))
  await dialog.getByText(/PUBLIC_METHOD/).waitFor()
  await click('取消', dialog)
  assert.equal(calls.length, failed)
  mode = 'normal'
  await click('重试', page.locator('.conversation'))
  await click('重发', dialog)
  await idle()
  assert.equal(calls.length, failed + 1)
  assert.deepEqual(calls.at(-1).body, calls.at(-2).body)
  await click('收起对话')
  await page.evaluate(() => window.testSession.view.focus())
  await key('Control+z')
  assert.doesNotMatch(await state(), /other factors/)
  line('R06: retry belongs to the failed chat and requires review of the original selection and sources')
  const beforeMenus = calls.length
  await checkChat(page, line)
  assert.equal(calls.length, beforeMenus)
  mode = 'reading'
  await checkReading(page)
  line('R10: streaming pauses autoscroll while reading and follows after returning to the bottom')
  for (mode of ['outside', 'limited', 'malformed']) {
    const n = calls.length
    await choose('remembered')
    await click('润色')
    await idle()
    assert.equal(await page.evaluate(() => window.testSession.pending.length), 0)
    assert.equal(calls.length, n + 1)
  }
  mode = 'delay'
  await choose('remembered')
  await click('润色')
  await page.evaluate(() => {
    const s = window.testSession
    const at = s.text.lastIndexOf('remembered')
    s.view.dispatch({ changes: { from: at, to: at + 10, insert: 'edited' } })
  })
  await idle()
  assert.equal(await page.evaluate(() => window.testSession.pending.length), 0)
  await key('Control+s')
  await delay(420)
  line('T08/T13/T14: invalid ranges, rate limiting, malformed and late responses')
  const current = await fs.readFile(file, 'utf8')
  await page.evaluate(() => window.testSession.view.dispatch({ changes: { from: 0, insert: 'Local\n' } }))
  await fs.writeFile(file, current + 'External')
  await key('Control+s')
  await page.getByText('磁盘上的稿件已更改').waitFor()
  await click('取消', dialog)
  assert.ok((await state()).startsWith('Local'))
  assert.equal(await fs.readFile(file, 'utf8'), current + 'External')
  await click('文件已变更')
  await click('重新载入', dialog)
  await click('放弃并载入', dialog)
  await page.waitForFunction(() => window.testSession.text.endsWith('External'))
  line('T12: concurrent disk edit preserved')
  await click('设置')
  await page.locator('.advanced summary').click()
  await page.getByLabel('工具审阅').check()
  await page.getByLabel('AI 回复语言').selectOption('English')
  await click('保存设置')
  await page.locator('dialog').waitFor({ state: 'hidden' })
  const reviewTool = async () => {
    await page.evaluate(() => {
      const s = window.testSession,
        ai = window.testAI
      const from = s.text.lastIndexOf('External')
      ai.newChat()
      ai.open({ from, to: from + 8 })
      ai.skill = 'review'
      ai.files = [{ name: 'evidence.md', content: 'ONLY_AUTHORIZED_MARKER', range: '第 2 行' }]
      s.update()
    })
    await click('发送')
    await click('发送', dialog)
    await idle()
    await click('收起对话')
  }
  mode = 'deny'
  await reviewTool()
  assert.ok(await page.evaluate(() => window.testAI.progress.includes('授权')))
  mode = 'normal'
  await reviewTool()
  assert.equal(
    calls.at(-2).body.messages.some((m) => m.content?.includes('ONLY_AUTHORIZED_MARKER')),
    false,
  )
  assert.ok(calls.at(-1).body.messages.at(-1).content.includes('ONLY_AUTHORIZED_MARKER'))
  assert.equal(calls.at(-1).body.messages.at(-1).role, 'tool')
  assert.equal(await page.evaluate(() => window.testSession.review.threads.at(-1).anchor.quote), 'External')
  line('T09/T10/T14: scoped tool retrieval, rejection of invalid indices, checked note')
  mode = 'normal'
  for (const name of ['Kimi', 'Gemini', 'Qwen', 'OpenAI']) {
    await click('设置')
    await click('新增服务')
    await click(name)
    assert.ok((await page.getByLabel('API 地址').inputValue()).startsWith('https://'))
    await page.getByLabel('API 地址').fill(base + '/' + name + '/chat/completions/')
    await page.getByPlaceholder('输入密钥').fill('fixture-' + crypto.randomUUID())
    await page.locator('.advanced summary').click()
    await page.getByLabel('流式响应').uncheck()
    await page.getByLabel('模型名称', { exact: true }).first().fill('alt')
    await click('保存设置')
    await page.locator('dialog').waitFor({ state: 'hidden' })
  }
  await terminate()
  await delay(500)
  await launch()
  await wait()
  await state()
  const profiles = await page.evaluate(() => window.testSession.settings.profiles)
  assert.equal(profiles.length, 5)
  await click('设置')
  for (const item of profiles.slice(1)) {
    await page.getByLabel('已保存的服务').selectOption(item.id)
    await click('获取模型列表')
    await page.getByText('已获取 2 个模型').waitFor()
    await click('alt', dialog)
    await click('测试连接')
    await page.getByText('连接成功').waitFor()
    assert.ok(calls.at(-1).path.endsWith('/' + item.name + '/chat/completions'))
    assert.deepEqual(calls.at(-1).body.messages, [{ role: 'user', content: 'Reply only with OK.' }])
  }
  mode = 'list-delay'
  await click('获取模型列表')
  await click('取消请求')
  mode = 'list-failed'
  await click('获取模型列表')
  await page.getByText(/可手动填写模型名/).waitFor()
  await page.getByLabel('模型名称', { exact: true }).first().fill('manual-editor')
  await delay(1650)
  assert.equal(await page.getByLabel('模型名称', { exact: true }).first().inputValue(), 'manual-editor')
  await click('取消', dialog)
  mode = 'normal'
  line(
    'T15: relaunch, four simulated services, credential isolation, discovery, cancellation, failure and manual fallback',
  )
  await click('AI 对话')
  await page.locator('#question').fill('New discussion')
  await click('发送')
  await click('新对话并发送', dialog)
  await idle()
  assert.equal(calls.at(-1).body.messages.length, 2)
  assert.equal(calls.at(-1).body.model, 'alt')
  assert.ok(calls.at(-1).path.startsWith('/v1/OpenAI/'))
  assert.ok((await page.locator('.conversation').innerText()).includes('Consider self-selection'))
  assert.equal((await fs.readFile(path.join(home, 'project.db'))).includes('fixture-'), false)
  await click('收起对话')
  line('T11/T16/T20: manual model selection, new chat and English response preference')
  await choose('remembered')
  await click('润色')
  await click('发送', dialog)
  await idle()
  await click('下一条建议')
  await page.getByText('Consider self-selection.', { exact: true }).waitFor()
  await click('接受')
  await delay(560)
  await key('Control+n')
  await click('放弃修改', dialog)
  await page.waitForFunction(() => !window.testSession.path)
  await page.evaluate(async (file) => window.testSession.open(file), file)
  await wait()
  assert.equal(await page.evaluate(() => window.testSession.pending.length), 1)
  await click('下一条建议')
  await click('忽略')
  line('T03/T06: discarding an accepted edit restores the saved suggestion')
  await page.evaluate(() => {
    const s = window.testSession
    const t = s.review.threads.at(-1)
    s.view.dispatch({ changes: { from: t.anchor.from, to: t.anchor.to, insert: '' } })
  })
  await click('批注')
  const lost = page.locator('.thread-list article').filter({ hasText: 'External' })
  await lost.getByText('待重新定位', { exact: true }).click()
  await page.locator('.lost-history').getByText('确认补充证据。').waitFor()
  await click('重新关联', lost)
  await choose('Memory study')
  await click('重新关联')
  assert.equal(await page.evaluate(() => window.testSession.review.threads.at(-1).original), 'External')
  assert.equal(
    await page.evaluate(() => window.testSession.review.threads.at(-1).anchor.quote),
    'Memory study',
  )
  await click('请 AI 回复')
  await click('发送', dialog)
  await idle()
  assert.ok((await page.locator('.messages').innerText()).includes('Consider self-selection.'))
  await key('Escape')
  line('T04/T20: lost thread, history, reattach without losing original, English thread reply')
  mode = 'partial'
  await page.evaluate(() => {
    const s = window.testSession
    const text = Array.from(
      { length: 8 },
      (_, i) => 'Paragraph ' + i + ' subjects remembered ' + 'a '.repeat(710),
    ).join('\n\n')
    s.view.dispatch({ changes: { from: 0, to: s.text.length, insert: text } })
  })
  await click('润色建议')
  await click('检查全文')
  await click('发送', dialog)
  await page.waitForFunction(() => window.testAI.job?.done > 0)
  await click('停止任务')
  const completed = await page.evaluate(() => window.testSession.pending.length)
  assert.ok(completed > 0)
  mode = 'normal'
  await click('重试剩余任务')
  await click('重发', dialog)
  await idle()
  await delay(1600)
  assert.equal(await page.evaluate(() => window.testSession.pending.length), 4)
  line('T07: long manuscript, interrupted batch, retry and delayed response excluded')
  const suggestions = await page.evaluate(() => {
    const s = window.testSession
    s.showMark('tip', s.pending[1].id, true)
    return s.pending.map((t) => t.id)
  })
  await click('忽略')
  await click('下一条建议')
  assert.equal(await page.evaluate(() => window.testSession.floating?.id), suggestions[2])
  await click('接受')
  await click('下一条建议')
  assert.equal(await page.evaluate(() => window.testSession.floating?.id), suggestions[3])
  await key('Escape')
  await page.evaluate(() => window.testSession.view.focus())
  await key('Control+z')
  assert.ok(await page.evaluate((id) => window.testSession.pending.some((t) => t.id === id), suggestions[2]))
  line('R08: continue to C and D after ignoring B and accepting C, undo reopens C')
  assert.deepEqual(errors, [])
  console.log('Windows smoke tests passed.')
} finally {
  if (page) {
    try {
      await page.evaluate(async () => {
        const s = window.testSession
        if (!s) return
        for (const profile of s.settings.profiles)
          if (profile.url.startsWith('http://127.0.0.1:'))
            await window.__TAURI_INTERNALS__.invoke('credential', { profile, key: null })
      })
    } catch (e) {
      console.warn('Could not remove temporary test credential', e.message)
    }
  }
  await terminate?.()
  await web?.close()
  server.close()
  if (home.startsWith(path.join(tmpdir(), 'draftn-test-')))
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 180 })
}
