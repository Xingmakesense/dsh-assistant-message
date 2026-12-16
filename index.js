/**
 * Host half of the "speak as the assistant" bundle.
 *
 * Instead of writing log events, this plugin answers the NEXT turns: the
 * operator stages one or more texts here, sends ordinary messages, and each
 * turn's model stream is produced from the next staged text without a provider
 * call. The agent loop then records ordinary `assistant/message` events — the
 * same event, shape, and render path as any real reply, so nothing downstream
 * can tell the difference.
 *
 * @module dsh-assistant-message
 */

/** Authenticated route shared with the Client half; it keeps the `/api` prefix. */
const ROUTE_PATH = '/api/local/assistant-message/pending';

/** Cordis plugin row name (diagnostics and row identity). */
const name = 'assistant-message';

/** Services this plugin requires; it stays inactive where any is missing. */
const inject = ['connection', 'agents'];

/** How long one staged text waits for its turn before it is dropped, in ms. */
const PENDING_TTL_MS = 10 * 60 * 1000;

/** Upper bound on tracked sessions in memory to keep long-running hosts bounded. */
const MAX_SESSIONS = 256;

/** Upper bound on queued entries per session. */
const MAX_QUEUE_LENGTH = 128;

/** Shared response headers for JSON replies. */
const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json',
  'cache-control': 'no-store',
});

/** Shared ETag for an empty session queue. */
const EMPTY_ETAG = '"0"';

/** One JSON response, optionally tagged with an ETag for conditional polls. */
function json(body, status = 200, etag) {
  const headers = etag === undefined ? JSON_HEADERS : { ...JSON_HEADERS, etag };
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * The Session an agent works for: the initiator's `session.id` is
 * authoritative, and a top-level agent's own id equals it.
 * @param agent - the initiator returned by `agents.currentInitiator()`.
 * @returns The Session id, or undefined when the agent carries none.
 */
function sessionIdOf(agent) {
  const id = agent?.session?.id ?? agent?.id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/**
 * Answer the turn with the staged text instead of calling the provider.
 *
 * No request is made, so the turn costs nothing. The chunks below are what the
 * driver consumes; it assembles the blocks and records an ordinary
 * `assistant/message` itself, so the reply keeps the native shape and render
 * path.
 *
 * @param text - the staged replacement.
 * @returns One complete, already-finished model stream.
 */
async function* stagedStream(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

/**
 * Register the staging route and the reply replacement.
 * @param ctx - plugin context carrying `connection` and `agents`.
 */
function apply(ctx) {
  /**
   * The staged replies, per Session, in staging order: index 0 is the text the
   * Session's next turn consumes. Scoped to this plugin lifecycle so reloads
   * and disposals release all retained memory cleanly.
   * @type {Map<string, { items: { text: string, at: number }[], rev: number }>}
   */
  const queues = new Map();

  /**
   * Per-Session turn bookkeeping for the one-claim-per-turn rule: the current
   * turn, when it started, and whether that turn already had its chance to
   * consume a staged text. `claimed` is set on the turn's FIRST model call even
   * when the queue was empty, so a provider retry cannot take an entry the
   * operator staged afterwards.
   * @type {Map<string, { turn: number | undefined, startedAt: number, claimed: boolean }>}
   */
  const turns = new Map();

  let nextRev = 1;
  let sweepTimer = null;
  let sweepAt = 0;
  let disposed = false;

  const etagOf = (entry) => (entry === undefined ? EMPTY_ETAG : `"${entry.rev}"`);

  const clearSweepTimer = () => {
    if (sweepTimer !== null) {
      clearTimeout(sweepTimer);
      sweepTimer = null;
      sweepAt = 0;
    }
  };

  /**
   * Sweep expired entries across all sessions so abandoned queues never linger
   * in memory past the TTL.
   */
  const sweepExpired = (now) => {
    for (const [sessionId, entry] of queues) {
      const items = entry.items;
      let anyExpired = false;
      for (let i = 0; i < items.length; i += 1) {
        if (now - items[i].at > PENDING_TTL_MS) {
          anyExpired = true;
          break;
        }
      }
      if (!anyExpired) continue;
      const live = items.filter((item) => now - item.at <= PENDING_TTL_MS);
      if (live.length === 0) {
        queues.delete(sessionId);
      } else {
        entry.items = live;
        entry.rev = nextRev++;
      }
    }
  };

  /**
   * Keep at most one unref'd expiration timer active, and zero timers when all
   * queues are empty.
   */
  const scheduleSweep = () => {
    if (disposed || queues.size === 0) {
      clearSweepTimer();
      return;
    }
    let earliestAt = Infinity;
    for (const entry of queues.values()) {
      const items = entry.items;
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].at < earliestAt) earliestAt = items[i].at;
      }
    }
    if (!Number.isFinite(earliestAt)) return;
    const targetAt = earliestAt + PENDING_TTL_MS;
    if (sweepTimer !== null && sweepAt <= targetAt) return;
    clearSweepTimer();
    const delay = Math.max(1000, targetAt - Date.now());
    sweepAt = targetAt;
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      sweepAt = 0;
      sweepExpired(Date.now());
      scheduleSweep();
    }, delay);
    sweepTimer.unref?.();
  };

  /**
   * Drop expired items for one Session and return its live queue entry, or
   * undefined when empty. Avoids allocating when nothing has expired.
   */
  const liveEntry = (sessionId, now = Date.now()) => {
    const entry = queues.get(sessionId);
    if (entry === undefined) return undefined;
    const items = entry.items;
    let anyExpired = false;
    for (let i = 0; i < items.length; i += 1) {
      if (now - items[i].at > PENDING_TTL_MS) {
        anyExpired = true;
        break;
      }
    }
    if (!anyExpired) return entry;
    const live = items.filter((item) => now - item.at <= PENDING_TTL_MS);
    if (live.length === 0) {
      queues.delete(sessionId);
      scheduleSweep();
      return undefined;
    }
    entry.items = live;
    entry.rev = nextRev++;
    scheduleSweep();
    return entry;
  };

  ctx.effect(
    () => () => {
      disposed = true;
      clearSweepTimer();
      queues.clear();
      turns.clear();
    },
    'dsh-assistant-message: state cleanup',
  );

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTE_PATH,
        // DSH 0.3.0's exact-Fetch contract supports only GET, HEAD and POST;
        // removals and clears therefore travel as POST bodies, not DELETE.
        methods: ['GET', 'HEAD', 'POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          const url = new URL(request.url, 'http://localhost');
          const querySession = url.searchParams.get('sessionId') ?? '';

          if (request.method === 'GET' || request.method === 'HEAD') {
            if (querySession.length === 0) {
              return request.method === 'HEAD'
                ? new Response(null, { status: 400, headers: JSON_HEADERS })
                : json({ ok: false, reason: 'no-session' }, 400);
            }
            const entry = liveEntry(querySession);
            const etag = etagOf(entry);
            if (request.headers.get('if-none-match') === etag) {
              return new Response(null, {
                status: 304,
                headers: { 'cache-control': 'no-store', etag },
              });
            }
            if (request.method === 'HEAD') {
              return new Response(null, { status: 200, headers: { ...JSON_HEADERS, etag } });
            }
            return json(
              { ok: true, sessionId: querySession, queue: entry === undefined ? [] : entry.items },
              200,
              etag,
            );
          }

          let body;
          try {
            body = await request.json();
          } catch {
            return json({ ok: false, reason: 'invalid-body' }, 400);
          }
          const sessionId = typeof body?.sessionId === 'string' && body.sessionId.length > 0
            ? body.sessionId
            : querySession;
          if (body?.action === 'clear') {
            if (sessionId.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
            if (queues.delete(sessionId)) scheduleSweep();
            return json({ ok: true, sessionId, queue: [] }, 200, EMPTY_ETAG);
          }
          if (body?.action === 'remove') {
            if (sessionId.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
            const index = body.index;
            if (!Number.isInteger(index) || index < 0) {
              return json({ ok: false, reason: 'bad-index' }, 400);
            }
            const entry = liveEntry(sessionId);
            // A splice past the end is a no-op, so a stale row simply keeps the
            // queue as it is instead of deleting the wrong text.
            if (entry !== undefined && index < entry.items.length) {
              entry.items.splice(index, 1);
              if (entry.items.length === 0) {
                queues.delete(sessionId);
              } else {
                entry.rev = nextRev++;
              }
              scheduleSweep();
            }
            const current = queues.get(sessionId);
            return json(
              { ok: true, sessionId, queue: current === undefined ? [] : current.items },
              200,
              etagOf(current),
            );
          }
          const text = typeof body?.text === 'string' ? body.text : '';
          if (sessionId.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
          if (text.trim().length === 0) return json({ ok: false, reason: 'empty' }, 400);

          const now = Date.now();
          let entry = liveEntry(sessionId, now);
          if (entry === undefined) {
            if (queues.size >= MAX_SESSIONS) {
              sweepExpired(now);
              if (queues.size >= MAX_SESSIONS) queues.delete(queues.keys().next().value);
            }
            entry = { items: [{ text, at: now }], rev: nextRev++ };
            queues.set(sessionId, entry);
          } else {
            if (entry.items.length >= MAX_QUEUE_LENGTH) {
              return json({ ok: false, reason: 'queue-full' }, 400);
            }
            entry.items.push({ text, at: now });
            entry.rev = nextRev++;
            // Refresh insertion order so active sessions are kept ahead of idle ones.
            queues.delete(sessionId);
            queues.set(sessionId, entry);
          }
          scheduleSweep();
          return json({ ok: true, sessionId, queue: entry.items }, 200, etagOf(entry));
        },
      }),
    'dsh-assistant-message: staging route',
  );

  ctx.effect(
    () =>
      ctx.on('session/event', function (session, event) {
        if (event === null || event === undefined) return;
        const type = event.type;
        if (type !== 'turn/start' && type !== 'turn/end') return;
        const sessionId = typeof session?.id === 'string' ? session.id : '';
        if (sessionId.length === 0) return;
        if (type === 'turn/end') {
          turns.delete(sessionId);
          return;
        }
        const turn = Number(event.data?.turn);
        // Refresh insertion order so long-lived active sessions are not evicted first.
        turns.delete(sessionId);
        turns.set(sessionId, {
          turn: Number.isSafeInteger(turn) ? turn : undefined,
          startedAt: Number(event.time) || Date.now(),
          claimed: false,
        });
        // Keep the table bounded on a long-running host.
        if (turns.size > MAX_SESSIONS) turns.delete(turns.keys().next().value);
      }),
    'dsh-assistant-message: turn tracking',
  );

  ctx.effect(
    () =>
      ctx.on('llm/stream', function (options, next) {
        // Auxiliary calls (session-title, compaction, auto-review, …) set
        // `purpose`; the main agent step never does. Letting one of them reach
        // the queue would swallow a staged text into a title or a summary.
        if (typeof options?.purpose === 'string' && options.purpose.length > 0) return next();

        // The request names its Session; the async-context initiator is only a
        // fallback for calls that leave it unset.
        const requested = options?.sessionId;
        const sessionId = typeof requested === 'string' && requested.length > 0
          ? requested
          : sessionIdOf(ctx.agents.currentInitiator());
        if (sessionId === undefined || sessionId.length === 0) return next();

        // One claim per turn: a provider retry, or any later step of the same
        // turn, must not consume another staged text.
        const state = turns.get(sessionId);
        if (state !== undefined && state.claimed) return next();

        // Fast path: nothing queued for this Session, still spend the turn's claim.
        if (!queues.has(sessionId)) {
          if (state !== undefined) state.claimed = true;
          return next();
        }

        const entry = liveEntry(sessionId);
        const head = entry?.items[0];
        // A text staged after this turn began belongs to the NEXT turn, so it
        // cannot hijack a turn that is already running.
        const eligible = head !== undefined && (state === undefined || head.at <= state.startedAt);
        // The claim is spent even when nothing was eligible: the turn had its
        // chance, and a later call in it is a retry rather than a new turn.
        if (state !== undefined) state.claimed = true;
        if (!eligible) return next();

        entry.items.shift();
        // Only the consumed text leaves the queue: the rest still answer the
        // following turns in the order they were staged.
        if (entry.items.length === 0) {
          queues.delete(sessionId);
        } else {
          entry.rev = nextRev++;
        }
        scheduleSweep();
        return stagedStream(head.text);
      }),
    'dsh-assistant-message: reply replacement',
  );
}

export { apply, inject, name, stagedStream };
