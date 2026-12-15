import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { apply } from '../plugins/dsh-ui-perf.mjs'

// Exercise the injected classic script, including both sides of loader startup.
function boot(env = {}, hooks = {}) {
  const scripts = []
  apply({ on(event, inject) { if (event === 'webserver/index-inject') inject(scripts) } })
  const factories = new Map()
  const entry = id => ({ id, factory: require => require('react/jsx-runtime') })
  const loader = {
    mode: 'queue', pendingQueue: [entry('@deepseek-ai/dsh-client-ui-chat')],
    create() {
      this.load = registration => factories.set(registration.id, registration.factory)
      for (const registration of this.pendingQueue.splice(0)) this.load(registration)
    },
  }
  const window = { addEventListener() {}, removeEventListener() {}, __ModuleLoader__: loader, IntersectionObserver: class {}, ResizeObserver: class {} }
  const document = { head: { querySelectorAll: () => [] } }
  const MutationObserver = class { observe() {} disconnect() {} }
  for (const script of scripts) runInNewContext(script.text, { window, document, MutationObserver, innerWidth: 1200, innerHeight: 800, ...env })
  loader.create()
  loader.load(entry('@deepseek-ai/dsh-client-ui-tool'))
  loader.load(entry('unrelated'))
  const render = (type, props) => ({ type, props })
  const jsx = Object.freeze({ jsx: render, jsxs: render })
  const react = { ...hooks, cloneElement: (node, props, children) => render(node.type, { ...node.props, ...props, children }) }
  const load = id => factories.get(id)(name => name === 'react' ? react : jsx)
  loader.load({ id: '@deepseek-ai/dsh-client-ui-trajectory', factory: require => ({
    preview: require('@deepseek-ai/dsh-client-ui-primitives/client').extractMarkdownPlainText,
    table: require('@tanstack/react-virtual').useVirtualizer,
  }) })
  const trajectory = mod => factories.get('@deepseek-ai/dsh-client-ui-trajectory')(() => mod)
  return { jsx, load, trajectory }
}

test('tool rows preserve their anchors and leave foreign JSX and unfamiliar tool views untouched', () => {
  const { load, jsx } = boot()
  assert.equal(load('unrelated'), jsx)
  const tools = load('@deepseek-ai/dsh-client-ui-tool')
  const props = { 'data-chat-call-id': 'a', 'data-chat-anchor-key': 'call:a', children: {} }
  assert.equal(tools.jsx('div', props).type, 'div')
  for (const kind of ['tool-call', 'tool-result']) {
    const block = { callId: 'a', kind }
    const row = tools.jsx('div', { ...props, children: { props: { block } } })
    assert.equal(row.props.children.props['data-chat-anchor-key'], 'call:a')
    assert.equal(row.props.active, kind === 'tool-call')
  }
})

test('a queued chat keeps the header and body ref, and never windows a running group', () => {
  const { load } = boot()
  const chat = load('@deepseek-ai/dsh-client-ui-chat')
  let closed = false
  const useChatGroup = (_, select) => select({ data: { closed } })
  const header = { props: { children: { props: { useChatGroup } } } }
  const children = { props: { members: Array.from({ length: 120 }), nodeStore: {} } }
  const content = { props: { 'data-step-process-content': true, ref: {}, children } }
  const body = { props: { 'data-step-process-body': true, ref: {}, children: content } }
  const props = { 'data-step-process': true, 'data-chat-group-key': 'g', children: [header, body] }
  assert.equal(chat.jsxs('div', props).props.children[1], body)
  const group = chat.jsxs('div', { ...props, 'data-group-expanded-mode': true })
  const [head, next] = group.props.children
  assert.equal(head, header)
  assert.equal(next.props.ref, body.props.ref)
  const members = next.props.children.props.children
  assert.equal(members.type(members.props).props.active, true)
  closed = true
  assert.equal(members.type(members.props).props.active, false)
})

test('divider changes leave distant calls unmounted, even across store replacement', () => {
  const root = {}
  let element, resize, intersect, state, cleanup
  const observer = bind => class {
    constructor(notify) { bind(notify) }
    observe() {}
    unobserve() {}
  }
  const env = {
    ResizeObserver: observer(notify => { resize = rect => notify([{ target: element, contentRect: rect }]) }),
    IntersectionObserver: observer(notify => { intersect = visible => notify([{ target: element, isIntersecting: visible }]) }),
    getSelection: () => null,
  }
  const { load } = boot(env, {
    useState(init) { state = init(); return [state, value => { state = value }] },
    useRef(value) { return { current: value === null ? element : value } },
    useEffect(start) { cleanup = start() },
  })
  const tools = load('@deepseek-ai/dsh-client-ui-tool')
  function mount(time) {
    element = { closest: () => root, contains: () => false, addEventListener() {}, removeEventListener() {} }
    const block = { callId: 'call', kind: 'tool-result', time }
    const row = tools.jsx('div', { 'data-chat-call-id': 'call', 'data-chat-anchor-key': 'call:call', children: { props: { block } } })
    return row.type(row.props).props.children
  }
  mount(1)
  resize({ width: 640, height: 150 })
  intersect(false)
  element.firstElementChild = { hasAttribute: () => true }
  resize({ width: 500, height: 150 })
  assert.equal(state.height, 150)
  cleanup()
  assert.equal(mount(1).props.style.height, 150)
  intersect(true)
  assert.equal(state, null)
  resize({ width: 500, height: 210 })
  intersect(false)
  assert.equal(state.height, 210)
  cleanup()
  assert.equal(mount(2).props.block.time, 2)
  cleanup()
})

test('trajectory shares repeated previews but never reuses different inputs or extraction options', () => {
  let parses = 0
  const { preview } = boot().trajectory({ extractMarkdownPlainText(text, prefix = '') {
    parses++
    return prefix + text.toUpperCase()
  } })
  assert.equal(preview('one'), 'ONE')
  assert.equal(preview('two'), 'TWO')
  assert.equal(preview('one'), 'ONE')
  assert.equal(parses, 2)
  assert.equal(preview('one', '>'), '>ONE')
  for (let i = 0; i < 2000; i++) preview(String(i))
  const before = parses
  assert.equal(preview('one'), 'ONE')
  assert.equal(parses, before + 1)
})

test('trajectory seeds the current tail, not a stale row offset or an explicit jump', () => {
  const { table } = boot().trajectory({ useVirtualizer(options) {
    return { options, scrollElement: { hasAttribute: () => true }, scrollRect: { width: 840, height: 510 },
      scrollOffset: 550, getTotalSize: () => 1000 }
  } })
  const rows = { enabled: true, anchorTo: 'end', followOnAppend: 'auto', count: 40,
    scrollMargin: 30, estimateSize: () => 25, initialRect: { width: 0, height: 400 } }
  assert.equal(table(rows).options.initialOffset(), 630)
  assert.equal(table({ ...rows, count: 50 }).options.initialOffset(), 800)
  assert.equal(table({ ...rows, count: 3 }).options.initialOffset(), 0)
  const jump = { ...rows, initialOffset: 127 }
  assert.equal(table(jump).options, jump)
  assert.equal(table({ ...rows, enabled: false }).options.initialOffset, undefined)
})