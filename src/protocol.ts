// The panel <-> worker contract, declared once（M0 契约冻结，任务项 #189）。
// 纯只读红线：PluginRequests 只声明只读查询与本地偏好操作，
// 不定义任何能修改远程主机状态的 method（PRD AC-RO-2）。
import type {
  EnvironmentSummary,
  HostSnapshot,
  ItemDetail,
  PollChannel,
  ReadOnlyAuditStats,
} from './types'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** 列出本机已配对的远程 Orca 环境。 */
    'monitor.listEnvironments': { output: EnvironmentSummary[] }
    /** 返回指定环境的当前快照（缓存优先，不触发刷新）。 */
    'monitor.getSnapshot': { input: { environmentId: string }; output: HostSnapshot }
    /** 触发指定环境（可选限定通道）的增量刷新并返回最新快照。 */
    'monitor.refresh': {
      input: { environmentId: string; channels?: PollChannel[] }
      output: HostSnapshot
    }
    /** 只读查看单个 item 的详情（含关联 work）。 */
    'monitor.getItemDetail': {
      input: { environmentId: string; itemNumber: number }
      output: ItemDetail | null
    }
    /** 上报面板可见性与当前选中环境（worker 据此降频/暂停/补拉）。 */
    'monitor.setVisibility': {
      input: { visible: boolean; activeEnvironmentId: string | null }
      output: { ok: true }
    }
    /** 切换刷新档位（5/10/30/0，0=手动），持久化到 storage。 */
    'monitor.setPollInterval': {
      input: { intervalSec: 5 | 10 | 30 | 0 }
      output: { ok: true }
    }
    /** 只读审计统计：总读取数/被拦截违规数/写操作数（恒为 0）/最近记录。 */
    'monitor.getAuditStats': { output: ReadOnlyAuditStats }
  }
  interface PluginPanelEvents {
    /** 指定环境快照更新（刷新完成或缓存变化）后推送给所有打开的面板。 */
    'monitor.snapshotUpdated': { environmentId: string; snapshot: HostSnapshot }
    /** 已配对环境列表变化（首次发现/配对失效）。 */
    'monitor.envsUpdated': { environments: EnvironmentSummary[] }
  }
}
