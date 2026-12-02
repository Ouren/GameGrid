// The page of main's GitHub confirmation window. It only ever sets text: nothing it shows is
// parsed as HTML. What it shows comes from main (src/desktop/confirmModel.ts), and main decides
// whether a click counts (src/desktop/confirmGate.ts).
;(() => {
  const SEND_DELAY_MS = 1000
  const api = window.confirmApi

  function el(tag, text, attrs) {
    const node = document.createElement(tag)
    if (text !== undefined && text !== null) node.textContent = text
    for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value)
    return node
  }
  /** Text that isn't GameGrid's own: isolated, so it can't reorder anything around it. */
  const outside = (tag, text, attrs) => el(tag, text, { dir: 'auto', class: 'outside', ...attrs })
  const exact = (label, text) => outside('pre', text, { tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-multiline': 'true', 'aria-label': label })
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

  function diffView(diff) {
    const box = el('details')
    box.append(el('summary', 'What changes, line by line'))
    const pre = el('pre', undefined, { tabindex: '0', 'aria-label': 'Changed lines', dir: 'auto' })
    for (const line of diff) {
      const kind = line.sign === '+' ? 'added' : line.sign === '-' ? 'removed' : 'same'
      pre.append(el('span', `${line.sign} ${line.text}\n`, { class: kind }))
    }
    box.append(pre)
    return box
  }

  function writeView(model, main) {
    const head = el('header')
    head.append(el('h1', model.repo), el('p', model.visibility, { class: `visibility ${model.visibility.toLowerCase()}` }), el('p', model.sendsAs))
    const target = el('section')
    target.append(el('h2', `${model.operation}: ${model.target}`))
    if (model.githubTitle !== undefined) target.append(outside('p', model.githubTitle, { 'aria-label': 'Issue title on GitHub' }))
    for (const note of model.notes) target.append(el('p', note, { class: 'note' }))
    main.append(head, target)
    if (model.warnings.length) {
      const list = el('ul', undefined, { class: 'warnings', 'aria-label': 'Warnings' })
      for (const warning of model.warnings) list.append(outside('li', warning))
      main.append(list)
    }
    for (const block of model.blocks) {
      const section = el('section', undefined, { class: 'block' })
      section.append(el('h3', block.label), el('p', `${count(block.lines, 'line')}, ${count(block.characters, 'character')}`, { class: 'size' }), exact(block.label, block.text))
      if (block.diff) section.append(diffView(block.diff))
      if (block.current !== undefined) {
        const now = el('details')
        now.append(el('summary', 'On GitHub now'), exact(`${block.label}: on GitHub now`, block.current))
        section.append(now)
      }
      main.append(section)
    }
  }

  function grantView(model, main) {
    const head = el('header')
    head.append(el('h1', 'Allow GameGrid to change issues in these repositories'), el('p', model.sendsAs))
    const list = el('ul', undefined, { class: 'repos' })
    for (const repo of model.repos) {
      const row = el('li', undefined, { tabindex: '0' })
      row.append(outside('strong', repo.name), el('span', repo.visibility, { class: `visibility ${repo.visibility.toLowerCase()}` }), outside('span', repo.owner))
      list.append(row)
    }
    main.append(head, list, el('p', 'GameGrid still asks you to confirm each change.'))
  }

  const answer = (what) => api.answer(what)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') answer('cancel')
  })

  // Colours only, and on its own: nothing waits for it. Without it the system theme stays.
  Promise.resolve()
    .then(() => api.theme())
    .then((theme) => {
      if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme)
    })
    .catch(() => undefined)

  api.model().then((model) => {
    document.title = model.title
    const main = document.getElementById('content')
    if (model.kind === 'write') writeView(model, main)
    else grantView(model, main)
    document.getElementById('footnote').textContent = model.footnote || ''

    const reason = document.getElementById('send-reason')
    reason.textContent = `${model.confirmLabel} works a second after this window is in front.`
    const cancel = el('button', 'Cancel', { type: 'button' })
    // aria-disabled, not disabled: it stays in the tab order and its reason can be read.
    const confirm = el('button', model.confirmLabel, { type: 'button', 'aria-disabled': 'true', 'aria-describedby': 'send-reason' })
    let timer
    /** The key now held on Send, if it was pressed after the delay. */
    let pressed = null
    // Send turns on only when this page's own second is up AND main says its own gate is open (it counts the second
    // from ITS focus event, which can come after this page's): a press in between would be refused with nothing to see.
    let waited = false
    let mainSettled = typeof api.onSettled !== 'function'
    const notice = document.getElementById('send-notice')
    const waitText = reason.textContent
    const refresh = () => {
      const on = waited && mainSettled
      confirm.setAttribute('aria-disabled', on ? 'false' : 'true')
      reason.hidden = on
      if (on) {
        reason.textContent = waitText
        notice.textContent = ''
      }
    }
    const off = () => {
      clearTimeout(timer)
      pressed = null
      waited = false
      refresh()
    }
    const arm = () => {
      off()
      timer = setTimeout(() => {
        waited = true
        refresh()
      }, SEND_DELAY_MS + 50)
    }
    if (typeof api.onSettled === 'function') {
      api.onSettled(() => {
        mainSettled = true
        refresh()
      })
    }
    window.addEventListener('focus', arm)
    window.addEventListener('blur', () => {
      if (typeof api.onSettled === 'function') mainSettled = false
      off()
    })
    if (document.hasFocus()) arm()
    cancel.addEventListener('click', () => answer('cancel'))
    const ready = () => confirm.getAttribute('aria-disabled') === 'false'
    const send = () => {
      if (!ready()) return
      // Main decides, by its own clock and its own sight of this window's focus. If it refuses (false), the button goes
      // back to waiting, with its reason shown, instead of looking ready while nothing happens.
      Promise.resolve(answer('confirm')).then(
        (accepted) => {
          if (accepted !== false) return
          // Said in words, seen and heard, with the focus where it was: the person presses again once Send is on.
          arm()
          const said = `Wait a moment, then press ${model.confirmLabel} again.`
          reason.textContent = said
          notice.textContent = said
        },
        () => undefined,
      )
    }
    // Focus moved here by the keyboard starts the second again: someone may still be typing.
    let byMouse = false
    confirm.addEventListener('mousedown', () => (byMouse = true))
    confirm.addEventListener('mouseup', () => (byMouse = false))
    confirm.addEventListener('blur', () => {
      byMouse = false
      pressed = null
    })
    confirm.addEventListener('focus', () => {
      if (!byMouse) arm()
    })
    // Enter and Space count only pressed and released here, after the delay.
    const confirms = (event) => event.key === 'Enter' || event.key === ' '
    confirm.addEventListener('keydown', (event) => {
      if (!confirms(event)) return
      event.preventDefault()
      pressed = !event.repeat && ready() ? event.key : null
    })
    confirm.addEventListener('keyup', (event) => {
      if (!confirms(event)) return
      event.preventDefault()
      const held = pressed
      pressed = null
      if (held === event.key) send()
    })
    // A mouse click carries a click count; one made up from a key does not.
    confirm.addEventListener('click', (event) => {
      if (event.detail > 0) send()
    })
    document.getElementById('buttons').append(cancel, confirm)
    cancel.focus()

    // Main sizes the window to this before showing it, so nothing moves once it is on screen.
    if (api.size) {
      const last = main.lastElementChild
      // The last line's own margin counts too, or the window comes out a few pixels short and scrolls.
      const padding = (parseFloat(getComputedStyle(main).paddingBottom) || 0) + (last ? parseFloat(getComputedStyle(last).marginBottom) || 0 : 0)
      const content = last ? last.getBoundingClientRect().bottom - main.getBoundingClientRect().top + main.scrollTop + padding : 0
      const height = Math.ceil(content + document.querySelector('footer').getBoundingClientRect().height)
      Promise.resolve(api.size(height)).catch(() => undefined)
    }
  })
})()
