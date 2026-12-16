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

  /**
   * The GitHub mark from Octicons (MIT, (c) GitHub Inc.; github-mark/LICENSE and CREDITS.md), drawn inline: the path is
   * the one in github-mark/mark-github-24.svg, unchanged, in the text colour so it follows light and dark. Beside a
   * repository name only, hidden from screen readers; the page loads no file for it. Not GitHub's own page: the window's
   * title and words stay GameGrid's.
   */
  const MARK_PATH =
    'M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943'
  function mark() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '20', height: '20', class: 'mark', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(name, value)
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('fill', 'currentColor')
    path.setAttribute('d', MARK_PATH)
    svg.append(path)
    return svg
  }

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
    const head = el('header', undefined, { class: 'repo-head' })
    const repoName = el('h1', model.repo, { id: 'dialog-title' })
    repoName.prepend(mark())
    const meta = el('div', undefined, { class: 'meta-row' })
    meta.append(el('p', model.visibility, { class: `visibility ${model.visibility.toLowerCase()}` }), el('p', model.sendsAs, { class: 'sends-as' }))
    head.append(repoName, meta)
    const target = el('section', undefined, { class: 'target' })
    target.append(el('h2', `${model.operation}: ${model.target}`))
    if (model.githubTitle !== undefined) target.append(outside('p', model.githubTitle, { class: 'outside github-title', 'aria-label': 'Issue title on GitHub' }))
    for (const note of model.notes) target.append(el('p', note, { class: 'note' }))
    main.append(head, target)
    if (model.warnings.length) {
      const list = el('ul', undefined, { class: 'warnings', 'aria-label': 'Warnings' })
      for (const warning of model.warnings) list.append(outside('li', warning))
      main.append(list)
    }
    for (const block of model.blocks) {
      const section = el('section', undefined, { class: 'block' })
      const blockHead = el('div', undefined, { class: 'block-head' })
      blockHead.append(el('h3', block.label), el('p', `${count(block.lines, 'line')}, ${count(block.characters, 'character')}`, { class: 'size' }))
      section.append(blockHead, exact(block.label, block.text))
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
    const head = el('header', undefined, { class: 'repo-head' })
    head.append(el('h1', 'Allow GameGrid to change issues in these repositories', { id: 'dialog-title' }), el('p', model.sendsAs, { class: 'sends-as' }))
    const list = el('ul', undefined, { class: 'repos' })
    for (const repo of model.repos) {
      const row = el('li', undefined, { tabindex: '0' })
      row.append(mark(), outside('strong', repo.name, { class: 'outside repo-name' }), el('span', repo.visibility, { class: `visibility ${repo.visibility.toLowerCase()}` }), outside('span', repo.owner, { class: 'outside repo-owner' }))
      list.append(row)
    }
    main.append(head, list, el('p', 'GameGrid still asks you to confirm each change.', { class: 'reassurance' }))
  }

  const answer = (what) => api.answer(what)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      answer('cancel')
    }
  })

  // Keep Tab focus inside the modal dialog without altering the Cancel -> Send order.
  document.body.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return
    const focusables = [...document.body.querySelectorAll('button, summary, [tabindex="0"]')].filter((node) => !node.hidden && !node.closest('details:not([open]) > :not(summary)'))
    if (focusables.length < 2) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    }
  })

  // Colours only, and on its own: nothing waits for it. Without it the system theme stays.
  if (typeof api.appearance === 'function') {
    Promise.resolve()
      .then(() => api.appearance())
      .then((appearance) => {
        if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) return
        const doc = document.documentElement
        if (appearance.theme === 'light' || appearance.theme === 'dark') {
          doc.setAttribute('data-mantine-color-scheme', appearance.theme)
        }
        if (appearance.style === 'classic' || appearance.style === 'tournament') {
          doc.setAttribute('data-gg-theme', appearance.style)
        }
        if (appearance.style === 'tournament' && (appearance.palette === 'gold' || appearance.palette === 'ice')) {
          doc.setAttribute('data-gg-palette', appearance.palette)
        }
      })
      .catch(() => undefined)
  }

  api.model().then((model) => {
    document.title = model.title
    const main = document.getElementById('content')
    if (model.kind === 'write') writeView(model, main)
    else grantView(model, main)
    const footnote = document.getElementById('footnote')
    footnote.textContent = model.footnote || ''
    footnote.hidden = !model.footnote

    const reason = document.getElementById('send-reason')
    reason.textContent = `${model.confirmLabel} works a second after this window is in front.`
    const cancel = el('button', 'Cancel', { type: 'button', class: 'btn-cancel' })
    // aria-disabled, not disabled: it stays in the tab order and its reason can be read.
    const confirm = el('button', model.confirmLabel, { type: 'button', class: 'primary', 'aria-disabled': 'true', 'aria-describedby': 'send-reason' })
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
      timer = undefined
      pressed = null
      waited = false
      refresh()
    }
    // Main's own state, asked for: the push can have come before this page listened, or the page can have blurred and
    // refocused with main's focus unchanged (so main says nothing more). With no second running, main's second is the
    // only one that counts: its answer that it has been focused a second opens Send (the page's focus event can be missed).
    const askMain = () => {
      if (typeof api.settledNow !== 'function') return
      Promise.resolve(api.settledNow()).then(
        (open) => {
          if (open === true) settledByMain(true)
        },
        () => undefined,
      )
    }
    function settledByMain(asked) {
      mainSettled = true
      if (asked === true && !timer && !waited) waited = true
      refresh()
    }
    const arm = () => {
      off()
      timer = setTimeout(() => {
        timer = undefined
        waited = true
        refresh()
      }, SEND_DELAY_MS + 50)
    }
    if (typeof api.onSettled === 'function') {
      api.onSettled(() => settledByMain(false))
    }
    window.addEventListener('focus', () => {
      arm()
      askMain()
    })
    window.addEventListener('blur', () => {
      if (typeof api.onSettled === 'function') mainSettled = false
      off()
    })
    if (document.hasFocus()) arm()
    askMain()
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
