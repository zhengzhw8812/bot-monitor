// 单一执行出口（PRD AC-RO-2 四层 Allowlist Guard，任务项 #189）。
// 全仓库唯一允许导入 node:child_process 的文件；execFile 无 shell；只读白名单硬校验；
// 每次调用写环形审计日志；写操作计数恒 0（AC-RO-3）。
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { ReadOnlyAuditStats } from '../types'

export type { ReadOnlyAuditStats }

/** 只读命令白名单 ID（注册表键，不接受自由命令数组）。 */
export type ReadOnlyCommandId =
  | 'environment.list'
  | 'host.list'
  | 'bot.list'
  | 'bot.chats'
  | 'bot.work.list'
  | 'bot.item.list'
  | 'bot.item.show'
  | 'worktree.ps'

interface CommandSpec {
  readonly prefix: readonly string[]
  readonly requiresEnvironment: boolean
  /** 允许的键值 flag（必须带值）。 */
  readonly allowedFlags: ReadonlySet<string>
  /** 允许的纯布尔开关（不得带值，与 allowedFlags 严格分离）。 */
  readonly booleanAllowed: ReadonlySet<string>
  readonly positionalPattern?: RegExp
}

/** 只读命令注册表（结构化，禁止自由拼命令）。 */
export const READ_ONLY_ALLOWLIST: Record<ReadOnlyCommandId, CommandSpec> = {
  'environment.list': { prefix: ['environment', 'list'], requiresEnvironment: false, allowedFlags: new Set([]), booleanAllowed: new Set([]) },
  'host.list': { prefix: ['host', 'list'], requiresEnvironment: false, allowedFlags: new Set([]), booleanAllowed: new Set([]) },
  'bot.list': { prefix: ['bot', 'list'], requiresEnvironment: true, allowedFlags: new Set([]), booleanAllowed: new Set([]) },
  'bot.chats': { prefix: ['bot', 'chats'], requiresEnvironment: true, allowedFlags: new Set(['--bot']), booleanAllowed: new Set(['--all']) },
  'bot.work.list': { prefix: ['bot', 'work', 'list'], requiresEnvironment: true, allowedFlags: new Set(['--bot']), booleanAllowed: new Set([]) },
  'bot.item.list': {
    prefix: ['bot', 'item', 'list'],
    requiresEnvironment: true,
    allowedFlags: new Set(['--bot', '--status', '--limit', '--cursor']),
    booleanAllowed: new Set(['--everyone', '--all']),
  },
  'bot.item.show': {
    prefix: ['bot', 'item', 'show'],
    requiresEnvironment: true,
    allowedFlags: new Set(['--after']),
    booleanAllowed: new Set([]),
    positionalPattern: /^\d{1,9}$/,
  },
  'worktree.ps': { prefix: ['worktree', 'ps'], requiresEnvironment: true, allowedFlags: new Set(['--since']), booleanAllowed: new Set([]) },
}

/** 三层防线命中的违规错误（执行前硬拒绝，不启动任何进程）。 */
export class ReadOnlyViolationError extends Error {
  readonly commandId: string
  constructor(message: string, commandId: string) {
    super(`readonly violation: ${message}`)
    this.name = 'ReadOnlyViolationError'
    this.commandId = commandId
  }
}

/** 环境参数格式（AC-RO-4：零凭据、禁 - 开头）。 */
const ENV_ID_RE = /^[a-zA-Z0-9._:@-]{1,128}$/

/** 硬禁止凭据/危险参数（任何位置出现即拒）。 */
const FORBIDDEN_FLAGS = new Set([
  '--pairing-code', '--token', '--password', '--secret', '--apikey', '--api-key', '--private-key',
])

/** 写动词黑名单（位置 token 命中即拒，防线 4）。 */
const WRITE_VERBS = new Set([
  'send', 'reply', 'worker-start', 'worker-stop', 'add', 'set', 'comment', 'done', 'cancel',
  'rm', 'remove', 'delete', 'kill', 'stop', 'create', 'forget', 'update', 'rollback',
  'recover', 'run', 'enable', 'disable', 'install', 'uninstall', 'write', 'edit',
])

/** 跨平台 orca CLI 探测（team-board 同款 + 全量路径兜底）。 */
export function resolveOrcaBinary(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ORCA_CLI_COMMAND && !env.ORCA_CLI_COMMAND.startsWith('-')) {
    return env.ORCA_CLI_COMMAND
  }
  if (process.execPath) {
    let dir = path.dirname(process.execPath)
    for (let i = 0; i < 4; i++) {
      const candidate = path.join(dir, 'orca')
      try {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch {
        dir = path.dirname(dir)
      }
    }
  }
  const home = os.homedir()
  const candidates = [
    path.join(home, '.orca', 'cli', 'bin', 'orca'),
    path.join(home, '.local', 'bin', 'orca'),
    '/usr/local/bin/orca',
    '/usr/bin/orca',
  ]
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      /* continue */
    }
  }
  return 'orca' // 交给 execFile 按 PATH 兜底
}

/** 审计环形缓冲（最近 200 条）。 */
export interface AuditRecord {
  ts: number
  commandId: string
  environmentId: string | null
  durationMs: number
  ok: boolean
  /** true = Allowlist Guard 执行前硬拒绝（真正违规）。 */
  rejected: boolean
  /** true = CLI 运行时失败（超时/网络不可达/非零退出），非违规。 */
  runtimeError?: boolean
}

const AUDIT_CAPACITY = 200
const auditRing: AuditRecord[] = []
let totalReads = 0
let blockedViolations = 0
let runtimeErrors = 0

export function auditStats(): ReadOnlyAuditStats {
  return { totalReads, blockedViolations, runtimeErrors, writeCount: 0, recent: [...auditRing] }
}

function pushAudit(rec: AuditRecord): void {
  auditRing.push(rec)
  if (auditRing.length > AUDIT_CAPACITY) auditRing.shift()
}

/** 测试专用：清空审计状态。 */
export function resetAuditForTest(): void {
  auditRing.length = 0
  totalReads = 0
  blockedViolations = 0
  runtimeErrors = 0
}

/** 单条只读命令请求（结构化，不接受自由命令数组）。 */
export interface ReadOnlyRequest {
  command: ReadOnlyCommandId
  environmentId?: string
  /** 键值 flag（值不可空/不可 NUL/不可 - 开头）。 */
  flags?: Record<string, string>
  /** 布尔 flag（白名单内的无值开关）。 */
  booleanFlags?: string[]
  /** bot.item.show 的位置参数（纯数字）。 */
  positional?: string
  /** 超时毫秒（默认 8000）。 */
  timeoutMs?: number
}

export interface ReadOnlyResult {
  stdout: string
  /** CLI --json 输出的已解析对象（宽容解析失败时为 null）。 */
  json: unknown | null
  durationMs: number
}

interface FlagSpec {
  values: Record<string, string>
  booleans: string[]
}

/** 组装最终 argv（不含 --json）：前缀 + 键值 flags + 布尔 flags + 位置参数。 */
function assembleArgv(spec: CommandSpec, flags: FlagSpec, positional?: string): string[] {
  const tail: string[] = []
  for (const [k, v] of Object.entries(flags.values)) {
    tail.push(k, v)
  }
  for (const b of flags.booleans) {
    tail.push(b)
  }
  if (positional !== undefined) {
    tail.push(positional)
  }
  return [...spec.prefix, ...tail]
}

/** 五项前置校验 + 最终 argv 二次断言（不启动进程即抛 ReadOnlyViolationError）。 */
export function buildReadOnlyArgv(
  req: ReadOnlyRequest,
  env: NodeJS.ProcessEnv = process.env,
): { orcaBin: string; argv: string[] } {
  const orcaBin = resolveOrcaBinary(env)

  // 1) 命令白名单校验（Object.hasOwn 防原型链绕过）
  if (!Object.hasOwn(READ_ONLY_ALLOWLIST, req.command)) {
    throw new ReadOnlyViolationError(`命令不在只读白名单: ${req.command}`, req.command)
  }
  const spec = READ_ONLY_ALLOWLIST[req.command]

  // 2) 环境参数与零凭据校验（AC-RO-4）
  let envFlag: string[] = []
  if (spec.requiresEnvironment) {
    const envId = req.environmentId ?? ''
    if (!envId) {
      throw new ReadOnlyViolationError(`命令 ${req.command} 需要 --environment`, req.command)
    }
    if (!ENV_ID_RE.test(envId)) {
      throw new ReadOnlyViolationError(`environmentId 非法: ${envId}`, req.command)
    }
    if (envId.startsWith('-')) {
      throw new ReadOnlyViolationError(`environmentId 不可为 - 开头: ${envId}`, req.command)
    }
    envFlag = ['--environment', envId]
  }

  const flags: FlagSpec = { values: {}, booleans: [] }
  for (const [k, v] of Object.entries(req.flags ?? {})) {
    if (!spec.allowedFlags.has(k)) {
      throw new ReadOnlyViolationError(`flag 不在白名单: ${k}`, req.command)
    }
    if (FORBIDDEN_FLAGS.has(k)) {
      throw new ReadOnlyViolationError(`凭据参数被硬禁止: ${k}`, req.command)
    }
    if (v === '' || v.includes('\0') || v.startsWith('-')) {
      throw new ReadOnlyViolationError(`flag 值非法: ${k}=${v}`, req.command)
    }
    flags.values[k] = v
  }
  for (const b of req.booleanFlags ?? []) {
    if (!spec.booleanAllowed.has(b)) {
      throw new ReadOnlyViolationError(`布尔 flag 不在白名单: ${b}`, req.command)
    }
    if (spec.allowedFlags.has(b)) {
      // 双重保险：键值 flag 不允许当布尔传入（避免歧义 argv）
      throw new ReadOnlyViolationError(`flag 须带值，不可作布尔开关: ${b}`, req.command)
    }
    flags.booleans.push(b)
  }

  // 位置参数（bot.item.show <n>）
  if (req.positional !== undefined) {
    if (!spec.positionalPattern || !spec.positionalPattern.test(req.positional)) {
      throw new ReadOnlyViolationError(`位置参数非法: ${req.positional}`, req.command)
    }
  }

  // 3+4) 组装最终 argv 并二次断言：前缀严格等于 spec.prefix + 写动词黑名单扫描
  const finalArgv = assembleArgv(spec, flags, req.positional)
  if (
    finalArgv.length < spec.prefix.length ||
    spec.prefix.some((seg, i) => finalArgv[i] !== seg)
  ) {
    throw new ReadOnlyViolationError('最终 argv 前缀与白名单不一致', req.command)
  }
  for (const tok of finalArgv.slice(spec.prefix.length)) {
    if (WRITE_VERBS.has(tok.toLowerCase())) {
      throw new ReadOnlyViolationError(`写动词命中黑名单: ${tok}`, req.command)
    }
  }
  // --environment 置于 --json 之前（CLI 兼容形态）
  const argv = [...finalArgv, ...envFlag, '--json']
  return { orcaBin, argv }
}

/** execFile 只读执行（shell: false、超时、剥离宿主会话变量、审计写入）。 */
export function runReadOnlyCli(
  req: ReadOnlyRequest,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReadOnlyResult> {
  let orcaBin: string
  let argv: string[]
  try {
    ({ orcaBin, argv } = buildReadOnlyArgv(req, env))
  } catch (err) {
    // 真正违规（Allowlist Guard 执行前硬拒绝）才计入 blockedViolations
    if (err instanceof ReadOnlyViolationError) {
      blockedViolations++
      pushAudit({
        ts: Date.now(),
        commandId: req.command,
        environmentId: req.environmentId ?? null,
        durationMs: 0,
        ok: false,
        rejected: true,
      })
    }
    throw err
  }
  const started = Date.now()
  return new Promise<ReadOnlyResult>((resolve, reject) => {
    execFile(
      orcaBin,
      argv,
      {
        shell: false,
        timeout: req.timeoutMs ?? 8000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: sanitizeEnv(env),
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - started
        const ok = !err
        if (ok) totalReads++
        else runtimeErrors++ // CLI 运行时失败（超时/不可达/非零退出）≠ 违规
        pushAudit({
          ts: Date.now(),
          commandId: req.command,
          environmentId: req.environmentId ?? null,
          durationMs,
          ok,
          rejected: false,
          ...(ok ? {} : { runtimeError: true }),
        })
        if (err) {
          // 诊断增强：CLI 失败时把 stdout 的结构化错误 JSON（ok:false+error.code/message）
          // 解析进错误消息——不再只留裸 "Command failed: …"
          reject(formatCliFailure(err, req.command, stdout, stderr))
          return
        }
        let json: unknown | null = null
        try {
          json = JSON.parse(stdout)
        } catch {
          json = null // 宽容解析：非 JSON 输出置 null，不挂面板
        }
        resolve({ stdout, json, durationMs })
      },
    )
  })
}

/** CLI 执行失败错误富化：解析 stdout 的 { ok:false, error:{ code, message, data } }。 */
export function formatCliFailure(
  err: Error & { code?: unknown },
  commandId: string,
  stdout: string | Buffer,
  stderr: string | Buffer,
): Error {
  const out = typeof stdout === 'string' ? stdout : stdout?.toString?.() ?? ''
  const errText = typeof stderr === 'string' ? stderr : stderr?.toString?.() ?? ''
  const exitCode = typeof err.code === 'number' ? err.code : (err as { exitCode?: number }).exitCode
  let parsed: unknown = null
  try {
    parsed = JSON.parse(out)
  } catch {
    parsed = null
  }
  const anyParsed = parsed as { ok?: boolean; error?: { code?: string; message?: string; data?: { validFlags?: unknown } } } | null
  if (anyParsed && anyParsed.ok === false && anyParsed.error) {
    const code = anyParsed.error.code ?? 'unknown'
    const message = anyParsed.error.message ?? ''
    const flags = anyParsed.error.data?.validFlags
    const suffix = Array.isArray(flags) ? ` (validFlags: ${flags.join(',')})` : ''
    const wrapped = new Error(
      `CLI ${commandId} failed${exitCode != null ? ` (exit ${exitCode})` : ''}: ${code}: ${message}${suffix}`,
    ) as Error & { cliErrorCode?: string; exitCode?: number }
    wrapped.cliErrorCode = code
    wrapped.exitCode = exitCode
    return wrapped
  }
  const snippet = (out.trim() || errText.trim()).slice(0, 200)
  const wrapped = new Error(
    `CLI ${commandId} failed${exitCode != null ? ` (exit ${exitCode})` : ''}${snippet ? `: ${snippet}` : ''}`,
  ) as Error & { exitCode?: number }
  wrapped.exitCode = exitCode
  return wrapped
}

/** 剥离 ORCA_·ELECTRON_·NODE_OPTIONS 宿主会话变量（team-board 同款，防 bot 隔离误伤）。 */
export function sanitizeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (/^(ORCA_|ELECTRON_|NODE_OPTIONS)/.test(k)) {
      continue
    }
    out[k] = v
  }
  return out
}
