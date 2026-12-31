// 面板侧只读静态审计（AC-RO-1 / AC-RO-2 前端面）：
// 1) 面板源码不得直连 CLI / 网络（无 child_process、node:http、fetch、XMLHttpRequest）；
// 2) 不得使用任何写控件（Textarea/Switch/Checkbox/Slider/RadioGroup）；Input 仅允许 TopBar 的
//    type="search" 本地关键词过滤框（A3，唯一输入控件，不发任何远程请求）；
// 3) 只允许经 protocol.ts 声明的 7 个只读 monitor.* 请求（不绕过协议、不发明方法）；
// 4) 只从 'orca' / 相对路径导入（无裸包依赖）。
import { assert, test } from 'orca/testing'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

function panelSources(): { file: string; text: string }[] {
  const files = ['src/panel.tsx', 'src/panel.check.ts']
  const dir = join(ROOT, 'src', 'panel')
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isFile()) files.push(`src/panel/${name}`)
  }
  return files.map((f) => ({ file: f, text: readFileSync(join(ROOT, f), 'utf8') }))
}

test('只读静态审计：面板源码无 CLI/网络直连、无写控件、只走协议请求', () => {
  const sources = panelSources()
  assert.ok(sources.length >= 8, '应扫描到面板源码文件')

  const bannedImports = /child_process|node:http|from\s+['"]https?['"]|XMLHttpRequest|\bfetch\s*\(/
  const bannedControls = /\b(Textarea|Switch|Checkbox|Slider|RadioGroup)\b/
  const allowedRequests = new Set([
    'monitor.listEnvironments',
    'monitor.getSnapshot',
    'monitor.refresh',
    'monitor.getItemDetail',
    'monitor.setVisibility',
    'monitor.setPollInterval',
    'monitor.getAuditStats',
  ])

  for (const { file, text } of sources) {
    assert.ok(!bannedImports.test(text), `${file} 不得直连 CLI/网络`)
    assert.ok(!bannedControls.test(text), `${file} 不得使用写控件`)
    // A3：Input 仅允许出现在 TopBar 且必须是 type="search" 本地过滤框
    if (/<\s*Input\b/.test(text)) {
      assert.ok(file.endsWith('src/panel/TopBar.tsx'), `Input（关键词过滤）仅允许在 TopBar: ${file}`)
      const inputs = [...text.matchAll(/<\s*Input\b[\s\S]{0,240}?\/>/g)]
      assert.equal(inputs.length, 1, `${file} 仅允许一个关键词过滤 Input`)
      assert.ok(/type="search"/.test(inputs[0][0]), 'Input 必须是 type="search"（本地过滤）')
    }
    // 所有 plugin.request('...') 必须是协议声明的只读方法
    for (const m of text.matchAll(/plugin\.request\(\s*['"]([^'"]+)['"]/g)) {
      assert.ok(allowedRequests.has(m[1]), `${file} 请求了未声明的协议方法: ${m[1]}`)
    }
    // 只允许从 orca / orca/* / 相对路径导入
    for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const spec = m[1]
      assert.ok(
        spec === 'orca' || spec.startsWith('orca/') || spec.startsWith('.'),
        `${file} 导入了非允许模块: ${spec}`,
      )
    }
    // 不得出现远程写命令字面量
    assert.ok(
      !/orchestration\s+(send|reply|worker-start)|bot\s+item\s+(add|set|comment|done|cancel)|bot\s+memory/.test(text),
      `${file} 不得出现远程写命令字面量`,
    )
  }
})

test('只读静态审计：面板协议消费强类型（protocol.ts 覆盖 7 请求 + 2 事件）', () => {
  const proto = readFileSync(join(ROOT, 'src', 'protocol.ts'), 'utf8')
  for (const name of [
    'monitor.listEnvironments',
    'monitor.getSnapshot',
    'monitor.refresh',
    'monitor.getItemDetail',
    'monitor.setVisibility',
    'monitor.setPollInterval',
    'monitor.getAuditStats',
    'monitor.snapshotUpdated',
    'monitor.envsUpdated',
  ]) {
    assert.ok(proto.includes(name), `protocol.ts 应声明 ${name}`)
  }
})
