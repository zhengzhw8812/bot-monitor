// P1 群聊只读详情视图（AC-F2-4：纯只读，无输入框、无发送/操作按钮，仅「返回总览」导航）。
import { Badge, Box, Button, EmptyState, Heading, RelativeTime, Row, Stack, Text, read } from 'orca'
import { taskStatusLabel, taskStatusTone } from './format'
import { activeSnapshot, backHome, clearBotFilter, selectedBot, view } from './state'

export function GroupDetail() {
  const snap = activeSnapshot()
  const v = read(view)
  const group = snap && v.kind === 'group' ? snap.groups.find((g) => g.groupKey === v.groupKey) ?? null : null

  if (!group) {
    return (
      <Stack gap="sm">
        <Row>
          <Button size="sm" variant="ghost" onPress={backHome}>
            ← 返回总览
          </Button>
        </Row>
        <EmptyState title="群聊不存在" description="该群聊可能已关闭或已不在快照中" icon="bell" />
      </Stack>
    )
  }

  const botFilter = read(selectedBot)
  const allParticipants = [...group.participants].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const participants = botFilter
    ? allParticipants.filter((p) => p.botName === botFilter)
    : allParticipants
  const relatedItems = snap ? snap.items.filter((it) => it.chatTitle === group.title) : []

  return (
    <Stack gap="md">
      <Row gap="sm" align="center" wrap>
        <Button size="sm" variant="ghost" onPress={backHome}>
          ← 返回总览
        </Button>
        <Heading level={2}>{group.title}</Heading>
      </Row>
      <Row wrap gap="xs" align="center">
        {group.activeBots.length > 0 ? (
          <Badge tone="success">执行中：{group.activeBots.join('、')}</Badge>
        ) : null}
        {group.waitingOn ? <Badge tone="warning">{group.waitingOn}</Badge> : null}
        <Badge tone="neutral">{group.participants.length} 位参与 bot</Badge>
        <RelativeTime at={group.lastActivityAt} format="short" muted />
        {botFilter ? (
          <Button size="sm" variant="ghost" onPress={clearBotFilter}>
            清除筛选（全部）
          </Button>
        ) : null}
      </Row>
      {botFilter ? (
        <Text size="xs" muted>
          已筛选：{botFilter} 的最新动态
        </Text>
      ) : null}

      <Stack gap="sm">
        <Heading level={3}>参与 bot 最新动态</Heading>
        {participants.length === 0 ? (
          <Text size="sm" muted>
            {botFilter ? `${botFilter} 未参与该群聊（清除筛选查看全部参与 bot）` : '暂无参与 bot 记录'}
          </Text>
        ) : (
          participants.map((p) => (
            <Box
              key={p.botName}
              border={botFilter === p.botName ? 'accent' : true}
              radius="md"
              padding="sm"
              background={botFilter === p.botName ? 'muted' : 'card'}
            >
              <Stack gap="xs">
                <Row justify="between" align="center" gap="xs">
                  <Row gap="xs" align="center">
                    <Text weight="medium">{p.botName}</Text>
                    <Badge tone={p.turnState === 'open' ? 'success' : 'neutral'}>
                      {p.turnState === 'open' ? '执行中' : p.turnState === 'settled' ? '已结束' : '状态未知'}
                    </Badge>
                  </Row>
                  <RelativeTime at={p.lastActivityAt} format="short" muted />
                </Row>
                {p.lastSaid ? (
                  <Text size="sm">最新回复：{p.lastSaid}</Text>
                ) : null}
                {p.lastAsked ? (
                  <Text size="sm" muted>
                    最近请求：{p.lastAsked}
                  </Text>
                ) : null}
                {!p.lastSaid && !p.lastAsked ? (
                  <Text size="sm" muted>
                    暂无动态摘要
                  </Text>
                ) : null}
              </Stack>
            </Box>
          ))
        )}
      </Stack>

      <Stack gap="sm">
        <Heading level={3}>关联任务</Heading>
        {relatedItems.length === 0 ? (
          <Text size="sm" muted>
            该群聊暂无关联任务
          </Text>
        ) : (
          relatedItems.map((it) => (
            <Row key={it.itemNumber} justify="between" align="center" gap="xs">
              <Text size="sm" truncate>
                Item #{it.itemNumber} {it.title}
              </Text>
              <Badge tone={taskStatusTone(it.status)}>{taskStatusLabel(it.status)}</Badge>
            </Row>
          ))
        )}
      </Stack>
    </Stack>
  )
}
