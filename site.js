const $ = (selector) => document.querySelector(selector)
const menu = $('.hamburger')
const nav = $('#nav')
function setMenu(open) {
  nav.classList.toggle('open', open)
  menu.setAttribute('aria-expanded', String(open))
  menu.setAttribute('aria-label', open ? '收起导航' : '展开导航')
  menu.querySelector('use').setAttribute('href', open ? '#cross' : '#menu')
}
menu.onclick = () => setMenu(!nav.classList.contains('open'))
document.addEventListener('click', (e) => {
  if (!menu.contains(e.target)) setMenu(false)
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && nav.classList.contains('open')) {
    setMenu(false)
    menu.focus()
  }
})

for (const button of document.querySelectorAll('[data-download]')) {
  button.onclick = () => $('#downloads').showModal()
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').onclick = () => dialog.close()
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (
      event.clientY < box.top ||
      event.clientY > box.bottom ||
      event.clientX < box.left ||
      event.clientX > box.right
    )
      dialog.close()
  })
}

const descriptions = {
  writing: '直接在排好版的正文上写作。点击顶部文件名，即可按章节跳转。',
  formula: '点击公式修改 LaTeX，离开后恢复排版。表格可以逐格编辑。',
  comments: '选中文字，按 Ctrl + M 添加批注。点击页边气泡，继续上次的讨论。',
  polish: '逐条比较原文和建议。接受、忽略，或沿用原来的要求再换一个说法。',
}
const tabs = [...document.querySelectorAll('[role=tab]')]
const screenshot = $('.screen img')
tabs.forEach((tab, i) => {
  tab.onclick = () => {
    for (const item of tabs) {
      item.setAttribute('aria-selected', String(item === tab))
      item.tabIndex = item === tab ? 0 : -1
    }
    $('#preview').setAttribute('aria-labelledby', tab.id)
    screenshot.src = tab.dataset.file + '.png'
    screenshot.alt = tab.textContent + ' · 编辑器实拍'
    $('#preview p').textContent = descriptions[tab.dataset.file]
  }
  tab.onkeydown = (event) => {
    const target = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[event.key]
    if (target === undefined) return
    event.preventDefault()
    const next = tabs[(target + tabs.length) % tabs.length]
    next.click()
    next.focus()
  }
})
$('.screen').onclick = () => {
  const image = $('#viewer img')
  image.src = screenshot.src
  image.alt = screenshot.alt
  $('#viewer').showModal()
  $('#viewer').scrollLeft = (image.offsetWidth - $('#viewer').clientWidth) / 2
}

const proposals = [
  ['重看组记住了更多细节。', '参与者自行分组，建议描述组间差异，避免推断因果。'],
  ['与初看组相比，重看组的参与者记住了更多细节。', '明确比较对象，让读者知道“更多”指的是哪两组之间的差异。'],
  ['在本次研究中，重看组比初看组记住了更多细节。', '将结论限定在本次研究中，保留组间差异。'],
]
let choice = 0
const phrase = $('#sentence mark')
const original = phrase.textContent
$('#another').onclick = () => {
  choice = (choice + 1) % proposals.length
  const [text, reason] = proposals[choice]
  $('#rewrite').textContent = text
  $('#why').textContent = reason
  $('#status').textContent = text + reason
}
function decide(accept) {
  phrase.textContent = accept ? proposals[choice][0] : original
  phrase.classList.toggle('plain', !accept)
  $('#suggestion').hidden = true
  $('#result').hidden = false
  $('#result span').textContent = accept ? '已接受修改' : '已保留原文'
  $('#status').textContent = $('#result span').textContent + '。' + phrase.textContent
  $('#undo').focus({ preventScroll: true })
}
$('#accept').onclick = () => decide(true)
$('#ignore').onclick = () => decide(false)
$('#undo').onclick = () => {
  phrase.textContent = original
  phrase.classList.remove('plain')
  $('#suggestion').hidden = false
  $('#result').hidden = true
  $('#status').textContent = '已撤销，恢复原句。'
  $('#accept').focus({ preventScroll: true })
}
