// P3 任务卡片看板：Item / Work 统一卡片、类型+状态双筛选、关联标识、只读外链、已完成折叠（AC-F4-1..4）。
import {
  Badge,
  Box,
  Button,
  Collapsible,
  EmptyState,
  Heading,
  Link,
  RelativeTime,
  Row,
  Select,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Text,
  read,
  set,
} from 'orca'
import type { ItemCard, WorkCard } from '../types'
import {
  DONE_VISIBLE_LIMIT,
  isDoneStatus,
  selectTaskCards,
  splitDone,
  repoAbbrev,
  taskCardMatchesQuery,
  taskStatusLabel,
  taskStatusTone,
  type StatusFilter,
  type TaskCardView,
  type TypeFilter,
} from './format'
import {
  activeSnapshot,
  doneOpen,
  itemDetail,
  loadItemDetail,
  searchQuery,
  selectedBot,
  statusFilter,
  typeFilter,
} from './state'

const TYPE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'item', label: 'Item' },
  { value: 'work', label: 'Work' },
]

const STATUS_TABS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'needs_you', label: '待拍板' },
  { value: 'in_progress', label: '进行中' },
  { value: 'waiting', label: '等待外部' },
  { value: 'planned', label: '待办' },
  { value: 'done', label: '已完成' },
]

export function TaskBoard() {
  const snap = activeSnapshot()
  const type = read(typeFilter)
  const status = read(statusFilter)
  const bot = read(selectedBot)
  const open = read(doneOpen)

  const query = read(searchQuery)
  const baseCards = snap ? selectTaskCards(snap, { type, status: 'all', bot }) : []
  // A3：关键词过滤（本地过滤，匹配 Item/Work 标题与摘要字段）
  const allCards = query.trim() ? baseCards.filter((c) => taskCardMatchesQuery(c, query)) : baseCards
  const filtered =
    status === 'all'
      ? allCards
      : status === 'done'
        ? allCards.filter((c) => isDoneStatus(c.status))
        : allCards.filter((c) => c.status === status)
  const { active, done } = splitDone(filtered)
  // V1.2 B3：状态 Tab 计数（基于类型/bot/关键词过滤后的全集，不含状态页签自身筛选，
  // 随类型/关键词/bot 过滤实时更新）
  const countFor = (value: StatusFilter): number =>
    value === 'all'
      ? allCards.length
      : value === 'done'
        ? allCards.filter((c) => isDoneStatus(c.status)).length
        : allCards.filter((c) => c.status === value).length

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>任务卡片</Heading>
        <Text size="xs" muted>
          {filtered.length} 项
        </Text>
      </Row>

      <Row wrap gap="sm" align="end">
        <Select
          label="类型"
          value={type}
          options={TYPE_OPTIONS}
          onChange={(v) => set(typeFilter, v as TypeFilter)}
        />
      </Row>
      <Tabs
        label="状态筛选"
        value={status}
        onChange={(v) => set(statusFilter, v as StatusFilter)}
      >
        {STATUS_TABS.map((t) => (
          <Tab key={t.value} value={t.value} label={`${t.label} ${countFor(t.value)}`} />
        ))}
      </Tabs>

      {!snap ? (
        <Stack gap="sm">
          <Skeleton shape="block" label="正在加载任务卡片" />
          <Skeleton shape="block" label="正在加载任务卡片" />
        </Stack>
      ) : filtered.length === 0 ? (
        <EmptyState
          title="没有符合条件的任务"
          description="调整类型/状态筛选，或清除 bot 筛选后查看"
          icon="filter"
        />
      ) : status === 'all' ? (
        <Stack gap="sm">
          {active.length === 0 ? (
            <Text size="sm" muted>
              暂无进行中的任务
            </Text>
          ) : (
            active.map((c) => <TaskCardItem key={c.key} card={c} />)
          )}
          {done.length > 0 ? (
            <Collapsible
              title={`已完成 (${done.length})`}
              description={
                done.length > DONE_VISIBLE_LIMIT
                  ? `还有 ${done.length - DONE_VISIBLE_LIMIT} 条已完成`
                  : '默认折叠，展开查看'
              }
              open={open}
              onChange={(v) => set(doneOpen, v)}
            >
              <Stack gap="sm">
                {done.slice(0, DONE_VISIBLE_LIMIT).map((c) => (
                  <TaskCardItem key={c.key} card={c} />
                ))}
                {done.length > DONE_VISIBLE_LIMIT ? (
                  <Text size="xs" muted>
                    还有 {done.length - DONE_VISIBLE_LIMIT} 条已完成
                  </Text>
                ) : null}
              </Stack>
            </Collapsible>
          ) : null}
        </Stack>
      ) : status === 'done' ? (
        <Stack gap="sm">
          {done.slice(0, DONE_VISIBLE_LIMIT).map((c) => (
            <TaskCardItem key={c.key} card={c} />
          ))}
          {done.length > DONE_VISIBLE_LIMIT ? (
            <Text size="xs" muted>
              还有 {done.length - DONE_VISIBLE_LIMIT} 条已完成
            </Text>
          ) : null}
        </Stack>
      ) : (
        <Stack gap="sm">
          {active.map((c) => (
            <TaskCardItem key={c.key} card={c} />
          ))}
        </Stack>
      )}
    </Stack>
  )
}

function TaskCardItem({ card }: { card: TaskCardView }) {
  return card.kind === 'item' && card.item ? (
    <ItemCardView item={card.item} />
  ) : card.work ? (
    <WorkCardView work={card.work} />
  ) : null
}

function ItemCardView({ item }: { item: ItemCard }) {
  const detail = read(itemDetail)
  const shown = detail && detail.itemNumber === item.itemNumber ? detail.detail : null
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row wrap gap="xs" align="center">
          <Badge tone="accent">Item #{item.itemNumber}</Badge>
          <Badge tone={taskStatusTone(item.status)}>{taskStatusLabel(item.status)}</Badge>
          {item.status === 'needs_you' ? <Badge tone="warning">待拍板</Badge> : null}
          {item.ownerName ? (
            <Text size="xs" muted>
              负责人 {item.ownerName}
            </Text>
          ) : null}
        </Row>
        <Text weight="medium">{item.title}</Text>
        {item.question ? (
          <Text size="sm">待拍板问题：{item.question}</Text>
        ) : null}
        {item.wait ? (
          <Text size="sm" muted>
            等待：{item.wait}
          </Text>
        ) : null}
        <Row wrap gap="xs" align="center">
          {item.linkedWorkIds.length > 0 ? (
            <Badge tone="neutral">关联 {item.linkedWorkIds.length} 个 worker</Badge>
          ) : null}
          {item.links.map((l) => (
            <Link key={l.url} href={l.url}>
              {l.label}
            </Link>
          ))}
        </Row>
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center" wrap>
            {item.chatTitle ? <Badge tone="neutral">{item.chatTitle}</Badge> : null}
            <Button size="sm" variant="ghost" onPress={() => void loadItemDetail(item.itemNumber)}>
              {shown ? '收起关联' : '查看关联'}
            </Button>
          </Row>
          {item.updatedAt !== null ? (
            <RelativeTime at={item.updatedAt} format="short" muted />
          ) : null}
        </Row>
        {shown ? (
          <Box background="muted" radius="sm" padding="xs">
            <Stack gap="xs">
              <Text size="xs" muted>
                关联 Work（{shown.linkedWorks.length}）
              </Text>
              {shown.linkedWorks.length === 0 ? (
                <Text size="sm" muted>
                  暂无关联 work
                </Text>
              ) : (
                shown.linkedWorks.map((w) => (
                  <Row key={w.workId} justify="between" align="center" gap="xs">
                    <Text size="sm" truncate>
                      {w.title}
                    </Text>
                    <Badge tone={taskStatusTone(w.status)}>{taskStatusLabel(w.status)}</Badge>
                  </Row>
                ))
              )}
            </Stack>
          </Box>
        ) : null}
      </Stack>
    </Box>
  )
}

function WorkCardView({ work }: { work: WorkCard }) {
  return (
    <Box border radius="md" padding="sm" background="card">
      <Stack gap="xs">
        <Row wrap gap="xs" align="center">
          <Badge tone="accent">Work</Badge>
          <Badge tone={taskStatusTone(work.status)}>{taskStatusLabel(work.status)}</Badge>
          {work.botName ? (
            <Text size="xs" muted>
              负责 {work.botName}
            </Text>
          ) : null}
        </Row>
        <Text weight="medium">{work.title}</Text>
        <Row wrap gap="xs" align="center">
          {work.linkedItemNumber !== null ? (
            <Badge tone="neutral">关联 Item #{work.linkedItemNumber}</Badge>
          ) : null}
          {work.repo ? (
            <Row gap="xs" align="center">
              {repoAbbrev(work.repo) ? <Badge tone="neutral">{repoAbbrev(work.repo)}</Badge> : null}
              <Text size="xs" muted>
                {work.repo}
              </Text>
            </Row>
          ) : null}
          {work.branch ? <Badge tone="neutral">{work.branch}</Badge> : null}
          {work.linkedPRUrl ? <Link href={work.linkedPRUrl}>PR 链接</Link> : null}
        </Row>
        <Row justify="end" align="center">
          {work.updatedAt !== null ? (
            <RelativeTime at={work.updatedAt} format="short" muted />
          ) : null}
        </Row>
      </Stack>
    </Box>
  )
}
