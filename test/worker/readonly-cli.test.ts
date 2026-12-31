// Guard 四层防线单测（PRD AC-RO-2/3/4，任务项 #189 单 1）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  auditStats,
  buildReadOnlyArgv,
  ReadOnlyViolationError,
  resetAuditForTest,
  resolveOrcaBinary,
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
    assert.ok(Array.isArray(s.recent))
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
