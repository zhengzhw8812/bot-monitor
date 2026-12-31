// P1 群聊只读详情视图（AC-F2-4：纯只读，无输入框、无发送/操作按钮，仅导航）。
// A4：时间线紧凑卡片式——状态点 + 相对时间 + 关联任务链接（信息密度优先；
// 数据源仍为每个 bot 最后一轮摘要 lastSaid/lastAsked，CLI 限制不变）。
import { Badge, Box, Button, EmptyState, Heading, Link, RelativeTime, Row, Stack, Text, read } from 'orca'
import type { ItemCard } from '../types'
import {
  groupStatusSummary,
  taskStatusLabel,
  taskStatusTone,
  turnStateMeta,
} from './format'
import {
  activeSnapshot,
  backHome,
  clearBotFilter,
  itemDetail,
  loadItemDetail,
  selectedBot,
  view,
} from './state'

function botRelatedItems(items: ItemCard[], botName: string): ItemCard[] {
  return items.filter((it) => it.ownerName === botName || it.assigneeName === botName)
}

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
  const detailState = read(itemDetail)
  const allParticipants = [...group.participants].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const participants = botFilter
    ? allParticipants.filter((p) => p.botName === botFilter)
    : allParticipants
  const relatedItems = snap ? snap.items.filter((it) => it.chatTitle === group.title) : []
  const summary = groupStatusSummary(group)

  return (
    <Stack gap="md">
      <Row gap="sm" align="center" wrap>
        <Button size="sm" variant="ghost" onPress={backHome}>
          ← 返回总览
        </Button>
        <Heading level={2}>{group.title}</Heading>
      </Row>
      <Row wrap gap="xs" align="center">
        {summary ? <Badge tone={summary.tone}>{summary.text}</Badge> : null}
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

      <Stack gap="xs">
        <Heading level={3}>参与 bot 最新动态</Heading>
        {participants.length === 0 ? (
          <Text size="sm" muted>
            {botFilter ? `${botFilter} 未参与该群聊（清除筛选查看全部参与 bot）` : '暂无参与 bot 记录'}
          </Text>
        ) : (
          participants.map((p) => {
            const meta = turnStateMeta(p.turnState)
            const botItems = botRelatedItems(relatedItems, p.botName)
            return (
              <Box
                key={p.botName}
                border={botFilter === p.botName ? 'accent' : true}
                radius="sm"
                padding="xs"
                background={botFilter === p.botName ? 'muted' : 'card'}
              >
                <Stack gap="xs">
                  <Row justify="between" align="center" gap="xs">
                    <Row gap="xs" align="center">
                      <Text size="xs" tone={meta.dotTone}>
                        ●
                      </Text>
                      <Text size="sm" weight="medium">
                        {p.botName}
                      </Text>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </Row>
                    <RelativeTime at={p.lastActivityAt} format="short" muted />
                  </Row>
                  {p.lastSaid ? (
                    <Text size="xs">最新回复：{p.lastSaid}</Text>
                  ) : null}
                  {p.lastAsked ? (
                    <Text size="xs" muted>
                      最近请求：{p.lastAsked}
                    </Text>
                  ) : null}
                  {!p.lastSaid && !p.lastAsked ? (
                    <Text size="xs" muted>
                      暂无动态摘要
                    </Text>
                  ) : null}
                  {botItems.length > 0 ? (
                    <Row wrap gap="xs" align="center">
                      {botItems.map((it) => (
                        <Row key={it.itemNumber} gap="xs" align="center">
                          <Link onPress={() => void loadItemDetail(it.itemNumber)}>
                            {`关联 #${it.itemNumber} ${it.title}`}
                          </Link>
                          <Badge tone={taskStatusTone(it.status)}>{taskStatusLabel(it.status)}</Badge>
                        </Row>
                      ))}
                    </Row>
                  ) : null}
                  {(() => {
                    const expandedItem = botItems.find((it) => detailState?.itemNumber === it.itemNumber)
                    if (!expandedItem || !detailState?.detail) return null
                    return (
                      <Box background="muted" radius="sm" padding="xs">
                        <Stack gap="xs">
                          {detailState.detail.item.question ? (
                            <Text size="xs">待拍板：{detailState.detail.item.question}</Text>
                          ) : null}
                          {detailState.detail.item.wait ? (
                            <Text size="xs" muted>
                              等待：{detailState.detail.item.wait}
                            </Text>
                          ) : null}
                          {detailState.detail.linkedWorks.length > 0 ? (
                            <Text size="xs" muted>
                              关联 Work（{detailState.detail.linkedWorks.length}）：
                              {detailState.detail.linkedWorks
                                .map((w) => `${w.title}（${taskStatusLabel(w.status)}）`)
                                .join('、')}
                            </Text>
                          ) : null}
                        </Stack>
                      </Box>
                    )
                  })()}
                </Stack>
              </Box>
            )
          })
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
