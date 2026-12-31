// 静态源码只读审计（PRD AC-RO-2，任务项 #189 单 1）：
// ① 全仓库仅 src/worker/readonly-cli.ts 允许导入 node:child_process
// ② 仅 execFile，禁 shell: true / exec( / spawn(
// ③ 协议层无写语义 method，命令白名单无写动词
// ④ 全源码不允许网络客户端（http/https/net/fetch）直连远程
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = path.join(ROOT, 'src')

function walk(dir: string): string[] {
  const out: string[] = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx|js|mjs)$/.test(ent.name)) out.push(p)
  }
  return out
}

describe('AC-RO-2 静态只读审计', () => {
  const files = walk(SRC)

  it('仅 readonly-cli.ts 导入 child_process（execFile 无 shell）', () => {
    const offenders: string[] = []
    const allowed = path.join(SRC, 'worker', 'readonly-cli.ts')
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8')
      if (/child_process/.test(text) && f !== allowed) offenders.push(path.relative(ROOT, f))
    }
    assert.deepEqual(offenders, [], `除 readonly-cli.ts 外不得引用 child_process: ${offenders.join(', ')}`)
    const cli = fs.readFileSync(allowed, 'utf8')
    assert.ok(/execFile\s*\(/.test(cli), 'readonly-cli 必须使用 execFile')
    assert.ok(!/\bexec\(/.test(cli), '禁止 exec（shell 注入面）')
    assert.ok(!/\bspawn\(/.test(cli), '禁止 spawn')
    assert.ok(/shell:\s*false/.test(cli), 'execFile 必须显式 shell: false')
    assert.ok(!/shell:\s*true/.test(cli), '禁止 shell: true')
  })

  it('全源码无网络客户端直连（禁 fetch/http/https/net 模块）', () => {
    const offenders: string[] = []
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8')
      if (/from\s+['"]node:(http|https|net|child_process)['"]/.test(text) && !f.endsWith('readonly-cli.ts')) {
        offenders.push(path.relative(ROOT, f))
      }
      if (/\bfetch\s*\(/.test(text)) offenders.push(`${path.relative(ROOT, f)}:fetch`)
    }
    assert.deepEqual(offenders, [], `禁止绕过只读 CLI 出口的网络调用: ${offenders.join(', ')}`)
  })

  it('协议层只声明只读 RPC（无写语义 method）', () => {
    const proto = fs.readFileSync(path.join(SRC, 'protocol.ts'), 'utf8')
    const methods = [...proto.matchAll(/'(monitor\.[a-zA-Z]+)'\s*:/g)].map((m) => m[1])
    assert.ok(methods.length >= 7, `协议方法数量异常: ${methods.join(',')}`)
    const allowedMethods = new Set([
      'monitor.listEnvironments',
      'monitor.getSnapshot',
      'monitor.refresh',
      'monitor.getItemDetail',
      'monitor.setVisibility',
      'monitor.setPollInterval',
      'monitor.getAuditStats',
      'monitor.snapshotUpdated',
      'monitor.envsUpdated',
    ])
    for (const m of methods) assert.ok(allowedMethods.has(m), `未在只读契约中的方法: ${m}`)
    const writeVerbs = /\b(send|reply|worker-start|item\.add|item\.set|item\.done|item\.cancel|kill|delete|create|memory)\b/i
    assert.ok(!writeVerbs.test(proto), '协议层出现写动词')
  })

  it('白名单注册表仅含 8 条只读命令', () => {
    const cli = fs.readFileSync(path.join(SRC, 'worker', 'readonly-cli.ts'), 'utf8')
    const ids = [...cli.matchAll(/^\s*'([a-z.]+)':\s*\{/gm)].map((m) => m[1])
    const expected = [
      'environment.list', 'host.list', 'bot.list', 'bot.chats',
      'bot.work.list', 'bot.item.list', 'bot.item.show', 'worktree.ps',
    ]
    for (const id of expected) assert.ok(ids.includes(id), `注册表缺只读命令: ${id}`)
    assert.equal(ids.length, expected.length, `注册表出现未预期命令: ${ids.join(',')}`)
  })
})
