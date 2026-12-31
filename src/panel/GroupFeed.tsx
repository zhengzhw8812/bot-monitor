// P1 群聊最新动态：按最后活跃时间倒序的只读卡片列表（AC-F2-1 / F2-2 / F2-3）。
import { Badge, Box, Button, EmptyState, Heading, RelativeTime, Row, Skeleton, Stack, Text, read } from 'orca'
import type { GroupChatSnapshot } from '../types'
import { botRelatedGroups, botStatusTone, sortGroups, type Tone } from './format'
import { activeSnapshot, openGroup, openGroupForBot, selectedBot } from './state'

export function GroupFeed() {
  const snap = activeSnapshot()
  const bot = read(selectedBot)
  const all = snap ? sortGroups(snap.groups) : []
  const groups = bot ? botRelatedGroups(all, bot) : all
  // 参与 bot 徽章着色：取自快照 BotActivitySnapshot 状态，与 P2 Bot 活动流同色（全局一致）
  const toneByBot = new Map<string, Tone>()
  for (const b of snap?.bots ?? []) toneByBot.set(b.botName, botStatusTone(b.status))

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
          title={bot ? `没有与 ${bot} 相关的群聊` : '暂无群聊动态'}
          description={bot ? '清除筛选或切换主机查看' : '远程主机当前没有活跃的群聊记录'}
          icon="bell"
        />
      ) : (
        groups.map((g) => <GroupCard key={g.groupKey} group={g} toneByBot={toneByBot} />)
      )}
    </Stack>
  )
}

function GroupCard({ group, toneByBot }: { group: GroupChatSnapshot; toneByBot: Map<string, Tone> }) {
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Text weight="semibold" truncate>
            {group.title}
          </Text>
          <RelativeTime at={group.lastActivityAt} format="short" muted />
        </Row>
        <Row wrap gap="xs" align="center">
          {group.activeBots.length > 0 ? (
            <Badge tone="success">执行中：{group.activeBots.join('、')}</Badge>
          ) : null}
          {group.waitingOn ? <Badge tone="warning">{group.waitingOn}</Badge> : null}
          {/* 参与 bot 徽章：药丸观感 + 可点击 + 按该 bot 当前状态着色。
              Orca 组件 schema 约束：Badge 无交互属性（props 仅 tone）；Button/Link 仅接受文本子节点
              （嵌套 Badge 会被拒渲染：Button accepts only text）；ListItem 必须是 List 直接子项。
              因此用 outline+sm 按钮承载点击（tone 取 botStatusTone(该 bot 状态)，与 P2 Bot 活动流同色；
              快照无该 bot 数据时 neutral），保留 tooltip/悬停态。 */}
          {group.participants.map((p) => (
            <Button
              key={p.botName}
              size="sm"
              variant="outline"
              tone={toneByBot.get(p.botName) ?? 'neutral'}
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
