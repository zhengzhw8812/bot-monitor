// 面板入口：setup(ctx) 绑定可见性上报与 worker 事件；默认导出 Panel 渲染总览/详情。
// 纯只读：UI 无任何写操作控件，顶栏常驻「只读监控」徽标（AC-RO-1）。
import {
  Badge,
  Box,
  Button,
  Callout,
  EmptyState,
  Grid,
  Row,
  Skeleton,
  Stack,
  Text,
  read,
  ui,
  type OrcaNode,
  type PanelContext,
} from 'orca'
import type { ReadOnlyAuditStats } from './types'
import { TopBar } from './panel/TopBar'
import { GroupFeed } from './panel/GroupFeed'
import { BotStream } from './panel/BotStream'
import { TaskBoard } from './panel/TaskBoard'
import { GroupDetail } from './panel/GroupDetail'
import {
  activeSnapshot,
  auditStats,
  bootstrap,
  environments,
  loading,
  panelError,
  readVisible,
  refreshNow,
  reportVisibility,
  setupPanel,
  syncing,
  view,
} from './panel/state'

/** 运行一次：订阅 worker 事件、绑定可见性 atom、首次拉取环境与快照。 */
export function setup(ctx: PanelContext): void {
  setupPanel(ctx)
}

export default function Panel() {
  // 在渲染中读取可见性 atom 以订阅变化；变化后经微任务上报 worker（PRD §5.2 降频）。
  readVisible()
  queueMicrotask(reportVisibility)

  const isLoading = read(loading)
  const err = read(panelError)
  const envs = read(environments)
  const v = read(view)

  return (
    <Stack gap="md">
      <TopBar />
      {isLoading ? (
        <Skeleton shape="block" lines={5} label="正在加载监控数据" />
      ) : err ? (
        <Callout tone="danger" title="加载失败" icon="error">
          <Stack gap="xs">
            <Text size="sm">{err}</Text>
            <Row gap="xs">
              <Button size="sm" onPress={() => void bootstrap()}>
                重试
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : envs.length === 0 ? (
        <Stack gap="sm">
          <EmptyState
            title="未发现已配对的远程主机"
            description="请先在本机执行 orca environment add 配对远程 Orca 主机"
            icon="plug"
          />
          <Row gap="xs">
            <Button size="sm" onPress={() => void bootstrap()}>
              重新检测
            </Button>
          </Row>
        </Stack>
      ) : v.kind === 'group' ? (
        <GroupDetail />
      ) : (
        <Home />
      )}
    </Stack>
  )
}

function Home() {
  const snap = activeSnapshot()
  const refreshing = read(syncing)

  if (!snap) {
    return <Skeleton shape="block" lines={4} label="正在加载监控数据" />
  }

  if (snap.sync.health === 'unreachable') {
    return (
      <Stack gap="md">
        <EmptyState
          title="无法连接远程主机"
          description={snap.sync.lastError ?? '远程主机不可达或配对失效'}
          icon="warning"
        />
        <Row gap="xs">
          <Button onPress={() => void refreshNow()} disabled={refreshing}>
            重试连接
          </Button>
        </Row>
      </Stack>
    )
  }

  return (
    <Stack gap="md">
      <TwoColumn left={<GroupFeed />} right={<BotStream />} />
      <TaskBoard />
      <AuditFooter />
    </Stack>
  )
}

/**
 * 宽屏并排（P1 左 / P2 右），窄屏自动堆叠为单栏（P1 → P2 → P3，AC-F6-3）。
 * 用 Box flex-wrap + minWidth 实现：960px 两列并排，480px 两列放不下时换行堆叠。
 */
function TwoColumn({ left, right }: { left: OrcaNode; right: OrcaNode }) {
  if (ui.has('Box')) {
    return (
      <Box direction="row" wrap gap="md">
        <Box grow minWidth={340}>
          <Stack gap="md">{left}</Stack>
        </Box>
        <Box grow minWidth={340}>
          <Stack gap="md">{right}</Stack>
        </Box>
      </Box>
    )
  }
  return (
    <Grid columns={2} gap="md">
      <Stack gap="md">{left}</Stack>
      <Stack gap="md">{right}</Stack>
    </Grid>
  )
}

function AuditFooter() {
  const stats = read(auditStats)
  if (!stats) return null
  // 审计计数拆分（fix/audit-counter）：runtimeErrors 为可选字段，旧 worker 无此字段时按 0 展示
  const runtimeErrors = (stats as ReadOnlyAuditStats & { runtimeErrors?: number }).runtimeErrors ?? 0
  return (
    <Row wrap gap="xs" align="center">
      <Badge tone="neutral">只读审计</Badge>
      <Text size="xs" muted>
        读取 {stats.totalReads} 次 · 拦截违规 {stats.blockedViolations} 次 · 运行时失败 {runtimeErrors} 次 · 写操作 {stats.writeCount} 次
      </Text>
    </Row>
  )
}
