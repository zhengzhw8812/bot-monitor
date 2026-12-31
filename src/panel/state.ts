// 面板状态（atoms + 只读动作）。所有远程数据只经 src/protocol.ts 的 monitor.* 请求，
// 不直接调 CLI / fetch（AC-RO-2）。
import { atom, plugin, read, set, update, type PanelContext, type ReadonlyAtom } from 'orca'
import type {
  EnvironmentSummary,
  HostSnapshot,
  ItemDetail,
  PollIntervalSec,
  ReadOnlyAuditStats,
} from '../types'
import type { StatusFilter, TypeFilter } from './format'

export type ViewState = { kind: 'home' } | { kind: 'group'; groupKey: string }

export interface ItemDetailState {
  environmentId: string
  itemNumber: number
  detail: ItemDetail | null
}

// ── 状态 ──────────────────────────────────────────────
export const environments = atom<EnvironmentSummary[]>([])
/** 当前选中主机（AC-F1-1 单主机自动选中；持久化记忆）。 */
export const activeEnvId = atom<string>('activeEnvId', '', { persist: 'plugin' })
/** 按 environmentId 隔离的快照缓存（PRD §2.1）。 */
export const snapshots = atom<Record<string, HostSnapshot>>({})
/** 刷新档位（AC-F5-1：5s/10s/30s/手动=0，持久化）。 */
export const pollIntervalSec = atom<PollIntervalSec>('pollIntervalSec', 10, { persist: 'storage' })
/** Bot 联动筛选（AC-F3-3；null=未筛选）。 */
export const selectedBot = atom<string | null>('selectedBot', null, { persist: 'plugin' })
/** A3 顶栏关键词过滤（本地过滤，不落盘；清空即恢复）。 */
export const searchQuery = atom<string>('searchQuery', '')
/** V1.2 B1：群聊置顶（纯本地状态，plugin 持久化；不产生任何远程调用）。 */
export const pinnedGroups = atom<string[]>('pinnedGroups', [], { persist: 'plugin' })
/** 视图：总览 / 群聊只读详情（AC-F2-4）。 */
export const view = atom<ViewState>('view', { kind: 'home' }, { persist: 'plugin' })
export const typeFilter = atom<TypeFilter>('typeFilter', 'all')
export const statusFilter = atom<StatusFilter>('statusFilter', 'all')
/** 「已完成」折叠区是否展开（AC-F4-4 默认折叠）。 */
export const doneOpen = atom<boolean>('doneOpen', false, { persist: 'plugin' })
export const loading = atom<boolean>(true)
export const syncing = atom<boolean>(false)
export const panelError = atom<string | null>(null)
export const refreshError = atom<string | null>(null)
export const auditStats = atom<ReadOnlyAuditStats | null>(null)
export const itemDetail = atom<ItemDetailState | null>(null)

// ── 工具 ──────────────────────────────────────────────
export function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message)
  return String(e)
}

export function updateSnapshot(environmentId: string, snapshot: HostSnapshot): void {
  update(snapshots, (all) => ({ ...all, [environmentId]: snapshot }))
}

export function activeSnapshot(): HostSnapshot | null {
  const id = read(activeEnvId)
  if (!id) return null
  return read(snapshots)[id] ?? null
}

// ── 动作（全部只读）──────────────────────────────────
export async function bootstrap(): Promise<void> {
  set(loading, true)
  set(panelError, null)
  try {
    const envs = await plugin.request('monitor.listEnvironments')
    set(environments, envs)
    const current = read(activeEnvId)
    const target = pickDefaultEnvironment(envs, current)
    if (target) {
      set(activeEnvId, target.environmentId)
      const snap = await plugin.request('monitor.getSnapshot', { environmentId: target.environmentId })
      updateSnapshot(target.environmentId, snap)
    } else {
      set(activeEnvId, '')
    }
    // 把持久化的刷新偏好同步给 worker
    void plugin.request('monitor.setPollInterval', { intervalSec: read(pollIntervalSec) }).catch(() => {})
    void fetchAudit()
  } catch (e) {
    set(panelError, errorText(e))
  } finally {
    set(loading, false)
  }
}

export async function selectEnvironment(environmentId: string): Promise<void> {
  if (!environmentId || environmentId === read(activeEnvId)) return
  set(activeEnvId, environmentId)
  set(selectedBot, null)
  set(view, { kind: 'home' })
  set(itemDetail, null)
  set(refreshError, null)
  try {
    const snap = await plugin.request('monitor.getSnapshot', { environmentId })
    updateSnapshot(environmentId, snap)
    set(panelError, null)
  } catch (e) {
    set(panelError, errorText(e))
  }
  reportVisibility()
}

export async function refreshNow(): Promise<void> {
  const envId = read(activeEnvId)
  if (!envId || read(syncing)) return
  set(syncing, true)
  set(refreshError, null)
  try {
    const snap = await plugin.request('monitor.refresh', { environmentId: envId })
    updateSnapshot(envId, snap)
  } catch (e) {
    set(refreshError, errorText(e))
  } finally {
    set(syncing, false)
    void fetchAudit()
  }
}

export async function setPollInterval(sec: PollIntervalSec): Promise<void> {
  set(pollIntervalSec, sec)
  try {
    await plugin.request('monitor.setPollInterval', { intervalSec: sec })
  } catch {
    /* 面板本地偏好已生效，worker 同步失败不阻塞 UI */
  }
}

export function selectBot(botName: string): void {
  set(selectedBot, read(selectedBot) === botName ? null : botName)
}

export function clearBotFilter(): void {
  set(selectedBot, null)
}

/** A3：设置关键词过滤（空串恢复全部）。 */
export function setSearchQuery(q: string): void {
  set(searchQuery, q)
}

/** V1.2 B1：切换群聊置顶（本地状态，仅影响排序/标识）。 */
export function togglePinGroup(groupKey: string): void {
  update(pinnedGroups, (cur) => {
    const list = Array.isArray(cur) ? cur : []
    return list.includes(groupKey) ? list.filter((k) => k !== groupKey) : [...list, groupKey]
  })
}

export function openGroup(groupKey: string): void {
  set(view, { kind: 'group', groupKey })
}

/**
 * 群聊卡片参与 bot 徽章点击：进入该群详情并把 selectedBot 设为该 bot
 * （详情时间线按该 bot 筛选，复用既有 selectedBot 联动筛选；清除筛选恢复全部）。
 */
export function openGroupForBot(groupKey: string, botName: string): void {
  set(view, { kind: 'group', groupKey })
  set(selectedBot, botName)
  set(itemDetail, null)
}

export function backHome(): void {
  set(view, { kind: 'home' })
  // A2-D：返回总览时顺带清除 bot 联动筛选（避免带着筛选态回到总览）
  set(selectedBot, null)
}

/**
 * A2-E：未持久化 activeEnvId（或已失效）时，默认选第一个「远程」环境而非本机（local）；
 * 仅当配对环境只有本机时才落本机。已持久化的有效选择保持不变。
 */
export function pickDefaultEnvironment(envs: readonly EnvironmentSummary[], current: string): EnvironmentSummary | undefined {
  const saved = envs.find((e) => e.environmentId === current)
  if (saved) return saved
  return envs.find((e) => e.environmentId !== 'local') ?? envs[0]
}

export async function loadItemDetail(itemNumber: number): Promise<void> {
  const envId = read(activeEnvId)
  if (!envId) return
  const cur = read(itemDetail)
  if (cur && cur.environmentId === envId && cur.itemNumber === itemNumber) {
    set(itemDetail, null)
    return
  }
  try {
    const detail = await plugin.request('monitor.getItemDetail', { environmentId: envId, itemNumber })
    set(itemDetail, { environmentId: envId, itemNumber, detail })
  } catch {
    set(itemDetail, { environmentId: envId, itemNumber, detail: null })
  }
}

async function fetchAudit(): Promise<void> {
  try {
    set(auditStats, await plugin.request('monitor.getAuditStats'))
  } catch {
    /* 审计统计是只读附加信息，失败忽略 */
  }
}

// ── 可见性上报（PRD §5.2 / 架构 §6.2）─────────────────
let visibleAtom: ReadonlyAtom<boolean> | null = null
let lastReportedKey: string | null = null

export function bindVisibleAtom(a: ReadonlyAtom<boolean>): void {
  visibleAtom = a
}

/** 读取可见性 atom（在渲染中调用以订阅变化）。 */
export function readVisible(): boolean {
  return visibleAtom ? read(visibleAtom) : true
}

export function reportVisibility(): void {
  const visible = visibleAtom ? read(visibleAtom) : true
  const envId = read(activeEnvId) || null
  const key = `${visible ? '1' : '0'}|${envId ?? ''}`
  if (key === lastReportedKey) return
  lastReportedKey = key
  void plugin.request('monitor.setVisibility', { visible, activeEnvironmentId: envId }).catch(() => {})
}

export function setupPanel(ctx: PanelContext): void {
  bindVisibleAtom(ctx.visible)
  ctx.subscriptions.push(
    plugin.on('monitor.snapshotUpdated', ({ environmentId, snapshot }) => {
      updateSnapshot(environmentId, snapshot)
    }),
  )
  ctx.subscriptions.push(
    plugin.on('monitor.envsUpdated', ({ environments: envs }) => {
      set(environments, envs)
    }),
  )
  void bootstrap()
  reportVisibility()
}
