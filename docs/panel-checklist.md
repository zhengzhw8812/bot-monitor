# bot-monitor 单 2 面板清单与 shot 截图场景清单

> 任务项 #189 · 单 2（panel UI）· 一线阿武 · 依据 PRD F1–F6 + 架构方案 §5/§6.2
> 契约基线：M0 冻结（`orca-plugin.json` / `src/types.ts` / `src/protocol.ts` / `src/mock-fixtures.ts`，main @ `10e69a9`）

## 0. 工具链实测结论（orca 1.4.324）

| 命令 | 本机可用性 | 说明 |
| --- | :---: | --- |
| `orca plugin check . --json` | ✅ | Node 内渲染全部 9 个 check 场景，返回 tree/summary/issues/warnings；不依赖桌面 App |
| `orca plugin test .` | ✅ | `orca/testing`（`mount` / `mockHost`）跑 17 个用例 |
| `orca plugin shot . --scenario <name> --theme light\|dark --width <px>` | ⚠️ 需桌面 Orca | 本机运行时是 headless `orca serve`（无桌面窗口），实测返回 `runtime_error: Showing plugin panels is only available in the Orca desktop app`。四组截图需在**桌面 Orca 宿主**执行（下方命令可直接复跑） |

## 1. 面板组件清单（文件 → 组件 → PRD AC）

| 文件 | 组件/职责 | 对应 AC |
| --- | --- | --- |
| `src/panel.tsx` | 入口：`setup(ctx)`（绑定 `ctx.visible`、订阅 `monitor.snapshotUpdated/envsUpdated`、首次拉取）；`Panel`（加载骨架 / 错误重试 / 无主机空态 / 视图切换 `home ↔ group`）；`TwoColumn`（`Box` flex-wrap + `minWidth=340`：960px 两列并排、480px 自动堆叠为单栏）；`AuditFooter`（只读审计统计） | AC-F6-3 / AC-F1-3 / AC-RO-3 |
| `src/panel/state.ts` | atoms：`environments` / `activeEnvId`(persist plugin) / `snapshots`(按 envId 隔离) / `pollIntervalSec`(persist storage) / `selectedBot`(persist plugin) / `view`(persist plugin) / `typeFilter` / `statusFilter` / `doneOpen`(persist plugin) / `loading` / `syncing` / `panelError` / `refreshError` / `auditStats` / `itemDetail`；动作：`bootstrap` / `selectEnvironment` / `refreshNow` / `setPollInterval` / `selectBot` / `clearBotFilter` / `openGroup` / `backHome` / `loadItemDetail` / `reportVisibility` | AC-F1-1/1-2 / AC-F5-1 / AC-F3-3 |
| `src/panel/format.ts` | 纯函数：`clockTime`(HH:mm:ss)、`syncLabel/syncTone`、`botStatusLabel/botStatusTone`、`taskStatusLabel/taskStatusTone`、`sortGroups`、`sortBots`（状态权重 working>needs_you>waiting>idle>offline>unknown）、`botRelatedGroups/Items/Works`、`selectTaskCards`、`splitDone` | AC-F2-1 / AC-F3-2 / AC-F4-1/4-4 |
| `src/panel/TopBar.tsx` | 主机 `Select`（单主机自动选中）、**常驻 `Badge`「只读监控」**、同步态 `Badge`（正常/同步中/滞后/不可达/空闲）、`上次同步 HH:mm:ss`、刷新间隔 `Select`（5s/10s/30s/手动）、手动刷新 `IconButton`、滞后 `Callout`「同步失败 · 展示 HH:mm:ss 快照 · 立即重试」、刷新失败 `Callout`、联动筛选条（`已筛选：X` + `清除筛选`） | AC-F1-1/1-2 / AC-F5-1/5-2/5-3 / AC-RO-1 / AC-F3-3 |
| `src/panel/GroupFeed.tsx` | P1 群聊卡片列表（倒序、`<RelativeTime format="short">`、`执行中：X` `Badge`、参与 bot `Badge`、最新动态摘要 `发信方：文本`、`查看详情` 按钮）；空态 `EmptyState` | AC-F2-1/2-2/2-3 |
| `src/panel/GroupDetail.tsx` | P1 群聊只读详情视图：`← 返回总览`（唯一按钮）、群元信息、参与 bot 时间线（`lastSaid` / `lastAsked` / turnState `Badge` / `RelativeTime`）、关联任务；**零输入框/零写按钮** | AC-F2-4 |
| `src/panel/BotStream.tsx` | P2 Bot 活动流：全量 bot（无遗漏/无重复）、状态 `Badge` 颜色+文字双编码、上下文摘要、`RelativeTime`（未知状态保留最后已知时间 / 「无活跃记录」）、`筛选相关 / 取消筛选` 按钮 | AC-F3-1/3-2/3-3/3-4 |
| `src/panel/TaskBoard.tsx` | P3 看板：类型 `Select`（全部/Item/Work）+ 状态 `Tabs`（全部/待拍板/进行中/等待外部/待办/已完成）；Item 卡片（`Item #n`、状态、待拍板问题、关联 worker、`查看关联` → `monitor.getItemDetail` 展示关联 Work、只读 `Link`）；Work 卡片（状态、负责 bot、`关联 Item #n`、分支、PR `Link`）；已完成 `Collapsible`（默认折叠，展开只展示最近 10 条 + 「还有 X 条已完成」） | AC-F4-1/4-2/4-3/4-4 |
| `src/panel.check.ts` | 9 个 check/shot 场景（见 §3） | AC-F6-1 |
| `test/panel/panel.test.tsx` | 15 个 `orca/testing` 用例（F1–F6 + 只读红线 + 可见性上报） | 全部 AC |
| `test/panel/static-audit.test.ts` | 2 个静态审计用例：面板源码无 CLI/网络直连、无写控件、只走协议 7 个只读请求、仅 `orca`/相对导入 | AC-RO-1 / AC-RO-2（前端面） |

### 只读红线（AC-RO-1）控件白名单/黑名单

- 允许：`Select`（主机/刷新间隔/类型）、`Tabs`（状态筛选）、`Button`/`IconButton`（刷新、重试、返回总览、清除筛选、查看详情/关联、筛选相关）、`Collapsible`、`Link`（只读外链，需点击）、`Badge`/`Text`/`Heading`/`Box`/`Stack`/`Row`/`Grid`/`Callout`/`EmptyState`/`Skeleton`/`RelativeTime`
- 禁用（静态审计 + 运行时审计双重拦截）：`Textarea`、`Input`、`Switch`、`Checkbox`、`Slider`、`RadioGroup`；交互控件文案不得含 `发送|回复|派单|标记完成|回答拍板|终止|编辑|删除`

## 2. `orca plugin shot` 截图场景清单

### 2.1 四组必拍（960px / 480px × 浅 / 深）

主场景 = `normal`（单主机 `nas3143`：2 群聊 1 个执行中、4 bot 覆盖 执行中/空闲/状态未知、2 Item + 1 Work 关联；时间重基为「1 分钟前」）。

| 组 | 场景 | 主题 | 宽度 | 命令（在仓库根执行） | 期望 |
| --- | --- | --- | :---: | --- | --- |
| G1 | `normal` | light | 960 | `orca plugin shot . --scenario normal --theme light --width 960 --out .orca/shots/g1-960-light.png` | P1 群聊（左）∥ P2 Bot 活动流（右）并排，P3 看板全宽在下；只读徽标/同步态/上次同步/刷新选择器在位；无横向溢出 |
| G2 | `normal` | dark | 960 | `orca plugin shot . --scenario normal --theme dark --width 960 --out .orca/shots/g2-960-dark.png` | 同上，深色对比清晰、状态徽标语义一致 |
| G3 | `normal` | light | 480 | `orca plugin shot . --scenario normal --theme light --width 480 --out .orca/shots/g3-480-light.png` | 单栏堆叠 P1 → P2 → P3；无横向滚动 |
| G4 | `normal` | dark | 480 | `orca plugin shot . --scenario normal --theme dark --width 480 --out .orca/shots/g4-480-dark.png` | 同上，深色 |

### 2.2 状态补充场景（check 场景已备，可同法截图）

| 场景 | 验证点 | AC |
| --- | --- | --- |
| `multi-host` | 主机下拉含 2 台（nas3143 / dev-server）；切换后数据全换 | AC-F1-2 |
| `stale` | 顶部 Callout「同步失败 · 展示 HH:mm:ss 快照 · 立即重试」+ 保留快照数据 | AC-F5-3 |
| `unreachable` | EmptyState「无法连接远程主机」+「重试连接」按钮 | AC-F1-3 |
| `empty` | 群聊/bot/任务三处空态文案 | AC-F2-3 |
| `filtered` | 「已筛选：项目经理」+「清除筛选」；群聊/任务联动过滤 | AC-F3-3 |
| `detail` | 群聊只读详情视图（时间线 + 关联任务；仅「← 返回总览」按钮，零输入框） | AC-F2-4 |
| `done-collapsed` | `已完成 (14)` 折叠（open=false），描述「还有 4 条已完成」 | AC-F4-4 |
| `done-expanded` | 展开态：最近 10 条 +「还有 4 条已完成」 | AC-F4-4 |

### 2.3 每张截图检查单

- `shot --json`：`settled: true`、`errors: []`、`pendingRequests: 0`（无白屏/无挂起请求）
- 无横向滚动条（960/480 双宽）
- 顶栏「只读监控」徽标常驻
- 状态 `Badge` 颜色 + 文字双编码（执行中/待拍板/等待外部/空闲/已暂停/状态未知；待拍板/进行中/等待外部/待办/已完成）
- 浅/深色文字对比清晰
- 无写控件（无 Textarea/Input/Switch/Checkbox/Slider/RadioGroup）

## 3. `src/panel.check.ts` 场景定义（已落地）

9 个场景：`normal` / `multi-host` / `stale` / `unreachable` / `empty` / `filtered` / `detail` / `done-collapsed` / `done-expanded`。
每个场景通过 `mockHost` 的 `requests` 桩住全部 7 个 `monitor.*` 只读请求（不依赖 worker 实现状态），时间戳按当前时间重基（最新活跃 = 1 分钟前）；`filtered`/`detail`/`done-expanded` 通过 `persisted.plugin` 种子 atoms（`selectedBot` / `view` / `doneOpen`）。

## 4. 自测结果（本机）

- `orca plugin test .` → **17/17 通过**（15 面板 + 2 静态审计）
- `orca plugin check . --json` → **ok=true**，9 个场景全部零 `issues`/零 `warnings`
- `npx -p typescript tsc -p . --noEmit` → 面板/测试源码 0 错误（仅 `src/worker.ts` 脚手架占位代码 1 处类型报错，属阿文单 1 范围）
- 四组 `shot` 需桌面 Orca 执行（见 §0），本机以 `check --json` 的 tree/summary 作为渲染证据
