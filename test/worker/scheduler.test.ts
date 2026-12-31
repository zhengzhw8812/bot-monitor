// 调度器单测（架构方案 §4.4：隔离 / single-flight / 退避 / 快照保留 / 可见性降频）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { MonitorScheduler } from '../../src/worker/scheduler'
import type { MonitorDataProvider } from '../../src/worker/provider'
import type { EnvironmentSummary, HostSnapshot } from '../../src/types'

function fakeProvider(overrides: Partial<MonitorDataProvider> = {}): MonitorDataProvider & { calls: string[] } {
  const calls: string[] = []
  const base: MonitorDataProvider = {
    async listEnvironments(): Promise<EnvironmentSummary[]> {
      return [
        { environmentId: 'envA', environmentName: 'A主机', health: 'online' },
        { environmentId: 'envB', environmentName: 'B主机', health: 'online' },
      ]
    },
    async fetchDirectory(envId) {
      calls.push(`dir:${envId}`)
      return { bots: [{ name: 'bot1' }, { name: 'bot2' }] }
    },
    async fetchActivity(envId) {
      calls.push(`act:${envId}`)
      return {
        worktrees: [],
        chatsByBot: {
          bot1: [{ title: `${envId}-群`, lastActivityAt: 1000, lastSaid: 'hi', lastTurn: { state: 'settled' }, home: false, closed: false }],
          bot2: [],
        },
      }
    },
    async fetchTasks(envId) {
      calls.push(`tasks:${envId}`)
      return { items: [{ number: 1, title: `${envId}-item`, status: 'needs_you' }], works: [] }
    },
    async fetchItemDetail() {
      return null
    },
  }
  return Object.assign({}, base, overrides, { calls }) as MonitorDataProvider & { calls: string[] }
}

function setup(provider: MonitorDataProvider, nowRef: { t: number }) {
  return new MonitorScheduler(provider, { now: () => nowRef.t, pollIntervalSec: 10 })
}

describe('刷新与隔离', () => {
  it('refresh 填充快照且按 envId 隔离', async () => {
    const p = fakeProvider()
    const now = { t: 1000 }
    const s = setup(p, now)
    await s.loadEnvironments()
    const snapA = await s.refresh('envA')
    const snapB = await s.refresh('envB')
    assert.equal(snapA.environmentId, 'envA')
    assert.equal(snapA.groups[0].title, 'envA-群')
    assert.equal(snapB.groups[0].title, 'envB-群')
    assert.equal(snapA.items[0].title, 'envA-item')
    assert.equal(snapA.sync.health, 'online')
    // 快照互不串
    assert.equal(s.getSnapshot('envA').groups[0].title, 'envA-群')
    assert.equal(s.getSnapshot('envB').groups[0].title, 'envB-群')
  })

  it('single-flight：同 env×channel 在途只调用一次 provider', async () => {
    let resolveDir!: () => void
    const gate = new Promise<void>((res) => (resolveDir = res))
    const p = fakeProvider({
      async fetchDirectory() {
        await gate
        return { bots: [{ name: 'bot1' }] }
      },
    })
    const s = setup(p, { t: 1000 })
    const a = s.refresh('envA', ['directory'])
    const b = s.refresh('envA', ['directory'])
    resolveDir()
    await Promise.all([a, b])
    const dirCalls = p.calls.filter((c) => c === 'dir:envA').length
    // 注入的覆盖版 fetchDirectory 未 push calls，因此用另一路验证：
    const p2 = fakeProvider()
    const s2 = setup(p2, { t: 1000 })
    await Promise.all([s2.refresh('envA', ['directory']), s2.refresh('envA', ['directory'])])
    assert.equal(p2.calls.filter((c) => c === 'dir:envA').length, 1)
    assert.equal(dirCalls, 0)
  })
})

describe('失败保留快照与指数退避', () => {
  it('失败时保留上一份成功快照，连续失败按 10→20→40→60s 退避', async () => {
    let fail = false
    const p = fakeProvider({
      async fetchActivity(envId) {
        if (fail) throw new Error('CLI timeout after 8000ms')
        return {
          worktrees: [],
          chatsByBot: { bot1: [{ title: 'G', lastActivityAt: 500, lastSaid: 'ok', lastTurn: { state: 'settled' }, home: false, closed: false }] },
        }
      },
      async fetchDirectory() {
        return { bots: [{ name: 'bot1' }] }
      },
    })
    const now = { t: 10_000 }
    const s = setup(p, now)
    await s.loadEnvironments()
    await s.refresh('envA', ['directory', 'activity'])
    assert.equal(s.getSnapshot('envA').groups.length, 1)
    fail = true
    const expected = [10_000, 20_000, 40_000, 60_000]
    for (let i = 0; i < 4; i++) {
      now.t += 1000
      const snap = await s.refresh('envA', ['activity'])
      assert.equal(snap.sync.health, 'stale')
      assert.equal(snap.groups.length, 1, '失败必须保留上一份快照')
      assert.equal(snap.sync.consecutiveFailures, i + 1)
      assert.equal(snap.sync.nextRetryAt, now.t + expected[i])
      assert.ok(snap.sync.lastError?.includes('CLI timeout'))
    }
    // 恢复成功 → 清零退避
    fail = false
    now.t += 1000
    const ok = await s.refresh('envA', ['activity'])
    assert.equal(ok.sync.health, 'online')
    assert.equal(ok.sync.consecutiveFailures, 0)
    assert.equal(ok.sync.nextRetryAt, null)
  })

  it('从未成功时状态为 unreachable', async () => {
    const p = fakeProvider({
      async fetchDirectory() {
        throw new Error('connect refused')
      },
    })
    const s = setup(p, { t: 1000 })
    await s.loadEnvironments()
    const snap = await s.refresh('envA', ['directory'])
    assert.equal(snap.sync.health, 'unreachable')
  })
})

describe('P2-B/P2-C 按通道失败与快照保留', () => {
  it('activity 持续失败 + tasks 成功 → health 保持 stale 且 activity 退避升级', async () => {
    let actFail = true
    const p = fakeProvider({
      async fetchDirectory() {
        return { bots: [{ name: 'bot1' }] }
      },
      async fetchActivity() {
        if (actFail) throw new Error('bot.chats timeout')
        return { worktrees: [], chatsByBot: { bot1: [] } }
      },
      async fetchTasks(envId) {
        return { items: [{ number: 1, title: `${envId}-item`, status: 'in_progress' }], works: [] }
      },
    })
    const now = { t: 0 }
    const s = setup(p, now)
    await s.loadEnvironments()
    await s.refresh('envA', ['directory', 'activity', 'tasks'])
    assert.equal(s.getSnapshot('envA').sync.health, 'stale', 'activity 失败即 stale')

    // tasks 再次成功，不得把 activity 的错误/退避清零
    now.t += 5_000
    await s.refresh('envA', ['tasks'])
    let snap = s.getSnapshot('envA')
    assert.equal(snap.sync.health, 'stale', 'tasks 成功不得掩盖 activity 失败')
    assert.equal(snap.sync.channels.activity.lastError, 'bot.chats timeout')
    assert.equal(snap.sync.channels.activity.consecutiveFailures, 1)
    assert.equal(snap.sync.channels.activity.nextRetryAt, 0 + 10_000)

    // activity 再失败一次 → 退避升到 20s（独立于 tasks 的成功）
    now.t = 10_000
    await s.refresh('envA', ['activity'])
    snap = s.getSnapshot('envA')
    assert.equal(snap.sync.channels.activity.consecutiveFailures, 2)
    assert.equal(snap.sync.channels.activity.nextRetryAt, 10_000 + 20_000)
    assert.equal(snap.sync.consecutiveFailures, 2)
    assert.equal(snap.sync.nextRetryAt, 10_000 + 20_000)
    assert.equal(snap.sync.health, 'stale')

    // activity 恢复 → online 且退避清零
    actFail = false
    now.t += 20_000
    await s.refresh('envA', ['activity'])
    snap = s.getSnapshot('envA')
    assert.equal(snap.sync.health, 'online')
    assert.equal(snap.sync.channels.activity.consecutiveFailures, 0)
    assert.equal(snap.sync.channels.activity.nextRetryAt, null)
    assert.equal(snap.sync.consecutiveFailures, 0)
  })

  it('tasks 通道失败（works 拉取抛错）→ 保留旧 works 快照不清空', async () => {
    let worksFail = false
    const p = fakeProvider({
      async fetchDirectory() {
        return { bots: [{ name: 'bot1' }] }
      },
      async fetchActivity() {
        return { worktrees: [], chatsByBot: { bot1: [] } }
      },
      async fetchTasks(envId) {
        if (worksFail) throw new Error('bot.work.list failed')
        return {
          items: [{ number: 1, title: `${envId}-item`, status: 'in_progress' }],
          works: [{ workId: 'w1', title: '旧 work', status: 'in_progress', linkedItemNumber: 1 }],
        }
      },
    })
    const now = { t: 0 }
    const s = setup(p, now)
    await s.loadEnvironments()
    await s.refresh('envA', ['directory', 'activity', 'tasks'])
    assert.equal(s.getSnapshot('envA').works.length, 1)
    worksFail = true
    now.t += 30_000
    const snap = await s.refresh('envA', ['tasks'])
    assert.equal(snap.sync.health, 'stale')
    assert.equal(snap.works.length, 1, 'works 失败不得用空数组覆盖旧快照')
    assert.equal(snap.works[0].workId, 'w1')
    assert.equal(snap.sync.channels.tasks.lastError, 'bot.work.list failed')
  })

  it('getItemDetail 从快照 works 填充 linkedWorks', async () => {
    const prev = { t: 0 }
    const p = fakeProvider({
      async fetchDirectory() {
        return { bots: [{ name: 'bot1' }] }
      },
      async fetchActivity() {
        return { worktrees: [], chatsByBot: { bot1: [] } }
      },
      async fetchTasks(envId) {
        return {
          items: [{ number: 189, title: `${envId}-item`, status: 'in_progress' }],
          works: [
            { workId: 'w1', title: '数据层', status: 'in_progress', linkedItemNumber: 189 },
            { workId: 'w2', title: '无关工作', status: 'in_progress', linkedItemNumber: 999 },
          ],
        }
      },
      async fetchItemDetail(_envId, itemNumber) {
        return {
          item: {
            itemNumber,
            title: '数据层',
            status: 'in_progress',
            ownerName: null,
            assigneeName: null,
            chatTitle: null,
            question: null,
            wait: null,
            links: [],
            updatedAt: null,
            linkedWorkIds: [],
          },
          linkedWorks: [],
        }
      },
    })
    const s = setup(p, prev)
    await s.loadEnvironments()
    await s.refresh('envA')
    const detail = await s.getItemDetail('envA', 189)
    assert.ok(detail)
    assert.deepEqual(detail.linkedWorks.map((w) => w.workId), ['w1'])
    assert.deepEqual(detail.item.linkedWorkIds, ['w1'])
  })
})

describe('四档刷新与可见性降频', () => {
  it('手动档（0）tick 不触发刷新；10s 档 tick 到期触发', async () => {
    const p = fakeProvider()
    const now = { t: 0 }
    const s = setup(p, now)
    await s.loadEnvironments()
    s.setVisibility(true, 'envA')
    s.setPollInterval(0)
    now.t = 100_000
    s.tick()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(p.calls.length, 0, '手动档不应自动刷新')

    s.setPollInterval(10)
    now.t += 10_000 // 档位重排后到期
    s.tick()
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(p.calls.length > 0)
  })

  it('不可见时 activity 降频到 60s，恢复可见立即补拉', async () => {
    const p = fakeProvider()
    const now = { t: 0 }
    const s = setup(p, now)
    await s.loadEnvironments()
    s.setVisibility(true, 'envA')
    s.tick()
    await new Promise((r) => setTimeout(r, 20))
    const before = p.calls.length
    s.setVisibility(false, 'envA')
    now.t += 15_000 // 超过可见 10s 档但未到 60s 降频
    s.tick()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(p.calls.length, before, '后台 15s 不应触发（已降频 60s）')
    s.setVisibility(true, 'envA') // 恢复前台立即补拉
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(p.calls.length > before, '恢复可见应立即补拉')
  })
})
