/**
 * Client half of the "speak as the assistant" bundle.
 *
 * One page in the Better Sidebar tab registry ("助手消息" / "Assistant
 * Message"): stage as many replies as you like; they queue per conversation and
 * each message you send consumes the next one. The Host answers that turn's
 * model stream with the queued text, so the reply is recorded by the agent
 * itself and looks exactly like any other.
 *
 * @module dsh-assistant-message/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-assistant-message',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Authenticated Host route that holds the queues. */
    const ROUTE = '/api/local/assistant-message/pending';

    /** How often the page re-reads a non-empty queue while visible, in ms. */
    const POLL_MS = 2500;

    /** Minimum gap between foreground-restore syncs (focus / visibilitychange), in ms. */
    const MIN_SYNC_GAP_MS = 500;

    /** Maximum length of a row's native title tooltip to avoid large DOM attributes. */
    const TITLE_MAX = 500;

    /** Copy, keyed by interface language. */
    const STRINGS = {
      en: {
        tab: 'Assistant Message',
        tabDescription: 'Stage the next replies: every message you send consumes the next one.',
        heading: 'Stage the next replies',
        hint: 'Queue as many lines as you like — each message you send uses the next one; leftovers expire in 10 minutes.',
        placeholder: 'Type what the assistant should reply...',
        stage: 'Queue',
        staging: 'Queuing...',
        queued: (count) => `${count} queued`,
        next: 'next',
        clear: 'Clear',
        remove: 'Remove',
        emptyQueue: 'Nothing queued yet.',
        empty: 'Type something before queuing it.',
        noSession: 'No conversation is open.',
        failed: 'Could not queue the text. Try again.',
      },
      zh: {
        tab: '助手消息',
        tabDescription: '预设接下来的几条回复：每发一条消息，助手就用队首那句作答。',
        heading: '预设接下来的几条回复',
        hint: '可以一次排多句：每发一条消息，助手用队首那句作答；10 分钟内有效。',
        placeholder: '输入 AI 应该回复的内容…',
        stage: '加入队列',
        staging: '提交中…',
        queued: (count) => `已排队 ${count} 条`,
        next: '下一句',
        clear: '清空',
        remove: '移除',
        emptyQueue: '还没有排队的句子。',
        empty: '请先输入内容。',
        noSession: '当前没有打开的会话。',
        failed: '预设失败，请重试。',
      },
    };

    /** Resolve the dictionary for the current interface language. */
    function strings() {
      const language = typeof navigator === 'object' && typeof navigator.language === 'string'
        ? navigator.language
        : 'en';
      return language.toLowerCase().startsWith('zh') ? STRINGS.zh : STRINGS.en;
    }

    /** Styles for this page only; every color is a theme token. */
    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        flex: '1 1 auto',
        minHeight: 0,
        overflow: 'auto',
        boxSizing: 'border-box',
        padding: '12px',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      panel: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        flex: '0 0 auto',
        padding: '10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '12px',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
      },
      heading: {
        fontSize: '12px',
        fontWeight: '600',
        lineHeight: '18px',
      },
      hint: {
        fontSize: '11px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      input: {
        width: '100%',
        flex: '1 1 auto',
        minHeight: '120px',
        resize: 'vertical',
        boxSizing: 'border-box',
        padding: '8px 10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        outline: 'none',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: '8px',
      },
      note: {
        marginRight: 'auto',
        fontSize: '11px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-state-error-primary)',
      },
      ghost: {
        padding: '2px 8px',
        border: '1px solid transparent',
        borderRadius: '8px',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        cursor: 'pointer',
      },
      primary: {
        padding: '4px 12px',
        border: '1px solid transparent',
        borderRadius: '8px',
        background: 'var(--dsw-alias-brand-primary)',
        color: 'var(--dsw-alias-bg-base)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        fontWeight: '600',
        cursor: 'pointer',
      },
      queueBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        flex: '0 0 auto',
      },
      queueHead: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        fontSize: '11px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      list: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      item: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '6px 8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '12px',
        lineHeight: '18px',
      },
      itemIndex: {
        flex: '0 0 auto',
        minWidth: '14px',
        fontSize: '11px',
        color: 'var(--dsw-alias-label-secondary)',
      },
      itemText: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      itemNext: {
        flex: '0 0 auto',
        padding: '0 6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '999px',
        fontSize: '10px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-brand-primary)',
      },
      emptyQueue: {
        fontSize: '11px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-label-secondary)',
      },
    };

    /** Shorten one staged text for a list row in O(max) time without scanning huge strings. */
    function preview(text, max = 46) {
      const raw = String(text);
      let out = '';
      let pendingSpace = false;
      for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
          if (out.length > 0) pendingSpace = true;
          continue;
        }
        if (pendingSpace) {
          if (out.length >= max) return `${out}...`;
          out += ' ';
          pendingSpace = false;
        }
        if (out.length >= max) return `${out}...`;
        out += ch;
      }
      return out;
    }

    /** Truncate tooltip text so very large staged replies do not bloat DOM attributes. */
    function tooltip(text) {
      const value = String(text);
      return value.length > TITLE_MAX ? `${value.slice(0, TITLE_MAX)}...` : value;
    }

    /** Structural equality for queue snapshots so unchanged polls skip re-renders. */
    function sameQueue(prev, next) {
      if (prev.length !== next.length) return false;
      for (let i = 0; i < prev.length; i += 1) {
        if (prev[i].at !== next[i].at || prev[i].text !== next[i].text) return false;
      }
      return true;
    }

    /**
     * The sidebar page: queue replies, and show what is waiting.
     * @param props - tab props; `scope.sessionId` selects the Session to answer.
     * @returns The page element.
     */
    function AssistantMessagePage(props) {
      const [text, setText] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState('');
      const [queue, setQueue] = React.useState([]);
      const inputRef = React.useRef(null);
      const mountedRef = React.useRef(true);
      const sessionIdRef = React.useRef('');
      const etagRef = React.useRef('');
      const lastSyncRef = React.useRef(0);
      const inFlightRef = React.useRef(null);
      const mutationSeqRef = React.useRef(0);

      const sessionId = typeof props?.scope?.sessionId === 'string' ? props.scope.sessionId : '';
      const visible = props?.visible !== false;
      const hasQueued = queue.length > 0;
      const copy = strings();
      sessionIdRef.current = sessionId;

      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      const applyQueue = (nextQueue) => {
        setQueue((prev) => (sameQueue(prev, nextQueue) ? prev : nextQueue));
      };

      const syncQueue = (targetSession, externalController) => {
        if (inFlightRef.current !== null && inFlightRef.current.sessionId === targetSession) {
          return Promise.resolve();
        }
        if (inFlightRef.current !== null) {
          inFlightRef.current.controller?.abort();
        }
        const controller = externalController
          ?? (typeof AbortController === 'function' ? new AbortController() : null);
        const token = { sessionId: targetSession, controller };
        const startSeq = mutationSeqRef.current;
        inFlightRef.current = token;
        lastSyncRef.current = Date.now();
        const headers = etagRef.current ? { 'if-none-match': etagRef.current } : undefined;
        return fetch(`${ROUTE}?sessionId=${encodeURIComponent(targetSession)}`, {
          credentials: 'include',
          cache: 'no-store',
          headers,
          signal: controller?.signal,
        })
          .then((response) => {
            if (response.status === 304) return null;
            if (mutationSeqRef.current !== startSeq) return null;
            const nextEtag = response.headers?.get?.('etag');
            if (nextEtag) etagRef.current = nextEtag;
            return response.ok ? response.json() : null;
          })
          .then((body) => {
            if (!mountedRef.current || sessionIdRef.current !== targetSession) return;
            if (mutationSeqRef.current !== startSeq) return;
            if (body?.ok === true && Array.isArray(body.queue)) applyQueue(body.queue);
          })
          .catch(() => {})
          .finally(() => {
            if (inFlightRef.current === token) inFlightRef.current = null;
          });
      };

      // Sync once on session/visibility entry and when returning to foreground.
      // Hidden tabs and empty sessions perform zero background work.
      React.useEffect(() => {
        etagRef.current = '';
        if (sessionId === '') {
          applyQueue([]);
          return undefined;
        }
        if (!visible) return undefined;

        let controller = typeof AbortController === 'function' ? new AbortController() : null;
        const runSync = (force) => {
          if (!force && Date.now() - lastSyncRef.current < MIN_SYNC_GAP_MS) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (controller !== null && controller.signal.aborted) {
            controller = new AbortController();
          }
          void syncQueue(sessionId, controller);
        };

        runSync(true);

        const onVisibility = () => {
          if (document.visibilityState === 'visible') runSync(false);
        };
        const onFocus = () => runSync(false);

        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibility);
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('focus', onFocus);
        }
        return () => {
          controller?.abort();
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibility);
          }
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('focus', onFocus);
          }
        };
      }, [sessionId, visible]);

      // Adaptive polling: only run timers while the page is visible AND at least
      // one reply is queued waiting to be consumed. Completely idle when empty or
      // when the browser tab is hidden.
      React.useEffect(() => {
        if (sessionId === '' || !visible || !hasQueued) return undefined;
        let active = true;
        let timer = null;
        let controller = null;

        const stop = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          controller?.abort();
          controller = null;
        };

        const schedule = () => {
          if (!active || timer !== null) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          timer = setTimeout(() => {
            timer = null;
            if (!active) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            controller = typeof AbortController === 'function' ? new AbortController() : null;
            syncQueue(sessionId, controller).finally(() => {
              controller = null;
              schedule();
            });
          }, POLL_MS);
        };

        const onVisibility = () => {
          if (document.visibilityState === 'hidden') stop();
          else schedule();
        };

        schedule();
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibility);
        }
        return () => {
          active = false;
          stop();
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibility);
          }
        };
      }, [sessionId, visible, hasQueued]);

      // Focus the editor once, when the page is actually shown.
      React.useEffect(() => {
        if (visible && inputRef.current !== null) inputRef.current.focus({ preventScroll: true });
        // Mount only: a later visibility change must not steal focus.
      }, []);

      const stage = async () => {
        if (busy) return;
        if (text.trim().length === 0) {
          setNote(copy.empty);
          return;
        }
        if (sessionId === '') {
          setNote(copy.noSession);
          return;
        }
        const targetSession = sessionId;
        mutationSeqRef.current += 1;
        inFlightRef.current?.controller?.abort();
        setBusy(true);
        setNote('');
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: targetSession, text }),
          });
          const nextEtag = response.headers?.get?.('etag');
          const body = await response.json().catch(() => ({}));
          if (!mountedRef.current) return;
          if (body?.ok === true) {
            if (sessionIdRef.current === targetSession) {
              etagRef.current = nextEtag || '';
              if (Array.isArray(body.queue)) applyQueue(body.queue);
            }
            setText('');
            setNote('');
            return;
          }
          setNote(copy.failed);
        } catch {
          if (mountedRef.current) setNote(copy.failed);
        } finally {
          if (mountedRef.current) setBusy(false);
        }
      };

      const removeAt = async (index) => {
        if (sessionId === '') return;
        const targetSession = sessionId;
        mutationSeqRef.current += 1;
        inFlightRef.current?.controller?.abort();
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: targetSession, action: 'remove', index }),
          });
          const nextEtag = response.headers?.get?.('etag');
          const body = await response.json().catch(() => ({}));
          if (!mountedRef.current || sessionIdRef.current !== targetSession) return;
          etagRef.current = nextEtag || '';
          if (Array.isArray(body?.queue)) applyQueue(body.queue);
        } catch {
          // Best effort: the next sync re-reads the queue anyway.
        }
      };

      const clearAll = async () => {
        if (sessionId === '') return;
        const targetSession = sessionId;
        mutationSeqRef.current += 1;
        inFlightRef.current?.controller?.abort();
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: targetSession, action: 'clear' }),
          });
          const nextEtag = response.headers?.get?.('etag');
          const body = await response.json().catch(() => ({}));
          if (!mountedRef.current || sessionIdRef.current !== targetSession) return;
          etagRef.current = nextEtag || '';
          applyQueue(Array.isArray(body?.queue) ? body.queue : []);
        } catch {
          if (mountedRef.current && sessionIdRef.current === targetSession) {
            etagRef.current = '';
            applyQueue([]);
          }
        }
      };

      const onKeyDown = (event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void stage();
        }
      };

      return h(
        'div',
        { style: styles.root },
        h(
          'div',
          { style: styles.panel },
          h('div', { style: styles.heading }, copy.heading),
          h('div', { style: styles.hint }, copy.hint),
          h('textarea', {
            ref: inputRef,
            style: styles.input,
            value: text,
            placeholder: copy.placeholder,
            spellCheck: false,
            onInput: (event) => setText(event.target.value),
            onKeyDown,
          }),
          h(
            'div',
            { style: styles.row },
            note.length > 0 ? h('div', { style: styles.note }, note) : null,
            h(
              'button',
              { type: 'button', style: styles.primary, onClick: () => void stage(), disabled: busy },
              busy ? copy.staging : copy.stage,
            ),
          ),
        ),
        h(
          'div',
          { style: styles.queueBox },
          h(
            'div',
            { style: styles.queueHead },
            h('span', null, copy.queued(queue.length)),
            queue.length > 0
              ? h(
                'button',
                { type: 'button', style: styles.ghost, onClick: () => void clearAll() },
                copy.clear,
              )
              : null,
          ),
          queue.length === 0
            ? h('div', { style: styles.emptyQueue }, copy.emptyQueue)
            : h(
              'div',
              { style: styles.list },
              queue.map((item, index) => h(
                'div',
                { key: `${index}:${item.at}`, style: styles.item },
                h('span', { style: styles.itemIndex }, String(index + 1)),
                h('span', { style: styles.itemText, title: tooltip(item.text ?? '') }, preview(item.text ?? '')),
                index === 0 ? h('span', { style: styles.itemNext }, copy.next) : null,
                h(
                  'button',
                  {
                    type: 'button',
                    style: styles.ghost,
                    title: copy.remove,
                    'aria-label': copy.remove,
                    onClick: () => void removeAt(index),
                  },
                  '×',
                ),
              )),
            ),
        ),
      );
    }

    return {
      inject: ['betterSidebar'],
      apply(ctx) {
        ctx.effect(
          () =>
            ctx.betterSidebar.registerTab({
              id: 'assistant-message',
              title: () => strings().tab,
              description: () => strings().tabDescription,
              icon: (size) => h(
                'span',
                {
                  'aria-hidden': true,
                  style: { fontSize: `${size}px`, lineHeight: 1, display: 'inline-block' },
                },
                '✎',
              ),
              order: 300,
              single: true,
              component: AssistantMessagePage,
            }),
          'dsh-assistant-message: sidebar page',
        );
      },
    };
  },
});
