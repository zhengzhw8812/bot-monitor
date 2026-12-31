// 宽容归一化层（任务项 #189 单 1，架构方案 §4.3）：
// P1 群聊聚合（按 title 合并各 bot 的 bot-group-member 记录）
// P2 Bot 状态融合（working > needs_you > waiting > idle > offline > unknown）
// P3 Item/Work 关联与去重（linkedItemNumber / linkedWorkIds）
import type {
  BotActivitySnapshot,
  BotLiveStatus,
  ChatMember,
  GroupChatSnapshot,
  ItemCard,
  TaskStatus,
  WorkCard,
} from '../types'
import type { RawJson } from './provider'
import { mapTaskStatus, normalizeItem } from './provider'

/** Bot 状态权重（PRD F3 排序依据；越大越靠前）。 */
export const STATUS_WEIGHT: Record<BotLiveStatus, number> = {
  working: 5,
  needs_you: 4,
  waiting: 3,
  idle: 2,
  offline: 1,
  unknown: 0,
}

function truncate(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** 从 lastAsked 中提取可读提示摘要（剥离邮件/系统前缀）。 */
export function cleanPromptPreview(raw: string | null | undefined): string | null {
  if (!raw) return null
  const text = String(raw)
  if (/^(────\s*From:|\[Orca)/i.test(text.trim())) {
    const bodyIdx = text.indexOf('\n\n')
    if (bodyIdx > 0) {
      const body = text.slice(bodyIdx + 2).trim()
      if (body) return truncate(body, 120)
    }
  }
  return truncate(text, 120)
}

/** P1：群聊聚合。输入各 bot 的 chats 列表（per-bot 视角），按 title 合并。 */
export function aggregateGroups(
  environmentId: string,
  chatsByBot: Record<string, RawJson[]>,
): GroupChatSnapshot[] {
  const byTitle = new Map<string, ChatMember[]>()
  for (const [botName, chats] of Object.entries(chatsByBot)) {
    for (const c of chats ?? []) {
      if (!c || typeof c !== 'object') continue
      // 仅取群聊记录（home=false 且非 closed；保留 bot-group-member-* 优先）
      if (c.home === true || c.closed === true) continue
      const title = String(c.title ?? '').trim()
      if (!title) continue
      const turnStateRaw = c.lastTurn?.state
      const turnState: ChatMember['turnState'] =
        turnStateRaw === 'open' ? 'open' : turnStateRaw === 'settled' ? 'settled' : 'unknown'
      const member: ChatMember = {
        botName: String(c.bot ?? botName),
        lastActivityAt: typeof c.lastActivityAt === 'number' ? c.lastActivityAt : 0,
        turnState,
        lastSaid: typeof c.lastSaid === 'string' ? c.lastSaid : null,
        lastAsked: typeof c.lastAsked === 'string' ? c.lastAsked : null,
        home: false,
        closed: false,
      }
      if (!byTitle.has(title)) byTitle.set(title, [])
      byTitle.get(title)!.push(member)
    }
  }
  const groups: GroupChatSnapshot[] = []
  for (const [title, members] of byTitle) {
    const sorted = [...members].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    const lastActivityAt = sorted[0]?.lastActivityAt ?? 0
    const activeBots = sorted.filter((m) => m.turnState === 'open').map((m) => m.botName)
    // 最新摘要：优先 lastActivityAt 最大且有 lastSaid 的成员；
    // 若最新成员正在执行（lastSaid 为空），标「正在处理：lastAsked」
    let latestPreview: GroupChatSnapshot['latestPreview'] = null
    const withSaid = sorted.find((m) => m.lastSaid && m.lastSaid.trim() !== '')
    if (withSaid && withSaid.lastActivityAt >= (sorted[0]?.lastActivityAt ?? 0) - 1) {
      latestPreview = { speaker: withSaid.botName, text: truncate(withSaid.lastSaid!, 120), at: withSaid.lastActivityAt }
    } else if (sorted[0] && sorted[0].lastSaid) {
      latestPreview = { speaker: sorted[0].botName, text: truncate(sorted[0].lastSaid!, 120), at: sorted[0].lastActivityAt }
    } else if (sorted[0] && sorted[0].lastAsked) {
      latestPreview = {
        speaker: sorted[0].botName,
        text: `正在处理：${cleanPromptPreview(sorted[0].lastAsked) ?? ''}`,
        at: sorted[0].lastActivityAt,
      }
    }
    const waitingOn = activeBots.length > 0 ? `${activeBots.join('、')} 处理中` : null
    groups.push({
      groupKey: `${environmentId}::${title}`,
      title,
      lastActivityAt,
      activeBots,
      participants: sorted,
      latestPreview,
      waitingOn,
    })
  }
  groups.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  return groups
}

/** worktree ps 的 botHome 实时态索引（按 bot 名）。 */
interface LiveState {
  working: boolean
  toolName: string | null
  startedAt: number | null
}

export function indexWorktreeLive(worktrees: RawJson[]): Map<string, LiveState> {
  const byBot = new Map<string, LiveState>()
  for (const wt of worktrees ?? []) {
    if (!wt || wt.workspaceKind !== 'botHome') continue
    const botName = String(wt.bot ?? wt.botName ?? '').trim()
    if (!botName) continue
    let working = wt.status === 'working'
    let toolName: string | null = null
    let startedAt: number | null = null
    for (const ag of Array.isArray(wt.agents) ? wt.agents : []) {
      if (ag?.state === 'working' || ag?.state === 'running') {
        working = true
        toolName = ag.toolName ?? toolName
        startedAt = ag.mainAgent?.stateStartedAt ?? startedAt
      }
    }
    const prev = byBot.get(botName)
    if (!prev || working) {
      byBot.set(botName, { working, toolName, startedAt })
    }
  }
  return byBot
}

/** P2：Bot 状态融合（AC-F3-1 全量无漏无重；AC-F3-4 unknown 不伪造 idle）。 */
export function fuseBots(
  directoryBots: RawJson[],
  chatsByBot: Record<string, RawJson[]>,
  worktrees: RawJson[],
  items: ItemCard[],
  groups: GroupChatSnapshot[],
  opts: { chatsFailed?: string[]; prevBots?: BotActivitySnapshot[] } = {},
): BotActivitySnapshot[] {
  const liveIdx = indexWorktreeLive(worktrees)
  const failedSet = new Set(opts.chatsFailed ?? [])
  const prevByBot = new Map((opts.prevBots ?? []).map((b) => [b.botName, b]))
  const seen = new Set<string>()
  const out: BotActivitySnapshot[] = []
  for (const b of directoryBots ?? []) {
    const name = String(b?.name ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const chats = chatsByBot[name] ?? []
    // P2-A（AC-F3-4）：失败/未拉取的 bot 无 chats 键，不视为「已采集的空数据」
    const hasChatData =
      Object.prototype.hasOwnProperty.call(chatsByBot, name) && !failedSet.has(name)
    const live = liveIdx.get(name)
    const openChat = chats.find((c) => c && c.home !== true && c.lastTurn?.state === 'open')
    const lastChatAt = chats.reduce((mx, c) => Math.max(mx, typeof c?.lastActivityAt === 'number' ? c.lastActivityAt : 0), 0)
    const paused = b.paused === true

    // 关联 items（owner/assignee 为该 bot）
    const botItems = items.filter((it) => it.ownerName === name || it.assigneeName === name)
    const hasNeedsYou = botItems.some((it) => it.status === 'needs_you')
    const hasWaiting = botItems.some((it) => it.status === 'waiting')

    let status: BotLiveStatus
    let contextSummary: string | null = null
    if (live?.working || openChat) {
      status = 'working'
      const group = groups.find((g) => g.activeBots.includes(name))
      contextSummary = group?.title ?? live?.toolName ?? null
    } else if (hasNeedsYou) {
      status = 'needs_you'
      contextSummary = botItems.find((it) => it.status === 'needs_you')?.title ?? null
    } else if (hasWaiting) {
      status = 'waiting'
      contextSummary = botItems.find((it) => it.status === 'waiting')?.title ?? null
    } else if (paused) {
      status = 'offline'
      contextSummary = '已暂停'
    } else if (live || hasChatData) {
      status = 'idle'
    } else {
      status = 'unknown'
    }
    // unknown 时保留最后已知活跃时间（AC-F3-4），绝不伪造 idle
    const prevLast = prevByBot.get(name)?.lastKnownActivityAt ?? null
    const lastKnownActivityAt =
      lastChatAt > 0 ? lastChatAt : (live?.startedAt ?? prevLast ?? null)
    out.push({ botName: name, status, contextSummary, lastKnownActivityAt, paused })
  }
  out.sort((a, b) => {
    const w = STATUS_WEIGHT[b.status] - STATUS_WEIGHT[a.status]
    if (w !== 0) return w
    return (b.lastKnownActivityAt ?? 0) - (a.lastKnownActivityAt ?? 0)
  })
  return out
}

/** V1.2 B2：从 raw.repo 或 workspace/path 末段提取仓库/工作区名（无则 null）。 */
export function repoNameOf(raw: RawJson): string | null {
  // 路径判定必须优先于 raw.repo：真实 worktree ps 的 botHome 条目自带 repo="Bots"/
  // "Home"（非真实仓库），若先看 raw.repo 会直接把 Bots/Home 当成仓库名。
  const wsRaw = typeof raw.workspace === 'string' ? raw.workspace : typeof raw.path === 'string' ? raw.path : ''
  const norm = wsRaw.replace(/\\/g, '/')
  // bot home（~/.orca/bots/*，含 bot-N / glm / glm-2 / group-*）/ home thread（~/.orca/threads/*）→ null
  if (/(^|\/)\.orca\/(bots|threads)(\/|$)/i.test(norm)) return null
  if (typeof raw.repo === 'string' && raw.repo.trim()) {
    const r = raw.repo.trim()
    if (/^bot-\d+$/i.test(r)) return null // ^bot-\d+$ 兜底
    return r
  }
  const parts = norm.replace(/[\/]+$/, '').split('/').filter(Boolean)
  const base = parts.length > 0 ? parts[parts.length - 1] : ''
  if (!base || base === '.' || /^bot-\d+$/i.test(base)) return null
  return base
}

/** V1.2 B2 修复：只收真实 git 工作树（排除 botHome/folder-workspace/群目录/Home 等非 git 条目）。 */
function isRealGitWorktree(wt: RawJson): boolean {
  if (!wt || typeof wt !== 'object') return false
  const kind = typeof wt.workspaceKind === 'string' ? wt.workspaceKind : ''
  if (kind && kind !== 'git') return false // folder-workspace 等（含 botHome/群目录/Home）
  if (wt.botHome === true) return false
  const p = typeof wt.path === 'string' ? wt.path.replace(/\\/g, '/') : ''
  if (/(^|\/)\.orca\/(bots|threads)(\/|$)/i.test(p)) return false
  // workspaceKind 缺失的老版本：以上兜底条件过后视为 git 工作树
  return true
}

/** P3：items/works 归一化 + 关联去重（AC-F4-3）。 */
export function buildTasks(
  itemsRaw: RawJson[],
  worksRaw: RawJson[],
  worktrees: RawJson[],
): { items: ItemCard[]; works: WorkCard[] } {
  const items: ItemCard[] = (itemsRaw ?? [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => normalizeItem(r))

  // works 来自 bot work list + worktree ps 非 botHome 活跃记录（按 workId 去重）
  const byWork = new Map<string, WorkCard>()
  for (const w of worksRaw ?? []) {
    if (!w || typeof w !== 'object') continue
    const id = String(w.workId ?? w.id ?? w.dispatchId ?? '')
    if (!id) continue
    // 真实 bot work list 元素字段：{ id, dispatchId, title, agent, state, progressNote?,
    // workspace, server, pr?: { number, url }, startedAt, source, idle }
    // （provider 已在逐 bot 调用时注入 botName；兼容 mock/旧字段）
    const prUrl =
      (typeof w.pr?.url === 'string' && w.pr.url) ||
      (typeof w.linkedPRUrl === 'string' && w.linkedPRUrl) ||
      null
    const startedAt =
      typeof w.startedAt === 'number'
        ? w.startedAt
        : typeof w.progressUpdatedAt === 'number'
          ? w.progressUpdatedAt
          : null
    byWork.set(id, {
      workId: id,
      title: String(w.title ?? w.name ?? w.branch ?? id),
      status: mapTaskStatus(w.status ?? w.state),
      botName: w.botName ?? w.bot ?? null,
      repo: repoNameOf(w),
      branch: w.branch ?? (typeof w.workspace === 'string' ? w.workspace : null),
      linkedPRUrl: prUrl,
      linkedItemNumber: typeof w.linkedItemNumber === 'number' ? w.linkedItemNumber : null,
      updatedAt: typeof w.updatedAt === 'number' ? w.updatedAt : startedAt,
    })
  }
  for (const wt of worktrees ?? []) {
    if (!isRealGitWorktree(wt)) continue
    const id = String(wt.worktreeId ?? wt.id ?? '')
    if (!id || byWork.has(id)) continue
    const linked = Array.isArray(wt.linkedItems) && wt.linkedItems.length > 0 ? wt.linkedItems[0] : null
    byWork.set(id, {
      workId: id,
      title: String(wt.branch ?? wt.repo ?? id),
      status: mapTaskStatus(wt.status),
      botName: wt.bot ?? null,
      repo: repoNameOf(wt),
      branch: wt.branch ?? null,
      linkedPRUrl: wt.linkedPR?.url ?? wt.linkedPR?.htmlUrl ?? null,
      linkedItemNumber: typeof linked === 'number' ? linked : typeof linked?.number === 'number' ? linked.number : null,
      updatedAt: typeof wt.updatedAt === 'number' ? wt.updatedAt : null,
    })
  }
  const works = [...byWork.values()]

  // 关联回填：work.linkedItemNumber ↔ item.linkedWorkIds
  for (const w of works) {
    if (w.linkedItemNumber !== null) {
      const it = items.find((i) => i.itemNumber === w.linkedItemNumber)
      if (it && !it.linkedWorkIds.includes(w.workId)) it.linkedWorkIds.push(w.workId)
    }
  }
  items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return { items, works }
}

// P3：failed 紧随 in_progress（waiting 之前）——活跃失败比等待更需优先呈现
const STATUS_ORDER: TaskStatus[] = ['needs_you', 'in_progress', 'failed', 'waiting', 'planned', 'done', 'cancelled', 'unknown']

/** 任务卡片排序权重（看板默认顺序）。 */
export function taskStatusRank(s: TaskStatus): number {
  const i = STATUS_ORDER.indexOf(s)
  return i < 0 ? STATUS_ORDER.length : i
}
