// 面板展示辅助（纯函数，无 orca 依赖，便于单测与渲染共用）。
import type {
  BotActivitySnapshot,
  BotLiveStatus,
  ChatMember,
  GroupChatSnapshot,
  HostSnapshot,
  ItemCard,
  SyncHealth,
  TaskStatus,
  WorkCard,
} from '../types'

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** HH:mm:ss（精确到秒，AC-F5-2 / AC-F5-3）。 */
export function clockTime(ts: number | null | undefined): string {
  if (ts === null || ts === undefined) return '—'
  const d = new Date(ts)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const SYNC_LABEL: Record<SyncHealth, string> = {
  idle: '空闲',
  syncing: '同步中',
  online: '正常',
  stale: '滞后',
  unreachable: '不可达',
}

export const SYNC_TONE: Record<SyncHealth, Tone> = {
  idle: 'neutral',
  syncing: 'accent',
  online: 'success',
  stale: 'warning',
  unreachable: 'danger',
}

export function syncLabel(h: SyncHealth): string {
  return SYNC_LABEL[h] ?? '空闲'
}

export function syncTone(h: SyncHealth): Tone {
  return SYNC_TONE[h] ?? 'neutral'
}

/** Bot 状态权重：working > needs_you > waiting > idle > offline > unknown（AC-F3-2）。 */
export const BOT_STATUS_WEIGHT: Record<BotLiveStatus, number> = {
  working: 5,
  needs_you: 4,
  waiting: 3,
  idle: 2,
  offline: 1,
  unknown: 0,
}

// ── A1：群聊卡片按群状态（避免同名 bot 跨群串色 + 状态行去重）──────────────

function waitingBotNames(group: GroupChatSnapshot): string[] {
  const w = (group.waitingOn ?? '').trim()
  if (!w) return []
  // 仅当 waitingOn 明确点名 bot（如「X 处理中」「等待 X、Y」）才参与逐 bot 着色；
  // 「待主人拍板」等泛化文案不指向具体 bot
  // P3 修复：分隔只按顿号/逗号（去掉 \s），防 bot 名含空格被误切；
  // 仅剥离首尾的「等待」「处理中」并 trim
  const stripped = w.replace(/^(等待|待)\s*/, '').replace(/\s*处理中$/, '').trim()
  if (!stripped || stripped === w && stripped === '待主人拍板') return []
  return stripped
    .split(/[、,，]+/)
    .map((t) => t.trim())
    .filter(Boolean)
}

/** 参与 bot 徽章 tone：仅按本群 activeBots（绿）/ waitingOn 点名（黄）着色，其余 neutral。
 * 与状态栏「总-分」关系：状态栏=总览概要，徽章=逐 bot 呼应（同名 bot 在其他群不串色）。 */
export function participantTone(group: GroupChatSnapshot, botName: string): Tone {
  if ((group.activeBots ?? []).includes(botName)) return 'success'
  if (waitingBotNames(group).includes(botName)) return 'warning'
  return 'neutral'
}

/** 群状态概要行（去重后只保留一条）：执行中（绿）优先，否则等待（黄），无则 null。 */
export function groupStatusSummary(group: GroupChatSnapshot): { tone: Tone; text: string } | null {
  const active = group.activeBots ?? []
  if (active.length > 0) {
    return { tone: 'success', text: `● 执行中：${active.join('、')}` }
  }
  const w = (group.waitingOn ?? '').trim()
  if (!w) return null
  // waitingOn 若只是 activeBots 的重复描述（如「X 处理中」）→ 视为重复，不重复展示
  if (waitingBotNames(group).some((n) => active.includes(n))) return null
  const cleaned = w.replace(/处理中$/, '').trim()
  const text = cleaned.startsWith('等待') || cleaned.startsWith('待') ? `● ${cleaned}` : `● 等待 ${cleaned}`
  return { tone: 'warning', text }
}

/** A4：时间线条目 turnState 的「状态点色 + 状态文案 + Badge 色」（双编码一致）。 */
export function turnStateMeta(state: ChatMember['turnState']): { dotTone: Tone; label: string; tone: Tone } {
  switch (state) {
    case 'open':
      return { dotTone: 'success', label: '执行中', tone: 'success' }
    case 'settled':
      return { dotTone: 'neutral', label: '已结束', tone: 'neutral' }
    default:
      return { dotTone: 'warning', label: '状态未知', tone: 'warning' }
  }
}

export function botStatusLabel(status: BotLiveStatus, paused = false): string {
  switch (status) {
    case 'working':
      return '执行中'
    case 'needs_you':
      return '待拍板'
    case 'waiting':
      return '等待外部'
    case 'idle':
      return '空闲'
    case 'offline':
      return paused ? '已暂停' : '离线'
    default:
      return '状态未知'
  }
}

export function botStatusTone(status: BotLiveStatus): Tone {
  switch (status) {
    case 'working':
      return 'success'
    case 'needs_you':
      return 'warning'
    case 'waiting':
      return 'accent'
    case 'offline':
      return 'danger'
    case 'idle':
    case 'unknown':
    default:
      return 'neutral'
  }
}

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  needs_you: '待拍板',
  in_progress: '进行中',
  waiting: '等待外部',
  planned: '待办',
  done: '已完成',
  cancelled: '已取消',
  failed: '失败',
  unknown: '未知',
}

export function taskStatusLabel(status: TaskStatus): string {
  return TASK_STATUS_LABEL[status] ?? '未知'
}

export function taskStatusTone(status: TaskStatus): Tone {
  switch (status) {
    case 'needs_you':
      return 'warning'
    case 'in_progress':
      return 'accent'
    case 'done':
      return 'success'
    case 'failed':
      return 'danger'
    case 'waiting':
    case 'planned':
    case 'cancelled':
    case 'unknown':
    default:
      return 'neutral'
  }
}

/** 已完成/已取消（AC-F4-4 折叠口径）。 */
export function isDoneStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'cancelled'
}

/** 群聊按最后活跃时间倒序（AC-F2-1）。 */
export function sortGroups(groups: readonly GroupChatSnapshot[]): GroupChatSnapshot[] {
  return [...groups].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

/** V1.2 B2：仓库/工作区双字母缩写（对齐工作区板 FE/FI/AL 色块风格；空→null）。 */
export function repoAbbrev(repo: string | null | undefined): string | null {
  const raw = (repo ?? '').trim()
  if (!raw) return null
  const parts = raw.split(/[\\/]/).filter(Boolean)
  const base = parts.length > 0 ? parts[parts.length - 1] : raw
  const letters = base.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return letters ? letters.slice(0, 2) : null
}

/** V1.2 B1：置顶群排在最前（置顶组内仍按 lastActivityAt 倒序，其余保持原排序）。 */
export function sortGroupsWithPins(
  groups: readonly GroupChatSnapshot[],
  pinned: readonly string[],
): GroupChatSnapshot[] {
  const sorted = sortGroups(groups)
  if (!pinned || pinned.length === 0) return sorted
  const pinSet = new Set(pinned)
  const top = sorted.filter((g) => pinSet.has(g.groupKey))
  const rest = sorted.filter((g) => !pinSet.has(g.groupKey))
  return [...top, ...rest]
}

/** Bot 按状态权重降序，同权重按最近活跃时间降序（AC-F3-2）。 */
export function sortBots(bots: readonly BotActivitySnapshot[]): BotActivitySnapshot[] {
  return [...bots].sort((a, b) => {
    const w = BOT_STATUS_WEIGHT[b.status] - BOT_STATUS_WEIGHT[a.status]
    if (w !== 0) return w
    return (b.lastKnownActivityAt ?? 0) - (a.lastKnownActivityAt ?? 0)
  })
}

/** 与某个 bot 相关的群聊（它是参与成员或当前执行者）——联动筛选（AC-F3-3）。 */
export function botRelatedGroups(groups: readonly GroupChatSnapshot[], botName: string): GroupChatSnapshot[] {
  return groups.filter(
    (g) => g.activeBots.includes(botName) || g.participants.some((p) => p.botName === botName),
  )
}

export function botRelatedWorks(works: readonly WorkCard[], botName: string): WorkCard[] {
  return works.filter((w) => w.botName === botName)
}

export function botRelatedItems(
  snapshot: HostSnapshot,
  botName: string,
): ItemCard[] {
  const relatedWorkIds = new Set(botRelatedWorks(snapshot.works, botName).map((w) => w.workId))
  const relatedGroupTitles = new Set(botRelatedGroups(snapshot.groups, botName).map((g) => g.title))
  return snapshot.items.filter(
    (it) =>
      it.ownerName === botName ||
      it.assigneeName === botName ||
      it.linkedWorkIds.some((id) => relatedWorkIds.has(id)) ||
      snapshot.works.some((w) => w.linkedItemNumber === it.itemNumber && relatedWorkIds.has(w.workId)) ||
      (it.chatTitle !== null && relatedGroupTitles.has(it.chatTitle)),
  )
}

export type TypeFilter = 'all' | 'item' | 'work'
export type StatusFilter = 'all' | TaskStatus

export interface TaskCardView {
  kind: 'item' | 'work'
  key: string
  status: TaskStatus
  updatedAt: number | null
  item?: ItemCard
  work?: WorkCard
}

/** 统一 Item / Work 卡片并应用类型 + 状态 + bot 联动筛选（AC-F4-1 / AC-F3-3）。 */
export function selectTaskCards(
  snapshot: HostSnapshot,
  opts: { type: TypeFilter; status: StatusFilter; bot: string | null },
): TaskCardView[] {
  const { type, status, bot } = opts
  const cards: TaskCardView[] = []
  if (type !== 'work') {
    const items = bot ? botRelatedItems(snapshot, bot) : snapshot.items
    for (const it of items) {
      if (status !== 'all' && it.status !== status) continue
      cards.push({ kind: 'item', key: `item-${it.itemNumber}`, status: it.status, updatedAt: it.updatedAt, item: it })
    }
  }
  if (type !== 'item') {
    const works = bot ? botRelatedWorks(snapshot.works, bot) : snapshot.works
    for (const w of works) {
      if (status !== 'all' && w.status !== status) continue
      cards.push({ kind: 'work', key: `work-${w.workId}`, status: w.status, updatedAt: w.updatedAt, work: w })
    }
  }
  cards.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  return cards
}

/** 已完成折叠：默认只展示最近 10 条（AC-F4-4）。 */
export const DONE_VISIBLE_LIMIT = 10

// ── A3：顶栏关键词过滤（本地过滤纯函数；空串/空白 = 全部匹配）──────────────

export function normalizeQuery(q: string | null | undefined): string {
  return (q ?? '').trim().toLowerCase()
}

/** 群聊匹配：标题 / 参与 bot / 最新摘要（发言人与文本）/ 状态文案。 */
export function groupMatchesQuery(group: GroupChatSnapshot, query: string): boolean {
  const needle = normalizeQuery(query)
  if (!needle) return true
  const hay = [
    group.title,
    group.waitingOn ?? '',
    group.latestPreview?.speaker ?? '',
    group.latestPreview?.text ?? '',
    ...(group.participants ?? []).map((p) => p.botName),
    ...(group.activeBots ?? []),
  ]
    .join(' ')
    .toLowerCase()
  return hay.includes(needle)
}

/** Bot 匹配：名称 / 上下文摘要 / 状态标签。 */
export function botMatchesQuery(bot: BotActivitySnapshot, query: string): boolean {
  const needle = normalizeQuery(query)
  if (!needle) return true
  const hay = [bot.botName, bot.contextSummary ?? '', botStatusLabel(bot.status, bot.paused)].join(' ').toLowerCase()
  return hay.includes(needle)
}

/** 任务卡片匹配：Item 标题/编号/负责人/群名/问题/等待说明；Work 标题/ID/bot/分支/PR。 */
export function taskCardMatchesQuery(card: TaskCardView, query: string): boolean {
  const needle = normalizeQuery(query)
  if (!needle) return true
  const parts: string[] = []
  if (card.item) {
    const it = card.item
    parts.push(
      it.title,
      `#${it.itemNumber}`,
      it.ownerName ?? '',
      it.assigneeName ?? '',
      it.chatTitle ?? '',
      it.question ?? '',
      it.wait ?? '',
      ...it.links.map((l) => `${l.label} ${l.url}`),
    )
  }
  if (card.work) {
    const w = card.work
    parts.push(w.title, w.workId, w.botName ?? '', w.branch ?? '', w.linkedPRUrl ?? '')
  }
  return parts.join(' ').toLowerCase().includes(needle)
}

export function splitDone(cards: readonly TaskCardView[]): { active: TaskCardView[]; done: TaskCardView[] } {
  const active: TaskCardView[] = []
  const done: TaskCardView[] = []
  for (const c of cards) {
    if (isDoneStatus(c.status)) done.push(c)
    else active.push(c)
  }
  return { active, done }
}
