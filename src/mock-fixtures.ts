// 共享测试夹具（M0 契约冻结）：正常 / 多主机 / 滞后 / 错误 / 空态五组场景，
// 供 worker 单测与 panel check/shot 复用（任务项 #189 M0）。
import type {
  BotActivitySnapshot,
  EnvironmentSummary,
  GroupChatSnapshot,
  HostSnapshot,
  ItemCard,
  WorkCard,
} from './types'

const T0 = 1_797_000_000_000

/** 环境白名单工具：快速构造 EnvironmentSummary。 */
export function env(id: string, name: string, health: EnvironmentSummary['health'] = 'online'): EnvironmentSummary {
  return { environmentId: id, environmentName: name, health }
}

/** 正常单主机场景：2 群聊（1 活跃执行中）、3 bot 覆盖全部状态权重、items + works 关联。 */
export function normalSnapshot(environmentId = 'nas3143'): HostSnapshot {
  const groups: GroupChatSnapshot[] = [
    {
      groupKey: `${environmentId}::小文的文武开发团队`,
      title: '小文的文武开发团队',
      lastActivityAt: T0 + 60_000,
      activeBots: ['glm一线程序员阿文'],
      participants: [
        {
          botName: 'glm一线程序员阿文',
          lastActivityAt: T0 + 60_000,
          turnState: 'open',
          lastSaid: null,
          lastAsked: '继续',
          home: false,
          closed: false,
        },
        {
          botName: '项目经理',
          lastActivityAt: T0 + 30_000,
          turnState: 'settled',
          lastSaid: '派单完成，质检员已接单',
          lastAsked: '推进收口',
          home: false,
          closed: false,
        },
      ],
      latestPreview: { speaker: '项目经理', text: '派单完成，质检员已接单', at: T0 + 30_000 },
      waitingOn: null,
    },
    {
      groupKey: `${environmentId}::监控面板评审`,
      title: '监控面板评审',
      lastActivityAt: T0 + 10_000,
      activeBots: [],
      participants: [
        {
          botName: 'UI/UE设计师',
          lastActivityAt: T0 + 10_000,
          turnState: 'settled',
          lastSaid: '交互稿已交付',
          lastAsked: null,
          home: false,
          closed: false,
        },
      ],
      latestPreview: { speaker: 'UI/UE设计师', text: '交互稿已交付', at: T0 + 10_000 },
      waitingOn: null,
    },
  ]
  const bots: BotActivitySnapshot[] = [
    {
      botName: 'glm一线程序员阿文',
      status: 'working',
      contextSummary: '小文的文武开发团队',
      lastKnownActivityAt: T0 + 60_000,
      paused: false,
    },
    {
      botName: '项目经理',
      status: 'idle',
      contextSummary: null,
      lastKnownActivityAt: T0 + 30_000,
      paused: false,
    },
    {
      botName: 'UI/UE设计师',
      status: 'idle',
      contextSummary: null,
      lastKnownActivityAt: T0 + 10_000,
      paused: false,
    },
    {
      botName: '二线程序员',
      status: 'unknown',
      contextSummary: null,
      lastKnownActivityAt: null,
      paused: false,
    },
  ]
  const items: ItemCard[] = [
    {
      itemNumber: 189,
      title: 'Orca 监控面板 V1',
      status: 'in_progress',
      ownerName: '主人',
      assigneeName: null,
      chatTitle: '小文的文武开发团队',
      question: null,
      wait: null,
      links: [],
      updatedAt: T0 + 60_000,
      linkedWorkIds: ['work-monitor-1'],
    },
    {
      itemNumber: 122,
      title: 'allpack V1.1 需主人拍板',
      status: 'needs_you',
      ownerName: '主人',
      assigneeName: null,
      chatTitle: '监控面板评审',
      question: '方案 A 或 B？',
      wait: null,
      links: [],
      updatedAt: T0 + 20_000,
      linkedWorkIds: [],
    },
  ]
  const works: WorkCard[] = [
    {
      workId: 'work-monitor-1',
      title: '数据层 worker 开发',
      status: 'in_progress',
      botName: 'glm一线程序员阿文',
      repo: 'bot-monitor',
      branch: 'feat/monitor-data-layer',
      linkedPRUrl: null,
      linkedItemNumber: 189,
      updatedAt: T0 + 60_000,
    },
  ]
  return {
    environmentId,
    environmentName: 'nas3143',
    sync: {
      health: 'online',
      lastSuccessAt: T0 + 60_000,
      lastAttemptAt: T0 + 60_000,
      lastError: null,
      consecutiveFailures: 0,
      nextRetryAt: null,
      channels: {
        directory: { lastSuccessAt: T0, lastError: null },
        activity: { lastSuccessAt: T0 + 60_000, lastError: null },
        tasks: { lastSuccessAt: T0 + 60_000, lastError: null },
      },
    },
    groups,
    bots,
    items,
    works,
  }
}

/** 多主机场景：两台环境快照，用于 AC-F1-2 切换无串数据。 */
export function multiHostSnapshots(): Record<string, HostSnapshot> {
  const a = normalSnapshot('nas3143')
  const b = normalSnapshot('dev-server')
  b.environmentName = 'dev-server'
  b.groups = b.groups.map((g) => ({ ...g, groupKey: g.groupKey.replace('nas3143', 'dev-server') }))
  b.items = b.items.map((i) => ({ ...i, itemNumber: i.itemNumber + 1000 }))
  return { nas3143: a, 'dev-server': b }
}

/** 滞后场景：上次成功在 10 分钟前，连续失败 3 次。 */
export function staleSnapshot(environmentId = 'nas3143'): HostSnapshot {
  const snap = normalSnapshot(environmentId)
  snap.sync.health = 'stale'
  snap.sync.lastSuccessAt = T0 - 600_000
  snap.sync.lastAttemptAt = T0 - 60_000
  snap.sync.lastError = 'CLI timeout after 8000ms'
  snap.sync.consecutiveFailures = 3
  snap.sync.nextRetryAt = T0 - 40_000
  return snap
}

/** 错误场景：从未成功（unreachable）。 */
export function unreachableSnapshot(environmentId = 'nas3143'): HostSnapshot {
  const snap = normalSnapshot(environmentId)
  snap.sync.health = 'unreachable'
  snap.sync.lastSuccessAt = null
  snap.groups = []
  snap.bots = []
  snap.items = []
  snap.works = []
  return snap
}

/** 空态场景：在线但无任何数据（新环境）。 */
export function emptySnapshot(environmentId = 'nas3143'): HostSnapshot {
  const snap = normalSnapshot(environmentId)
  snap.groups = []
  snap.bots = []
  snap.items = []
  snap.works = []
  snap.sync.lastSuccessAt = T0
  return snap
}
