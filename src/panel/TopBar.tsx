// 顶栏：远程主机选择器 + 只读徽标 + 同步态/上次同步时间 + 四档刷新 + 异常提示 + 联动筛选条。
import { Badge, Button, Callout, IconButton, Input, Row, Select, Stack, Text, read } from 'orca'
import type { PollIntervalSec } from '../types'
import { clockTime, syncLabel, syncTone } from './format'
import {
  activeEnvId,
  clearBotFilter,
  environments,
  pollIntervalSec,
  refreshError,
  refreshNow,
  searchQuery,
  selectEnvironment,
  selectedBot,
  setPollInterval,
  setSearchQuery,
  snapshots,
  syncing,
} from './state'

export const POLL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '5', label: '5 秒' },
  { value: '10', label: '10 秒' },
  { value: '30', label: '30 秒' },
  { value: '0', label: '手动' },
]

export function TopBar() {
  const envs = read(environments)
  const envId = read(activeEnvId)
  const snap = envId ? read(snapshots)[envId] ?? null : null
  const refreshing = read(syncing)
  const interval = read(pollIntervalSec)
  const bot = read(selectedBot)
  const query = read(searchQuery)
  const refreshErr = read(refreshError)
  const health = snap ? snap.sync.health : 'idle'
  const lastSync = snap ? snap.sync.lastSuccessAt : null

  return (
    <Stack gap="sm">
      <Row wrap gap="sm" align="center" justify="between">
        <Row gap="sm" align="center" wrap>
          <Select
            label="远程主机"
            labelHidden
            value={envId}
            placeholder="未配对主机"
            options={envs.map((e) => ({ value: e.environmentId, label: e.environmentName }))}
            disabled={envs.length === 0}
            onChange={(v) => void selectEnvironment(v)}
          />
          <Badge tone="accent">只读监控</Badge>
        </Row>
        <Row gap="xs" align="center" wrap>
          {/* A3：顶栏关键词过滤（唯一输入控件：本地过滤，不发任何远程请求） */}
          <Input
            label="关键词过滤"
            labelHidden
            type="search"
            placeholder="过滤群聊 / bot / 任务…"
            value={query}
            maxLength={80}
            onChange={(v) => setSearchQuery(v)}
          />
          {query ? (
            <Button size="sm" variant="ghost" onPress={() => setSearchQuery('')}>
              清空过滤
            </Button>
          ) : null}
        </Row>
        <Row gap="sm" align="center" wrap>
          <Badge tone={refreshing ? 'accent' : syncTone(health)}>
            {refreshing ? '同步中' : syncLabel(health)}
          </Badge>
          <Text size="xs" muted>
            上次同步 {clockTime(lastSync)}
          </Text>
          <Select
            label="刷新间隔"
            labelHidden
            value={String(interval)}
            options={POLL_OPTIONS}
            onChange={(v) => void setPollInterval(Number(v) as PollIntervalSec)}
          />
          <IconButton
            icon="refresh"
            label="刷新"
            tooltip="立即刷新"
            disabled={refreshing || !envId}
            onPress={() => void refreshNow()}
          />
        </Row>
      </Row>

      {snap && health === 'stale' ? (
        <Callout tone="warning" title="同步失败" icon="warning">
          <Stack gap="xs">
            <Text size="sm">
              展示 {clockTime(lastSync)} 快照
              {snap.sync.lastError ? `（${snap.sync.lastError}）` : ''}
            </Text>
            <Row gap="xs" align="center">
              <Button size="sm" onPress={() => void refreshNow()} disabled={refreshing}>
                立即重试
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {refreshErr ? (
        <Callout tone="danger" title="刷新失败" icon="error">
          <Stack gap="xs">
            <Text size="sm">{refreshErr}</Text>
            <Row gap="xs" align="center">
              <Button size="sm" onPress={() => void refreshNow()} disabled={refreshing}>
                重试
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {bot ? (
        <Row gap="xs" align="center" wrap>
          <Badge tone="accent">已筛选：{bot}</Badge>
          <Button size="sm" variant="ghost" onPress={clearBotFilter}>
            清除筛选
          </Button>
        </Row>
      ) : null}
    </Stack>
  )
}
