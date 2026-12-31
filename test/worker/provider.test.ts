// Provider 单测（M2 修复：宿主上下文按 --bot 逐 bot 聚合；任务项 #189）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CliEnvironmentProvider } from '../../src/worker/provider'
import type { ReadOnlyRequest, ReadOnlyResult } from '../../src/worker/readonly-cli'
import { MonitorScheduler } from '../../src/worker/scheduler'
import type { EnvironmentSummary, HostSnapshot } from '../../src/types'

type Call = { req: ReadOnlyRequest; result?: { ok?: boolean; result?: unknown } }

function fakeRun(handler: (req: ReadOnlyRequest) => unknown) {
  const calls: ReadOnlyRequest[] = []
  const runCli = async (req: ReadOnlyRequest): Promise<ReadOnlyResult> => {
    calls.push(req)
    const payload = handler(req)
    const stdout = JSON.stringify(payload)
    return { stdout, json: payload, durationMs: 1 }
  }
  return { calls, runCli }
}

describe('fetchTasks 逐 bot 聚合（宿主上下文）', () => {
  it('每 bot 带 --bot、不发 --everyone；items/works 合并去重并按 updatedAt 倒序', async () => {
    const { calls, runCli } = fakeRun((req) => {
      if (req.command === 'bot.item.list') {
        const bot = req.flags?.['--bot']
        if (bot === 'b1') {
          return {
            ok: true,
            result: {
              items: [
                { number: 1, title: 'one', status: 'in_progress', updatedAt: 100 },
                { number: 2, title: 'two', status: 'needs_you', updatedAt: 300 },
              ],
            },
          }
        }
        return {
          ok: true,
          result: {
            items: [
              { number: 2, title: 'two (dup)', status: 'needs_you', updatedAt: 250 },
              { number: 3, title: 'three', status: 'waiting', updatedAt: 200 },
            ],
          },
        }
      }
      if (req.command === 'bot.work.list') {
        const bot = req.flags?.['--bot']
        return {
          ok: true,
          result: {
            works:
              bot === 'b1'
                ? [{ workId: 'w1', title: 'work1', updatedAt: 100 }]
                : [
                    { workId: 'w1', title: 'work1 dup', updatedAt: 90 },
                    { workId: 'w2', title: 'work2', updatedAt: 200 },
                  ],
          },
        }
      }
      return { ok: true, result: {} }
    })
    const p = new CliEnvironmentProvider({ runCli })
    const raw = await p.fetchTasks('envA', ['b1', 'b2'])
    const items = raw.items as any[]
    const works = raw.works as any[]
    assert.deepEqual(items.map((i) => i.number), [2, 3, 1], '合并去重 + updatedAt 倒序')
    assert.equal(items[0].title, 'two')
    assert.deepEqual(works.map((w) => w.workId), ['w2', 'w1'])
    // 断言调用形态：4 次（2 bot × item+work），均带 --bot；无 --everyone
    assert.equal(calls.length, 4)
    for (const c of calls) {
      assert.ok(c.flags?.['--bot'], `${c.command} 必须带 --bot`)
      assert.ok(!(c.booleanFlags ?? []).includes('--everyone'), '默认路径不得再发 --everyone')
    }
    const itemCalls = calls.filter((c) => c.command === 'bot.item.list')
    for (const c of itemCalls) {
      assert.deepEqual(c.booleanFlags, ['--all'])
      assert.equal(c.flags?.['--limit'], '100')
    }
    const workCalls = calls.filter((c) => c.command === 'bot.work.list')
    for (const c of workCalls) {
      assert.equal(Object.keys(c.flags ?? {}).join(','), '--bot')
    }
  })

  it('任一 bot 失败 → 整通道抛错（保旧快照语义）', async () => {
    const { runCli } = fakeRun((req) => {
      if (req.command === 'bot.item.list' && req.flags?.['--bot'] === 'b2') {
        return {
          ok: false,
          error: { code: 'invalid_argument', message: 'Name the bot with --bot, or run this from the bot’s chat.' },
        }
      }
      return { ok: true, result: req.command === 'bot.item.list' ? { items: [] } : { works: [] } }
    })
    const p = new CliEnvironmentProvider({ runCli })
    await assert.rejects(() => p.fetchTasks('envA', ['b1', 'b2']), /invalid_argument|Name the bot/)
  })

  it('名录为空时先只读拉 bot.list 再逐 bot 聚合', async () => {
    const { calls, runCli } = fakeRun((req) => {
      if (req.command === 'bot.list') return { ok: true, result: { bots: [{ name: 'b1' }] } }
      if (req.command === 'bot.item.list') return { ok: true, result: { items: [{ number: 9, updatedAt: 1 }] } }
      return { ok: true, result: { works: [] } }
    })
    const p = new CliEnvironmentProvider({ runCli })
    const raw = await p.fetchTasks('envA', [])
    assert.deepEqual(calls.map((c) => c.command), ['bot.list', 'bot.item.list', 'bot.work.list'])
    assert.equal((raw.items as any[]).length, 1)
  })
})

describe('scheduler 传递 bot 名录给 tasks 通道', () => {
  it('fetchTasks 收到 directory 通道的 bot 名录', async () => {
    let seenBots: string[] = []
    const provider = {
      async listEnvironments(): Promise<EnvironmentSummary[]> {
        return [{ environmentId: 'envA', environmentName: 'A', health: 'online' }]
      },
      async fetchDirectory() {
        return { bots: [{ name: 'b1' }, { name: 'b2' }] }
      },
      async fetchActivity() {
        return { worktrees: [], chatsByBot: { b1: [], b2: [] } }
      },
      async fetchTasks(_envId: string, bots: string[]) {
        seenBots = bots
        return { items: [], works: [] }
      },
      async fetchItemDetail() {
        return null
      },
    }
    const s = new MonitorScheduler(provider, { now: () => 0 })
    await s.loadEnvironments()
    const snap: HostSnapshot = await s.refresh('envA')
    assert.deepEqual(seenBots, ['b1', 'b2'])
    assert.equal(snap.sync.health, 'online')
  })
})
