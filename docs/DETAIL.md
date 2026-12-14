# Assistant Message

Lets the operator write the assistant's next reply.

## How it works

The plugin does **not** write log events, inject hidden messages, or fake a
bubble. It hooks `llm/stream` — the waterfall around every model call — and for
one staged turn it returns a synthetic, already-finished stream instead of
calling the provider:

```
llm/stream ──► staged text
   │
   └─(all other turns)─► provider
```

Everything after that point is ordinary: the agent loop assembles the blocks,
records an `assistant/message`, and the transcript and the next request derive
from that one event like they do for any reply.

This is why the plugin cannot corrupt a Session. Earlier approaches that wrote
turn/step events directly had to manufacture a turn, and a plugin cannot share an
increasing turn counter with the agent loop: a higher number made the timeline
re-order, an equal number merged two turns and overwrote the reply. Answering the
stream removes the whole class of problem.

## Where the UI lives

The entry is a page in the **Better Sidebar** tab registry, not a composer row:
the Client half declares `inject: ['betterSidebar']` and calls
`ctx.betterSidebar.registerTab` with `id: 'assistant-message'`, `single: true`, and the
page title **助手消息** / **Assistant Message**. The page reads
`props.scope.sessionId` — the Session the sidebar is showing — and everything it
does rides the staging route below, which the Host half owns, unchanged.

Without `dsh-better-sidebar` the Client half never applies (the service it waits
for never exists); the Host half keeps working exactly as before.

## Staging

| Piece | Detail |
|---|---|
| Queue | `POST /api/local/assistant-message/pending` with `{ sessionId, text }` appends |
| Read | `GET .../pending?sessionId=<id>` → `{ ok, sessionId, queue: [{ text, at }] }` |
| Order | FIFO per Session: index 0 answers that Session's next model call |
| Lifetime | each queued text is dropped 10 minutes after it was staged |
| Remove one | `POST .../pending` with `{ sessionId, action: 'remove', index }` (out of range = no-op) |
| Clear | `POST .../pending` with `{ sessionId, action: 'clear' }` |

DSH 0.3.0-rc.2's `ConnectionFetchMethod` declares only `GET`, `HEAD` and `POST`, so the
route no longer registers `DELETE`; removal and clearing travel as POST actions instead.

The replacement is one-shot per queued text: the hook shifts it off the queue
before returning the synthetic stream, so the following turn consumes the next
queued text — and goes back to the provider once the queue is empty.

### Turn-scoped consumption

The queue is claimed by a turn's **first model call**, and only for texts
staged before that turn started (`at <= turn/start`). The Host tracks turns
from the `session/event` seam (`turn/start` carries `data.turn`, `turn/end`
drops the entry), so:

- a provider retry — see *Interaction with auto-continue* below — and every
  later step of the same turn pass straight through to `next()`;
- text staged while a turn is already running waits for the next turn instead
  of interrupting the work in progress;
- the claim is spent even when the queue was empty, so a retry cannot take a
  text the operator staged afterwards.

### Which calls may consume

Only the agent's own turn call may take an entry. Three other kinds of model
call cross the same `llm/stream` waterfall — session titles, context
compaction and auto-review — and every one of them sets a `purpose` string on
the request (`'session-title'`, `'compaction'`, `'auto-review'`). The main
agent step builds its request as `{ ...config, messages, toolHistory, tools?,
sessionId, signal }` with **no `purpose`**, so the hook refuses any call that
carries one:

```js
if (typeof options?.purpose === 'string' && options.purpose.length > 0) return next();
```

This is a deny-by-default rule, not a list of known auxiliary purposes: a new
auxiliary call added by a future DSH release is excluded automatically. The
cost of the rule is that a future main-loop call that *does* set a `purpose`
would stop consuming entries — the queue would then only grow, which is
visible on the page rather than silent.

The Session is resolved from the request's own `sessionId` first (both the
main step and compaction set it) and only then from
`agents.currentInitiator()`, so a call made outside the agent's async context
still lands on the right queue.

Without turn events (a plugin reload in the middle of a turn, a future DSH that
renames them) the hook degrades to the older one-entry-per-model-call behavior:
the feature keeps working, the protection does not. A model call outside any
turn (title generation, compaction) is not covered by this rule either — if one
reaches `llm/stream` with the Session agent as initiator it can still consume an
entry.

## Interaction with auto-continue (dsh-cockpit)

`dsh-cockpit`'s auto-continue is an `agent/request-error` recovery layer: it replaces
the official retry policy and, once the official executor declines, answers
`{ kind: 'retry' }` — an official retry **on the same step and the same turn**, up to
`maxAttempts` extra rounds. The queue is consumed at the `llm/stream` waterfall, and
every model call crosses that waterfall, so a retried call is another chance to
consume an entry.

While the plugin still consumes one entry per *model call* (the current behavior),
these are the consequences:

| Situation | Effect |
|---|---|
| A turn answered from the queue | No provider call happens, so no `agent/request-error` exists and auto-continue never fires for that turn. Expected, but it looks like auto-continue is broken on those turns. |
| Text queued during a retry window | **Fixed by turn-scoped consumption** (see above): only the first call of a turn can claim an entry, so the retry passes through. Before that rule, a turn whose first call found an empty queue could take a text staged during `delayMs x maxAttempts`. |
| More than one model call in one turn | Every extra call (a retry, a future verification step, a rejected synthetic stream) consumes another entry, so one user message can burn several. |
| Auxiliary model calls (title, compaction, auto-review) | **Handled** — see *Which calls may consume* below: such a call sets `purpose` and is passed straight through. |

Workarounds, best first:

1. **Turn-scoped consumption (implemented).** One claim per turn plus the
   `turn/start` cutoff keep retries and mid-turn staging away from the queue;
   see *Turn-scoped consumption* above.
2. **Degraded mode.** If the `session/event` turn events are unavailable the
   hook falls back to one entry per model call, and the rows above apply again.
3. **Configuration.** Lower `maxAttempts` / `delayMs` in cockpit to shrink any
   residual window, or avoid queueing while a retry notice is on screen.

## What it deliberately does not do

- **No reasoning.** The provider is not called, so that turn has no thinking.
  Keeping a real thought process and replacing only the answer is a different
  mode; it costs tokens and needs care around tool calls, which this version does
  not implement.
- **No history editing.** Nothing is appended outside the normal event flow.
- **No cross-Session staging.** Every Session owns its own queue; one Session's
  turns never consume another's entries. Queues live in memory only, so a plugin
  reload or a `dsh` restart drops whatever was still waiting.

## Verification

- `node --check` on both halves.
- The synthetic stream is a well-formed sequence: `block-start`, one
  `text-delta`, `block-end`, `finish` — the shape the driver expects, so block
  assembly is balanced.
- Rendering and the next-request history were confirmed against a live
  conversation: the reply appears as a normal AI message with its action row, and
  the following question about its content is answered from it.
