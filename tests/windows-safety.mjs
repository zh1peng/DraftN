import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

export async function openWindow(home, file, errors, profile = 'webview') {
  const finder = createServer()
  finder.listen(0, '127.0.0.1')
  await once(finder, 'listening')
  const port = finder.address().port
  finder.close()
  const child = spawn('src-tauri/target/debug/draftn.exe', [file], {
    windowsHide: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      DRAFTN_TEST_HOME: home,
      WEBVIEW2_USER_DATA_FOLDER: path.join(home, profile),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
    },
  })
  let browser
  async function terminate() {
    await browser?.close()
    if (child.exitCode === null) {
      child.kill()
      await Promise.race([once(child, 'exit'), delay(2300)])
    }
  }
  try {
    for (let i = 0; i < 100 && !browser; i++) {
      try {
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 500 })
      } catch {
        await delay(180)
      }
    }
    assert.ok(browser, 'Build the debug executable before running this test.')
    const page = browser.contexts()[0].pages()[0]
    page.setDefaultTimeout(6000)
    page.on('pageerror', (e) => errors.push(e.message))
    return { page, terminate }
  } catch (error) {
    await terminate()
    throw error
  }
}

export async function state(page) {
  return page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find((x) => x.name.includes('/src/app.ts')).name
    const { s, ai } = await import(url)
    window.testSession = s
    window.testAI = ai
    return s.text
  })
}

export async function checkSafety(root, errors, line) {
  const home = path.join(root, 'safety')
  await fs.mkdir(home)
  const file = path.join(home, '样本量.md')
  const table = ['组别 | 样本量', '--- | ---:', '重看 | 40', '初看 | 35']
  const bordered = table.map((r) => '| ' + r + ' |')
  const initial = [
    '# 统计',
    '',
    ...table,
    '',
    ...bordered,
    '',
    ...bordered.map((r) => '> ' + r),
    '',
    '检验结束。',
  ].join('\n')
  await fs.writeFile(file, initial)
  const session = async (profile, action) => {
    const { page, terminate } = await openWindow(home, file, errors, profile)
    try {
      await page.locator('.title').filter({ hasText: '样本量.md' }).waitFor()
      await state(page)
      await action(page)
    } finally {
      await terminate()
    }
  }
  const close = async (p) => {
    await p
      .getByRole('button', { name: '关闭窗口' })
      .click()
      .catch(() => {})
    if (!p.isClosed())
      await p.waitForEvent('close', { timeout: 5000 }).catch(async (error) => {
        console.error(
          'Close interrupted',
          await p
            .locator('dialog,.toast,.status')
            .allTextContents()
            .catch(() => []),
        )
        throw error
      })
  }
  const flush = async (p) => assert.ok(await p.evaluate(() => window.testSession.flush()))
  let expected = initial.replaceAll('40', '47').replaceAll('初看', '对照组')
  await session('main', async (p) => {
    for (const t of await p.locator('.paper-table').all()) {
      for (const [idx, value] of [
        [1, '47'],
        [2, '对照组'],
      ]) {
        const cell = t.locator('td').nth(idx)
        await cell.click()
        await p.keyboard.press('Control+a')
        assert.equal(await p.evaluate(() => getSelection().toString()), idx === 1 ? '40' : '初看')
        await p.keyboard.press('Backspace')
        await p.keyboard.insertText(value)
        assert.equal(await cell.innerText(), value)
        await p.keyboard.press('Control+z')
        assert.equal(await cell.evaluate((c) => c === document.activeElement), true)
        await p.keyboard.press('Control+y')
        assert.equal(await cell.innerText(), value)
      }
    }
    await p.locator('.md-h1').click()
    await p.keyboard.press('Control+s')
    await p.locator('.save').filter({ hasText: '已保存' }).waitFor()
    assert.equal(await fs.readFile(file, 'utf8'), expected)
    await close(p)
  })
  await session('main', async (p) => {
    assert.equal(await state(p), expected)
    assert.deepEqual(
      await p.locator('td').allTextContents(),
      Array(3).fill(['重看', '47', '对照组', '35']).flat(),
    )
    line('R02: quoted and ordinary tables preserve cleared and retyped edge cells on disk and on restart')
    await session('secondary', async (q) => {
      const windows = [p, q]
      const revisions = ['甲的修改', '乙的修改']
      await Promise.all(
        windows.map((win, i) =>
          win.evaluate((append) => {
            const s = window.testSession
            s.view.dispatch({ changes: { from: s.text.length, insert: append } })
          }, revisions[i]),
        ),
      )
      await Promise.all(
        windows.map((win) =>
          win.evaluate(() => {
            const s = window.testSession
            s.task(s.save())
          }),
        ),
      )
      await Promise.all(
        windows.map((win) =>
          win.waitForFunction(() => {
            const s = window.testSession
            return !!s.dialog || (!s.dirty && !s.saving)
          }),
        ),
      )
      const dirty = await Promise.all(windows.map((win) => win.evaluate(() => window.testSession.dirty)))
      assert.equal(dirty.filter(Boolean).length, 1)
      const index = dirty.indexOf(true)
      const other = windows[index]
      await other.getByText('磁盘上的稿件已更改').waitFor()
      await other.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(await state(other), expected + revisions[index])
      await flush(other)
      const drafts = await other.evaluate(() => window.__TAURI_INTERNALS__.invoke('drafts'))
      assert.ok(drafts.some((raw) => JSON.parse(raw).text === expected + revisions[index]))
      expected += revisions[1 - index]
      assert.equal(await fs.readFile(file, 'utf8'), expected)
      await other.getByRole('button', { name: '文件已变更' }).click()
      await other.getByRole('button', { name: '重新载入' }).click()
      await other.getByRole('button', { name: '放弃并载入' }).click()
      await other.waitForFunction(() => !window.testSession.dirty)
      await close(q)
    })
    line('R04: simultaneous writers produce one saved file and one recoverable conflicting draft')
    await p.evaluate(() => window.testSession.addThread({ from: 2, to: 4 }, '基础问题'))
    await flush(p)
    const add = async (win, label) => {
      await win.locator('.annotation').first().click()
      await win.locator('.reply-box textarea').fill(label)
      await win.getByRole('button', { name: '回复', exact: true }).click()
      await win.keyboard.press('Escape')
      await flush(win)
    }
    await session('secondary', async (q) => {
      await q.locator('.annotation').waitFor()
      await add(p, '甲的回复')
      await close(q)
    })
    await session('secondary', async (q) => {
      const texts = () => q.evaluate(() => window.testSession.review.threads[0].messages.map((x) => x.text))
      assert.deepEqual(await texts(), ['基础问题', '甲的回复'])
      await add(p, '甲的补充')
      await add(q, '乙的补充')
      await close(q)
    })
    await close(p)
  })
  await session('main', async (p) => {
    const replies = await p.evaluate(() => window.testSession.review.threads[0].messages.map((m) => m.text))
    assert.deepEqual(replies.sort(), ['基础问题', '甲的回复', '甲的补充', '乙的补充'].sort())
    line('R04: closing a passive window preserves review, concurrent replies survive both windows')
    await p.evaluate(() => window.testSession.view.dispatch({ changes: { from: 0, insert: '草稿 B\n\n' } }))
    await flush(p)
  })
  const external = expected + '\n外部修订 C'
  await fs.writeFile(file, external)
  for (let i = 0; i < 2; i++) {
    await session('main', async (p) => {
      const restore = () => p.getByRole('button', { name: '恢复草稿' }).click()
      if (i === 0)
        await session('secondary', async (q) => {
          await q.getByRole('button', { name: '恢复草稿' }).waitFor()
          await restore()
          await p.locator('.status').getByText('文件已变更').waitFor()
          await q.getByRole('button', { name: '恢复草稿' }).click()
          await q.getByText(/草稿已在其他窗口处理/).waitFor()
          assert.equal(await state(q), external)
          await close(q)
        })
      else await restore()
      await p.locator('.status').getByText('文件已变更').waitFor()
      assert.equal(await state(p), '草稿 B\n\n' + expected)
      await p.keyboard.press('Control+s')
      await p.getByText('磁盘上的稿件已更改').waitFor()
      await p.getByRole('button', { name: '取消', exact: true }).click()
      await flush(p)
      assert.equal(await fs.readFile(file, 'utf8'), external)
    })
  }
  line('R03: two interrupted recoveries cannot acknowledge an unresolved disk version')
}
