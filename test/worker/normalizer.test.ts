// 归一化层单测（架构方案 §4.3：群聊聚合 / Bot 状态权重 / 任务关联去重）
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateGroups,
  buildTasks,
  repoNameOf,
  cleanPromptPreview,
  fuseBots,
  STATUS_WEIGHT,
  taskStatusRank,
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

describe('P3 真实 bot work list 元素字段映射', () => {
  it('读 state/pr/botName/startedAt（真实结构），状态映射正确', () => {
    const worksRaw = [
      { id: 'w1', dispatchId: 'd1', title: 'worker A', agent: 'pi', state: 'working', workspace: '/home/tony/workspace/bot-monitor', pr: { number: 12, url: 'https://github.com/o/r/pull/12' }, startedAt: 500, botName: '阿文' },
      { id: 'w2', dispatchId: 'd2', title: 'worker B', agent: 'pi', state: 'completed', startedAt: 400, botName: '阿武' },
      { id: 'w3', dispatchId: 'd3', title: 'worker C', agent: 'pi', state: 'stopped', startedAt: 300, botName: '阿武' },
      { id: 'w4', dispatchId: 'd4', title: 'worker D', agent: 'pi', state: 'unverifiable', startedAt: 200, botName: '阿武' },
    ]
    const { works } = buildTasks([], worksRaw, [])
    const byId = Object.fromEntries(works.map((w) => [w.workId, w]))
    assert.equal(byId.w1.status, 'in_progress', 'working → in_progress')
    assert.equal(byId.w1.linkedPRUrl, 'https://github.com/o/r/pull/12', 'pr.url → linkedPRUrl')
    assert.equal(byId.w1.botName, '阿文')
    assert.equal(byId.w1.updatedAt, 500, 'updatedAt 回退 startedAt')
    assert.equal(byId.w2.status, 'done', 'completed → done')
    assert.equal(byId.w3.status, 'cancelled', 'stopped → cancelled（枚举无 failed）')
    assert.equal(byId.w4.status, 'unknown', 'unverifiable → unknown')
    assert.equal(byId.w1.branch, '/home/tony/workspace/bot-monitor', 'workspace → branch 兜底')
    assert.equal(byId.w1.repo, 'bot-monitor', 'workspace 末段 → repo（B2 仓库标签）')
  })

  it('worksRaw 空（无 works 键）时不影响 items', () => {
    const { works } = buildTasks([], [], [])
    assert.equal(works.length, 0)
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


describe('P3 STATUS_ORDER：failed 紧随 in_progress（waiting 之前）', () => {
  it('排序权重 needs_you < in_progress < failed < waiting < planned < done', () => {
    assert.ok(taskStatusRank('needs_you') < taskStatusRank('in_progress'))
    assert.ok(taskStatusRank('in_progress') < taskStatusRank('failed'))
    assert.ok(taskStatusRank('failed') < taskStatusRank('waiting'), 'failed 排在 waiting 之前')
    assert.ok(taskStatusRank('waiting') < taskStatusRank('planned'))
    assert.ok(taskStatusRank('planned') < taskStatusRank('done'))
  })
})


describe('B2 修复：botHome 非 git 条目过滤（真实 worktree ps 字段形状）', () => {
  it('repoNameOf：路径判定优先于 raw.repo（Bots/Home 被压制）；真实仓库照常', () => {
    // 真实 botHome 条目形状：folder-workspace + botHome:true + repo:"Bots" + path .orca/bots/...
    const botHomes = [
      { repo: 'Bots', workspaceKind: 'folder-workspace', botHome: true, path: '/home/tony/.orca/bots/glm', bot: '一线程序员阿文' },
      { repo: 'Bots', workspaceKind: 'folder-workspace', botHome: true, path: '/home/tony/.orca/bots/glm-2', bot: '一线程序员阿武' },
      { repo: 'Bots', workspaceKind: 'folder-workspace', botHome: true, path: '/home/tony/.orca/bots/ui-ue-2' },
      { repo: 'Bots', workspaceKind: 'folder-workspace', path: '/home/tony/.orca/bots/group-2' },
      { repo: 'Home', workspaceKind: 'folder-workspace', path: '/home/tony/.orca/threads/home' },
      { repo: 'Bots', path: '/home/tony/.orca/bots/bot-7' },
    ]
    for (const sample of botHomes) {
      assert.equal(repoNameOf(sample as any), null, `${sample.path} → null（压制 raw.repo=${sample.repo}）`)
    }
    // 无 raw.repo 时路径判定/末段兜底同样生效
    assert.equal(repoNameOf({ path: '/home/tony/.orca/bots/bot-10/home' }), null)
    assert.equal(repoNameOf({ workspace: 'bot-12' }), null, '末段 ^bot-\\d+$ 兜底')
    assert.equal(repoNameOf({ repo: 'bot-1' }), null, 'raw.repo 匹配 ^bot-\\d+$ 兜底')
    assert.equal(repoNameOf({ workspace: 'C:\\Users\\x\\.orca\\bots\\bot-3' }), null, 'Windows 路径同样识别')
    // 真实 git 仓库照常提取
    assert.equal(repoNameOf({ repo: 'feiyou', workspaceKind: 'git', path: '/home/tony/workspace/feiyou' }), 'feiyou')
    assert.equal(repoNameOf({ repo: 'allpack', workspaceKind: 'git', path: '/home/tony/workspace/allpack' }), 'allpack')
    assert.equal(repoNameOf({ workspace: '/home/tony/workspace/bot-monitor' }), 'bot-monitor')
    assert.equal(repoNameOf({ repo: 'filee' }), 'filee', '显式 repo（非 botHome）优先')
  })

  it('buildTasks：真实 worktree ps 混合样本——botHome/群目录/Home 不进 works，git 仓库全保留', () => {
    // 按真实字段形状构造混合样本（botHome 10 + 群目录 3 + Home 1 + git 8 = 22 条）
    const worktrees = [
      ...['bot-7', 'bot-8', 'bot-9', 'bot-10', 'bot-11', 'bot-12', 'bot-13', 'glm', 'glm-2', 'ui-ue-2'].map((n, i) => ({
        workspaceKind: 'folder-workspace', botHome: true, bot: `bot${i}`, repo: 'Bots', branch: '',
        path: `/home/tony/.orca/bots/${n}`, worktreeId: `folder:bh-${i}`, status: 'inactive',
      })),
      ...['group-2', 'group-bot', 'group-bot-2'].map((n, i) => ({
        workspaceKind: 'folder-workspace', repo: 'Bots', branch: '', path: `/home/tony/.orca/bots/${n}`,
        worktreeId: `folder:grp-${i}`, status: 'inactive',
      })),
      { workspaceKind: 'folder-workspace', repo: 'Home', branch: '', path: '/home/tony/.orca/threads/home', worktreeId: 'folder:home', status: 'inactive' },
      ...['feiyou', 'filee', 'preview', 'allpack', 'feiyou', 'feiyou', 'feiyou', 'allpack'].map((r, i) => ({
        workspaceKind: 'git', repo: r, branch: i === 0 ? 'refs/heads/feat/docker' : 'refs/heads/main',
        path: `/home/tony/workspace/${r}`, worktreeId: `git:${r}-${i}`, status: 'inactive',
      })),
    ]
    const { works } = buildTasks([], [], worktrees)
    assert.equal(works.length, 8, '仅 8 条真实 git 仓库进入 works（14 条非 git 条目全部过滤）')
    const repos = works.map((w) => w.repo).sort()
    assert.deepEqual(repos, ['allpack', 'allpack', 'feiyou', 'feiyou', 'feiyou', 'feiyou', 'filee', 'preview'])
    assert.ok(works.every((w) => w.workId.startsWith('git:')), '无 botHome/群目录/Home 混入')
    assert.ok(!works.some((w) => (w.repo ?? '').toUpperCase() === 'BO'), '不再产生无意义 BO 徽章')
  })

  it('buildTasks：work list 元素的 botHome workspace → repo null；真实 workspace 照常', () => {
    const { works } = buildTasks(
      [],
      [
        { id: 'w-bot-home', title: 'botHome 工作', state: 'working', workspace: '/home/tony/.orca/bots/bot-7', repo: 'Bots' },
        { id: 'w-real-ws', title: '真实工作区', state: 'working', workspace: '/home/tony/workspace/bot-monitor' },
      ],
      [],
    )
    const byId = Object.fromEntries(works.map((w) => [w.workId, w]))
    assert.equal(byId['w-bot-home'].repo, null, 'botHome workspace repo null（压制 raw.repo Bots）')
    assert.equal(byId['w-real-ws'].repo, 'bot-monitor', '真实 workspace 照常提取')
  })
})
