// `orca plugin check` / `orca plugin shot --scenario` 的场景定义（单 2 范围）。
// 每个场景在全新 host 上渲染面板；monitor.* 请求全部用夹具桩住（不依赖 worker 实现状态），
// 时间戳按「当前时间」重基（最新活跃 = 1 分钟前），让 <RelativeTime> 展示自然。
import { defineCheck } from 'orca/testing'
import type {
  EnvironmentSummary,
  HostSnapshot,
  ItemCard,
  ItemDetail,
  WorkCard,
} from './types'
import {
  emptySnapshot,
  env,
  multiHostSnapshots,
  normalSnapshot,
  staleSnapshot,
  unreachableSnapshot,
} from './mock-fixtures'

// ── 时间重基：最新活跃时间对齐到「1 分钟前」 ──────────────
function maxTs(snap: HostSnapshot): number {
  const vals: number[] = []
  if (snap.sync.lastSuccessAt !== null) vals.push(snap.sync.lastSuccessAt)
  for (const g of snap.groups) vals.push(g.lastActivityAt)
  for (const b of snap.bots) if (b.lastKnownActivityAt !== null) vals.push(b.lastKnownActivityAt)
  for (const it of snap.items) if (it.updatedAt !== null) vals.push(it.updatedAt)
  for (const w of snap.works) if (w.updatedAt !== null) vals.push(w.updatedAt)
  return vals.length ? Math.max(...vals) : Date.now()
}

function shiftSnapshot(snap: HostSnapshot): HostSnapshot {
  const delta = Date.now() - 60_000 - maxTs(snap)
  const t = (v: number | null): number | null => (v === null ? null : v + delta)
  return {
    ...snap,
    sync: {
      ...snap.sync,
      lastSuccessAt: t(snap.sync.lastSuccessAt),
      lastAttemptAt: t(snap.sync.lastAttemptAt),
      nextRetryAt: t(snap.sync.nextRetryAt),
      channels: {
        directory: { ...snap.sync.channels.directory, lastSuccessAt: t(snap.sync.channels.directory.lastSuccessAt) },
        activity: { ...snap.sync.channels.activity, lastSuccessAt: t(snap.sync.channels.activity.lastSuccessAt) },
        tasks: { ...snap.sync.channels.tasks, lastSuccessAt: t(snap.sync.channels.tasks.lastSuccessAt) },
      },
    },
    groups: snap.groups.map((g) => ({
      ...g,
      lastActivityAt: g.lastActivityAt + delta,
      participants: g.participants.map((p) => ({ ...p, lastActivityAt: p.lastActivityAt + delta })),
      latestPreview: g.latestPreview ? { ...g.latestPreview, at: g.latestPreview.at + delta } : null,
    })),
    bots: snap.bots.map((b) => ({ ...b, lastKnownActivityAt: t(b.lastKnownActivityAt) })),
    items: snap.items.map((it) => ({ ...it, updatedAt: t(it.updatedAt) })),
    works: snap.works.map((w) => ({ ...w, updatedAt: t(w.updatedAt) })),
  }
}

// ── 场景夹具 ─────────────────────────────────────────────
const normal = shiftSnapshot(normalSnapshot('nas3143'))

const multiRaw = multiHostSnapshots()
const multi: Record<string, HostSnapshot> = {
  nas3143: shiftSnapshot(multiRaw.nas3143),
  'dev-server': shiftSnapshot(multiRaw['dev-server']),
}

const stale = shiftSnapshot(staleSnapshot('nas3143'))
const unreachable = shiftSnapshot(unreachableSnapshot('nas3143'))
const empty = shiftSnapshot(emptySnapshot('nas3143'))

// 已完成折叠场景：12 条 done（>10 条展示「还有 2 条已完成」）+ 2 条活跃
function doneHeavySnapshot(): HostSnapshot {
  const base = shiftSnapshot(normalSnapshot('nas3143'))
  const now = Date.now()
  const doneItems: ItemCard[] = Array.from({ length: 12 }, (_, i) => ({
    itemNumber: 100 + i,
    title: `已完成交付项 ${i + 1}`,
    status: 'done',
    ownerName: '项目经理',
    assigneeName: null,
    chatTitle: '小文的文武开发团队',
    question: null,
    wait: null,
    links: [],
    updatedAt: now - (i + 1) * 3600_000,
    linkedWorkIds: [],
  }))
  const doneWorks: WorkCard[] = [1, 2].map((n) => ({
    workId: `work-done-${n}`,
    title: `已合并分支工作 ${n}`,
    status: 'done',
    botName: 'glm一线程序员阿文',
    branch: `feat/done-${n}`,
    linkedPRUrl: `https://example.invalid/pr/${n}`,
    linkedItemNumber: 100,
    updatedAt: now - n * 7200_000,
  }))
  return {
    ...base,
    items: [...base.items, ...doneItems],
    works: [...base.works, ...doneWorks],
  }
}
const doneHeavy = doneHeavySnapshot()

// ── monitor.* 请求桩（全部 7 个只读契约 + 2 个事件不涉及）────────
function monitorRequests(envs: EnvironmentSummary[], snaps: Record<string, HostSnapshot>) {
  const fallback = Object.values(snaps)[0]
  const pick = (id: string): HostSnapshot => snaps[id] ?? fallback
  return {
    'monitor.listEnvironments': envs,
    'monitor.getSnapshot': ({ environmentId }: { environmentId: string }) => pick(environmentId),
    'monitor.refresh': ({ environmentId }: { environmentId: string }) => pick(environmentId),
    'monitor.setVisibility': { ok: true as const },
    'monitor.setPollInterval': { ok: true as const },
    'monitor.getAuditStats': {
      totalReads: 12,
      blockedViolations: 0,
      writeCount: 0 as const,
      recent: [],
    },
    'monitor.getItemDetail': ({ environmentId, itemNumber }: { environmentId: string; itemNumber: number }): ItemDetail | null => {
      const snap = pick(environmentId)
      const item = snap.items.find((it) => it.itemNumber === itemNumber)
      if (!item) return null
      return {
        item,
        linkedWorks: snap.works.filter(
          (w) => w.linkedItemNumber === itemNumber || item.linkedWorkIds.includes(w.workId),
        ),
      }
    },
  }
}

const oneEnv = (id: string, health: EnvironmentSummary['health']): EnvironmentSummary[] => [env(id, id, health)]

export default defineCheck({
  // 主场景（960/480 × 浅/深 四组 shot 的默认场景）
  normal: {
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: normal }),
  },
  // 多主机切换（AC-F1-2）
  'multi-host': {
    requests: monitorRequests(
      [env('nas3143', 'nas3143', 'online'), env('dev-server', 'dev-server', 'online')],
      multi,
    ),
  },
  // 滞后：保留快照 + 顶部提示（AC-F5-3）
  stale: {
    requests: monitorRequests(oneEnv('nas3143', 'stale'), { nas3143: stale }),
  },
  // 不可达错误态（AC-F1-3）
  unreachable: {
    requests: monitorRequests(oneEnv('nas3143', 'unreachable'), { nas3143: unreachable }),
  },
  // 空态（AC-F2-3）
  empty: {
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: empty }),
  },
  // Bot 联动筛选（AC-F3-3）
  filtered: {
    persisted: { plugin: { selectedBot: '项目经理' } },
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: normal }),
  },
  // 群聊只读详情视图（AC-F2-4）
  detail: {
    persisted: { plugin: { view: { kind: 'group', groupKey: 'nas3143::小文的文武开发团队' } } },
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: normal }),
  },
  // 已完成折叠默认态（14 条 done → 折叠，描述提示「还有 4 条已完成」，AC-F4-4）
  'done-collapsed': {
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: doneHeavy }),
  },
  // 已完成展开态（只展示最近 10 条 + 「还有 4 条已完成」）
  'done-expanded': {
    persisted: { plugin: { doneOpen: true } },
    requests: monitorRequests(oneEnv('nas3143', 'online'), { nas3143: doneHeavy }),
  },
})
