// P1 群聊最新动态：按最后活跃时间倒序的只读卡片列表（AC-F2-1 / F2-2 / F2-3）。
import { Badge, Box, Button, EmptyState, Heading, RelativeTime, Row, Skeleton, Stack, Text, read } from 'orca'
import type { GroupChatSnapshot } from '../types'
import { botRelatedGroups, groupMatchesQuery, groupStatusSummary, participantTone, sortGroups } from './format'
import { activeSnapshot, openGroup, openGroupForBot, searchQuery, selectedBot } from './state'

export function GroupFeed() {
  const snap = activeSnapshot()
  const bot = read(selectedBot)
  const query = read(searchQuery)
  const all = snap ? sortGroups(snap.groups) : []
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
        groups.map((g) => <GroupCard key={g.groupKey} group={g} />)
      )}
    </Stack>
  )
}

/** A2-A：新动态强调窗口（5 分钟内）。 */
const RECENT_WINDOW_MS = 5 * 60_000

function GroupCard({ group }: { group: GroupChatSnapshot }) {
  const summary = groupStatusSummary(group)
  const recent = Date.now() - group.lastActivityAt <= RECENT_WINDOW_MS
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            {recent ? (
              <Text size="xs" tone="accent">
                ●
              </Text>
            ) : null}
            <Text weight="semibold" truncate>
              {group.title}
            </Text>
            {recent ? (
              <Text size="xs" tone="accent">
                刚刚
              </Text>
            ) : null}
          </Row>
          <RelativeTime at={group.lastActivityAt} format="short" muted />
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
          {/* 参与 bot 徽章：位置保持现状（状态栏之后），药丸观感 + 可点击 + 按「本群」状态着色（A1）。
              Orca 组件 schema 约束：Badge 无交互属性（props 仅 tone）；Button/Link 仅接受文本子节点
              （嵌套 Badge 会被拒渲染：Button accepts only text）；ListItem 必须是 List 直接子项。
              因此用 outline+sm 按钮承载点击；tone 仅本群 activeBots→success / waitingOn→warning，
              其余 neutral（同名 bot 在其他群不串色），保留 tooltip/悬停态。 */}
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
