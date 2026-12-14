# dsh-assistant-message

[English](README.md) · [Chinese](README.zh-CN.md)

A [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin that lets you **write the
assistant's next replies yourself**. You queue the text, send an ordinary message, and the
assistant answers with your words as a completely normal AI message.

## How it works

The plugin does not append log events and it does not paint a fake bubble. It intercepts the
`llm/stream` waterfall — the one seam every model call crosses — and, for one turn, returns a
synthetic stream instead of calling the provider:

```text
user message
   │
   ▼
agent loop ──► llm/stream ──► your queued text (no provider call)
   │                            │
   └── record assistant/message ◄┘
        └── transcript renders it exactly like any other reply
```

Everything downstream is ordinary: the loop records an `assistant/message`, the transcript
renders it through the shared path, and the next request derives it as assistant history, so
the model believes it said exactly that.

| | |
|---|---|
| **Cost** | The answered turn makes no provider call, so it costs no tokens. |
| **Thinking** | That turn has no reasoning either — the model never ran. |
| **Safety** | Nothing is written outside the normal event flow, so a conversation cannot be corrupted. |

## Requirements and compatibility

- Tested with **DSH 0.3.0-rc.2** and **Better Sidebar 0.35.1** (`dsh-better-sidebar`).
  The Host uses the 0.3.0-rc.2 `connection.fetch.register`, `agents.currentInitiator()`,
  `llm/stream`, and `session/event` surfaces; the Client uses the shared **React 19**
  browser module table and Better Sidebar's `registerTab` API.
- The page is a tab in
  [Better Sidebar](https://github.com/omdsh-dev/DSH-better-sidebar)'s registry. Without
  it the Client half simply never activates (it has no registry to register into). The
  Host half keeps working: the staging route and the stream replacement are independent
  of the UI.
- The package declares **no DSH version gate** — no `engines.dsh` and no
  `@deepseek-ai/dsh*` peer range. DSH therefore does not refuse it on another version;
  only 0.3.0-rc.2 is tested. A later DSH release may change these Host or Better Sidebar
  contracts, so do not treat installation success as a compatibility promise.

## Install

```bash
dsh plugin --profile <your-profile> install github:Xingmakesense/dsh-assistant-message
dsh plugin --profile <your-profile> add dsh-better-sidebar
```

Or through the Web UI: **Plugins** → **Add plugin** → paste the repository spec.

## Use

1. Open the page titled **Assistant Message** from the sidebar's **+** menu (the label follows
   your interface language; DSH's native right Sidebar offers the same page).
2. Type a reply and press **Queue**. Repeat for as many replies as you want — they queue in
   staging order.
3. Send a message. The assistant answers with the entry at the head of the list; send another
   message and it answers with the next one.

Press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd> + <kbd>Enter</kbd> to queue. Each row can be removed on
its own, and **Clear** drops the whole queue. While the page is on screen it re-reads the Host
every 2.5 seconds, so consumed entries disappear on their own.

## Which calls may take an entry

This is the part that took the most care, because `llm/stream` is crossed by more calls than
the obvious one:

1. **One queue per conversation**, first in, first out.
2. **One claim per turn.** A queued text is taken by a turn's *first* model call. A provider
   retry, or any later step of the same turn, passes straight through.
3. **Only entries staged before the turn began.** Queue something while the assistant is still
   working and it waits for your next message instead of cutting into the running turn.
4. **Auxiliary calls never take an entry.** Session titles, context compaction and auto-review
   all cross `llm/stream` and all set a `purpose` field on the request; the main agent step
   never does. Any call carrying a `purpose` is passed straight through — otherwise a title
   would silently swallow your text.
5. **Ten-minute lifetime per entry.** An abandoned queue cannot answer a much later turn.
6. **The request's own `sessionId` decides the queue**, falling back to the agent from the
   async context only when the request leaves it unset.

See [`docs/DETAIL.md`](docs/DETAIL.md) for the full design and the exact code paths.

## Interaction with auto-continue (`dsh-cockpit`)

`dsh-cockpit` recovers failed provider calls through the `agent/request-error` waterfall and
retries on the same step and the same turn. Two consequences:

- A turn answered from your queue makes no provider call, so there is no error to recover and
  auto-continue never fires for it.
- A retry re-enters `llm/stream` in the same turn, which the one-claim-per-turn rule already
  blocks, so a retry cannot consume a second entry.

## Known limitations

- **No reasoning.** The replaced turn has no thinking, because the model never ran.
- **Text only.** The synthetic reply carries no tool calls, so that turn cannot start tool work.
- **In memory.** A plugin reload or a `dsh` restart drops whatever was still queued.
- **Origin-absolute route.** The staging route is `/api/local/assistant-message/pending`; behind
  a reverse proxy that serves the GUI under a sub-path it would 404.
- **Tab identity.** The sidebar tab id is `assistant-message`; pages opened under an older id
  become orphaned tabs after an upgrade — close and reopen them.
- **Structural, not observed.** If another plugin splices a message into the agent's
  `next-step` inbox, the host runs one more step in the same turn. The queue stays intact, but
  the real model then speaks between two queued replies. This cannot be prevented from the
  `llm/stream` seam; no installed plugin does it here.

## Develop

There is no build step: plain ESM on the Host, one module-table factory on the Client. A Host
change needs a `dsh web` restart; the Client half is served fresh.

```bash
node --check index.js
node --check client.js
npm test
```

`npm test` runs `scripts/verify.mjs`, the reproducible check that needs no dependencies. It
asserts identity wiring, the queue and turn-scoped consumption behaviour, the `purpose` gate,
and the Client registration and render contract. The real-React render check is skipped unless
`react` can be resolved; this release was checked with React 19.3.1.

For an installed DSH 0.3.0-rc.2, the optional integration check loads the real Cordis,
Connection and compatibility code from the DSH bundle (it never touches a profile):

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/verify-dsh.mjs
```

Pass `--dsh-packages <.../@deepseek-ai>` if the executable path does not reveal the bundled
packages.

```text
index.js             Host half: staging route + llm/stream replacement
client.js            Client half: the Better Sidebar page
cordis.patch.yml     bundle patch that mounts the plugin
docs/DETAIL.md       design notes, consumption rules, caveats
scripts/verify.mjs   dependency-free verification
scripts/verify-dsh.mjs  optional real-DSH contract check
locale/*.json        marketplace metadata
```

## License

MIT — Copyright (c) 2026 Xingmakesense. Portions are derived from
[xcm1145/dsh-ai-voice](https://github.com/xcm1145/dsh-ai-voice), whose copyright notice is
kept in [`LICENSE`](LICENSE).
