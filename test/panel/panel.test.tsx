// 面板单测（orca/testing：真实 runtime + mockHost 请求桩）。
// 覆盖 PRD F1–F6 关键 AC 与只读红线（AC-RO-1）。
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import type { EnvironmentSummary, HostSnapshot, ItemDetail, ReadOnlyAuditStats } from '../../src/types'
import {
  emptySnapshot,
  env,
  multiHostSnapshots,
  normalSnapshot,
  staleSnapshot,
  unreachableSnapshot,
} from '../../src/mock-fixtures'
import * as panel from '../../src/panel'

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

interface Calls {
  refresh: number
  setPollInterval: number[]
  setVisibility: { visible: boolean; activeEnvironmentId: string | null }[]
  getItemDetail: number[]
}

function monitorHost(
  envs: EnvironmentSummary[],
  snaps: Record<string, HostSnapshot>,
  // runtimeErrors 为 fix/audit-counter 新增的可选字段（PR #3 合入前 types.ts 尚未含它，这里本地放宽类型）
  audit?: Partial<ReadOnlyAuditStats> & { runtimeErrors?: number },
) {
  const pick = (id: string): HostSnapshot => snaps[id] ?? (Object.values(snaps)[0] as HostSnapshot)
  const calls: Calls = { refresh: 0, setPollInterval: [], setVisibility: [], getItemDetail: [] }
  const host = mockHost({
    requests: {
      'monitor.listEnvironments': envs,
      'monitor.getSnapshot': ({ environmentId }) => pick(environmentId),
      'monitor.refresh': ({ environmentId }) => {
        calls.refresh += 1
        return pick(environmentId)
      },
      'monitor.setVisibility': (input) => {
        calls.setVisibility.push(input)
        return { ok: true as const }
      },
      'monitor.setPollInterval': (input) => {
        calls.setPollInterval.push(input.intervalSec)
        return { ok: true as const }
      },
      'monitor.getAuditStats': {
        totalReads: 12,
        blockedViolations: 0,
        writeCount: 0,
        recent: [],
        ...(audit ?? {}),
      } as ReadOnlyAuditStats,
      'monitor.getItemDetail': ({ environmentId, itemNumber }): ItemDetail | null => {
        calls.getItemDetail.push(itemNumber)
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
    },
  })
  return { host, calls }
}

/** 把渲染树按顺序拍平成文本（用于断言出现顺序与内容）。 */
function flatText(node: unknown): string {
  if (typeof node === 'string') return node
  if (node && typeof node === 'object') {
    const n = node as { children?: unknown[] }
    const kids = Array.isArray(n.children) ? n.children : []
    return kids.map((c) => flatText(c)).join('')
  }
  return ''
}

function collectTypes(node: unknown, out: Set<string>): Set<string> {
  if (node && typeof node === 'object') {
    const n = node as { type?: string; children?: unknown[] }
    if (typeof n.type === 'string') out.add(n.type)
    if (Array.isArray(n.children)) n.children.forEach((c) => collectTypes(c, out))
  }
  return out
}

/** 只读审计：扫描所有可交互控件（Button/Link/IconButton/Tab/Select）的文案与标签。 */
function interactiveTexts(view: TestPanel): string {
  const parts: string[] = []
  for (const type of ['Button', 'Link', 'IconButton', 'Tab', 'Select', 'Tabs']) {
    for (const el of view.findAll({ type })) {
      parts.push(el.text, el.label ?? '', String(el.props.tooltip ?? ''))
    }
  }
  return parts.join(' | ')
}

const WRITE_VERB = /发送|回复|派单|标记完成|回答拍板|终止|编辑|删除|comment|reply|send|worker-start|kill/

function doneHeavySnapshot(): HostSnapshot {
  const base = normalSnapshot('nas3143')
  const now = Date.now()
  const doneItems = Array.from({ length: 12 }, (_, i) => ({
    itemNumber: 500 + i,
    title: `已完成交付项 ${i + 1}`,
    status: 'done' as const,
    ownerName: '项目经理',
    assigneeName: null,
    chatTitle: '小文的文武开发团队',
    question: null,
    wait: null,
    links: [],
    updatedAt: now - (i + 1) * 3600_000,
    linkedWorkIds: [],
  }))
  return { ...base, items: [...base.items, ...doneItems] }
}

test('F1/F2/F3/F4 正常快照：只读徽标、单主机自动选中、群聊倒序、bot 状态排序、任务卡片', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()

  // AC-RO-1 只读徽标
  assert.ok(view.find({ text: '只读监控' }), '应常驻「只读监控」徽标')
  // AC-F1-1 单主机自动选中
  assert.equal(view.valueOf({ label: '远程主机' }), 'nas3143')
  // AC-F5-2 上次同步时间（HH:mm:ss）
  assert.ok(view.find({ text: /上次同步 \d{2}:\d{2}:\d{2}/ }), '应显示上次同步 HH:mm:ss')

  const text = flatText(view.tree())
  // AC-F2-1 群聊按最后活跃时间倒序
  const gi1 = text.indexOf('小文的文武开发团队')
  const gi2 = text.indexOf('监控面板评审')
  assert.ok(gi1 >= 0 && gi2 > gi1, '群聊应按 lastActivityAt 倒序（最新在前）')
  // AC-F2-2 最新动态摘要（发信方 + 文本）
  assert.ok(text.includes('项目经理：派单完成，质检员已接单'), '应展示最新动态摘要')
  // AC-F2-3 活跃执行中 bot 标示
  assert.ok(text.includes('执行中：glm一线程序员阿文'), '应标示执行中 bot')

  // AC-F3-1 全量 bot 渲染（4 个）
  assert.ok(text.includes('4 个 bot'), '应渲染全部 4 个 bot')
  // AC-F3-2 状态权重排序：执行中 → 空闲 → 状态未知
  const botSection = text.slice(text.indexOf('Bot 活动流'))
  const iWork = botSection.indexOf('执行中')
  const iIdle = botSection.indexOf('空闲')
  const iUnknown = botSection.indexOf('状态未知')
  assert.ok(iWork >= 0 && iIdle > iWork && iUnknown > iIdle, 'bot 应按 执行中 > 空闲 > 状态未知 排序')
  // AC-F3-4 状态未知 + 保留最后已知时间（无记录时显示「无活跃记录」而非伪造空闲）
  assert.ok(botSection.includes('无活跃记录'), '未知状态应保留最后已知时间（无则显示无活跃记录）')

  // AC-F4-2 Item / Work 卡片字段
  assert.ok(text.includes('Item #189'), 'Item 卡片编号')
  assert.ok(text.includes('待拍板问题：方案 A 或 B？'), '待拍板问题')
  assert.ok(text.includes('关联 1 个 worker'), 'Item 关联 worker 提示')
  assert.ok(text.includes('关联 Item #189'), 'Work 关联 Item 提示')
  assert.ok(text.includes('数据层 worker 开发'), 'Work 标题')
  assert.ok(text.includes('只读审计'), '只读审计统计')
  assert.ok(text.includes('写操作 0 次'), '审计显示写操作恒 0')
  assert.ok(text.includes('运行时失败 0 次'), '旧 worker 无 runtimeErrors 字段时按 0 展示（向后兼容）')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(view.warnings, [])
})

test('AC-F1-2 多主机切换：数据全量切换、无上一主机残留', async () => {
  const { host } = monitorHost(
    [env('nas3143', 'nas3143', 'online'), env('dev-server', 'dev-server', 'online')],
    multiHostSnapshots(),
  )
  view = await mount(panel, { host })
  await view.settled()
  assert.ok(flatText(view.tree()).includes('Item #189'))
  await view.select({ label: '远程主机' }, 'dev-server')
  await view.settled()
  const text = flatText(view.tree())
  assert.ok(text.includes('Item #1189'), '切换后应展示 dev-server 的 item（+1000）')
  assert.ok(text.includes('Item #1122'), '切换后第二项也应为 dev-server 数据')
  assert.ok(!text.includes('Item #122'), '不得残留上一主机的 Item #122')
})

test('AC-F1-3 不可达错误态：明确错误 + 重试按钮，不白屏', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'unreachable')], {
    nas3143: unreachableSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ label: '无法连接远程主机' }), '应展示不可达错误态')
  const before = calls.refresh
  await view.press({ text: '重试连接' })
  assert.equal(calls.refresh, before + 1, '重试应触发 monitor.refresh')
  assert.deepEqual(view.errors, [])
})

test('AC-F5-3 滞后：保留快照 + 「同步失败，展示 HH:mm:ss 快照」+ 立即重试', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'stale')], {
    nas3143: staleSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  const text = flatText(view.tree())
  const callouts = view.findAll({ type: 'Callout' })
  assert.ok(callouts.some((c) => c.props.title === '同步失败'), '应显示同步失败提示')
  assert.ok(/展示 \d{2}:\d{2}:\d{2} 快照/.test(text), '应提示展示 HH:mm:ss 快照')
  // 快照数据仍在（未清空）
  assert.ok(text.includes('群聊动态') && text.includes('小文的文武开发团队'), '失败时应保留上一份快照')
  const before = calls.refresh
  await view.press({ text: '立即重试' })
  assert.equal(calls.refresh, before + 1, '立即重试应触发刷新')
})

test('AC-F2-4 群聊只读详情：时间线可读、零输入框、仅「返回总览」导航', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.press({ text: '查看详情' })
  await view.settled()

  const text = flatText(view.tree())
  assert.ok(text.includes('参与 bot 最新动态'), '应展示参与 bot 时间线')
  assert.ok(text.includes('最新回复：派单完成，质检员已接单'), '应展示 lastSaid')
  assert.ok(text.includes('最近请求：推进收口'), '应展示 lastAsked')
  assert.ok(text.includes('关联任务'), '应展示关联任务')
  // 只读：无任何输入/写控件
  const types = collectTypes(view.tree(), new Set<string>())
  for (const banned of ['Textarea', 'Input', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
    assert.ok(!types.has(banned), `详情视图不得出现 ${banned}`)
  }
  // 交互控件（按钮/链接/选择器）不得含写操作文案
  const interactive = interactiveTexts(view)
  assert.ok(!WRITE_VERB.test(interactive), `交互控件不得含写操作文案: ${interactive}`)
  // 返回总览
  await view.press({ text: '← 返回总览' })
  await view.settled()
  assert.ok(flatText(view.tree()).includes('群聊动态'), '返回后回到总览')
})

test('AC-F3-3 Bot 联动筛选：点击 bot 过滤群聊与任务，清除筛选恢复', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  assert.ok(flatText(view.tree()).includes('2 个群聊'), '初始 2 个群聊')
  assert.ok(flatText(view.tree()).includes('Item #122'), '初始含 Item #122')

  await view.press({ text: '筛选相关' }) // 第 1 个 bot 是 阿文（working）
  await view.settled()
  let text = flatText(view.tree())
  assert.ok(text.includes('已筛选：glm一线程序员阿文'), '应显示联动筛选条')
  assert.ok(text.includes('1 个群聊'), '应只显示该 bot 相关群聊')
  assert.ok(!text.includes('Item #122'), '不相关任务应被过滤')

  await view.press({ text: '清除筛选' })
  await view.settled()
  text = flatText(view.tree())
  assert.ok(text.includes('2 个群聊'), '清除筛选后恢复全局')
  assert.ok(text.includes('Item #122'), '清除筛选后任务恢复')
})

test('AC-F4-1 任务卡片筛选：类型（Work）与状态（待拍板）', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.select({ label: '类型' }, 'work')
  await view.settled()
  let text = flatText(view.tree())
  assert.ok(text.includes('数据层 worker 开发'), 'Work 卡片可见')
  assert.ok(!text.includes('Orca 监控面板 V1'), '类型=Work 时不应出现 Item 卡片')

  await view.select({ label: '类型' }, 'all')
  await view.select({ label: '状态筛选' }, 'needs_you')
  await view.settled()
  text = flatText(view.tree())
  assert.ok(text.includes('Item #122'), '待拍板筛选应包含 Item #122')
  assert.ok(!text.includes('Orca 监控面板 V1'), '待拍板筛选不应包含进行中的 Item #189')
})

test('AC-F4-4 已完成折叠：默认折叠，展开后仅最近 10 条并提示「还有 X 条已完成」', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: doneHeavySnapshot(),
  })
  view = await mount(panel, { host })
  await view.settled()
  const col = view.find({ type: 'Collapsible' })
  assert.ok(col, '应有已完成折叠区')
  assert.equal(col?.props.title, '已完成 (12)')
  assert.equal(col?.props.open, false, '默认折叠')
  assert.ok(flatText(view.tree()).includes('还有 2 条已完成'), '折叠描述应提示还有 2 条')

  await view.toggle({ type: 'Collapsible' })
  await view.settled()
  const opened = view.find({ type: 'Collapsible' })
  assert.equal(opened?.props.open, true, '点击后展开')
  const text = flatText(view.tree())
  assert.ok(text.includes('已完成交付项 10'), '展开应展示最近 10 条')
  assert.ok(!text.includes('已完成交付项 11'), '超过 10 条的已完成默认不展开')
  assert.ok(text.includes('还有 2 条已完成'), '应提示还有 2 条已完成')
})

test('AC-F5-1 刷新档位切换：立即生效并持久化', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.select({ label: '刷新间隔' }, '5')
  await view.settled()
  assert.ok(calls.setPollInterval.includes(5), '应调用 monitor.setPollInterval(5)')
  assert.equal(view.persisted.storage.pollIntervalSec, 5, '刷新档位应持久化到 storage')
  assert.equal(view.valueOf({ label: '刷新间隔' }), '5')
})

test('F5 手动刷新：点击刷新按钮触发 monitor.refresh', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  const before = calls.refresh
  await view.press({ label: '刷新' })
  await view.settled()
  assert.equal(calls.refresh, before + 1)
})

test('AC-F4-3 查看关联：调 monitor.getItemDetail 展示关联 Work', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.press({ text: '查看关联' })
  await view.settled()
  assert.ok(calls.getItemDetail.includes(189), '应调用 monitor.getItemDetail(189)')
  assert.ok(flatText(view.tree()).includes('关联 Work（1）'), '应展示关联 Work 详情')
})

test('空态（AC-F2-3）与无环境空态', async () => {
  const emptyHost = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: emptySnapshot('nas3143'),
  })
  view = await mount(panel, { host: emptyHost.host })
  await view.settled()
  assert.ok(view.find({ label: '暂无群聊动态' }), '无群聊时展示空态文案')
  assert.ok(view.find({ label: '暂无 bot 记录' }))
  await view.unmount()
  view = undefined

  const noneHost = monitorHost([], {})
  view = await mount(panel, { host: noneHost.host })
  await view.settled()
  assert.ok(view.find({ label: '未发现已配对的远程主机' }), '无环境时展示空态')
  assert.ok(view.find({ text: '只读监控' }), '空态下只读徽标仍常驻')
})

test('AC-RO-1 只读红线：全量界面无任何写控件、交互控件无写操作文案', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  const types = collectTypes(view.tree(), new Set<string>())
  for (const banned of ['Textarea', 'Input', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
    assert.ok(!types.has(banned), `界面不得出现写/输入控件 ${banned}`)
  }
  const interactive = interactiveTexts(view)
  assert.ok(!WRITE_VERB.test(interactive), `交互控件不得含写操作文案: ${interactive}`)
  assert.ok(view.find({ text: '只读监控' }), '顶栏常驻只读徽标')
  assert.deepEqual(view.refusals, [])
})

test('审计页脚：runtimeErrors 展示「运行时失败 N 次」（与 blockedViolations 分离）', async () => {
  const { host } = monitorHost(
    [env('nas3143', 'nas3143', 'online')],
    { nas3143: normalSnapshot('nas3143') },
    { blockedViolations: 2, runtimeErrors: 3 },
  )
  view = await mount(panel, { host })
  await view.settled()
  const text = flatText(view.tree())
  assert.ok(text.includes('拦截违规 2 次'), '拦截违规按 blockedViolations 展示')
  assert.ok(text.includes('运行时失败 3 次'), '运行时失败按 runtimeErrors 展示')
  assert.ok(text.includes('写操作 0 次'), '写操作恒 0')
})

test('可见性上报：面板隐藏时通知 worker 降频（monitor.setVisibility）', async () => {
  const { host, calls } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.setVisible(false)
  await view.settled()
  assert.ok(
    calls.setVisibility.some((c) => c.visible === false && c.activeEnvironmentId === 'nas3143'),
    '隐藏时应上报 visible=false',
  )
})

test('群聊卡片参与 bot 徽章点击：跳该群详情 + 时间线按该 bot 筛选 + 清除筛选恢复', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  // 总览有 2 个群聊，群聊卡片里的参与 bot 徽章可点击（药丸观感按钮：outline + neutral + sm）
  assert.ok(flatText(view.tree()).includes('2 个群聊'))
  const badgeBtn = view.findAll({ type: 'Button' }).find((b) => b.text === '项目经理')
  assert.ok(badgeBtn, '参与 bot 应渲染为可点击 Button')
  assert.equal(badgeBtn!.props.variant, 'outline', '药丸观感按钮 variant=outline（非 ghost 文本态）')
  assert.equal(badgeBtn!.props.tone, 'neutral', 'idle 状态 → neutral（与 P2 Bot 活动流同色）')
  assert.equal(badgeBtn!.props.size, 'sm')
  assert.ok(String(badgeBtn!.props.tooltip ?? '').includes('项目经理'), 'tooltip 保留')
  // 状态着色：working 的 bot 徽章应为 success（与 BotStream 状态 Badge 同色）
  const workingBtn = view.findAll({ type: 'Button' }).find((b) => b.text === 'glm一线程序员阿文')
  assert.ok(workingBtn, '阿文徽章按钮存在')
  assert.equal(workingBtn!.props.tone, 'success', 'working → success，与 P2 状态徽标一致')
  await view.press({ text: '项目经理' })
  await view.settled()

  let text = flatText(view.tree())
  assert.ok(text.includes('已筛选：项目经理 的最新动态'), '详情应显示 bot 筛选提示')
  assert.ok(text.includes('派单完成，质检员已接单'), '应展示该 bot 的最新动态')
  assert.ok(!text.includes('最近请求：继续'), '未选中的 bot 条目应被筛掉')
  // 只读：详情中无输入/写控件
  const types = collectTypes(view.tree(), new Set<string>())
  for (const banned of ['Textarea', 'Input', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
    assert.ok(!types.has(banned), `详情视图不得出现 ${banned}`)
  }

  // 清除筛选（全部）→ 两个参与 bot 都恢复展示
  await view.press({ text: '清除筛选（全部）' })
  await view.settled()
  text = flatText(view.tree())
  assert.ok(!text.includes('已筛选：'), '清除后不再显示筛选提示')
  assert.ok(text.includes('最近请求：继续'), '清除后其他 bot 条目恢复')
  assert.ok(text.includes('最新回复：派单完成，质检员已接单'), '清除后选中 bot 条目仍在')
})


test('参与 bot 徽章着色：按快照状态取色，无 bot 数据时回落 neutral', async () => {
  const snap = normalSnapshot('nas3143')
  // 移除其中一个 bot 的实时状态（模拟快照缺该 bot）→ 徽章应回落 neutral
  snap.bots = snap.bots.filter((b) => b.botName !== '项目经理')
  // 另造一个 needs_you 状态 bot 参与群聊
  snap.bots.push({
    botName: '质量控制',
    status: 'needs_you',
    contextSummary: null,
    lastKnownActivityAt: 1000,
    paused: false,
  } as any)
  snap.groups[0].participants.push({
    botName: '质量控制',
    lastActivityAt: 1000,
    turnState: 'settled',
    lastSaid: '等待拍板',
    lastAsked: null,
    home: false,
    closed: false,
  })
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  const btns = view.findAll({ type: 'Button' })
  const missing = btns.find((b) => b.text === '项目经理')
  assert.ok(missing, '缺数据的 bot 徽章仍渲染')
  assert.equal(missing!.props.tone, 'neutral', '快照无该 bot → neutral')
  const needs = btns.find((b) => b.text === '质量控制')
  assert.ok(needs, 'needs_you bot 徽章存在')
  assert.equal(needs!.props.tone, 'warning', 'needs_you → warning（与 P2 状态徽标一致）')
  const working = btns.find((b) => b.text === 'glm一线程序员阿文')
  assert.equal(working!.props.tone, 'success', 'working → success')
})
