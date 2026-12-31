// 领域模型与状态类型（M0 契约冻结，任务项 #189）。
// environmentId 为第一维度隔离：UI 与缓存绝不跨主机串数据（PRD §2.1）。

export type SyncHealth = 'idle' | 'syncing' | 'online' | 'stale' | 'unreachable'

/** Bot 活动状态（PRD F3 权重：working(5) > needs_you(4) > waiting(3) > idle(2) > offline(1) > unknown(0)）。 */
export type BotLiveStatus =
  | 'working'
  | 'needs_you'
  | 'waiting'
  | 'idle'
  | 'offline'
  | 'unknown'

/** 任务卡片状态（宽容归一化，未知缺省 unknown）。 */
export type TaskStatus =
  | 'needs_you'
  | 'in_progress'
  | 'waiting'
  | 'planned'
  | 'done'
  | 'cancelled'
  | 'failed' // V1.1 F：独立失败态（旧快照无该值仍走 unknown，向后兼容）
  | 'unknown'

/** 轮询通道（分层节奏：activity 10s / tasks 30s / directory 60s）。 */
export type PollChannel = 'directory' | 'activity' | 'tasks'

/** 刷新档位（AC-F5-1：5s/10s/30s/手动；0=手动）。 */
export type PollIntervalSec = 5 | 10 | 30 | 0

export interface EnvironmentSummary {
  environmentId: string
  environmentName: string
  /** 连接健康态（AC-F1-3）。 */
  health: SyncHealth
}

export interface ChannelSyncState {
  lastSuccessAt: number | null
  lastError: string | null
  /** 本通道连续失败次数（V1.2：按通道维度退避，不因其他通道成功而重置）。 */
  consecutiveFailures?: number
  /** 本通道下次自动重试时间（ms；无失败时为 null）。 */
  nextRetryAt?: number | null
  lastAttemptAt?: number | null
}

export interface HostSnapshot {
  environmentId: string
  environmentName: string
  sync: {
    health: SyncHealth
    lastSuccessAt: number | null
    lastAttemptAt: number | null
    lastError: string | null
    consecutiveFailures: number
    nextRetryAt: number | null
    channels: Record<'directory' | 'activity' | 'tasks', ChannelSyncState>
  }
  /** P1：群聊最新动态，按 lastActivityAt 倒序。 */
  groups: GroupChatSnapshot[]
  /** P2：Bot 活动流，按状态权重 > lastActivityAt 倒序。 */
  bots: BotActivitySnapshot[]
  /** P3：Item 卡片。 */
  items: ItemCard[]
  /** P3：Work 卡片（带 linkedItemNumber 关联标识）。 */
  works: WorkCard[]
}

export interface ChatMember {
  botName: string
  /** 该 bot 在此群聊的最后活跃时间（ms）。 */
  lastActivityAt: number
  /** lastTurn.state：open=执行中 / settled=已结束。 */
  turnState: 'open' | 'settled' | 'unknown'
  lastSaid: string | null
  lastAsked: string | null
  home: boolean
  closed: boolean
}

export interface GroupChatSnapshot {
  /** `${environmentId}::${title}`，主机内唯一。 */
  groupKey: string
  title: string
  /** max(member.lastActivityAt)。 */
  lastActivityAt: number
  /** lastTurn.state === 'open' 的参与 bot。 */
  activeBots: string[]
  /** 全部参与 bot 时间线（倒序，只读详情抽屉数据源）。 */
  participants: ChatMember[]
  /** 最新动态摘要（发信方 + 截断预览）。 */
  latestPreview: { speaker: string; text: string; at: number } | null
  /** 当前等待谁：needs_you 拍板 / 活跃 bot 处理中 / null。 */
  waitingOn: string | null
}

export interface BotActivitySnapshot {
  botName: string
  status: BotLiveStatus
  /** 所在群聊/当前动作上下文摘要。 */
  contextSummary: string | null
  /** 最近已知活跃时间（unknown 时不伪造 idle，AC-F3-4）。 */
  lastKnownActivityAt: number | null
  paused: boolean
}

export interface ItemCard {
  itemNumber: number
  title: string
  status: TaskStatus
  ownerName: string | null
  assigneeName: string | null
  chatTitle: string | null
  /** 待拍板问题（needs_you 时展示）。 */
  question: string | null
  /** 等待外部说明（waiting 时展示）。 */
  wait: string | null
  links: { label: string; url: string }[]
  updatedAt: number | null
  linkedWorkIds: string[]
}

export interface WorkCard {
  workId: string
  title: string
  status: TaskStatus
  botName: string | null
  /** V1.2 B2：仓库/工作区名（repo 或 workspace 末段），可选（旧快照无该字段兼容）。 */
  repo?: string | null
  branch: string | null
  linkedPRUrl: string | null
  linkedItemNumber: number | null
  updatedAt: number | null
}

export interface ItemDetail {
  item: ItemCard
  /** 关联 work 卡片（AC-F4-3）。 */
  linkedWorks: WorkCard[]
}

export interface ReadOnlyAuditStats {
  totalReads: number
  /** 被 Allowlist Guard 在「执行前」硬拒绝的真正违规次数（写命令/凭据参数/穿越等）。 */
  blockedViolations: number
  /** CLI 运行时失败次数（超时/网络不可达/非零退出）——与违规严格分离（QA P3）。 */
  runtimeErrors?: number
  /** 恒为 0（AC-RO-3 运行时零副作用可核验）。 */
  writeCount: 0
  recent: {
    ts: number
    commandId: string
    environmentId: string | null
    durationMs: number
    ok: boolean
    rejected: boolean
    /** 该条为运行时失败（非违规）时为 true。 */
    runtimeError?: boolean
  }[]
}
