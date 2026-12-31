// P2 Bot 活动流：全量 bot、状态权重排序、颜色+文字双编码徽标、点击联动筛选（AC-F3-1..4）。
import { Badge, Box, Button, EmptyState, Heading, RelativeTime, Row, Skeleton, Stack, Text, read } from 'orca'
import type { BotActivitySnapshot } from '../types'
import { botMatchesQuery, botStatusLabel, botStatusTone, sortBots } from './format'
import { activeSnapshot, searchQuery, selectBot, selectedBot } from './state'

export function BotStream() {
  const snap = activeSnapshot()
  const selected = read(selectedBot)
  const query = read(searchQuery)
  const allBots = snap ? sortBots(snap.bots) : []
  // A3：关键词过滤（匹配 bot 名/上下文/状态标签）
  const bots = query.trim() ? allBots.filter((b) => botMatchesQuery(b, query)) : allBots

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>Bot 活动流</Heading>
        <Text size="xs" muted>
          {bots.length} 个 bot
        </Text>
      </Row>
      {!snap ? (
        <Stack gap="sm">
          <Skeleton shape="block" label="正在加载 bot 活动" />
          <Skeleton shape="block" label="正在加载 bot 活动" />
        </Stack>
      ) : bots.length === 0 ? (
        <EmptyState
          title={query.trim() ? `没有匹配「${query.trim()}」的 bot` : '暂无 bot 记录'}
          description={query.trim() ? '清空关键词或切换主机查看' : '远程主机当前没有可显示的 bot'}
          icon="bot"
        />
      ) : (
        bots.map((b) => <BotCard key={b.botName} bot={b} selected={selected === b.botName} />)
      )}
    </Stack>
  )
}

function BotCard({ bot, selected }: { bot: BotActivitySnapshot; selected: boolean }) {
  const label = botStatusLabel(bot.status, bot.paused)
  const tone = botStatusTone(bot.status)
  return (
    <Box border={selected ? 'accent' : true} radius="md" padding="sm" background={selected ? 'muted' : 'card'}>
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs">
          <Text weight="medium" truncate>
            {bot.botName}
          </Text>
          <Badge tone={tone}>{label}</Badge>
        </Row>
        {bot.contextSummary ? (
          <Text size="sm" muted truncate>
            {bot.contextSummary}
          </Text>
        ) : null}
        <Row justify="between" align="center" gap="xs">
          {bot.lastKnownActivityAt !== null ? (
            <RelativeTime at={bot.lastKnownActivityAt} format="short" muted />
          ) : (
            <Text size="xs" muted>
              无活跃记录
            </Text>
          )}
          <Button size="sm" variant="ghost" onPress={() => selectBot(bot.botName)}>
            {selected ? '取消筛选' : '筛选相关'}
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}
