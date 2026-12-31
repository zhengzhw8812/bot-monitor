// P1 群聊最新动态：按最后活跃时间倒序的只读卡片列表（AC-F2-1 / F2-2 / F2-3）。
import { Badge, Box, Button, EmptyState, Heading, RelativeTime, Row, Skeleton, Stack, Text, read } from 'orca'
import type { GroupChatSnapshot } from '../types'
import {
  botRelatedGroups,
  groupMatchesQuery,
  groupStatusSummary,
  participantTone,
  sortGroupsWithPins,
  type Tone,
} from './format'
import {
  activeSnapshot,
  openGroup,
  openGroupForBot,
  pinnedGroups,
  searchQuery,
  selectedBot,
  togglePinGroup,
} from './state'

export function GroupFeed() {
  const snap = activeSnapshot()
  const bot = read(selectedBot)
  const query = read(searchQuery)
  const pinned = read(pinnedGroups)
  // V1.2 B1：置顶群排最前（置顶本地状态，纯展示排序，不发远程请求）
  const all = snap ? sortGroupsWithPins(snap.groups, pinned) : []
  const byBot = bot ? botRelatedGroups(all, bot) : all
  // A3：关键词过滤（本地过滤，匹配标题/参与 bot/摘要）
  const groups = query.trim() ? byBot.filter((g) => groupMatchesQuery(g, query)) : byBot

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>群聊动态</Heading>
        <Text size="xs" muted>
          {groups.length} 个群聊
        </Text>
      </Row>
      {!snap ? (
        <Stack gap="sm">
          <Skeleton shape="block" label="正在加载群聊" />
          <Skeleton shape="block" label="正在加载群聊" />
        </Stack>
      ) : groups.length === 0 ? (
        <EmptyState
          title={
            query.trim()
              ? `没有匹配「${query.trim()}」的群聊`
              : bot
                ? `没有与 ${bot} 相关的群聊`
                : '暂无群聊动态'
          }
          description={
            query.trim()
              ? '清空关键词或切换主机查看'
              : bot
                ? '清除筛选或切换主机查看'
                : '远程主机当前没有活跃的群聊记录'
          }
          icon="bell"
        />
      ) : (
        groups.map((g) => (
          <GroupCard key={g.groupKey} group={g} pinned={(pinned ?? []).includes(g.groupKey)} />
        ))
      )}
    </Stack>
  )
}

/** A2-A：新动态强调窗口（5 分钟内）。 */
const RECENT_WINDOW_MS = 5 * 60_000

function GroupCard({ group, pinned }: { group: GroupChatSnapshot; pinned: boolean }) {
  const summary = groupStatusSummary(group)
  const recent = Date.now() - group.lastActivityAt <= RECENT_WINDOW_MS
  // 标题圆点着色（三态语义不变）：按群状态（与状态栏同色：执行中 success / 等待 warning），
  // 无状态但 5 分钟内活跃 → accent；两者皆无 → 不渲染。
  // 载体：Badge tone={dotTone}（真机实证 Badge 背景着色明显可见；Text tone 与 Box 8×8
  // tint 色块在宿主主题下均显白/灰，故弃用）。圆点与「刚刚」合并为一个 Badge 减少元素：
  // 近期活跃时「● 刚刚」，仅有状态但非近期时「●」。
  const dotTone: Tone | null = summary ? summary.tone : recent ? 'accent' : null
  return (
    <Box border={pinned ? 'accent' : true} radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            {dotTone ? <Badge tone={dotTone}>{recent ? '● 刚刚' : '●'}</Badge> : null}
            <Text weight="semibold" truncate>
              {group.title}
            </Text>
            {pinned ? <Badge tone="accent">置顶</Badge> : null}
          </Row>
          <Row gap="xs" align="center">
            <Button
              size="sm"
              variant="ghost"
              tooltip={pinned ? '取消置顶（仅本地显示）' : '置顶该群聊（仅本地显示，不改变远程）'}
              onPress={() => togglePinGroup(group.groupKey)}
            >
              {pinned ? '取消置顶' : '置顶'}
            </Button>
            <RelativeTime at={group.lastActivityAt} format="short" muted />
          </Row>
        </Row>
        {/* 执行状态栏：紧贴标题行之下、参与徽章行之前，独立醒目一栏（带 tone 背景/描边窄条）；
            无状态（无 activeBots 且无 waitingOn）时整栏不渲染，不留空行。
            A1 去重口径不变：只一条概要，waitingOn 与 activeBots 同 bot 不重复。 */}
        {summary ? (
          <Box
            background={summary.tone}
            border={summary.tone}
            radius="sm"
            paddingX="sm"
            paddingY="xs"
          >
            <Text size="sm" weight="semibold">
              {summary.text}
            </Text>
          </Box>
        ) : null}
        <Row wrap gap="xs" align="center">
          {/* 参与 bot 徽章：位置在状态栏之后，药丸观感 + 可点击 + 按本群状态逐 bot 着色。
              与状态栏「总-分」呼应：执行中 → success（绿）、waitingOn 点名 → warning（黄）、其余 neutral；
              同名 bot 在其他群不串色（按本群 activeBots/waitingOn 判定）。
              Orca 组件 schema 约束：Badge 无交互属性（props 仅 tone）；Button/Link 仅接受文本子节点
              （嵌套 Badge 会被拒渲染：Button accepts only text）；ListItem 必须是 List 直接子项。
              因此用 outline+sm 按钮承载点击，保留 tooltip/悬停态。 */}
          {group.participants.map((p) => (
            <Button
              key={p.botName}
              size="sm"
              variant="outline"
              tone={participantTone(group, p.botName)}
              tooltip={`查看 ${p.botName} 在该群的最新动态`}
              onPress={() => openGroupForBot(group.groupKey, p.botName)}
            >
              {p.botName}
            </Button>
          ))}
        </Row>
        {group.latestPreview ? (
          <Text size="sm" truncate>
            {group.latestPreview.speaker}：{group.latestPreview.text}
          </Text>
        ) : (
          <Text size="sm" muted>
            暂无最新动态摘要
          </Text>
        )}
        <Row justify="between" align="center">
          <Text size="xs" muted>
            {group.participants.length} 位参与 bot
          </Text>
          <Button size="sm" variant="ghost" onPress={() => openGroup(group.groupKey)}>
            查看详情
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}
