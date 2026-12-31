// 分层轮询调度器（任务项 #189 单 1，架构方案 §4.4）：
// - Record<environmentId, HostSnapshot> 隔离，绝不跨主机串数据
// - 分层节奏 activity 10s / tasks 30s / directory 60s（四档 5/10/30/0）
// - 后台（visible=false）降频：activity 60s / tasks 120s / directory 暂停
// - Single-flight 去重（envId:channel）、指数退避（10→20→40→60s 上限 60s）
// - 失败保留上一份成功快照不清空（AC-F5-3）
import type {
  EnvironmentSummary,
  HostSnapshot,
  ItemDetail,
  PollChannel,
  PollIntervalSec,
  SyncHealth,
} from '../types'
import type { MonitorDataProvider, RawJson } from './provider'
import { aggregateGroups, buildTasks, fuseBots } from './normalizer'

export interface SchedulerOptions {
  pollIntervalSec?: PollIntervalSec
  /** 可注入时钟（单测确定性）。 */
  now?: () => number
  /** 快照变化回调（worker 转发 snapshotUpdated 事件）。 */
  onChange?: (snapshot: HostSnapshot) => void
  /** 环境列表变化回调。 */
  onEnvsChange?: (envs: EnvironmentSummary[]) => void
}

const BACKOFF_STEPS = [10_000, 20_000, 40_000, 60_000]

function emptySnapshot(envId: string, name: string): HostSnapshot {
  return {
    environmentId: envId,
    environmentName: name,
    sync: {
      health: 'idle',
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastError: null,
      consecutiveFailures: 0,
      nextRetryAt: null,
      channels: {
        directory: { lastSuccessAt: null, lastError: null },
        activity: { lastSuccessAt: null, lastError: null },
        tasks: { lastSuccessAt: null, lastError: null },
      },
    },
    groups: [],
    bots: [],
    items: [],
    works: [],
  }
}

export class MonitorScheduler {
  private readonly provider: MonitorDataProvider
  private readonly now: () => number
  private readonly onChange?: (snapshot: HostSnapshot) => void
  private readonly onEnvsChange?: (envs: EnvironmentSummary[]) => void

  private environments: EnvironmentSummary[] = []
  private readonly snapshots = new Map<string, HostSnapshot>()
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly nextDue = new Map<string, number>()
  /** 按 env×channel 维度记连续失败次数（P2-B：退避互不干扰）。 */
  private readonly channelFailures = new Map<string, number>()
  private readonly lastRaw = new Map<string, { directory?: RawJson; activity?: RawJson; tasks?: RawJson }>()

  private intervalSec: PollIntervalSec
  private visible = true
  private activeEnvironmentId: string | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(provider: MonitorDataProvider, opts: SchedulerOptions = {}) {
    this.provider = provider
    this.now = opts.now ?? (() => Date.now())
    this.onChange = opts.onChange
    this.onEnvsChange = opts.onEnvsChange
    this.intervalSec = opts.pollIntervalSec ?? 10
  }

  // ---- 环境与快照读取 ----

  async loadEnvironments(): Promise<EnvironmentSummary[]> {
    const envs = await this.provider.listEnvironments()
    this.environments = envs
    for (const e of envs) {
      if (!this.snapshots.has(e.environmentId)) {
        this.snapshots.set(e.environmentId, emptySnapshot(e.environmentId, e.environmentName))
      }
    }
    this.onEnvsChange?.(envs)
    return envs
  }

  listEnvironments(): EnvironmentSummary[] {
    return [...this.environments]
  }

  getSnapshot(envId: string): HostSnapshot {
    const snap = this.snapshots.get(envId)
    if (snap) return snap
    const env = this.environments.find((e) => e.environmentId === envId)
    return emptySnapshot(envId, env?.environmentName ?? envId)
  }

  // ---- 刷新（Single-flight + 失败保快照 + 指数退避）----

  /** 触发指定环境的刷新（可选通道）。同 env×channel 在途时复用同一 Promise。
   *  activity 依赖 directory 的 bot 名录（bot chats 为 per-bot），故 directory 先行。 */
  async refresh(envId: string, channels: PollChannel[] = ['directory', 'activity', 'tasks']): Promise<HostSnapshot> {
    const set = new Set(channels)
    if (set.has('directory')) {
      await this.refreshChannel(envId, 'directory')
      set.delete('directory')
    }
    await Promise.all([...set].map((ch) => this.refreshChannel(envId, ch)))
    return this.getSnapshot(envId)
  }

  private refreshChannel(envId: string, channel: PollChannel): Promise<void> {
    const key = `${envId}:${channel}`
    const existing = this.inFlight.get(key)
    if (existing) return existing // single-flight 去重
    const p = this.doRefreshChannel(envId, channel).finally(() => {
      this.inFlight.delete(key)
    })
    this.inFlight.set(key, p)
    return p
  }

  private async doRefreshChannel(envId: string, channel: PollChannel): Promise<void> {
    const snap = this.snapshots.get(envId) ?? emptySnapshot(envId, envId)
    this.snapshots.set(envId, snap)
    const startedAt = this.now()
    snap.sync.lastAttemptAt = startedAt
    snap.sync.health = snap.sync.lastSuccessAt ? 'syncing' : 'syncing'

    try {
      const raw = this.lastRaw.get(envId) ?? {}
      if (channel === 'directory') {
        raw.directory = await this.provider.fetchDirectory(envId)
        const prevBots = snap.bots
        snap.bots = fuseBots(
          raw.directory?.bots ?? [],
          raw.activity?.chatsByBot ?? {},
          raw.activity?.worktrees ?? [],
          snap.items,
          snap.groups,
          { chatsFailed: raw.activity?.chatsFailed, prevBots },
        )
      } else if (channel === 'activity') {
        // 若 directory 尚未加载（如 tick 先到 activity 档），先补拉名录保证 bot chats 有目标
        if (!raw.directory) {
          await this.refreshChannel(envId, 'directory')
          raw.directory = this.lastRaw.get(envId)?.directory
        }
        const botNames = (raw.directory?.bots ?? []).map((b: any) => String(b?.name ?? '')).filter(Boolean)
        raw.activity = await this.provider.fetchActivity(envId, botNames)
        const prevBots = snap.bots
        snap.groups = aggregateGroups(envId, raw.activity?.chatsByBot ?? {})
        snap.bots = fuseBots(
          raw.directory?.bots ?? [],
          raw.activity?.chatsByBot ?? {},
          raw.activity?.worktrees ?? [],
          snap.items,
          snap.groups,
          { chatsFailed: raw.activity?.chatsFailed, prevBots },
        )
      } else {
        // 若目录尚未加载先补拉（tasks 需 bot 名录逐 bot --bot 聚合）
        if (!raw.directory) {
          await this.refreshChannel(envId, 'directory')
          raw.directory = this.lastRaw.get(envId)?.directory
        }
        const botNames = (raw.directory?.bots ?? []).map((b: any) => String(b?.name ?? '')).filter(Boolean)
        raw.tasks = await this.provider.fetchTasks(envId, botNames)
        const built = buildTasks(raw.tasks?.items ?? [], raw.tasks?.works ?? [], raw.activity?.worktrees ?? [])
        snap.items = built.items
        snap.works = built.works
        snap.groups = snap.groups.map((g) => ({
          ...g,
          waitingOn: snap.items.some((it) => it.status === 'needs_you' && it.chatTitle === g.title)
            ? '待主人拍板'
            : g.waitingOn,
        }))
      }
      this.lastRaw.set(envId, raw)
      const now = this.now()
      const key = `${envId}:${channel}`
      this.channelFailures.set(key, 0)
      const prevState = snap.sync.channels[channel]
      snap.sync.channels[channel] = {
        lastSuccessAt: now,
        lastError: null,
        consecutiveFailures: 0,
        nextRetryAt: null,
        lastAttemptAt: startedAt,
      }
      void prevState
      this.recomputeSyncHealth(snap)
      this.scheduleNext(envId, channel, now)
      this.emit(snap)
    } catch (err) {
      const now = this.now()
      const msg = err instanceof Error ? err.message : String(err)
      const key = `${envId}:${channel}`
      const count = (this.channelFailures.get(key) ?? 0) + 1
      this.channelFailures.set(key, count)
      const step = BACKOFF_STEPS[Math.min(count - 1, BACKOFF_STEPS.length - 1)]
      const nextRetryAt = now + step
      // P2-B：失败/退避按通道维度独立记录；聚合 health/lastError 由 recompute 得出最差值
      const prevState = snap.sync.channels[channel]
      snap.sync.channels[channel] = {
        ...prevState,
        lastError: msg,
        consecutiveFailures: count,
        nextRetryAt,
        lastAttemptAt: startedAt,
      }
      // 快照内容保持不动（AC-F5-3 失败保留上一份成功快照）
      this.recomputeSyncHealth(snap)
      this.nextDue.set(key, nextRetryAt)
      this.emit(snap)
    }
  }

  /** P2-B：快照级健康态按三通道聚合（最差通道决定 stale/unreachable）。 */
  private recomputeSyncHealth(snap: HostSnapshot): void {
    const channels: PollChannel[] = ['directory', 'activity', 'tasks']
    let anyError = false
    let maxFailures = 0
    let earliestRetry: number | null = null
    let firstError: string | null = null
    let maxSuccess: number | null = null
    for (const ch of channels) {
      const st = snap.sync.channels[ch]
      if (st.lastError) {
        anyError = true
        maxFailures = Math.max(maxFailures, st.consecutiveFailures ?? 0)
        if (st.nextRetryAt != null && (earliestRetry == null || st.nextRetryAt < earliestRetry)) {
          earliestRetry = st.nextRetryAt
        }
        if (firstError == null) firstError = st.lastError
      }
      if (st.lastSuccessAt != null && (maxSuccess == null || st.lastSuccessAt > maxSuccess)) {
        maxSuccess = st.lastSuccessAt
      }
    }
    snap.sync.lastSuccessAt = maxSuccess
    snap.sync.consecutiveFailures = maxFailures
    snap.sync.lastError = firstError
    snap.sync.nextRetryAt = earliestRetry
    snap.sync.health = anyError ? (maxSuccess != null ? 'stale' : 'unreachable') : 'online'
    if (!anyError && maxSuccess != null) {
      snap.sync.health = 'online'
    }
  }

  private scheduleNext(envId: string, channel: PollChannel, now: number): void {
    const delay = this.channelInterval(channel)
    this.nextDue.set(`${envId}:${channel}`, delay < 0 ? Number.MAX_SAFE_INTEGER : now + delay)
  }

  /** 通道间隔（受四档设置与可见性影响）；返回 -1 表示暂停。 */
  private channelInterval(channel: PollChannel): number {
    const base = this.intervalSec
    if (base === 0) return -1 // 手动档：仅手动刷新
    const visible = this.visible
    if (channel === 'activity') {
      if (!visible) return 60_000
      return base * 1000
    }
    if (channel === 'tasks') {
      if (!visible) return 120_000
      return Math.max(base * 3, 15) * 1000
    }
    // directory
    if (!visible) return -1 // 后台暂停
    return base >= 30 ? 120_000 : 60_000
  }

  // ---- 可见性与频率设置（AC-F5-1 / §5.2-4）----

  setPollInterval(sec: PollIntervalSec): void {
    this.intervalSec = sec
    const now = this.now()
    for (const env of this.snapshots.keys()) {
      for (const ch of ['directory', 'activity', 'tasks'] as PollChannel[]) {
        this.scheduleNext(env, ch, now)
      }
    }
    if (this.timer) this.startTimer()
  }

  getPollInterval(): PollIntervalSec {
    return this.intervalSec
  }

  setVisibility(visible: boolean, activeEnvironmentId: string | null): void {
    const wasVisible = this.visible
    this.visible = visible
    this.activeEnvironmentId = activeEnvironmentId
    if (!visible) {
      // 后台降频：按新间隔重排
      const now = this.now()
      for (const env of this.snapshots.keys()) {
        for (const ch of ['directory', 'activity', 'tasks'] as PollChannel[]) {
          this.scheduleNext(env, ch, now)
        }
      }
      return
    }
    // 恢复前台：立即补拉当前环境一次（§5.2-4）
    if (!wasVisible && activeEnvironmentId) {
      void this.refresh(activeEnvironmentId)
    }
  }

  /** 定时 tick（单测可直接驱动；也供 startTimer 调用）。 */
  tick(): void {
    const now = this.now()
    const targets = this.activeEnvironmentId ? [this.activeEnvironmentId] : this.environments.map((e) => e.environmentId)
    for (const envId of targets) {
      for (const ch of ['activity', 'tasks', 'directory'] as PollChannel[]) {
        if (this.channelInterval(ch) < 0) continue
        const due = this.nextDue.get(`${envId}:${ch}`) ?? 0
        if (now >= due && !this.inFlight.has(`${envId}:${ch}`)) {
          void this.refreshChannel(envId, ch)
        }
      }
    }
  }

  startTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => this.tick(), 1000)
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async getItemDetail(envId: string, itemNumber: number): Promise<ItemDetail | null> {
    const detail = await this.provider.fetchItemDetail(envId, itemNumber)
    if (!detail) return null
    // Fix 5：从本环境缓存快照 works 按 item.linkedWorkIds / work.linkedItemNumber 过滤填充
    const works = this.snapshots.get(envId)?.works ?? []
    const ids = new Set(detail.item.linkedWorkIds ?? [])
    const linked = works.filter((w) => ids.has(w.workId) || w.linkedItemNumber === itemNumber)
    detail.linkedWorks = linked
    if (!detail.item.linkedWorkIds || detail.item.linkedWorkIds.length === 0) {
      detail.item.linkedWorkIds = linked.map((w) => w.workId)
    }
    return detail
  }

  private emit(snap: HostSnapshot): void {
    this.onChange?.(JSON.parse(JSON.stringify(snap)) as HostSnapshot)
  }
}
