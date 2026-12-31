// MonitorDataProvider 抽象 + V1 实现 CliEnvironmentProvider（任务项 #189 单 1）。
// 所有远程读取经 readonly-cli.ts 的只读 Guard 出口；二期若 Orca 提供原生订阅可替换本层。
import { runReadOnlyCli, type ReadOnlyRequest } from './readonly-cli'
import type {
  EnvironmentSummary,
  ItemDetail,
  PollChannel,
} from '../types'

/** 原始 CLI JSON 的宽容类型（字段缺省不报错）。 */
export type RawJson = Record<string, any>

export interface MonitorDataProvider {
  listEnvironments(signal?: AbortSignal): Promise<EnvironmentSummary[]>
  fetchDirectory(envId: string, signal?: AbortSignal): Promise<RawJson>
  fetchActivity(envId: string, bots: string[], signal?: AbortSignal): Promise<RawJson>
  fetchTasks(envId: string, bots: string[], signal?: AbortSignal): Promise<RawJson>
  fetchItemDetail(envId: string, itemNumber: number, signal?: AbortSignal): Promise<ItemDetail | null>
}

export interface ProviderOptions {
  /** 单次 CLI 超时（默认 8000ms，与 manifest settings 一致）。 */
  timeoutMs?: number
  /** bot.chats 并发上限（架构方案：pLimit(3)）。 */
  chatConcurrency?: number
}

/** 极简并发信号量（避免引入外部依赖）。 */
function semaphore(limit: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await fn()
    } finally {
      active--
      const next = queue.shift()
      if (next) next()
    }
  }
}

/** CLI 只读提供者：薄封装 runReadOnlyCli，失败即抛（由 scheduler 保留旧快照）。 */
export class CliEnvironmentProvider implements MonitorDataProvider {
  private readonly timeoutMs: number
  private readonly chatLimit: ReturnType<typeof semaphore>

  constructor(opts: ProviderOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 8000
    this.chatLimit = semaphore(opts.chatConcurrency ?? 3)
  }

  private async call(req: Omit<ReadOnlyRequest, 'timeoutMs'>): Promise<RawJson> {
    const res = await runReadOnlyCli({ ...req, timeoutMs: this.timeoutMs })
    const j = res.json
    if (!j || typeof j !== 'object') {
      throw new Error(`CLI 输出不是合法 JSON (${req.command})`)
    }
    const anyJ = j as RawJson
    if (anyJ.ok === false) {
      const msg = anyJ.error?.message ?? anyJ.error?.code ?? 'CLI 返回 ok=false'
      throw new Error(`CLI 错误 (${req.command}): ${String(msg)}`)
    }
    return (anyJ.result ?? anyJ) as RawJson
  }

  async listEnvironments(_signal?: AbortSignal): Promise<EnvironmentSummary[]> {
    const result = await this.call({ command: 'environment.list' })
    const envs = Array.isArray(result.environments) ? result.environments : []
    return envs
      .map((e: RawJson) => ({
        environmentId: String(e.id ?? e.environmentId ?? e.name ?? ''),
        environmentName: String(e.label ?? e.name ?? e.id ?? e.environmentId ?? ''),
        health: 'online' as const,
      }))
      .filter((e: EnvironmentSummary) => e.environmentId !== '')
  }

  async fetchDirectory(envId: string, _signal?: AbortSignal): Promise<RawJson> {
    const result = await this.call({ command: 'bot.list', environmentId: envId })
    return { bots: Array.isArray(result.bots) ? result.bots : [] }
  }

  async fetchActivity(envId: string, bots: string[], _signal?: AbortSignal): Promise<RawJson> {
    // worktree.ps 单次覆盖全局；bot.chats 逐 bot 限流拉取（并发上限 3）
    const worktreePs = await this.call({ command: 'worktree.ps', environmentId: envId })
    const chatsByBot: Record<string, RawJson[]> = {}
    const chatsFailed: string[] = []
    await Promise.all(
      bots.map((bot) =>
        this.chatLimit(async () => {
          try {
            const r = await this.call({
              command: 'bot.chats',
              environmentId: envId,
              flags: { '--bot': bot },
            })
            chatsByBot[bot] = Array.isArray(r.chats) ? r.chats : []
          } catch {
            // P2-A（AC-F3-4）：单 bot 拉取失败不写键（显式失败标记）——
            // normalizer 据此判 unknown，绝不伪造 idle
            chatsFailed.push(bot)
          }
        }),
      ),
    )
    return {
      worktrees: Array.isArray(worktreePs.worktrees) ? worktreePs.worktrees : [],
      chatsByBot,
      chatsFailed,
    }
  }

  async fetchTasks(envId: string, _bots: string[], _signal?: AbortSignal): Promise<RawJson> {
    const itemsRaw = await this.call({
      command: 'bot.item.list',
      environmentId: envId,
      booleanFlags: ['--everyone', '--all'],
      flags: { '--limit': '100' },
    })
    // P2-C（AC-F5-3）：bot.work.list 失败必须抛出，让 tasks 通道整体走失败保快照
    // （绝不能用空数组静默覆盖上一份成功快照的 works）
    const worksRaw = await this.call({ command: 'bot.work.list', environmentId: envId })
    return {
      items: Array.isArray(itemsRaw.items) ? itemsRaw.items : [],
      works: Array.isArray(worksRaw.works) ? worksRaw.works : [],
    }
  }

  async fetchItemDetail(envId: string, itemNumber: number, _signal?: AbortSignal): Promise<ItemDetail | null> {
    const raw = await this.call({
      command: 'bot.item.show',
      environmentId: envId,
      positional: String(itemNumber),
    })
    const item = raw.item ?? raw
    if (!item || typeof item !== 'object') return null
    return { item: normalizeItem(item), linkedWorks: [] }
  }
}

/** 允许外部注入自定义 Provider（测试/二期替换）。 */
let providerFactory: (opts?: ProviderOptions) => MonitorDataProvider = (opts) =>
  new CliEnvironmentProvider(opts)

export function setProviderFactory(fn: (opts?: ProviderOptions) => MonitorDataProvider): void {
  providerFactory = fn
}
export function createProvider(opts?: ProviderOptions): MonitorDataProvider {
  return providerFactory(opts)
}

// ---- 宽容字段归一化（缺省不报错；避免 Orca 小版本字段增删挂掉面板）----

export function normalizeItem(raw: RawJson): import('../types').ItemCard {
  const links = Array.isArray(raw.links)
    ? raw.links.map((l: RawJson) => ({
        label: String(l.label ?? l.title ?? l.kind ?? '链接'),
        url: String(l.url ?? ''),
      }))
    : []
  return {
    itemNumber: Number(raw.number ?? raw.itemNumber ?? 0),
    title: String(raw.title ?? ''),
    status: mapTaskStatus(raw.status),
    ownerName: raw.owner?.name ?? raw.ownerName ?? null,
    assigneeName: raw.assignee?.name ?? raw.assigneeName ?? null,
    chatTitle: raw.chat?.title ?? raw.chatTitle ?? null,
    question: typeof raw.question === 'string' ? raw.question : null,
    wait: typeof raw.wait === 'string' ? raw.wait : null,
    links,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
    linkedWorkIds: [],
  }
}

export function mapTaskStatus(raw: unknown): import('../types').TaskStatus {
  const s = String(raw ?? '').toLowerCase()
  switch (s) {
    case 'needs_you':
      return 'needs_you'
    case 'in_progress':
    case 'active':
    case 'open':
      return 'in_progress'
    case 'waiting':
      return 'waiting'
    case 'planned':
    case 'todo':
      return 'planned'
    case 'done':
    case 'closed':
    case 'completed':
      return 'done'
    case 'cancelled':
    case 'canceled':
      return 'cancelled'
    default:
      return 'unknown'
  }
}
