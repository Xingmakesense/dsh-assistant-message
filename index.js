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

/**
 * The staged replies, per Session, in staging order: index 0 is the text the
 * Session's next turn consumes. One queue per conversation, so two
 * conversations can queue independently.
 * @type {Map<string, { text: string, at: number }[]>}
 */
const queues = new Map();

/** One JSON response. */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/**
 * Drop every staged text that waited longer than the TTL and return what is
 * left of that Session's queue.
 * @param sessionId - the Session whose queue to sweep.
 * @returns The live queue (empty when the Session had none or all expired).
 */
function liveQueue(sessionId) {
  const queue = queues.get(sessionId);
  if (queue === undefined) return [];
  const now = Date.now();
  const live = queue.filter((item) => now - item.at <= PENDING_TTL_MS);
  if (live.length === 0) queues.delete(sessionId);
  else queues.set(sessionId, live);
  return live;
}

/** Store one Session's queue, forgetting it when it became empty. */
function remember(sessionId, queue) {
  if (queue.length === 0) queues.delete(sessionId);
  else queues.set(sessionId, queue);
}

/**
 * Per-Session turn bookkeeping for the one-claim-per-turn rule: the current
 * turn, when it started, and whether that turn already had its chance to
 * consume a staged text. `claimed` is set on the turn's FIRST model call even
 * when the queue was empty, so a provider retry cannot take an entry the
 * operator staged afterwards.
 * @type {Map<string, { turn: number | undefined, startedAt: number, claimed: boolean }>}
 */
const turns = new Map();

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
 * The public view of one queue: the staged text and when it was staged. The
 * internal array is never handed out, so a route handler cannot mutate it by
 * accident.
 * @param queue - the live queue.
 * @returns A JSON-safe copy.
 */
function snapshot(queue) {
  return queue.map((item) => ({ text: item.text, at: item.at }));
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
            if (querySession.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
            return json({ ok: true, sessionId: querySession, queue: snapshot(liveQueue(querySession)) });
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
            queues.delete(sessionId);
            return json({ ok: true, sessionId, queue: [] });
          }
          if (body?.action === 'remove') {
            if (sessionId.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
            const index = body.index;
            if (!Number.isInteger(index) || index < 0) {
              return json({ ok: false, reason: 'bad-index' }, 400);
            }
            const queue = liveQueue(sessionId);
            // A splice past the end is a no-op, so a stale row simply keeps the
            // queue as it is instead of deleting the wrong text.
            queue.splice(index, 1);
            remember(sessionId, queue);
            return json({ ok: true, sessionId, queue: snapshot(liveQueue(sessionId)) });
          }
          const text = typeof body?.text === 'string' ? body.text : '';
          if (sessionId.length === 0) return json({ ok: false, reason: 'no-session' }, 400);
          if (text.trim().length === 0) return json({ ok: false, reason: 'empty' }, 400);

          const queue = liveQueue(sessionId);
          queue.push({ text, at: Date.now() });
          remember(sessionId, queue);
          return json({ ok: true, sessionId, queue: snapshot(queue) });
        },
      }),
    'assistant-message: staging route',
  );

  ctx.effect(
    () =>
      ctx.on('session/event', function (session, event) {
        const sessionId = typeof session?.id === 'string' ? session.id : '';
        if (sessionId.length === 0 || event === null || event === undefined) return;
        if (event.type === 'turn/start') {
          const turn = Number(event.data?.turn);
          turns.set(sessionId, {
            turn: Number.isSafeInteger(turn) ? turn : undefined,
            startedAt: Number(event.time) || Date.now(),
            claimed: false,
          });
          // Keep the table bounded on a long-running host.
          if (turns.size > 256) turns.delete(turns.keys().next().value);
          return;
        }
        if (event.type === 'turn/end') turns.delete(sessionId);
      }),
    'assistant-message: turn tracking',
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

        const queue = liveQueue(sessionId);
        const head = queue[0];
        // A text staged after this turn began belongs to the NEXT turn, so it
        // cannot hijack a turn that is already running.
        const eligible = head !== undefined && (state === undefined || head.at <= state.startedAt);
        // The claim is spent even when nothing was eligible: the turn had its
        // chance, and a later call in it is a retry rather than a new turn.
        if (state !== undefined) state.claimed = true;
        if (!eligible) return next();

        queue.shift();
        // Only the consumed text leaves the queue: the rest still answer the
        // following turns in the order they were staged.
        remember(sessionId, queue);
        return stagedStream(head.text);
      }),
    'assistant-message: reply replacement',
  );
}

export { apply, inject, name, stagedStream };
