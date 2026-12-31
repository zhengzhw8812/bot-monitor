// 插件 worker 入口（任务项 #189 单 1）。
// 所有远程数据经 MonitorScheduler → CliEnvironmentProvider → readonly-cli（Guard 出口）；
// worker 只注册 src/protocol.ts 声明的只读 RPC，不接受任何写语义参数。
import type { OrcaWorkerApi } from 'orca/worker'
import type { PollChannel, PollIntervalSec } from './types'
import { createProvider } from './worker/provider'
import { MonitorScheduler } from './worker/scheduler'
import { auditStats } from './worker/readonly-cli'

const POLL_KEY = 'monitor.pollIntervalSec'

/** Orca 面板桥拒绝 undefined：统一清洗为 JSON 安全值。 */
function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T
}

function normalizeInterval(v: unknown): PollIntervalSec {
  return v === 5 || v === 10 || v === 30 || v === 0 ? v : 10
}

let activeScheduler: MonitorScheduler | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // 设置：cliTimeoutMs（默认 8000）与 defaultPollIntervalSec（用户偏好优先 storage）
  const cliTimeoutMs = (await orca.settings.get('cliTimeoutMs').catch(() => undefined)) as number | undefined
  const settingInterval = normalizeInterval(
    await orca.settings.get('defaultPollIntervalSec').catch(() => undefined),
  )
  const storedInterval = normalizeInterval(await orca.storage.get(POLL_KEY).catch(() => null))

  const provider = createProvider({ timeoutMs: typeof cliTimeoutMs === 'number' ? cliTimeoutMs : 8000 })
  const scheduler = new MonitorScheduler(provider, {
    pollIntervalSec: storedInterval ?? settingInterval,
    onChange: (snapshot) => {
      orca.panels.post('monitor.snapshotUpdated', clean({ environmentId: snapshot.environmentId, snapshot }))
    },
    onEnvsChange: (environments) => {
      orca.panels.post('monitor.envsUpdated', clean({ environments }))
    },
  })

  // 初始：发现已配对环境（只读 environment.list）
  await scheduler.loadEnvironments().catch((err) => {
    orca.log(`monitor: 环境发现失败: ${err instanceof Error ? err.message : String(err)}`)
  })
  activeScheduler = scheduler
  scheduler.startTimer()

  orca.panels.handle('monitor.listEnvironments', async () => clean(scheduler.listEnvironments()))

  orca.panels.handle('monitor.getSnapshot', async ({ environmentId }) =>
    clean(scheduler.getSnapshot(environmentId)),
  )

  orca.panels.handle('monitor.refresh', async ({ environmentId, channels }) =>
    clean(await scheduler.refresh(environmentId, channels as PollChannel[] | undefined)),
  )

  orca.panels.handle('monitor.getItemDetail', async ({ environmentId, itemNumber }) =>
    clean(await scheduler.getItemDetail(environmentId, itemNumber)),
  )

  orca.panels.handle('monitor.setVisibility', async ({ visible, activeEnvironmentId }) => {
    scheduler.setVisibility(visible, activeEnvironmentId)
    return { ok: true as const }
  })

  orca.panels.handle('monitor.setPollInterval', async ({ intervalSec }) => {
    const sec = normalizeInterval(intervalSec)
    scheduler.setPollInterval(sec)
    await orca.storage.set(POLL_KEY, sec)
    return { ok: true as const }
  })

  orca.panels.handle('monitor.getAuditStats', async () => clean(auditStats()))
}

export function deactivate(): void {
  activeScheduler?.stopTimer()
  activeScheduler = null
}
