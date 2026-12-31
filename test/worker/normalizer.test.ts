// 归一化层单测（架构方案 §4.3：群聊聚合 / Bot 状态权重 / 任务关联去重）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateGroups,
  buildTasks,
  cleanPromptPreview,
  fuseBots,
  STATUS_WEIGHT,
} from '../../src/worker/normalizer'

const ENV = 'nas3143'

describe('P1 群聊聚合', () => {
  it('按 title 合并多 bot 群聊记录并按活跃时间倒序', () => {
    const chatsByBot = {
      '项目经理': [
        { id: 'bot-group-member-x', title: 'A群', lastActivityAt: 1000, lastSaid: '早安', lastTurn: { state: 'settled' }, home: false, closed: false },
        { id: 'bot-group-member-y', title: 'B群', lastActivityAt: 5000, lastSaid: 'B群最新', lastTurn: { state: 'settled' }, home: false, closed: false },
        { id: 'home-1', title: 'Home', lastActivityAt: 9999, lastTurn: { state: 'open' }, home: true },
        { id: 'bot-group-member-z', title: '关闭群', lastActivityAt: 9999, lastTurn: { state: 'open' }, home: false, closed: true },
      ],
      '一线阿文': [
        { id: 'bot-group-member-x', title: 'A群', lastActivityAt: 2000, lastAsked: '继续', lastTurn: { state: 'open' }, home: false, closed: false },
      ],
    }
    const groups = aggregateGroups(ENV, chatsByBot)
    assert.equal(groups.length, 2, 'home/closed 应被过滤')
    assert.equal(groups[0].title, 'B群')
    assert.equal(groups[1].title, 'A群')
    assert.equal(groups[1].lastActivityAt, 2000)
    assert.deepEqual(groups[1].activeBots, ['一线阿文'])
    assert.equal(groups[1].participants.length, 2)
    assert.ok(groups[1].waitingOn?.includes('一线阿文'))
    assert.ok(groups[1].groupKey.startsWith(`${ENV}::`))
  })

  it('最新成员正在执行且无 lastSaid 时标「正在处理」', () => {
    const chatsByBot = {
      '阿文': [{ title: 'C群', lastActivityAt: 9000, lastAsked: '──── From: 项目经理\n\n推进收口', lastTurn: { state: 'open' }, home: false, closed: false }],
    }
    const groups = aggregateGroups(ENV, chatsByBot)
    assert.ok(groups[0].latestPreview?.text.startsWith('正在处理：'))
    assert.ok(groups[0].latestPreview?.text.includes('推进收口'))
  })

  it('cleanPromptPreview 剥离邮件头并截断', () => {
    assert.equal(cleanPromptPreview('──── From: X\n\nhello world'), 'hello world')
    assert.equal(cleanPromptPreview(null), null)
    assert.ok((cleanPromptPreview('a'.repeat(200)) ?? '').length <= 121)
  })
})

describe('P2 Bot 状态融合', () => {
  const bots = [
    { name: 'b-working', paused: false },
    { name: 'b-needs', paused: false },
    { name: 'b-wait', paused: false },
    { name: 'b-idle', paused: false },
    { name: 'b-paused', paused: true },
    { name: 'b-unknown', paused: false },
  ]
  it('状态权重排序 + 不伪造 idle', () => {
    const chatsByBot = {
      'b-working': [{ title: 'G', lastActivityAt: 1000, lastTurn: { state: 'open' }, home: false }],
      'b-idle': [{ title: 'G', lastActivityAt: 900, lastTurn: { state: 'settled' }, home: false }],
    }
    const items = [
      { itemNumber: 1, title: 't1', status: 'needs_you', ownerName: 'b-needs', assigneeName: null, chatTitle: null, question: null, wait: null, links: [], updatedAt: null, linkedWorkIds: [] },
      { itemNumber: 2, title: 't2', status: 'waiting', ownerName: 'b-wait', assigneeName: null, chatTitle: null, question: null, wait: null, links: [], updatedAt: null, linkedWorkIds: [] },
    ] as any
    const result = fuseBots(bots, chatsByBot, [], items, [])
    assert.deepEqual(
      result.map((r) => r.botName),
      ['b-working', 'b-needs', 'b-wait', 'b-idle', 'b-paused', 'b-unknown'],
    )
    const byName = Object.fromEntries(result.map((r) => [r.botName, r]))
    assert.equal(byName['b-working'].status, 'working')
    assert.equal(byName['b-needs'].status, 'needs_you')
    assert.equal(byName['b-wait'].status, 'waiting')
    assert.equal(byName['b-idle'].status, 'idle')
    assert.equal(byName['b-paused'].status, 'offline')
    assert.equal(byName['b-unknown'].status, 'unknown')
    assert.ok(STATUS_WEIGHT.working > STATUS_WEIGHT.needs_you)
    // 全量无漏无重（AC-F3-1）
    assert.equal(result.length, bots.length)
    assert.equal(new Set(result.map((r) => r.botName)).size, bots.length)
  })

  it('P2-A：chats 拉取失败的 bot 标 unknown（不标 idle）并保留最后已知时间', () => {
    const prev = [
      { botName: 'b-failed', status: 'idle' as const, contextSummary: null, lastKnownActivityAt: 777, paused: false },
    ]
    const r = fuseBots(
      [{ name: 'b-failed' }, { name: 'b-empty' }],
      { 'b-empty': [] }, // b-failed 无键（失败不写键）
      [],
      [],
      [],
      { chatsFailed: ['b-failed'], prevBots: prev },
    )
    const byName = Object.fromEntries(r.map((x) => [x.botName, x]))
    assert.equal(byName['b-failed'].status, 'unknown')
    assert.equal(byName['b-failed'].lastKnownActivityAt, 777, 'unknown 应保留最后已知活跃时间')
    assert.equal(byName['b-empty'].status, 'idle', '真实空 chats 仍为 idle')
  })

  it('worktree ps 的 botHome working 状态参与融合', () => {
    const worktrees = [{ workspaceKind: 'botHome', bot: 'b-unknown', status: 'working', agents: [{ state: 'working', toolName: 'bash' }] }]
    const r = fuseBots([{ name: 'b-unknown' }], {}, worktrees, [], [])
    assert.equal(r[0].status, 'working')
    assert.equal(r[0].contextSummary, 'bash')
  })
})

describe('P3 任务关联与去重', () => {
  it('work.linkedItemNumber 回填 item.linkedWorkIds，worktree 去重', () => {
    const itemsRaw = [{ number: 189, title: '监控面板', status: 'in_progress', owner: { name: '主人' }, updatedAt: 100 }]
    const worksRaw = [{ workId: 'w1', title: '数据层', status: 'in_progress', botName: '阿文', linkedItemNumber: 189, updatedAt: 200 }]
    const worktrees = [
      { workspaceKind: 'botHome', worktreeId: 'home-1', bot: '阿文' },
      { worktreeId: 'w1', branch: 'feat/x', status: 'working', repo: 'bot-monitor' }, // 已存在于 worksRaw → 去重
      { worktreeId: 'w2', branch: 'feat/y', status: 'working', repo: 'allpack', linkedItems: [189] },
    ]
    const { items, works } = buildTasks(itemsRaw, worksRaw, worktrees)
    assert.equal(items.length, 1)
    assert.equal(works.length, 2, 'botHome 与已有 workId 均不重复计入')
    assert.deepEqual(items[0].linkedWorkIds.sort(), ['w1', 'w2'])
    const w2 = works.find((w) => w.workId === 'w2')!
    assert.equal(w2.linkedItemNumber, 189)
    // 未知字段宽容
    const tolerant = buildTasks([{ number: 1 }], [{}], [])
    assert.equal(tolerant.items[0].status, 'unknown')
  })
})
