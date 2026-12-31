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
  for (const banned of ['Textarea', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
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
  for (const banned of ['Textarea', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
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
  assert.equal(badgeBtn!.props.tone, 'neutral', '项目经理 在本群非 activeBots → neutral')
  assert.equal(badgeBtn!.props.size, 'sm')
  assert.ok(String(badgeBtn!.props.tooltip ?? '').includes('项目经理'), 'tooltip 保留')
  // 按群着色恢复：执行中 bot（阿文在群 1 activeBots）徽章 success（与状态栏呼应）
  const workingBtn = view.findAll({ type: 'Button' }).find((b) => b.text === 'glm一线程序员阿文')
  assert.ok(workingBtn, '阿文徽章按钮存在')
  assert.equal(workingBtn!.props.tone, 'success', '本群执行中 → success（绿）')
  await view.press({ text: '项目经理' })
  await view.settled()

  let text = flatText(view.tree())
  assert.ok(text.includes('已筛选：项目经理 的最新动态'), '详情应显示 bot 筛选提示')
  assert.ok(text.includes('派单完成，质检员已接单'), '应展示该 bot 的最新动态')
  assert.ok(!text.includes('最近请求：继续'), '未选中的 bot 条目应被筛掉')
  // 只读：详情中无输入/写控件
  const types = collectTypes(view.tree(), new Set<string>())
  for (const banned of ['Textarea', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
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


test('参与徽章按群着色（恢复）：执行中 success、他群同名 neutral、状态行去重', async () => {
  const snap = normalSnapshot('nas3143')
  // 群 1：项目经理 在 activeBots（且 waitingOn 重复点名同一 bot，验证状态区去重）
  snap.groups[0].activeBots = ['项目经理']
  snap.groups[0].waitingOn = '项目经理 处理中'
  // 群 2：项目经理 只是参与 bot（不在本群 activeBots/waitingOn）
  snap.groups[1].participants.push({
    botName: '项目经理',
    lastActivityAt: 9000,
    turnState: 'settled',
    lastSaid: '路过打个招呼',
    lastAsked: null,
    home: false,
    closed: false,
  })
  snap.groups[1].activeBots = []
  snap.groups[1].waitingOn = null
  // 群 1 的 阿文 不在 activeBots（不再是本群执行中）→ 应回落 neutral
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()

  // 群 1 的 项目经理 在本群 activeBots → success；群 2 同名 bot 不在 activeBots → neutral（不串色）
  const pmButtons = view.findAll({ type: 'Button' }).filter((b) => b.text === '项目经理')
  assert.equal(pmButtons.length, 2, '两个群各有一个 项目经理 徽章')
  assert.deepEqual(pmButtons.map((b) => b.props.tone).sort(), ['neutral', 'success'].sort(), '仅群 1 绿色，群 2 neutral')
  // 阿文 在群 1 但不在本群 activeBots → neutral
  const awen = view.findAll({ type: 'Button' }).find((b) => b.text === 'glm一线程序员阿文')
  assert.equal(awen!.props.tone, 'neutral', '非本群 activeBots → neutral')

  // 状态行去重：群 1 只出现一条「● 执行中：项目经理」，不再出现重复的「项目经理 处理中」Badge
  const text = flatText(view.tree())
  assert.ok(text.includes('● 执行中：项目经理'), '群 1 展示执行中概要行')
  assert.ok(!text.includes('项目经理 处理中'), 'waitingOn 与 activeBots 同 bot 时不重复展示')
  assert.ok(!text.includes('执行中：项目经理●'), 'only one status line')
})

test('状态栏/参与徽章纯函数：waitingOn 解析准确、执行中优先且不重复、逐 bot 着色', async () => {
  const { groupStatusSummary, participantTone } = await import('../../src/panel/format')
  const base = normalSnapshot('nas3143').groups[0]
  // waitingOn 点名 阿武 → 黄概要 + 阿武徽章 warning，阿文 neutral
  const gWait = { ...base, activeBots: [], waitingOn: '等待 阿武' }
  assert.deepEqual(groupStatusSummary(gWait), { tone: 'warning', text: '● 等待 阿武' })
  assert.equal(participantTone(gWait, '阿武'), 'warning')
  assert.equal(participantTone(gWait, '阿文'), 'neutral')
  // activeBots 优先：同 bot 的 waitingOn 描述不重复输出第二条；执行中 bot 徽章 success
  const gActive = { ...base, activeBots: ['阿文'], waitingOn: '阿文 处理中' }
  assert.deepEqual(groupStatusSummary(gActive), { tone: 'success', text: '● 执行中：阿文' })
  assert.equal(participantTone(gActive, '阿文'), 'success')
  assert.equal(participantTone(gActive, '阿武'), 'neutral')
  // 既无 activeBots 也无 waitingOn → 不显示状态行、全员 neutral
  const gNone = { ...base, activeBots: [], waitingOn: null }
  assert.equal(groupStatusSummary(gNone), null)
  assert.equal(participantTone(gNone, '阿文'), 'neutral')
  // 仅「待主人拍板」泛化等待 → 黄概要、不染具体 bot
  const gNeeds = { ...base, activeBots: [], waitingOn: '待主人拍板' }
  assert.deepEqual(groupStatusSummary(gNeeds), { tone: 'warning', text: '● 待主人拍板' })
  assert.equal(participantTone(gNeeds, '阿文'), 'neutral')
  // 含空格 bot 名不被分隔符误切（P3 边角修复）：Bot Alpha 整体命中 warning
  const gSpace = { ...base, activeBots: [], waitingOn: '等待 Bot Alpha、gamma' }
  assert.deepEqual(groupStatusSummary(gSpace), { tone: 'warning', text: '● 等待 Bot Alpha、gamma' })
  assert.equal(participantTone(gSpace, 'Bot Alpha'), 'warning')
  assert.equal(participantTone(gSpace, 'Bot'), 'neutral')
  assert.equal(participantTone(gSpace, 'gamma'), 'warning')
})

test('A2-A/标题圆点：Badge 载体三态着色（success/warning/accent），均无则不渲染', async () => {
  const snap = normalSnapshot('nas3143')
  // 群 1：近期活跃且无状态（activeBots=[] waitingOn=null）→ accent Badge「● 刚刚」
  snap.groups[0].activeBots = []
  snap.groups[0].waitingOn = null
  snap.groups[0].lastActivityAt = Date.now() - 60_000
  // 群 2：30 分钟前、无状态 → 不渲染圆点
  snap.groups[1].activeBots = []
  snap.groups[1].waitingOn = null
  snap.groups[1].lastActivityAt = Date.now() - 30 * 60_000
  // 群 3：近期活跃且有状态（等待）→ warning Badge「● 刚刚」
  snap.groups.push({
    ...snap.groups[0],
    groupKey: 'nas3143::等待态群',
    title: '等待态群',
    activeBots: [],
    waitingOn: '待主人拍板',
    lastActivityAt: Date.now() - 30_000,
  })
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()

  // 圆点载体 = Badge tone（真机可见）；旧 Box 8×8 tint 色块与 Text ● 均已弃用
  const dotBadges = view.findAll({ type: 'Badge' }).filter((b) => b.text.startsWith('●'))
  assert.equal(dotBadges.length, 2, '仅 2 个有状态/近活跃的群渲染圆点 Badge（30 分钟前的群不显示）')
  assert.deepEqual(dotBadges.map((b) => b.props.tone).sort(), ['accent', 'warning'].sort(), '无状态近活跃→accent；等待态→warning')
  assert.ok(dotBadges.every((b) => b.text === '● 刚刚'), '近期活跃群圆点与「刚刚」合并为一个 Badge「● 刚刚」')
  assert.equal(view.findAll({ type: 'Box' }).filter((b) => b.props.radius === 'full' && b.props.width === 8).length, 0, '旧 Box 8×8 色块已移除')
  assert.equal(view.findAll({ type: 'Text' }).filter((t) => t.text === '●').length, 0, '旧 Text ● 圆点已移除')
})

test('标题圆点：执行中群 → success（与状态栏同色）；非近期但有状态 → 单「●」Badge', async () => {
  const snap = normalSnapshot('nas3143')
  // 群 1：默认 activeBots ['glm一线程序员阿文'] 且近期活跃 → summary success →「● 刚刚」success
  snap.groups[0].lastActivityAt = Date.now() - 60_000
  snap.groups[1].activeBots = []
  snap.groups[1].waitingOn = null
  snap.groups[1].lastActivityAt = Date.now() - 30 * 60_000
  // 群 3：有执行状态但 60 分钟前活跃 → dotTone=success、非近期 → 仅「●」Badge
  snap.groups.push({
    ...snap.groups[0],
    groupKey: 'nas3143::旧执行态群',
    title: '旧执行态群',
    activeBots: ['项目经理'],
    waitingOn: null,
    lastActivityAt: Date.now() - 60 * 60_000,
  })
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  const dotBadges = view.findAll({ type: 'Badge' }).filter((b) => b.text.startsWith('●'))
  assert.equal(dotBadges.length, 2)
  assert.deepEqual(dotBadges.map((b) => b.props.tone), ['success', 'success'], '两群状态均为 success')
  assert.deepEqual(dotBadges.map((b) => b.text).sort(), ['●', '● 刚刚'].sort(), '非近期仅「●」，近期合并「● 刚刚」')
})

test('A2-F failed 独立状态：TaskStatus failed 展示「失败」danger 标签', async () => {
  const { mapTaskStatus } = await import('../../src/worker/provider')
  const { TASK_STATUS_LABEL, taskStatusTone, taskStatusLabel } = await import('../../src/panel/format')
  assert.equal(mapTaskStatus('failed'), 'failed', "mapTaskStatus('failed') → failed")
  assert.equal(mapTaskStatus('unknown-value'), 'unknown', '未知值仍走 unknown 向后兼容')
  assert.equal(TASK_STATUS_LABEL.failed, '失败')
  assert.equal(taskStatusLabel('failed'), '失败')
  assert.equal(taskStatusTone('failed'), 'danger')

  const snap = normalSnapshot('nas3143')
  snap.works.push({
    workId: 'work-failed-1',
    title: '失败的工作项示例',
    status: 'failed',
    botName: 'glm一线程序员阿文',
    branch: 'feat/fail',
    linkedPRUrl: null,
    linkedItemNumber: null,
    updatedAt: Date.now(),
  } as any)
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  const text = flatText(view.tree())
  assert.ok(text.includes('失败的工作项示例'), 'failed work 卡片可见')
  assert.ok(text.includes('失败'), '展示「失败」标签')
})

test('A2-D backHome 清除 bot 联动筛选', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  await view.press({ text: '筛选相关' })
  await view.settled()
  assert.ok(flatText(view.tree()).includes('已筛选：'), '先进入 bot 筛选态')
  // 进某群详情再返回总览（backHome）
  await view.press({ text: '查看详情' })
  await view.settled()
  await view.press({ text: '← 返回总览' })
  await view.settled()
  const text = flatText(view.tree())
  assert.ok(!text.includes('已筛选：'), 'backHome 应清除 bot 筛选')
  assert.ok(text.includes('2 个群聊'), '返回后恢复全部群聊')
})

test('A2-E 默认环境选择：无持久化时优先第一个远程环境，仅本机时选本机', async () => {
  const { pickDefaultEnvironment } = await import('../../src/panel/state')
  const local = env('local', '本机', 'online')
  const remote = env('deb-1', 'debian-code', 'online')
  const remote2 = env('deb-2', 'nas3143', 'online')
  assert.equal(pickDefaultEnvironment([local, remote, remote2], '')?.environmentId, 'deb-1', '无持久化 → 第一个远程')
  assert.equal(pickDefaultEnvironment([remote, local], '')?.environmentId, 'deb-1', '即使本机在列表中也不优先本机')
  assert.equal(pickDefaultEnvironment([local, remote], 'deb-1')?.environmentId, 'deb-1', '有效持久化保持不变')
  assert.equal(pickDefaultEnvironment([local, remote], 'local')?.environmentId, 'local', '用户显式选过本机则保留')
  assert.equal(pickDefaultEnvironment([local], '')?.environmentId, 'local', '仅有本机时才落本机')
  assert.equal(pickDefaultEnvironment([], ''), undefined, '空列表 undefined')
})

test('A3 顶栏关键词过滤：本地过滤群聊/bot/任务，清空恢复', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  // 唯一输入控件：TopBar 的关键词过滤 search 输入框（本地过滤，不发远程请求）
  const inputs = view.findAll({ type: 'Input' })
  assert.equal(inputs.length, 1, '仅一个输入控件（TopBar 关键词过滤）')
  assert.equal(inputs[0].props.type, 'search', 'type=search')
  assert.equal(inputs[0].props.label, '关键词过滤')

  let text = flatText(view.tree())
  assert.ok(text.includes('2 个群聊'), '过滤前 2 个群聊')
  assert.ok(text.includes('Item #122'), '过滤前含 Item #122')

  // 输入关键词「监控面板」→ 仅匹配的群聊/bot/任务保留
  await view.type({ label: '关键词过滤' }, '监控面板', { replace: true })
  await view.settled()
  text = flatText(view.tree())
  assert.ok(text.includes('1 个群聊'), '群聊按标题/摘要匹配过滤（仅 监控面板评审）')
  assert.ok(!text.includes('2 个群聊'))
  assert.ok(text.includes('监控面板评审'), '匹配群聊保留')
  assert.ok(!text.includes('派单完成，质检员已接单'), '不匹配群聊摘要不显示')
  assert.ok(text.includes('Orca 监控面板 V1'), '匹配任务 Item #189 保留')
  assert.ok(!text.includes('数据层 worker 开发'), '不匹配 Work 卡片被过滤')
  const emptyStates = view.findAll({ type: 'EmptyState' })
  assert.ok(emptyStates.length >= 1, '无匹配 bot 展示空态（EmptyState）')

  // 清空恢复全部
  await view.press({ text: '清空过滤' })
  await view.settled()
  text = flatText(view.tree())
  assert.ok(text.includes('2 个群聊'), '清空后群聊恢复')
  assert.ok(text.includes('Item #122'), '清空后任务恢复')
  assert.ok(text.includes('数据层 worker 开发'), '清空后 Work 卡片恢复')

  // 大小写不敏感匹配（Work 分支/标题）
  await view.type({ label: '关键词过滤' }, 'WORKER', { replace: true })
  await view.settled()
  text = flatText(view.tree())
  assert.ok(text.includes('数据层 worker 开发'), '关键词大小写不敏感匹配 Work 标题')
  // 清空后再次恢复
  await view.type({ label: '关键词过滤' }, '', { replace: true })
  await view.settled()
  assert.ok(flatText(view.tree()).includes('2 个群聊'), '输入清空亦恢复全部')
})

test('A4 详情时间线紧凑卡片：状态点 + 相对时间 + 关联任务链接（只读展开详情）', async () => {
  const snap = normalSnapshot('nas3143')
  // 让 Item #189 归属群内参与 bot 阿文，成为其「关联任务链接」
  snap.items[0].chatTitle = snap.groups[0].title
  snap.items[0].ownerName = 'glm一线程序员阿文'
  snap.items[0].question = '是否通过验收？'
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  await view.press({ text: '查看详情' })
  await view.settled()

  // 状态点：阿文 open → success；项目经理 settled → neutral
  const dots = view.findAll({ type: 'Text' }).filter((t) => t.text === '●')
  assert.ok(dots.length >= 2, '时间线每条应有状态点 ●')
  const dotTones = new Set(dots.map((d) => d.props.tone))
  assert.ok(dotTones.has('success'), '执行中条目状态点 success')
  assert.ok(dotTones.has('neutral'), '已结束条目状态点 neutral')
  // 相对时间组件仍渲染
  assert.ok(view.findAll({ type: 'RelativeTime' }).length >= 2, '时间线卡片保留相对时间')
  // 关联任务链接（可点击 Link，只读）
  const link = view.findAll({ type: 'Link' }).find((l) => l.text.includes('关联 #189'))
  assert.ok(link, '参与 bot 卡片内展示关联任务链接')
  assert.ok(link!.text.includes('Orca 监控面板 V1'))
  // 点击链接 → 只读展开关联详情（question + linkedWorks）
  await view.press({ text: link!.text })
  await view.settled()
  const text = flatText(view.tree())
  assert.ok(text.includes('待拍板：是否通过验收？'), '展开显示待拍板问题')
  assert.ok(text.includes('关联 Work（1）') && text.includes('数据层 worker 开发'), '展开显示关联 Work')
  // 只读：详情仍无输入/写控件（仅 TopBar 搜索框一个 Input）
  const types = collectTypes(view.tree(), new Set<string>())
  for (const banned of ['Textarea', 'Switch', 'Checkbox', 'Slider', 'RadioGroup']) {
    assert.ok(!types.has(banned), `详情不得出现 ${banned}`)
  }
  assert.equal(view.findAll({ type: 'Input' }).length, 1, '仅 TopBar 搜索 Input')
  const interactive = interactiveTexts(view)
  assert.ok(!WRITE_VERB.test(interactive), `交互控件不得含写操作文案: ${interactive}`)
})

test('执行状态栏前置：标题行下、参与徽章行前渲染；无状态时整栏不渲染', async () => {
  const snap = normalSnapshot('nas3143')
  snap.groups[0].activeBots = ['项目经理']
  snap.groups[0].waitingOn = null
  snap.groups[1].activeBots = []
  snap.groups[1].waitingOn = null
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()

  // 仅群 1（有执行状态）渲染状态栏条；群 2 无状态不留空行
  // （区分标题圆点 Box：状态栏带 paddingX=sm，圆点为 8×8 色块）
  const bars = view
    .findAll({ type: 'Box' })
    .filter((b) => b.props.paddingX === 'sm' && (b.props.background === 'success' || b.props.background === 'warning'))
  assert.equal(bars.length, 1, '仅存在状态的群渲染状态栏 Box')
  assert.equal(bars[0].props.background, 'success', '执行中使用 success 背景')
  assert.equal(bars[0].props.border, 'success', '执行中使用 success 描边')
  assert.ok(bars[0].text.includes('● 执行中：项目经理'), '状态栏文案 ● 执行中：X')

  // 渲染顺序：标题之后 → 状态栏 → 参与徽章（角色框位置不动）
  const text = flatText(view.tree())
  const titleIdx = text.indexOf('小文的文武开发团队')
  const statusIdx = text.indexOf('● 执行中：项目经理')
  const badgeIdx = text.lastIndexOf('阿文')
  assert.ok(titleIdx >= 0 && statusIdx > titleIdx, '状态栏在标题行之后')
  assert.ok(badgeIdx > statusIdx, '参与徽章在状态栏之后（角色框位置不变）')
})

test('执行状态栏等待态：warning 背景窄条，文案「● 待主人拍板」', async () => {
  const snap = normalSnapshot('nas3143')
  snap.groups[0].activeBots = []
  snap.groups[0].waitingOn = '待主人拍板'
  snap.groups[1].activeBots = []
  snap.groups[1].waitingOn = null
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  const bars = view
    .findAll({ type: 'Box' })
    .filter((b) => b.props.paddingX === 'sm' && (b.props.background === 'success' || b.props.background === 'warning'))
  assert.equal(bars.length, 1)
  assert.equal(bars[0].props.background, 'warning', '等待使用 warning 背景')
  assert.equal(bars[0].props.border, 'warning')
  assert.ok(bars[0].text.includes('● 待主人拍板'))
})

test('B1 群置顶：置顶群排最前 + accent 标识，取消恢复，本地持久化', async () => {
  const snap = normalSnapshot('nas3143')
  snap.groups[0].lastActivityAt = Date.now() - 60 * 60_000 // 旧群（默认排后）
  snap.groups[1].lastActivityAt = Date.now() - 10_000 // 新群（默认排前）
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], { nas3143: snap })
  view = await mount(panel, { host })
  await view.settled()
  const orderBefore = flatText(view.tree())
  assert.ok(orderBefore.indexOf('监控面板评审') < orderBefore.indexOf('小文的文武开发团队'), '默认按活跃时间：新群在前')

  // 点旧群卡片上的「置顶」（两个按钮按 tree 顺序：新群、旧群）
  const pinBtns = view.findAll({ type: 'Button' }).filter((b) => b.text === '置顶')
  assert.equal(pinBtns.length, 2, '每个群卡片有置顶按钮')
  await view.press(pinBtns[1])
  await view.settled()

  const orderAfter = flatText(view.tree())
  assert.ok(orderAfter.indexOf('小文的文武开发团队') < orderAfter.indexOf('监控面板评审'), '置顶群排最前（高于 lastActivityAt 倒序）')
  const pinBadge = view.findAll({ type: 'Badge' }).find((b) => b.text === '置顶')
  assert.ok(pinBadge, '置顶群展示「置顶」标识')
  assert.equal(pinBadge!.props.tone, 'accent', '置顶标识 accent 色')
  assert.ok(view.findAll({ type: 'Button' }).some((b) => b.text === '取消置顶'), '置顶按钮切换为取消置顶')
  assert.deepEqual(view.persisted.plugin.pinnedGroups, [snap.groups[0].groupKey], '置顶状态持久化到 plugin storage')

  // 持久化：模拟重开面板（仅带 persisted 初始值）→ 仍保持置顶排前
  const saved = { plugin: { ...view.persisted.plugin } }
  await view.unmount()
  view = await mount(panel, { host, persisted: saved })
  await view.settled()
  const orderReopen = flatText(view.tree())
  assert.ok(orderReopen.indexOf('小文的文武开发团队') < orderReopen.indexOf('监控面板评审'), '重开后置顶仍排最前')

  // 取消置顶 → 恢复默认排序
  await view.press({ text: '取消置顶' })
  await view.settled()
  const orderCancel = flatText(view.tree())
  assert.ok(orderCancel.indexOf('监控面板评审') < orderCancel.indexOf('小文的文武开发团队'), '取消置顶后按活跃时间排序')
  assert.ok(!view.findAll({ type: 'Badge' }).some((b) => b.text === '置顶'), '取消后无置顶标识')
  assert.deepEqual(view.persisted.plugin.pinnedGroups, [], '取消后持久化清空')
})

test('B2 卡片信息密度：Work 卡片仓库双字母徽章 + 分支标签，Item 卡片群名标签', async () => {
  const { repoAbbrev } = await import('../../src/panel/format')
  assert.equal(repoAbbrev('bot-monitor'), 'BO', '双字母大写缩写')
  assert.equal(repoAbbrev('allpack'), 'AL')
  assert.equal(repoAbbrev('/home/tony/workspace/filee'), 'FI', '路径取末段')
  assert.equal(repoAbbrev(''), null)
  assert.equal(repoAbbrev(null), null)

  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  const badges = view.findAll({ type: 'Badge' })
  const abbrev = badges.find((b) => b.text === 'BO')
  assert.ok(abbrev, 'Work 卡片展示仓库双字母徽章 BO（bot-monitor）')
  assert.equal(abbrev!.props.tone, 'neutral', '仓库徽章 neutral（不引入新颜色体系）')
  const branchBadge = badges.find((b) => b.text === 'feat/monitor-data-layer')
  assert.ok(branchBadge, 'Work 卡片分支名以 Badge 标签呈现')
  assert.equal(branchBadge!.props.tone, 'neutral', '分支标签 neutral')
  const groupBadge = badges.find((b) => b.text === '小文的文武开发团队')
  assert.ok(groupBadge, 'Item 卡片展示群名标签（chatTitle）')
  assert.equal(groupBadge!.props.tone, 'neutral', '群名标签 neutral')
  const text = flatText(view.tree())
  assert.ok(text.includes('bot-monitor'), '仓库全名以弱化文本伴随徽章展示')
})

test('B3 状态 Tab 计数：每页签带数量，随类型/关键词/状态筛选联动', async () => {
  const { host } = monitorHost([env('nas3143', 'nas3143', 'online')], {
    nas3143: normalSnapshot('nas3143'),
  })
  view = await mount(panel, { host })
  await view.settled()
  const tabLabels = (): Record<string, string> =>
    Object.fromEntries(view!.findAll({ type: 'Tab' }).map((t) => [String(t.props.value), String(t.props.label)]))

  let l = tabLabels()
  assert.equal(l.all, '全部 3', 'all = 2 Item + 1 Work')
  assert.equal(l.needs_you, '待拍板 1')
  assert.equal(l.in_progress, '进行中 2', 'Item #189 + Work 均进行中')
  assert.equal(l.waiting, '等待外部 0')
  assert.equal(l.planned, '待办 0')
  assert.equal(l.done, '已完成 0')

  // 类型过滤 → Work 仅 1 张（进行中），计数同步更新
  await view.select({ label: '类型' }, 'work')
  await view.settled()
  l = tabLabels()
  assert.equal(l.all, '全部 1')
  assert.equal(l.in_progress, '进行中 1')
  assert.equal(l.needs_you, '待拍板 0')

  // 状态页签切换本身不改变计数（计数基于过滤后全集，不含状态筛选）
  await view.select({ label: '状态筛选' }, 'needs_you')
  await view.settled()
  l = tabLabels()
  assert.equal(l.all, '全部 1', '状态页签切换不影响计数')
  assert.equal(l.in_progress, '进行中 1')

  // 恢复类型/状态，再输入关键词 → 计数随关键词过滤联动
  await view.select({ label: '类型' }, 'all')
  await view.select({ label: '状态筛选' }, 'all')
  await view.type({ label: '关键词过滤' }, '监控面板', { replace: true })
  await view.settled()
  l = tabLabels()
  assert.equal(l.all, '全部 2', '关键词匹配 Item #189 标题 + Item #122 群名 = 2')
  assert.equal(l.needs_you, '待拍板 1')
  assert.equal(l.in_progress, '进行中 1')
})
