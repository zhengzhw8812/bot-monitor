# Feature Request（草稿）：开放 `bot.openChat` 宿主能力，支持从插件跳转到 Bot 会话

> 提交对象：Orca 官方（plugin API / host API 需求）
> 背景：`bot-monitor`（Orca 监控面板）V1.1 使用者反馈 —— 总览里能看到「哪个 bot 在哪个群聊里活动」，但点进去后**只能看插件内的只读时间线摘要，无法跳到真正的对话窗口**。
> 状态：草稿（待评估后提交官方 issue）

## 1. 需求场景

`bot-monitor` 是一个**纯只读**的远程 Orca 主机监控面板插件（`execution: trusted-worker`，`ui: components`，仅 `storage:own` + `settings:own` 能力）：

- 顶栏选择已配对远程主机 / 本机（`local`）；
- 群聊最新动态卡片列出一个群聊的全部参与 bot 与各自最后一轮摘要（`lastSaid` / `lastAsked`）；
- 用户从群聊卡片点击某个参与 bot 徽章，可进入该群只读详情并按该 bot 筛选；
- 目前**只能看到摘要**（CLI `bot chats --json` 仅提供每个 bot 最后一轮约 200 字截断摘要），无法查看完整对话。

使用者期望：点击某个 bot / 群聊条目时，直接跳到 **Orca 宿主里该 bot 的对话窗口**（本机或指定 `environment`），在完整上下文中继续阅读（仍为只读查看，不代替用户发送消息）。

## 2. 现状约束（已核实）

- 插件面板（`ui: components`）可用的 `host.call` 方法中，**没有**「打开 Bot 会话 / 群聊窗口」的能力；
- `shell.openExternal` 仅允许 `http:` / `https:` / `mailto:`，且桌面端 only；
- 未找到官方 `orca://` 自定义深链协议（无法通过 URL 定位到 bot 对话）；
- 插件运行在独立面板容器中，无法直接操作宿主导航或聚焦会话。

## 3. 建议方案（供官方评估，任一即可）

### 方案 A（推荐）：新增 host method `bot.openChat`

```ts
// HostMethods（panel 面）
"bot.openChat": {
  params: {
    bot: string            // bot 名（与 `orca bot list` 一致），或 bot id
    chat?: string          // 可选：群聊 title 或 chat id；缺省打开该 bot 最近活跃会话
    environment?: string   // 可选：已配对 environment 选择器（缺省 local）
  }
  result: { opened: boolean; reason?: 'not_found' | 'cancelled' | 'unsupported' }
  surfaces: 'panel' | 'worker'
}
```

- 语义：把宿主切到该 bot 的对话窗口并定位到目标群聊；**不代替用户发送任何消息**，纯导航；
- 需要用户手势（click/keypress）触发，与 `shell.openExternal` 一致的信任模型；
- 对远程 environment 的处理可由宿主决定（打开对应远程会话视图或给出「在远程主机打开」提示），插件侧不清算凭据。

### 方案 B：官方自定义深链协议

提供 `orca://bot/<bot>?chat=<title>&environment=<env>` 形式，由宿主统一路由到对应会话窗口；插件可用 `shell.openExternal`（扩展协议白名单）或新增 `shell.openInternal(url)` 打开。

### 方案 C：面板导航事件

提供 `navigation.openChat({ bot, chat?, environment? })` 的面板级事件 / 命令，由宿主处理切换。

## 4. 为什么与「只读」不冲突

`bot-monitor` 的只读红线（PRD AC-RO-1..4）约束的是**不产生任何远端状态变更**（无发送/派单/改任务/杀 worker）。「打开宿主对话窗口」只是宿主本地导航行为：

- 插件不调用任何 `orchestration send / reply`、不修改 bot 状态；
- 仅是「从监控面板跳去看完整上下文」的只读跳转，与团队已有工具（如 `preview` 打开文件管理器）的「定位/跳转」语义一致；
- 若官方希望进一步收紧，可把该 method 限定为「仅导航、不可携带预填内容」（不接受初始输入文本参数）。

## 5. 当前替代方案（在需求落地前）

- `bot-monitor` 已在群聊卡片徽章点击后提供**插件内只读详情**（按 bot 筛选的时间线摘要 + 关联任务）；
- 卡片内参与 bot 徽章保留 tooltip 说明「查看 <bot> 在该群的最新动态」，文案不承诺跳转宿主会话；
- 一旦官方提供上述任一能力，插件侧仅需在 `GroupDetail` / `GroupFeed` 增加一个「在会话中打开」只读跳转按钮（协议与后端无需改动，因为该能力属于面板 → 宿主调用）。
