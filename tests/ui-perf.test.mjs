import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { apply } from '../plugins/dsh-ui-perf.mjs'

// Exercise the injected classic script, including both sides of loader startup.
function boot() {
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
  const window = { __ModuleLoader__: loader, IntersectionObserver: class {}, ResizeObserver: class {} }
  const document = { head: { querySelectorAll: () => [] } }
  const MutationObserver = class { observe() {} disconnect() {} }
  for (const script of scripts) runInNewContext(script.text, { window, document, MutationObserver })
  loader.create()
  loader.load(entry('@deepseek-ai/dsh-client-ui-tool'))
  loader.load(entry('unrelated'))
  const render = (type, props) => ({ type, props })
  const jsx = Object.freeze({ jsx: render, jsxs: render })
  const react = { cloneElement: (node, props, children) => render(node.type, { ...node.props, ...props, children }) }
  const load = id => factories.get(id)(name => name === 'react' ? react : jsx)
  return { jsx, load }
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