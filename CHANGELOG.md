# Changelog

## 1.1.1 — 2026-12-15

- **DSH 0.3.0-rc.2 compatibility.** The Host registers only the exact-Fetch methods
  declared by 0.3.0-rc.2 (`GET`, `HEAD`, `POST`). Removing one queue row and clearing the
  queue now use `POST` actions with `{ sessionId, action: 'remove', index }` and
  `{ sessionId, action: 'clear' }`; the previous `DELETE` route is gone. Queue order,
  one-claim-per-turn, staged-before-turn eligibility, purpose filtering and TTL are unchanged.
- **Client compatibility confirmed.** The hand-written `require('react')` Client uses APIs
  still present under DSH's React 19.3.1 shared runtime. The page uses no Slot or theme
  hook, its CSS tokens remain in DSH, and its descriptor matches Better Sidebar 0.35.1's
  `registerTab` contract.
- **Verification and docs.** Added the optional `scripts/verify-dsh.mjs` real-DSH
  contract check and an `npm test` entry for `scripts/verify.mjs`. Both READMEs now state
  the tested versions and the absence of a DSH version gate (`engines.dsh` or a
  `@deepseek-ai/dsh*` peer range) in `package.json`.

## 1.1.0 — 2026-12-05

- **Documentation rewritten in both languages.** `README.md` is plain English and
  `README.zh-CN.md` is plain Chinese; both cover the mechanism, the consumption
  rules, the auto-continue interaction and the known limitations.
- **Auxiliary model calls no longer take entries.** Session-title, compaction
  and auto-review calls all cross `llm/stream` and all set a request `purpose`;
  the hook now refuses any call that carries one, so a staged text can no
  longer be swallowed into a session title or a compaction summary. The Session
  is also resolved from the request's own `sessionId` before falling back to
  the async-context initiator.
- **Author is now Xingmakesense.** `package.json` and `LICENSE` carry the new
  copyright holder; the upstream `xcm1145/dsh-ai-voice` notice is retained in
  `LICENSE` as MIT requires.
- **Turn-scoped queue consumption.** A queued text is claimed by a turn's first
  model call and only when it was staged before that turn started, so a provider
  retry (`dsh-cockpit` auto-continue) or a later step of the same turn no longer
  consumes an entry, and text staged mid-turn waits for the next message instead
  of interrupting the work in progress.
- **Renamed to `dsh-assistant-message`.** The package name, client module id,
  route (`/api/local/assistant-message/pending`) and sidebar tab id follow the new
  name. It lives at `https://github.com/Xingmakesense/dsh-assistant-message`, so
  the install spec is `github:Xingmakesense/dsh-assistant-message`.
- **Queue several replies.** The page keeps a FIFO queue per conversation: every
  message you send consumes the head entry and the rest answer the following
  turns. Rows can be removed one at a time, the queue can be cleared, and each
  entry expires 10 minutes after it was staged.
- The entry moved from the composer tool row into a **Better Sidebar** page,
  titled **助手消息** / **Assistant Message** (`ctx.betterSidebar.registerTab`,
  id `assistant-message`, `single: true`). The reply mechanics — synthetic `llm/stream`,
  no provider call, native `assistant/message` — are unchanged.
- The page requires `dsh-better-sidebar`; without it the Client half stays
  inactive instead of showing the old composer row.
- The route contract follows the queue: `GET`/`DELETE` take `?sessionId=`,
  `DELETE` accepts `?index=` for a single entry, and responses carry `queue`
  instead of `pending`.

## 1.0.0

First release.

- Stage the assistant's next reply from the composer tool row.
- The staged text answers that turn's model stream, so the reply is recorded by
  the agent as an ordinary `assistant/message` — native shape, native render,
  native history.
- No provider call for the replaced turn, so it costs no tokens.
- Staged text is bound to one Session, expires after 10 minutes, and can be
  cleared from the badge.
