// Worker 入口集成单测（orca/testing mountWorker + mockHost）：
// 只注册只读 RPC、审计 writeCount=0、偏好持久化。
import { describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mockHost, mountWorker } from 'orca/testing'
import * as main from '../../src/worker'
import { resetAuditForTest } from '../../src/worker/readonly-cli'

describe('worker activate（只读契约）', () => {
  it('注册全部只读 RPC 且无写语义请求', async () => {
    resetAuditForTest()
    mock.method(globalThis, 'fetch', () => {
      throw new Error('worker must not fetch')
    })
    const host = mockHost({ storage: {} })
    const worker = await mountWorker(main, { host })
    try {
      const stats = await worker.request('monitor.getAuditStats')
      assert.equal(stats.writeCount, 0)
      assert.ok(Array.isArray(stats.recent))
      const envs = await worker.request('monitor.listEnvironments')
      assert.ok(Array.isArray(envs))
      const ok = await worker.request('monitor.setPollInterval', { intervalSec: 30 })
      assert.deepEqual(ok, { ok: true })
      // 偏好写入 storage 持久化
      assert.equal(host.data().storage['monitor.pollIntervalSec'], 30)
      // 未声明的写 RPC 被宿主拒绝
      await assert.rejects(() => worker.request('bot.item.add' as never, { title: 'x' }))
    } finally {
      await worker.deactivate()
    }
  })
})
