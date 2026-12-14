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

// Keep all runtime overrides local to the chat, tool and trajectory factories.
// React still owns every child. The original scrollport and row refs stay intact.
function startGroupWindow() {
  const loader = window.__ModuleLoader__
  if (loader?.mode !== 'queue' || typeof loader.create !== 'function' || !Array.isArray(loader.pendingQueue)
      || !window.IntersectionObserver || !window.ResizeObserver) return

  const mounted = new Set()
  let flush = callback => callback()
  let full = false
  function showAll(event) {
    if (event.type === 'keydown') {
      if (!(event.ctrlKey || event.metaKey) || !['f', 'a'].includes(event.key.toLowerCase())) return
      if (event.key.toLowerCase() === 'a' && event.target.closest?.('input,textarea,[contenteditable=true]')) return
    }
    full = true
    flush(() => { for (const show of mounted) show() })
  }

  // Each scrollport shares one observer pair per level, even on cold loads
  // with thousands of nested calls. Detach a row when React releases it.
  function runtime(jsx, React, tool) {
    const ports = new WeakMap()
    function observe(root, element, onSize, onVisibility) {
      let port = ports.get(root)
      if (!port) {
        const rows = new Map()
        const resize = new ResizeObserver(entries => {
          for (const entry of entries) rows.get(entry.target)?.onSize(entry.contentRect)
        })
        const visibility = new IntersectionObserver(entries => {
          for (const entry of entries) rows.get(entry.target)?.onVisibility(entry.isIntersecting)
        }, { root, rootMargin: tool ? '900px 0px' : '1800px 0px' })
        port = { rows, resize, visibility }
        ports.set(root, port)
      }
      port.rows.set(element, { onSize, onVisibility })
      port.resize.observe(element)
      port.visibility.observe(element)
      return () => {
        port.rows.delete(element)
        port.resize.unobserve(element)
        port.visibility.unobserve(element)
      }
    }

    const sizes = new WeakMap()
    // Cache by the live store or result object, never retain a closed session.
    function Windowed({ children, owner, id, contentRef, active }) {
      const ownRef = React.useRef(null)
      const ref = contentRef ?? ownRef
      const pinned = React.useRef(false)
      const cache = React.useMemo(() => {
        if (!sizes.has(owner)) sizes.set(owner, new Map())
        return sizes.get(owner)
      }, [owner])
      const [space, setSpace] = React.useState(() => {
        const saved = cache.get(id)
        return saved?.far && saved.windowWidth === innerWidth ? saved : null
      })
      React.useEffect(() => {
        const element = ref.current
        const root = element?.closest('[data-conversation-scroll]')
        if (!root || active || full || pinned.current) { setSpace(null); return }
        let far = false
        function show() {
          pinned.current = true
          cache.delete(id)
          setSpace(null)
        }
        function sync() {
          const saved = cache.get(id)
          if (!saved || pinned.current) return
          if (far && (element.contains(document.activeElement) || getSelection()?.containsNode(element, true))) return
          saved.far = far
          setSpace(far ? saved : null)
        }
        const stop = observe(root, element, ({ width, height }) => {
          if (!width || !height || pinned.current) return
          if (element.firstElementChild?.hasAttribute('data-dsh-ui-perf-space')) {
            if (cache.get(id)?.width !== width) { cache.delete(id); setSpace(null) }
            return
          }
          cache.set(id, { width, height, windowWidth: innerWidth, far })
          sync()
        }, visible => {
          far = !visible
          sync()
        })
        element.addEventListener('pointerdown', show, true)
        element.addEventListener('focusin', show)
        if (!mounted.size) {
          window.addEventListener('keydown', showAll, true)
          window.addEventListener('beforeprint', showAll)
        }
        mounted.add(show)
        return () => {
          stop()
          element.removeEventListener('pointerdown', show, true)
          element.removeEventListener('focusin', show)
          mounted.delete(show)
          if (!mounted.size) {
            window.removeEventListener('keydown', showAll, true)
            window.removeEventListener('beforeprint', showAll)
            full = false
          }
        }
      }, [active, id, cache, ref])
      // After a width change, real rows can have the same height as the spacer.
      // In that case ResizeObserver needs a fresh observation after React commits.
      React.useEffect(() => {
        if (space || active || pinned.current || cache.has(id)) return
        const element = ref.current
        const port = ports.get(element?.closest('[data-conversation-scroll]'))
        if (!port?.rows.has(element)) return
        port.resize.unobserve(element)
        port.resize.observe(element)
      }, [space, active, cache, id, ref])
      const placeholder = !full && !active && space && cache.get(id) === space
        ? jsx.jsx('div', { 'data-dsh-ui-perf-space': tool ? 'tool' : 'group', style: { height: space.height } }) : null
      return tool ? React.cloneElement(children, { ref }, placeholder ?? children.props.children) : placeholder ?? children
    }

    function Members({ children, contentRef, groupKey, useChatGroup }) {
      const closed = useChatGroup(groupKey, group => group?.data.closed)
      return jsx.jsx(Windowed, { children, contentRef, owner: children.props.nodeStore,
        id: groupKey + ':' + children.props.members.length, active: closed !== true || children.props.members.length < 8 })
    }

    function groupRow(type, props, ...args) {
      if (type === 'div' && props?.['data-step-process'] && props['data-group-expanded-mode']
          && Array.isArray(props.children) && props.children.length === 2) {
        const [header, body] = props.children
        const content = body?.props?.children
        const children = content?.props?.children
        const contentRef = content?.props?.ref
        const useChatGroup = header?.props?.children?.props?.useChatGroup
        const groupKey = props['data-chat-group-key']
        if (body?.props?.['data-step-process-body'] && content?.props?.['data-step-process-content']
            && contentRef && typeof contentRef === 'object' && typeof useChatGroup === 'function'
            && typeof groupKey === 'string' && Array.isArray(children?.props?.members)
            && typeof children.props.nodeStore === 'object' && children.props.nodeStore) {
          const windowed = jsx.jsx(Members, { children, contentRef, groupKey, useChatGroup })
          const next = React.cloneElement(content, null, windowed)
          props = { ...props, children: [header, React.cloneElement(body, null, next)] }
        }
      }
      return jsx.jsxs(type, props, ...args)
    }

    function toolRow(type, props, ...args) {
      const node = jsx.jsx(type, props, ...args)
      const id = props?.['data-chat-call-id']
      if (type !== 'div' || !id || props.ref || props['data-chat-anchor-key'] !== 'call:' + id) return node
      const branch = props.children?.props
      const block = branch?.block ?? branch?.children?.[0]?.props?.call?.block
      if (block?.callId !== id) return node
      return jsx.jsx(Windowed, { children: node, owner: block, id, active: block.kind !== 'tool-result' }, ...args)
    }
    return tool ? { ...jsx, jsx: toolRow } : { ...jsx, jsxs: groupRow }
  }

  // The table and its search index parse the same bounded Markdown previews.
  // Retain only short string pairs in this page, not records or view instances.
  function trajectoryPreviews(mod) {
    const cache = new Map()
    return { ...mod, extractMarkdownPlainText(text, ...rest) {
      if (rest.length || typeof text !== 'string' || text.length > 2048) return mod.extractMarkdownPlainText(text, ...rest)
      if (cache.has(text)) return cache.get(text)
      const result = mod.extractMarkdownPlainText(text)
      if (typeof result === 'string' && result.length <= 4096) {
        if (cache.size >= 512) cache.delete(cache.keys().next().value)
        cache.set(text, result)
      }
      return result
    } }
  }

  // The ledger starts at the tail. Reuse only its measured viewport, never a
  // session's scroll position. TanStack reads the offset lazily on first mount.
  function trajectoryTable(mod) {
    let measured
    return { ...mod, useVirtualizer(options) {
      const ledger = options.enabled && options.count > 0 && options.anchorTo === 'end'
        && options.followOnAppend === 'auto' && options.initialOffset === undefined
        && options.initialRect && typeof options.estimateSize === 'function'
      if (!ledger) return mod.useVirtualizer(options)
      const prior = measured?.windowHeight === innerHeight && measured.windowWidth === innerWidth ? measured : null
      const initialRect = prior?.rect ?? options.initialRect
      const table = mod.useVirtualizer({ ...options, initialRect, initialOffset() {
        let total = options.scrollMargin ?? 0
        for (let i = 0; i < options.count; i++) total += options.estimateSize(i)
        return Math.max(0, total + (prior?.extra ?? 0) - initialRect.height)
      } })
      const rect = table.scrollRect
      if (table.scrollElement?.hasAttribute('data-trajectory-scroll') && rect?.height > 0 && rect.height <= innerHeight) {
        // Account for non-row space at the tail without forcing browser layout.
        const delta = table.scrollOffset + rect.height - table.getTotalSize() - (options.scrollMargin ?? 0)
        const extra = table.scrollOffset > 0 && delta >= 0 && delta < rect.height ? delta : 0
        measured = { rect: { width: rect.width, height: rect.height }, windowHeight: innerHeight, windowWidth: innerWidth, extra }
      }
      return table
    } }
  }

  function wrap(registration) {
    const tool = registration.id === '@deepseek-ai/dsh-client-ui-tool'
    const trajectory = registration.id === '@deepseek-ai/dsh-client-ui-trajectory'
    if ((!trajectory && !tool && registration.id !== '@deepseek-ai/dsh-client-ui-chat') || registration.chunk !== undefined) return registration
    return { ...registration, factory(require) {
      let local, previews, table
      return registration.factory(new Proxy(require, {
        apply(target, receiver, args) {
          const value = Reflect.apply(target, receiver, args)
          if (trajectory) {
            if (args[0] === '@deepseek-ai/dsh-client-ui-primitives/client' && typeof value?.extractMarkdownPlainText === 'function') {
              return previews ??= trajectoryPreviews(value)
            }
            if (args[0] === '@tanstack/react-virtual' && typeof value?.useVirtualizer === 'function') {
              return table ??= trajectoryTable(value)
            }
            return value
          }
          if (args[0] === 'react-dom' && typeof value.flushSync === 'function') flush = value.flushSync
          if (args[0] !== 'react/jsx-runtime') return value
          if (typeof value?.jsx !== 'function' || typeof value.jsxs !== 'function') return value
          return local ??= runtime(value, require('react'), tool)
        },
      }))
    } }
  }
  const create = loader.create
  loader.create = function (...args) {
    const queue = this.pendingQueue
    for (let i = 0; i < queue.length; i++) queue[i] = wrap(queue[i])
    const system = create.apply(this, args)
    const load = this.load
    this.load = function (registration) { return load.call(this, wrap(registration)) }
    return system
  }
}

/** Inject the page-local optimization on each new Web page. */
export function apply(ctx) {
  ctx.on('webserver/index-inject', table => {
    table.push({ kind: 'script', placement: 'body', text: `(${startUiPerf.toString()})();(${startSlotCounts.toString()})();(${startGroupWindow.toString()})()` })
  })
}
