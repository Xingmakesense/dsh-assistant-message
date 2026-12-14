# dsh-assistant-message

[英文](README.md) · [简体中文](README.zh-CN.md)

一个 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）插件：**你自己写助手接下来要说的话**。
把文字排进队列，随便发一条消息，助手就用你写的内容作答——它是一条完全正常的 AI 消息。

## 实现方式

插件不写日志事件，也不画假气泡。它拦在 `llm/stream` 这个「每一次模型调用都要经过」的瀑布上，
在**某一个回合**里不调 provider，直接返回一段合成流：

```text
你的消息
   │
   ▼
agent loop ──► llm/stream ──► 你排的句子（不调用 provider）
   │                            │
   └── 记录 assistant/message ◄─┘
        └── 对话区走原生渲染路径，与真实回复完全一致
```

下游一切都是常规流程：agent loop 记下一条 `assistant/message`，对话区用同一条渲染路径显示它，
下一次请求把它当作助手历史——所以在模型的认知里，它确实说过那句话。

| | |
|---|---|
| **成本** | 被接管的这一轮不调用 provider，**不消耗 token**。 |
| **思考** | 这一轮也没有思考过程——模型本身没有运行。 |
| **安全** | 不在正常事件流之外写任何东西，因此对话不可能被写坏。 |

## 前置条件与兼容性

- 已针对 **DSH 0.3.0-rc.2** 与 **Better Sidebar 0.35.1**（`dsh-better-sidebar`）核对。
  Host 使用 0.3.0-rc.2 的 `connection.fetch.register`、`agents.currentInitiator()`、
  `llm/stream` 与 `session/event` 接口；Client 使用共享的 **React 19** 浏览器模块表，
  以及 Better Sidebar 的 `registerTab` API。
- 页面注册在
  [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 的 tab 注册表里。没装
  Better Sidebar 时，Client 半边**不会激活**（没有可注册的注册表），但 Host 半边照常工作：
  暂存路由与流替换都与界面无关。
- 本包**没有声明 DSH 版本门禁**：既没有 `engines.dsh`，也没有 `@deepseek-ai/dsh*` 的
  `peerDependencies` 范围。DSH 的兼容性检查不会因版本拒绝本包；但只在 0.3.0-rc.2 上
  实测过。后续 DSH 可能改变这些 Host 或 Better Sidebar 的接口，请不要把“能安装”当作
  “已经兼容”的保证。

## 安装

```bash
dsh plugin --profile <你的 profile> install github:Xingmakesense/dsh-assistant-message
dsh plugin --profile <你的 profile> add dsh-better-sidebar
```

也可以在 Web 界面操作：**插件** → **添加插件** → 粘贴仓库地址。

## 使用

1. 在侧栏的 **+** 菜单打开页面**助手消息**（DSH 原生右侧栏也提供同一页面）。
2. 输入一句回复，点**加入队列**；想排几条就重复几次，按你排的顺序先进先出。
3. 发一条消息，助手就用队首那句作答；再发一条消息，用下一句。

快捷键 <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd> 直接入队。每一条都能单独移除，
**清空**会丢弃整个队列。页面在前台时每 2.5 秒回读一次 Host，被消费掉的条目会自动消失。

## 哪些调用可以动用队列

这一块花的功夫最多，因为经过 `llm/stream` 的调用远不止「主回合那一次」：

1. **每个会话一条队列**，先进先出。
2. **一个回合只认领一次**：排队句子由该回合的**第一次**模型调用取走；provider 重试、
   或同一回合后续的 step，一律放行，不再消费。
3. **只认领本轮开始之前排的条目**：助手还在干活时排的句子不会打断当前任务，而是等你下一条消息。
4. **辅助调用一律不消费**：会话标题生成、上下文压缩、自动复核都会经过 `llm/stream`，
   并且都会在请求上带 `purpose` 字段；主回合从不带。凡带 `purpose` 的调用一律放行——
   否则你排的句子会被静默吞进标题或摘要里。
5. **每条寿命 10 分钟**：放弃的队列不会在很久之后突然替你回话。
6. **会话身份优先取请求自带的 `sessionId`**，只有请求没写时才退回异步上下文里的 agent。

完整设计与代码路径见 [`docs/DETAIL.md`](docs/DETAIL.md)。

## 与自动续轮（`dsh-cockpit`）的关系

`dsh-cockpit` 通过 `agent/request-error` 瀑布恢复失败的 provider 调用，并且是**在同一个 step、
同一个 turn 上**重试。由此有两点：

- 由队列作答的回合根本不调 provider，不会产生错误，自动续轮对它永远不会触发。
- 重试会再次进入同一回合的 `llm/stream`，而「一个回合只认领一次」已经把它挡住，
  所以重试**不会**吃掉第二条排队句子。

## 已知限制

- **没有思考过程**：被接管的这一轮模型没有运行。
- **只产出纯文本**：合成回复不含 tool-call，所以这一轮不会发起工具调用。
- **队列在内存里**：插件重载或 `dsh` 重启会丢掉尚在排队的条目。
- **路由是站根绝对路径**：暂存路由为 `/api/local/assistant-message/pending`，
  若把界面挂在反向代理的子路径下会 404。
- **页签标识**：侧栏 tab id 是 `assistant-message`，升级前打开的旧页签会变成孤立页，关掉重开即可。
- **结构性风险（本机未观察到）**：若其他插件往 agent 的 `next-step` 收件箱里塞消息，
  宿主会在同一回合多跑一步；此时队列本身不会被消耗，但真实模型会自己说话并夹在两条预设之间。
  这一点无法从 `llm/stream` 层面根治，当前位置是如实记录而不是假装解决。

## 开发与验证

没有构建步骤：Host 半边是普通 ESM，Client 半边是一个模块表工厂函数。改动 Host 需要重启 `dsh web`，
Client 半边即时生效。

```bash
node --check index.js
node --check client.js
npm test
```

`npm test` 运行零依赖的可复现验证 `scripts/verify.mjs`，覆盖：身份一致性（包名／bundle
patch／模块 id／tab id／路由）、队列与回合级消费行为、`purpose` 闸门、以及 Client 的注册与
渲染契约；只有在能解析到 `react` 时才会跑真实 React 渲染那一条，否则跳过。本版用
React 19.3.1 实跑过该条检查。

如已安装 DSH 0.3.0-rc.2，可选集成检查会从 DSH 包内加载真实的 Cordis、Connection 与兼容性
代码（不会触碰任何 profile）：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/verify-dsh.mjs
```

如果可执行文件路径无法定位到 DSH 自带包，可传 `--dsh-packages <.../@deepseek-ai>`。

```text
index.js             Host 半边：暂存路由 + llm/stream 替换
client.js            Client 半边：Better Sidebar 页面
cordis.patch.yml     挂载插件的 bundle patch
docs/DETAIL.md       设计细节、消费规则、注意事项
scripts/verify.mjs   零依赖验证脚本
scripts/verify-dsh.mjs  可选的 DSH 真实契约检查
locale/*.json        插件市场元数据
```

## 许可证

MIT，Copyright (c) 2026 Xingmakesense。部分内容源自
[xcm1145/dsh-ai-voice](https://github.com/xcm1145/dsh-ai-voice)，其版权声明保留在
[`LICENSE`](LICENSE) 中。
