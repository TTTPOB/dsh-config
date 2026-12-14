// Before adapting this patch to a DSH upgrade, see docs/note/dsh-ui-perf.md in dsh-config.
/** Runs as a classic script immediately after the opening body tag. */
function startUiPerf() {
  const sources = {
    overlay: 'data-conversation-composer-overlay',
    moving: 'data-session-panel-moving',
    overscroll: 'data-conversation-overscroll',
    anchor: 'data-conversation-scroll-anchor',
    reserve: 'data-session-panel-reserve',
  }
  const sourceSelector = Object.values(sources).map(name => `[${name}]`).join(',')
  const conversation = 'style[data-plugin="@deepseek-ai/dsh-client-ui-conversation"][data-path="src/client/skeleton/ConversationRoot.module.css"]'
  const panel = 'style[data-plugin="@deepseek-ai/dsh-client-ui-session-panel"][data-path="src/client/SessionPanel.module.css"]'
  const sheets = `${conversation},${panel}`

  function* rulesOf(sheet) {
    for (const rule of sheet.cssRules) {
      if (rule.selectorText) yield rule
      if (rule.cssRules) yield* rulesOf(rule)
    }
  }

  function restore(changes) {
    for (const { rule, before, after } of changes) {
      if (rule.selectorText === after) rule.selectorText = before
    }
  }

  // Read the actual module classes, including the hash, from the browser's selectors.
  function patch(style) {
    const isPanel = style.matches(panel)
    const changes = []
    const bindings = new Map()
    const pattern = isPanel
      ? /(\[data-conversation-content\]):has\((\.[\w-]+_dockProbe)\[data-session-panel-reserve\]\)/g
      : /(\.[\w-]+_(?:root|scrollBody|viewArea)):has\(\[(data-conversation-composer-overlay|data-session-panel-moving|data-conversation-overscroll|data-conversation-scroll-anchor)(=(?:"none"|'none'|none))?\]\)/g
    for (const rule of rulesOf(style.sheet)) {
      const before = rule.selectorText
      const after = before.replace(pattern, (match, ancestor, source, test) => {
        const key = isPanel ? 'reserve' : Object.keys(sources).find(key => sources[key] === source)
        if (!isPanel && Boolean(test) !== (key === 'anchor' || key === 'overscroll')) return match
        const attr = `data-dsh-ui-perf-${key}`
        const value = key === 'anchor' || key === 'overscroll' ? '="none"' : ''
        const selector = `${isPanel ? source : ''}[${sources[key]}${value}]`
        bindings.set(`${ancestor}:${attr}`, { ancestor, attr, selector })
        // Chat restores its scroll position before observers run. Unclip both view-area
        // branches synchronously when the overlay disappears, without raising specificity.
        if (key === 'overlay' && before.includes('_viewArea')) {
          return `${ancestor}:where([${attr}])${match.slice(ancestor.length)}`
        }
        // The probe's class and attribute both contribute to :has() specificity.
        return `${ancestor}[${attr}]${isPanel ? `[${attr}]` : ''}`
      })
      if (after !== before) changes.push({ rule, before, after })
    }
    // The two view-area branches share one rule. Leave unfamiliar versions untouched.
    if (changes.length !== (isPanel ? 1 : 7) || bindings.size !== (isPanel ? 1 : 6)) return
    try {
      for (const { rule, after } of changes) {
        rule.selectorText = after
        if (rule.selectorText !== after) throw new Error(`Selector rejected: ${after}`)
      }
      return { changes, bindings: [...bindings.values()] }
    } catch (error) {
      restore(changes)
      console.warn('dsh-ui-perf: could not patch stylesheet', error)
    }
  }

  const tracked = new Set()
  let marked = new Map()
  let patches = []

  // Only marker elements and their ancestor chains participate. A nested view
  // contributes to every matching ancestor, not just to its nearest scrollport.
  function update() {
    const next = new Map()
    for (const node of tracked) {
      if (!document.body.contains(node) || !node.matches(sourceSelector)) {
        tracked.delete(node)
        continue
      }
      for (const { bindings } of patches) {
        for (const { selector, ancestor, attr } of bindings) {
          if (!node.matches(selector)) continue
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            if (!parent.matches(ancestor)) continue
            if (!next.has(parent)) next.set(parent, new Set())
            next.get(parent).add(attr)
          }
        }
      }
    }
    for (const [node, attrs] of marked) {
      for (const attr of attrs) if (!next.get(node)?.has(attr)) node.removeAttribute(attr)
    }
    for (const [node, attrs] of next) {
      for (const attr of attrs) if (!marked.get(node)?.has(attr)) node.setAttribute(attr, '')
    }
    marked = next
  }

  function refresh() {
    const active = patches.length > 0
    for (const { changes } of patches) restore(changes)
    patches = [...document.head.querySelectorAll(sheets)].filter(style => style.sheet).map(patch).filter(Boolean)
    if (!active && patches.length) {
      for (const node of document.body.querySelectorAll(sourceSelector)) tracked.add(node)
      body.observe(document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: [...Object.values(sources), 'class', 'data-conversation-content'],
      })
    } else if (active && !patches.length) {
      body.disconnect()
      tracked.clear()
    }
    update()
  }

  const head = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target.nodeType === 3 ? record.target.parentElement : record.target
      if (target?.matches(sheets) || [...record.addedNodes, ...record.removedNodes].some(node => node.matches?.(sheets))) {
        refresh()
        break
      }
    }
  })
  head.observe(document.head, { subtree: true, childList: true, characterData: true })

  const body = new MutationObserver(records => {
    let changed = false
    let hadRemoval = false
    for (const { type, target, addedNodes, removedNodes, attributeName } of records) {
      if (type === 'attributes') {
        if (attributeName === 'class' || attributeName === 'data-conversation-content') {
          if (!changed && (marked.has(target) || [...tracked].some(node => target.contains(node)))) changed = true
        } else {
          tracked.add(target)
          changed = true
        }
        continue
      }
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.matches(sourceSelector)) {
          tracked.add(node)
          changed = true
        }
        if (!node.childElementCount) continue
        for (const child of node.querySelectorAll(sourceSelector)) {
          tracked.add(child)
          changed = true
        }
      }
      if (removedNodes.length) hadRemoval = true
    }
    if (changed || (hadRemoval && [...tracked].some(node => !document.body.contains(node)))) update()
  })
  refresh()
}

// Keep :has() out of positional stylesheet filters. Chromium otherwise invalidates
// unrelated subtrees even when the menu and the session panel are both closed.
function startSlotCounts() {
  const menu = 'style[data-plugin="@deepseek-ai/dsh-client-ui-primitives"][data-path="src/client/Menu.module.css"]'
  const panel = 'style[data-plugin="@deepseek-ai/dsh-client-ui-session-panel"][data-path="src/client/SessionPanel.module.css"]'
  const sheets = `${menu},${panel}`
  const patches = new Map()

  function patch(style) {
    const isMenu = style.matches(menu)
    const changes = []
    for (const rule of style.sheet.cssRules) {
      const before = rule.selectorText
      if (!before?.includes(':has(')) continue
      const match = isMenu
        ? /^(\.[\w-]+_viewport )\[data-slot-item\]:nth-child\(n\s*\+\s*2 of (\[data-slot-item\]:has\(.+\))\)$/.exec(before)
        : /^(\.[\w-]+_section):nth-child\(n\s*\+\s*2 of (.+?)\)(?:, \1:nth-last-child\(n\s*\+\s*2 of \2\))?$/.exec(before)
      if (!match) continue
      const [, base, filter] = match
      const grip = before.includes(':nth-last-child(')
      if (!isMenu && (!filter.startsWith(`${base}:`) || grip !== filter.includes('_grip'))) continue
      const attr = `data-dsh-ui-perf-${isMenu ? 'menu-row' : grip ? 'movable' : 'section'}`
      const after = before.replaceAll(` of ${filter})`, ` of [${attr}])`)
      if (after.includes(':has(') || !after.split(', ').every(part => CSS.supports(`selector(${part})`))) return
      changes.push({ rule, after, attr, filter, candidate: isMenu ? `${base}[data-slot-item]` : base })
    }
    if (new Set(changes.map(c => c.attr)).size !== (isMenu ? 1 : 2)) return
    for (const change of changes) change.rule.selectorText = change.after
    patches.set(style, changes)
  }

  function sync(node, changes) {
    for (const { attr, filter, candidate } of changes) {
      if (node.matches(candidate)) node.toggleAttribute(attr, node.matches(filter))
      else if (node.hasAttribute(attr)) node.removeAttribute(attr)
    }
  }

  // Only an insertion, removal or attribute change inside a candidate can
  // change its membership. CSS still owns sibling order and both directions.
  const body = new MutationObserver(records => {
    const changes = [...patches.values()].flat()
    const selector = changes.map(c => c.candidate).join(',')
    const dirty = new Set()
    for (const { target, addedNodes, type } of records) {
      if (type === 'attributes' && changes.some(c => target.hasAttribute(c.attr))) dirty.add(target)
      for (let node = target.closest(selector); node; node = node.parentElement?.closest(selector)) dirty.add(node)
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.matches(selector)) dirty.add(node)
        if (node.childElementCount) for (const child of node.querySelectorAll(selector)) dirty.add(child)
      }
    }
    for (const node of dirty) sync(node, changes)
  })

  function refresh() {
    body.disconnect()
    for (const [style, changes] of patches) {
      if (!style.isConnected || changes.some(c => c.rule.parentStyleSheet !== style.sheet)) patches.delete(style)
    }
    for (const style of document.head.querySelectorAll(sheets)) {
      if (style.sheet && !patches.has(style)) patch(style)
    }
    if (!patches.size) return
    const changes = [...patches.values()].flat()
    for (const node of document.body.querySelectorAll(changes.map(c => c.candidate).join(','))) sync(node, changes)
    body.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'hidden', 'role', 'data-slot', 'data-slot-item', 'data-session-panel-activities'] })
  }
  new MutationObserver(records => {
    for (const { target, addedNodes, removedNodes } of records) {
      if (target.parentElement?.matches(sheets) || target.matches?.(sheets) ||
          [...addedNodes, ...removedNodes].some(node => node.matches?.(sheets))) {
        refresh()
        break
      }
    }
  }).observe(document.head, { subtree: true, childList: true, characterData: true })
  refresh()
}

/** Inject the page-local optimization on each new Web page. */
export function apply(ctx) {
  ctx.on('webserver/index-inject', table => {
    table.push({ kind: 'script', placement: 'body', text: `(${startUiPerf.toString()})();(${startSlotCounts.toString()})()` })
  })
}
