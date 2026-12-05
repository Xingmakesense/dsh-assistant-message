# dsh-assistant-message

A [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin that lets you
**write the assistant's next reply yourself**.

你预设一段文字，随便发一条消息，助手就用你写的内容作为回复——它是一条真正的
assistant 消息，样式、操作栏、历史记录和模型认知都和正常回复没有任何区别。

## Why it is built this way

The reply is not injected into the log and it is not painted as a fake bubble.
The plugin intercepts **that one turn's model stream** and answers it with your
text instead of calling the provider. Everything downstream is ordinary:

- the agent loop records a normal `assistant/message`;
- the transcript renders it through the same path as any reply;
- the next request derives it as assistant history, so the model believes it
  said exactly that.

Consequences worth knowing up front:

| | |
|---|---|
| **Cost** | The replaced turn makes **no provider call**, so it costs no tokens. |
| **Thinking** | That turn has no reasoning either — it never ran the model. |
| **Safety** | Nothing is written outside the normal event flow, so a conversation cannot be corrupted. |

## Install

```bash
dsh plugin --profile <your-profile> install github:Xingmakesense/dsh-assistant-message
```

The spec points at this repository (`Xingmakesense/dsh-assistant-message`), where
the package is published as `dsh-assistant-message`.

Or in the Web UI: **Plugins** → **Add plugin** → the repository spec.

The entry lives in the [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar)
tab registry, so install that too:

```bash
dsh plugin --profile <your-profile> add dsh-better-sidebar
```

Without it the Client half stays inactive (it has no registry to register into);
the Host half — the staging route and the `llm/stream` replacement — is
unaffected.

## Use

1. Open **助手消息** / **Assistant Message** from the sidebar's **+** menu. The
   same page is offered by DSH's native right Sidebar.
2. Type the reply the assistant should give, then **加入队列** / **Queue**. Repeat
   for as many replies as you like: they queue in the order you staged them.
3. Send a message. The assistant answers with the entry at the head of the list;
   send another message and it answers with the next one.

Press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd> to queue. Every row can be
removed on its own, **清空** / **Clear** drops the whole queue, and the list
re-reads the Host while the page is on screen, so it never claims a turn that
already consumed an entry.

## Limits

- **In order, one per message.** Each message you send consumes the head of the
  queue; what is left answers the following turns. Queues are per conversation,
  so two conversations never consume each other's entries.
- **Expires in 10 minutes.** Each queued text is dropped 10 minutes after it was
  staged, so an abandoned queue cannot answer a much later turn.
- **Visible list.** While the page is on screen it re-reads the queue every
  ~2.5 seconds; a backgrounded page stops polling.
- **One turn only.** A queued text answers exactly one turn, then is consumed; the
  next message takes the next entry.
- **One claim per turn.** A queued text is consumed by a turn's first model call,
  and only if it was staged before that turn began. Queue while the assistant is
  still working and it waits for your next message instead of cutting the running
  turn short; provider retries (`dsh-cockpit` auto-continue) never take a second
  entry. Session titles, context compaction and auto-review never take an entry
  either. See `docs/DETAIL.md` for the exact rule and its fallbacks.
- **No reasoning.** Because the provider is not called, that turn shows no
  thinking. If you need a real thought process with a replaced answer, that is a
  different (and token-costing) mode this version does not implement.
- **Same conversation.** The staged text is bound to the Session that staged it.

## Develop

```bash
node --check index.js
node --check client.js
node scripts/verify.mjs
```

`scripts/verify.mjs` is the reproducible check: identity wiring, the Host queue +
turn-scoped consumption behaviour, and the Client registration/render contract.
It needs no dependencies; the real-React render check is skipped unless `react`
can be resolved. There is no build step: plain ESM on the Host, one module-table factory on the
Client. Host changes need a `dsh web` restart; the Client half is served fresh.

## License

MIT — Copyright (c) 2026 Xingmakesense. Portions are derived from
[xcm1145/dsh-ai-voice](https://github.com/xcm1145/dsh-ai-voice), whose
copyright notice is kept in `LICENSE`.
