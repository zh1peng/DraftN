import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function narrow(page) {
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 720,
    height: 490,
    deviceScaleFactor: 1,
    mobile: false,
  })
  return async () => {
    await client.send('Emulation.clearDeviceMetricsOverride')
    await client.detach()
  }
}

export async function checkNotes(page, line) {
  const key = (k) => page.keyboard.press(k)
  await key('Control+n')
  await button(page, '试写示例').click()
  await page.locator('.paper-table').first().waitFor()
  await page.locator('.formula.display').first().waitFor()
  await key('Control+n')
  await button(page, '放弃修改').click()
  await button(page, '试写示例').waitFor()
  await page.locator('.cm-content').focus()
  await page.keyboard.insertText('观看次数由参与者自行选择。两位评分者独立记录每位参与者回忆的细节。')
  assert.equal(await button(page, '试写示例').count(), 0)
  await page.evaluate(() => {
    const s = window.testSession
    for (const [word, text] of [
      ['观看次数', '分组方式？'],
      ['参与者回忆', '怎样计分？'],
    ]) {
      const from = s.text.indexOf(word)
      s.addThread({ from, to: from + word.length }, text)
    }
  })
  const group = button(page, '查看本行 2 条批注')
  await group.focus()
  await key('Enter')
  await page.locator('.line-notes .card-text button:focus').waitFor()
  await key('Tab')
  await key('Enter')
  await page.locator('.thread').getByText('怎样计分？').waitFor()
  await key('Escape')
  await group.focus()
  await key('Space')
  await page.locator('.line-notes').getByText('分组方式？').waitFor()
  await key('Escape')
  assert.ok(await group.evaluate((el) => el === document.activeElement))
  const restore = await narrow(page)
  await button(page, 'AI 对话').click()
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.annotation')).filter(
        (el) => getComputedStyle(el).visibility === 'visible',
      ).length === 2,
  )
  await page.evaluate(() => {
    const s = window.testSession
    s.view.focus()
    s.view.dispatch({ selection: { anchor: 0, head: 4 } })
    s.selected()
  })
  await button(page, '更多格式').click()
  await page.waitForFunction(() => {
    const box = document.querySelector('.float')?.getBoundingClientRect()
    return (
      box &&
      box.right <= document.querySelector('.panel').getBoundingClientRect().left &&
      box.top > 48 &&
      box.bottom < innerHeight - 32
    )
  })
  await key('Escape')
  await button(page, '设置').click()
  assert.ok(await page.locator('dialog').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  await key('Escape')
  await button(page, '收起对话').click()
  await restore()
  await group.click()
  await page.locator('.line-notes .card-text button').first().click()
  await page.locator('.thread').getByText('分组方式？').waitFor()
  await key('Escape')
  await key('Control+n')
  await button(page, '放弃修改').click()
  await button(page, '试写示例').waitFor()
  line('R11: example, keyboard and mouse notes, regroup on wrap, compact menus and settings at 720x490')
}

export async function checkChat(page, line) {
  const restore = await narrow(page)
  await page.evaluate(() => {
    const ai = window.testAI
    ai.newChat()
    ai.open()
  })
  const key = (k) => page.keyboard.press(k)
  for (const selector of ['.scope-line button', '.compose-tools .model', '.history-button']) {
    const opener = page.locator(selector).first()
    await opener.focus()
    await key('Enter')
    await page.locator('.chat [role=menu] button:focus').waitFor()
    const first = await page.evaluate(() => document.activeElement.innerText)
    await key('ArrowDown')
    assert.notEqual(await page.evaluate(() => document.activeElement.innerText), first)
    await key('ArrowUp')
    assert.equal(await page.evaluate(() => document.activeElement.innerText), first)
    await key('Escape')
    assert.ok(await opener.evaluate((el) => el === document.activeElement))
  }
  await page.locator('.scope-line button').first().focus()
  await key('Enter')
  await key('ArrowDown')
  await key('Enter')
  assert.equal(await page.evaluate(() => window.testAI.scope), 'document')
  await button(page, '新对话').click()
  assert.equal(await page.evaluate(() => window.testAI.scope), 'none')
  line('R15: menus focus the current option, arrows move, Enter selects, Escape returns to trigger')
  await button(page, '学术润色').click()
  await button(page, '选取文字').waitFor()
  assert.ok(await button(page, '发送').isDisabled())
  await page.evaluate(() => {
    const s = window.testSession
    const from = s.text.indexOf('$p=')
    if (from < 0) throw Error('Expected an inline equation')
    window.testAI.select({ from, to: s.text.indexOf('$', from + 1) + 1 })
  })
  assert.ok(await button(page, '发送').isDisabled())
  await button(page, '全文').click()
  assert.ok(await button(page, '发送').isEnabled())
  await button(page, '新对话').click()
  line(
    'R14: no automatic upload, missing or equation-only selection blocks polishing until a valid scope is chosen',
  )
  await page.evaluate(() => {
    const ai = window.testAI
    ai.files = ['初稿', '复核', '终稿'].map((label, i) => ({
      name: '电影重看研究参与者评分记录-' + label + '.xlsx',
      range: '样本量 · 第 ' + (i + 4) + '–' + (i + 9) + ' 行',
      content: '原始记录 ' + (i + 1),
    }))
    window.testSession.update()
  })
  await page.locator('#question').fill('核对这三份研究记录中的人数。\n请保留原始的限定语。\n分开列出差异。')
  await button(page, '另 2 份').click()
  assert.equal(await page.locator('.chips .attachment').count(), 3)
  assert.ok(await page.locator('.chips').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.locator('.attachment button').first().click()
  await page.locator('dialog').getByText('原始记录 1').waitFor()
  await key('Escape')
  assert.equal(await page.evaluate(() => window.testAI.files.length), 3)
  await page.locator('.attachment button[aria-label^="移除"]').nth(1).click()
  assert.deepEqual(await page.evaluate(() => window.testAI.files.map((f) => f.content)), [
    '原始记录 1',
    '原始记录 3',
  ])
  await page.evaluate(() => {
    window.testAI.files = []
    window.testSession.update()
  })
  await page.locator('#question').fill('')
  await restore()
  line('R12: three similarly named workbooks fit the narrow composer, name previews and only X removes')
}

export async function checkReading(page) {
  await page.locator('#question').fill('请展开讨论')
  await button(page, '发送').click()
  const chat = page.locator('.conversation')
  await page.waitForFunction(() => document.querySelector('.conversation').scrollTop > 300)
  await chat.evaluate((el) => {
    el.scrollTop = 0
  })
  await delay(420)
  assert.ok(await page.evaluate(() => window.testAI.job !== null))
  assert.ok(await chat.evaluate((el) => el.scrollTop < 2), 'Reading earlier text should pause following')
  await chat.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await page.waitForFunction(() => !window.testAI.job)
  await page.waitForFunction(() => {
    const el = document.querySelector('.conversation')
    return el.scrollHeight - el.scrollTop - el.clientHeight < 4
  })
  await button(page, '收起对话').click()
}
