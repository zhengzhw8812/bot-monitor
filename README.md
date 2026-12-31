# Orca 监控面板 V1（bot-monitor）

> 纯只读监控**远程 Orca 主机**上的 bots 群聊活动与任务状态。
> Orca 插件：`id = bot-monitor`，显示名「Orca 监控面板」，`ui: components`（TSX 原生组件面板，零构建）。

## 1. 插件是什么

在 Orca 右侧栏提供一块**低打扰、一眼全局**的只读观察面板，面向部署在另一台 Orca 主机（如常驻 NAS / 开发服务器）上的多 bot 协作场景，三块信息按优先级呈现：

- **P1 群聊动态**：按最后活跃时间倒序的群聊卡片（活跃执行中 bot、参与 bot、最新动态摘要），点击进入**只读详情**（各参与 bot 最新动态时间线 + 关联任务）。
- **P2 Bot 活动流**：全量 bot 按状态权重排序（执行中 > 待拍板 > 等待外部 > 空闲 > 离线/已暂停 > 状态未知），点击任一 bot 联动筛选群聊与任务。
- **P3 任务卡片看板**：Item / Work 统一卡片，类型 + 状态双筛选、关联提示（关联 Item / worker）、只读外链、已完成默认折叠（最近 10 条 + 「还有 X 条已完成」）。

顶栏常驻**「只读监控」**徽标，提供远程主机选择器、同步状态与上次同步时间（精确到秒）、刷新间隔（5s / 10s / 30s / 手动）、手动刷新、滞后/不可达提示与重试。浅/深色主题与 960px / 480px 宽度自适应（窄屏自动堆叠为单栏）。

## 2. 安装

仓库：`http://gitea.lan.invalid:3000/tony5188/bot-monitor.git`（Gitea，main 分支）。

`orca plugin install` 的 Git URL 仅接受 `https://` / `ssh://`（`http://` 会被判 `invalid-git-url`），本机 Gitea 是 HTTP，因此用**本地克隆目录路径**安装（任选其一）：

```bash
# 方式 A（推荐）：本地克隆后按目录安装
git clone http://gitea.lan.invalid:3000/tony5188/bot-monitor.git
orca plugin install /path/to/bot-monitor

# 方式 B：若 Gitea 已开启 SSH
orca plugin install ssh://git@gitea.lan.invalid:3000/tony5188/bot-monitor.git

# 方式 C：当前就在仓库目录时
orca plugin install .
```

安装后查看/打开面板：

```bash
orca plugin list                 # 查看插件与状态（plugin-key 形如 local.bot-monitor）
orca plugin open <plugin-key> --panel bot-monitor   # 在右侧栏打开「Orca 监控面板」
```

> 要求：Orca ≥ 1.4.246；插件为 `trusted-worker`（自带 Node worker 调用本机 `orca` CLI 做只读查询）。

## 3. 首次启用（需要 `--approve <fingerprint>`）

本插件是 `trusted-worker`（会运行自己的 Node 代码），Orca 首次安装/启用时会要求审批：

1. 执行 `orca plugin install <...>` 或 `orca plugin enable <plugin-key>` 时，若未审批会返回 `approval_required`（退出码 3），并**打印将授予的权限清单与带 `--approve <fingerprint>` 的完整命令**；
2. 照该命令加上 `--approve <fingerprint>` 重跑一次即可（fingerprint 绑定插件版本、文件与权限，变更后需重新审批）；
3. 也可先跑 `orca plugin validate .` 查看提示：`Loading or enabling it needs --approve <fingerprint>; Orca prints the fingerprint.`

```bash
# 示例：安装/启用时按 Orca 打印的 fingerprint 补齐
orca plugin install /path/to/bot-monitor --approve <fingerprint>
orca plugin enable <plugin-key> --approve <fingerprint>
```

审批清单里可见本插件只申请 **`storage:own` + `settings:own`** 两项能力（无任何写/终端/agent 能力）。

## 4. 配置（Settings）

在 Orca 设置 → 插件 → 本插件的设置项中可调（`contributes.settings`）：

| 键 | 说明 | 默认 | 取值 |
| --- | --- | :---: | --- |
| `defaultPollIntervalSec` | 群聊与活动流的默认刷新周期（0 = 手动） | `10` | `5` / `10` / `30` / `0` |
| `cliTimeoutMs` | 单次远程只读 CLI 调用的超时上限（毫秒） | `8000` | `3000`–`30000` |

面板顶栏的「刷新间隔」下拉（5 秒 / 10 秒 / 30 秒 / 手动）可随时切换并持久化（重开面板保持）。

## 5. 远程主机（用户侧操作，插件只读）

监控数据来自**本机已配对的远程 Orca 环境**，配对由用户在终端完成（插件本身不接收、不存储任何凭据）：

1. 在远程 Orca 主机上生成配对码（Orca 设置页 / `orca pair` 给出的 `orca://pair?code=...`）；
2. 在运行 Orca 的本机执行：

```bash
orca environment add --name <名称> --pairing-code 'orca://pair?code=...'
```

3. 面板顶栏「远程主机」下拉会出现该主机（仅配对 1 台时自动选中）；数据按 `environmentId` 隔离缓存，切换主机即时切换且不串数据。

## 6. 桌面补验截图（四组命令）

`orca plugin shot` 仅桌面 Orca 可用（headless `orca serve` 会返回 runtime_error）。四组必拍（960px / 480px × 浅 / 深，场景 `normal`）在仓库根执行：

```bash
orca plugin shot . --scenario normal --theme light --width 960 --out .orca/shots/g1-960-light.png
orca plugin shot . --scenario normal --theme dark  --width 960 --out .orca/shots/g2-960-dark.png
orca plugin shot . --scenario normal --theme light --width 480 --out .orca/shots/g3-480-light.png
orca plugin shot . --scenario normal --theme dark  --width 480 --out .orca/shots/g4-480-dark.png
```

完整场景清单（9 个 check/shot 场景：normal / multi-host / stale / unreachable / empty / filtered / detail / done-collapsed / done-expanded）与每张截图的检查单见 [`docs/panel-checklist.md`](docs/panel-checklist.md) §2。

## 7. 只读边界（一句话）

**零远程写**：所有远程查询经 `src/protocol.ts` 声明的 7 个只读 RPC，由 worker 的 Allowlist Guard 四层拦截（命令白名单、禁凭据参数、最终 argv 二次校验、写动词黑名单），审计统计 `writeCount` 恒为 0；`capabilities` 仅 `storage:own` + `settings:own`，界面零写控件、顶栏常驻「只读监控」徽标。

## 8. 许可 / 致谢

- 本插件在插件骨架、`orca` 可执行路径发现、`execFile` 无 shell 调用、单飞去重与卡片/详情切换模型上**参考并借鉴了 [`annual30k/team-board`](https://github.com/annual30k/team-board)**（MIT License）——借鉴部分按 **MIT** 标注，版权归原作者所有，感谢原作者的开源工作。
- 其余为本项目原创实现（纯只读 Allowlist Guard、`MonitorDataProvider` 分层轮询与退避、components 面板）。
