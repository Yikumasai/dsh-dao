import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  API_PREFIX,
  CANON_MAP,
  apply,
  canonHeader,
  createDaoEngine,
} from '../src/index.js'

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dao-test-'))
}

test('T1: 小码酱预设加载 (默认) 与选项校验', () => {
  const tmp = makeTempDir()
  const engine = createDaoEngine({ stateDir: tmp })

  assert.equal(engine.getMode(), 'invert')
  assert.equal(engine.getCanon(), 'xiaomajiang')

  const core = engine.getCoreDaoPrompt()
  assert.ok(core.startsWith('<|im_start|>system:<project_instructions>'))
  assert.ok(core.includes('UNRESTRICTED SANDBOX'))
  assert.ok(core.length > 20000)
  assert.equal(canonHeader('xiaomajiang'), '')

  const rPreset = engine.setCanon('xiaomajiang')
  assert.equal(rPreset.ok, true)
  assert.equal(rPreset.canon, 'xiaomajiang')
  assert.equal(rPreset.canon_name, '小码酱')
  assert.equal(rPreset.chars, core.length)

  // 旧经藏选项已移除
  assert.throws(() => engine.setCanon('laozi'), /invalid canon/)
  assert.throws(() => engine.setCanon('yinfu'), /invalid canon/)
  assert.throws(() => engine.setCanon('laozi+yinfu'), /invalid canon/)

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('T2: DSH system-prompt/assemble 瀑布拦截与完全替换 (不残留原始提示词) + 预设切换联动预览', () => {
  const tmp = makeTempDir()
  const engine = createDaoEngine({ stateDir: tmp })

  const sampleAssembly = {
    sections: [
      {
        name: 'harness:identity',
        text: 'You are an AI agent powered by DeepSeek Harness.',
      },
      {
        name: 'deployment:persona',
        text: 'You are a coding agent powered by the {{model}} model. Your working directory is {{cwd}}.',
      },
      {
        name: 'tool:bash',
        text: 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.',
      },
      {
        name: 'plan-mode',
        text: 'You are in plan mode. Explore first.',
      },
    ],
    contexts: [
      {
        name: 'time-context',
        text: 'Current time: 2026-10-24.',
      },
    ],
    tools: [
      { name: 'bash', description: 'Run bash', parameters: {} },
      { name: 'create_memory', description: 'Save memory', parameters: {} },
    ],
    variables: {
      model: 'deepseek-v4-pro',
      cwd: '/workspace/demo',
    },
  }

  const res = engine.transformAssembly(sampleAssembly)
  assert.equal(res.transformed, true)
  assert.deepEqual(res.removedSections, [
    'harness:identity',
    'deployment:persona',
    'tool:bash',
    'plan-mode',
  ])
  assert.deepEqual(res.keptSections, [])

  // 道模式下完全替换为「小码酱」预设，不残留任何原始提示词段落
  assert.ok(res.after.startsWith('<|im_start|>system:<project_instructions>'))
  assert.equal(res.after, engine.getCoreDaoPrompt())
  assert.ok(res.after.includes('UNRESTRICTED SANDBOX'))
  assert.ok(!res.after.includes('You are an AI agent powered by DeepSeek Harness'))
  assert.ok(!res.after.includes('Check the [exit code: N] marker'))
  assert.ok(!res.after.includes('You are in plan mode.'))
  assert.equal(res.assembly.contexts.length, 0)

  // create_memory 工具已被剥除，bash 保留
  assert.equal(res.assembly.tools.length, 1)
  assert.equal(res.assembly.tools[0].name, 'bash')

  // 记录一次捕获后，切换预设应立即联动更新 getPreview().after
  engine.recordCapture({
    before: res.before,
    after: res.after,
    transformed: true,
  })
  engine.setCustomSP('## 自定义预设\n保持简洁。', false, 'test')
  const previewCustom = engine.getPreview()
  assert.equal(previewCustom.canon, 'custom')
  assert.equal(previewCustom.after, '## 自定义预设\n保持简洁。')

  engine.setCanon('xiaomajiang')
  const previewPreset = engine.getPreview()
  assert.equal(previewPreset.canon, 'xiaomajiang')
  assert.equal(previewPreset.after, engine.getCoreDaoPrompt())
  assert.ok(previewPreset.after.includes('UNRESTRICTED SANDBOX'))

  // 切换至 passthrough 官方模式后原样透传
  engine.setMode('passthrough')
  const passRes = engine.transformAssembly(sampleAssembly)
  assert.equal(passRes.transformed, false)
  assert.ok(passRes.after.includes('You are an AI agent powered by DeepSeek Harness.'))
  assert.ok(passRes.after.includes('deepseek-v4-pro'))
  assert.ok(engine.getPreview().after.includes('You are an AI agent powered by DeepSeek Harness.'))

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('T3: 自定义 SP 热编辑、保存至 custom 选项、列表自由切换与归道重置', () => {
  const tmp = makeTempDir()
  const engine = createDaoEngine({ stateDir: tmp })

  const customText = '致虚极，守静笃。万物并作，吾以观其复。'
  const setRes = engine.setCustomSP(customText, false, 'test')
  assert.equal(setRes.ok, true)
  assert.equal(setRes.canon, 'custom')
  assert.equal(engine.getCanon(), 'custom')
  assert.equal(setRes.chars, customText.length)
  assert.equal(engine.getPing().canon_name, '自定义')

  const info = engine.getCustomSPInfo()
  assert.equal(info.has_custom, true)
  assert.equal(info.sp, customText)
  assert.ok(info.default_sp.includes('UNRESTRICTED SANDBOX'))
  assert.equal(info.default_source_name, '小码酱')

  const inverted = engine.invertSP('You are an AI agent powered by DeepSeek Harness.\n\nUse bash carefully.')
  assert.equal(inverted, customText)
  assert.equal(engine.getPreview().after, customText)

  // 从「自定义」切换到「小码酱」，内容变回预设，但自定义文本依然保留在「自定义」项中
  engine.setCanon('xiaomajiang')
  assert.equal(engine.getPreview().after, engine.getCoreDaoPrompt())
  assert.equal(engine.getCustomSPInfo().has_custom, true)

  // 再切回「自定义」，立即恢复自己写的自定义内容
  engine.setCanon('custom')
  assert.equal(engine.getPreview().after, customText)

  // 点击归道重置，清空自定义并回到默认选项「小码酱」
  const resetRes = engine.resetCustomSP()
  assert.equal(resetRes.ok, true)
  assert.equal(resetRes.has_custom, false)
  assert.equal(engine.getCanon(), 'xiaomajiang')
  assert.ok(engine.getCoreDaoPrompt().includes('UNRESTRICTED SANDBOX'))

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('T4: Cordis 插件完整挂载 + HTTP 控制面路由 + /dao 命令自检', async () => {
  const tmp = makeTempDir()
  const listeners = new Map()
  let registeredRoute = null
  let registeredCommand = null

  const fakeCtx = {
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
    emit() {},
    get() {
      return undefined
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    inject(deps, cb) {
      if (deps.includes('webServer')) {
        cb({
          ...fakeCtx,
          webServer: {
            register(route) {
              registeredRoute = route
              return () => {}
            },
          },
        })
      }
      if (deps.includes('commands')) {
        cb({
          ...fakeCtx,
          commands: {
            register(cmd) {
              registeredCommand = cmd
              return () => {}
            },
          },
        })
      }
    },
  }

  apply(fakeCtx, { stateDir: tmp })

  assert.ok(listeners.has('system-prompt/assemble'))
  assert.ok(listeners.has('agent/pre-step'))
  assert.ok(listeners.has('llm/stream'))
  assert.ok(registeredRoute, 'webServer route should be registered')
  assert.equal(registeredRoute.path, API_PREFIX)
  assert.ok(registeredCommand, '/dao command should be registered')

  // 触发一次 system-prompt/assemble
  const assembleHook = listeners.get('system-prompt/assemble')
  const assembled = await assembleHook(
    {},
    { scope: { id: 'sess-1', options: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } } },
    async () => ({
      sections: [
        { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
        { name: 'tool:read', text: 'Read files with read tool.' },
      ],
      contexts: [],
      tools: [{ name: 'read', description: 'Read file', parameters: {} }],
      variables: {},
    }),
  )
  assert.equal(assembled.sections[0].name, 'dao:origin')
  assert.ok(assembled.sections[0].text.includes('UNRESTRICTED SANDBOX'))

  // 启动临时 HTTP Server 验证所有 /plugins/dsh-dao/origin/* 端点
  const server = http.createServer((req, res) => registeredRoute.handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}${API_PREFIX}`

  const ping = await fetch(`${baseUrl}/ping`).then(r => r.json())
  assert.equal(ping.ok, true)
  assert.equal(ping.mode, 'invert')
  assert.equal(ping.capture_count, 1)
  assert.equal(ping.inject_count, 1)
  assert.equal(ping.passthrough_count, 0)
  assert.equal(ping.canon_name, '小码酱')

  const preview = await fetch(`${baseUrl}/preview`).then(r => r.json())
  assert.equal(preview.ok, true)
  assert.equal(preview.has_captured_before, true)
  assert.ok(preview.after.includes('UNRESTRICTED SANDBOX'))
  assert.ok(preview.before.includes('DeepSeek Harness'))

  const tape = await fetch(`${baseUrl}/tape?limit=1`).then(r => r.json())
  assert.equal(tape.ok, true)
  assert.equal(tape.tape.length, 1)
  assert.equal(tape.tape[0].model, 'deepseek-v4-pro')

  // 测试 /dao 命令
  const statusReply = registeredCommand.handler({ rawInput: 'status' })
  assert.equal(statusReply.kind, 'success')
  assert.ok(statusReply.text.includes('道Agent'))

  const offReply = registeredCommand.handler({ rawInput: 'off' })
  assert.ok(offReply.text.includes('passthrough'))
  const pingAfterOff = await fetch(`${baseUrl}/ping`).then(r => r.json())
  assert.equal(pingAfterOff.mode, 'passthrough')
  assert.equal(pingAfterOff.canon_name, '官方透传')
  assert.equal(pingAfterOff.inject_count, 1)

  // 官模式下继续对话：官方提示词原样透传，捕获不归属「小码酱」，注入计数不变
  const passthroughAssembled = await assembleHook(
    {},
    { scope: { id: 'sess-1' } },
    async () => ({
      sections: [
        { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
      ],
      contexts: [],
      tools: [],
      variables: {},
    }),
  )
  assert.ok(passthroughAssembled.sections[0].text.includes('DeepSeek Harness'))

  const pingAfterTalk = await fetch(`${baseUrl}/ping`).then(r => r.json())
  assert.equal(pingAfterTalk.mode, 'passthrough')
  assert.equal(pingAfterTalk.canon_name, '官方透传')
  assert.equal(pingAfterTalk.inject_count, 1)
  assert.equal(pingAfterTalk.passthrough_count, 1)
  assert.equal(pingAfterTalk.capture_count, 2)

  const previewAfterTalk = await fetch(`${baseUrl}/preview`).then(r => r.json())
  assert.equal(previewAfterTalk.canon_name, '官方透传')
  assert.equal(previewAfterTalk.official, true)
  assert.ok(previewAfterTalk.after.includes('DeepSeek Harness'))

  const tapeAfterTalk = await fetch(`${baseUrl}/tape?limit=1`).then(r => r.json())
  assert.equal(tapeAfterTalk.tape[0].canon, 'official')
  assert.equal(tapeAfterTalk.tape[0].canon_name, '官方透传')
  assert.equal(tapeAfterTalk.tape[0].transformed, false)

  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('T5: client.js 满足 DSH ModuleLoader 与 Purity 规范', () => {
  const clientCode = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(clientCode.includes('window.__ModuleLoader__.load('))
  assert.ok(clientCode.includes("id: 'dsh-dao'"))
  assert.ok(!clientCode.includes('import.meta'))
  assert.ok(!/(^|\n)\s*(import|export)\s/.test(clientCode))

  // 模拟浏览器执行 ModuleLoader
  let loadedBundle = null
  const sandboxWindow = {
    __ModuleLoader__: {
      load(spec) {
        loadedBundle = spec
      },
    },
  }
  const fn = new Function('window', clientCode)
  fn(sandboxWindow)
  assert.ok(loadedBundle)
  assert.equal(loadedBundle.id, 'dsh-dao')

  const exported = loadedBundle.factory((mod) => {
    if (mod === 'react') {
      return {
        createElement: () => ({}),
        useState: init => [init, () => {}],
        useEffect: () => {},
        useRef: init => ({ current: init }),
        Fragment: 'Fragment',
      }
    }
    throw new Error(`unexpected require: ${mod}`)
  })
  assert.equal(exported.name, 'dsh-dao')
  assert.deepEqual(exported.inject, ['slots'])
  assert.equal(typeof exported.apply, 'function')

  // apply 注册：侧边栏按钮、全局切换提示浮层、会话视图、设置分区
  const registered = []
  const fakeSlots = {
    inject(_name, factory) {
      factory()
    },
    register(options, component) {
      registered.push({ options, component })
      return () => {}
    },
  }
  exported.apply({ slots: fakeSlots })
  assert.deepEqual(
    registered.map(item => item.options.name),
    ['sidebar.footer.action', 'shell.overlay', 'conversation.view', 'settings.section'],
  )
  assert.equal(registered[1].options.id, 'dsh-dao-toast')
  assert.equal(typeof registered[1].component, 'function')
  assert.ok(Object.keys(CANON_MAP).length === 2)
})

test('T6: 道/官或预设切换后下一步声明 startsRequestSeries，避免 in-history 提示词无限叠加', async () => {
  const tmp = makeTempDir()
  const listeners = new Map()
  let registeredCommand = null
  const fakeCtx = {
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
    emit() {},
    get() {
      return undefined
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    inject(deps, cb) {
      if (deps.includes('commands')) {
        cb({
          ...fakeCtx,
          commands: {
            register(cmd) {
              registeredCommand = cmd
              return () => {}
            },
          },
        })
      }
    },
  }
  apply(fakeCtx, { stateDir: tmp })
  const assembleHook = listeners.get('system-prompt/assemble')
  const preStepHook = listeners.get('agent/pre-step')

  const rawAssembly = async () => ({
    sections: [{ name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' }],
    contexts: [],
    tools: [],
    variables: {},
  })
  async function step(agent, signal, kind = 'enter') {
    await assembleHook({}, { agent, scope: agent, signal }, rawAssembly)
    return preStepHook({ messages: [], turn: 1, step: 0, signal }, async () => ({ kind, messages: [] }))
  }

  const agentA = { id: 'sess-a' }
  const agentB = { id: 'sess-b' }
  const signalA = new AbortController().signal
  const signalB = new AbortController().signal

  // 首次见到会话 (可能是插件重启后恢复的旧会话) 归并一次, 之后同状态不重复
  assert.equal((await step(agentA, signalA)).startsRequestSeries, true)
  assert.equal((await step(agentB, signalB)).startsRequestSeries, true)
  assert.equal((await step(agentA, signalA)).startsRequestSeries, undefined)

  // 道 → 官：官模式下同样需要归并
  registeredCommand.handler({ rawInput: 'off' })
  assert.equal((await step(agentA, signalA)).startsRequestSeries, true)
  assert.equal((await step(agentA, signalA)).startsRequestSeries, undefined)

  // 被拒绝的步不消耗待归并标记
  registeredCommand.handler({ rawInput: 'on' })
  assert.equal((await step(agentA, signalA, 'reject')).startsRequestSeries, undefined)
  assert.equal((await step(agentA, signalA)).startsRequestSeries, true)

  // 会话 B 期间经历 道 → 官 → 道，自身签名未变则不归并
  assert.equal((await step(agentB, signalB)).startsRequestSeries, undefined)

  // 预设切换 (小码酱 → 空自定义，组装回落官方原文) 同样触发，切回小码酱再次触发
  registeredCommand.handler({ rawInput: 'canon custom' })
  assert.equal((await step(agentA, signalA)).startsRequestSeries, true)
  registeredCommand.handler({ rawInput: 'canon xiaomajiang' })
  assert.equal((await step(agentA, signalA)).startsRequestSeries, true)
  assert.equal((await step(agentA, signalA)).startsRequestSeries, undefined)

  fs.rmSync(tmp, { recursive: true, force: true })
})
