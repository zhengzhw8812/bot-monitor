// Guard 四层防线单测（PRD AC-RO-2/3/4，任务项 #189 单 1）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  auditStats,
  buildReadOnlyArgv,
  ReadOnlyViolationError,
  resetAuditForTest,
  resolveOrcaBinary,
  runReadOnlyCli,
  sanitizeEnv,
} from '../../src/worker/readonly-cli'

const ENV = 'nas3143'

describe('第一层：命令白名单', () => {
  it('白名单内命令生成 argv', () => {
    const { argv } = buildReadOnlyArgv({ command: 'bot.list', environmentId: ENV })
    assert.deepEqual(argv, ['bot', 'list', '--environment', ENV, '--json'])
  })
  it('白名单外命令硬拒绝', () => {
    for (const cmd of ['orchestration send', 'bot item set', 'manage_task kill', 'automations create']) {
      assert.throws(() => buildReadOnlyArgv({ command: cmd as never, environmentId: ENV }), ReadOnlyViolationError)
    }
  })
  it('Object.hasOwn 防原型链绕过', () => {
    assert.throws(() => buildReadOnlyArgv({ command: 'toString' as never, environmentId: ENV }), ReadOnlyViolationError)
  })
})

describe('第二层：环境参数与零凭据（AC-RO-4）', () => {
  it('requiresEnvironment 缺 environmentId 拒绝', () => {
    assert.throws(() => buildReadOnlyArgv({ command: 'bot.list' }), ReadOnlyViolationError)
  })
  it('environmentId 非法字符拒绝', () => {
    for (const bad of ['a b', 'a;b', 'x|y', '#p', 'a/b']) {
      assert.throws(() => buildReadOnlyArgv({ command: 'bot.list', environmentId: bad }), ReadOnlyViolationError)
    }
  })
  it('- 开头 environmentId 拒绝（防参数走私）', () => {
    assert.throws(() => buildReadOnlyArgv({ command: 'bot.list', environmentId: '--evil' }), ReadOnlyViolationError)
  })
  it('--pairing-code/--token 等凭据 flag 硬禁止', () => {
    assert.throws(
      () => buildReadOnlyArgv({ command: 'bot.item.list', environmentId: ENV, flags: { '--pairing-code': 'x' } }),
      ReadOnlyViolationError,
    )
    assert.throws(
      () => buildReadOnlyArgv({ command: 'bot.item.list', environmentId: ENV, flags: { '--token': 't' } }),
      ReadOnlyViolationError,
    )
  })
})

describe('第三层：flag 白名单与值校验', () => {
  it('flag 不在白名单拒绝', () => {
    assert.throws(
      () => buildReadOnlyArgv({ command: 'bot.chats', environmentId: ENV, flags: { '--cursor': '5' } }),
      ReadOnlyViolationError,
    )
  })
  it('空值/NUL/- 开头值拒绝', () => {
    for (const v of ['', '\0', '-x']) {
      assert.throws(
        () => buildReadOnlyArgv({ command: 'bot.chats', environmentId: ENV, flags: { '--bot': v } }),
        ReadOnlyViolationError,
      )
    }
  })
  it('键值/布尔/位置参数合法组合', () => {
    const { argv } = buildReadOnlyArgv({
      command: 'bot.item.list',
      environmentId: ENV,
      flags: { '--status': 'needs_you', '--limit': '100' },
      booleanFlags: ['--everyone', '--all'],
    })
    assert.deepEqual(argv, [
      'bot', 'item', 'list', '--status', 'needs_you', '--limit', '100',
      '--everyone', '--all', '--environment', ENV, '--json',
    ])
  })
  it('bot.item.show 位置参数必须纯数字', () => {
    assert.throws(
      () => buildReadOnlyArgv({ command: 'bot.item.show', environmentId: ENV, positional: 'abc' }),
      ReadOnlyViolationError,
    )
    const { argv } = buildReadOnlyArgv({ command: 'bot.item.show', environmentId: ENV, positional: '189' })
    assert.ok(argv.includes('189'))
  })
})

describe('第四层：最终 argv 二次断言（写动词黑名单）', () => {
  it('位置 token 命中写动词黑名单拒绝', () => {
    assert.throws(
      () => buildReadOnlyArgv({ command: 'bot.chats', environmentId: ENV, flags: { '--bot': 'send' } }),
      ReadOnlyViolationError,
    )
  })
})

describe('审计与卫生', () => {
  it('auditStats 恒有 writeCount=0 与环形缓冲', () => {
    resetAuditForTest()
    const s = auditStats()
    assert.equal(s.writeCount, 0)
    assert.equal(s.runtimeErrors, 0)
    assert.ok(Array.isArray(s.recent))
  })

  it('execFile 失败时解析 stdout JSON 错误（exit code + error.code + message）', async () => {
    resetAuditForTest()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-fake-cli-'))
    const bin = path.join(dir, 'orca-fake')
    fs.writeFileSync(
      bin,
      '#!/bin/sh\nprintf \'%s\' \'{"ok":false,"error":{"code":"invalid_argument","message":"Name the bot with --bot, or run this from the bot’s chat.","data":{"validFlags":["all","bot","limit"]}}}\'\nexit 1\n',
      { mode: 0o755 },
    )
    try {
      await assert.rejects(
        () =>
          runReadOnlyCli(
            { command: 'bot.item.list', environmentId: ENV, flags: { '--limit': '100' } },
            { ...process.env, ORCA_CLI_COMMAND: bin },
          ),
        (err: Error & { cliErrorCode?: string; exitCode?: number }) => {
          assert.match(err.message, /CLI bot\.item\.list failed \(exit 1\): invalid_argument: Name the bot with --bot/)
          assert.match(err.message, /validFlags: all,bot,limit/)
          assert.equal(err.cliErrorCode, 'invalid_argument')
          assert.equal(err.exitCode, 1)
          return true
        },
      )
      // 运行时失败计入 runtimeErrors，不计 blockedViolations
      const st = auditStats()
      assert.equal(st.runtimeErrors, 1)
      assert.equal(st.blockedViolations, 0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('审计计数拆分：真正违规计 blockedViolations，运行时失败计 runtimeErrors', async () => {
    resetAuditForTest()
    // ① 真正违规（Guard 执行前硬拒绝）→ blockedViolations++
    assert.throws(
      () => runReadOnlyCli({ command: 'orchestration send' as never, environmentId: ENV }),
      ReadOnlyViolationError,
    )
    let st = auditStats()
    assert.equal(st.blockedViolations, 1)
    assert.equal(st.runtimeErrors, 0)
    assert.equal(st.totalReads, 0)
    assert.equal(st.recent[0].rejected, true)

    // ② CLI 运行时失败（非零退出/不可达）→ runtimeErrors++，不污染 blockedViolations
    await assert.rejects(
      () =>
        runReadOnlyCli(
          { command: 'bot.list', environmentId: ENV },
          { ...process.env, ORCA_CLI_COMMAND: '/bin/false' },
        ),
    )
    st = auditStats()
    assert.equal(st.blockedViolations, 1, '运行时失败不得计入违规')
    assert.equal(st.runtimeErrors, 1)
    const last = st.recent[st.recent.length - 1]
    assert.equal(last.rejected, false)
    assert.equal(last.runtimeError, true)
    assert.equal(last.ok, false)

    // ③ 成功读取 → totalReads++，writeCount 仍 0
    await runReadOnlyCli(
      { command: 'bot.list', environmentId: ENV },
      { ...process.env, ORCA_CLI_COMMAND: '/bin/echo' },
    )
    st = auditStats()
    assert.equal(st.totalReads, 1)
    assert.equal(st.blockedViolations, 1)
    assert.equal(st.runtimeErrors, 1)
    assert.equal(st.writeCount, 0)
  })
  it('sanitizeEnv 剥离 ORCA_*/ELECTRON_*/NODE_OPTIONS', () => {
    const clean = sanitizeEnv({
      ORCA_SESSION_ID: 'x',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--inspect',
      PATH: '/usr/bin',
      HOME: '/home/tony',
    })
    assert.deepEqual(Object.keys(clean).sort(), ['HOME', 'PATH'])
  })
  it('resolveOrcaBinary 尊重显式非 - 开头的 ORCA_CLI_COMMAND', () => {
    assert.equal(resolveOrcaBinary({ ORCA_CLI_COMMAND: '/opt/orca/bin/orca' }), '/opt/orca/bin/orca')
    assert.equal(resolveOrcaBinary({ ORCA_CLI_COMMAND: '-rm' }), 'orca')
  })
})
