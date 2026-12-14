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

    /** How often the page re-reads its queue while it is on screen, in ms. */
    const POLL_MS = 2500;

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

    /** Shorten one staged text for a list row. */
    function preview(text, max = 46) {
      const oneLine = String(text).replace(/\s+/g, ' ').trim();
      return oneLine.length > max ? `${oneLine.slice(0, max)}...` : oneLine;
    }

    /**
     * The sidebar page: queue replies, and show what is waiting.
     * @param props - tab props; `scope.sessionId` selects the Session to answer.
     * @returns The page element.
     */
    function AiVoicePage(props) {
      const [text, setText] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState('');
      const [queue, setQueue] = React.useState([]);
      const inputRef = React.useRef(null);

      const sessionId = typeof props?.scope?.sessionId === 'string' ? props.scope.sessionId : '';
      const visible = props?.visible !== false;
      const copy = strings();

      // Keep the queue in step with the Host: once on arrival, then on a light
      // interval while the page is the one on screen — the Host consumes the
      // head of the queue whenever a turn runs, so a stale list would lie.
      React.useEffect(() => {
        if (sessionId === '') return undefined;
        let live = true;
        const load = () => {
          fetch(`${ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, {
            credentials: 'include',
            cache: 'no-store',
          })
            .then((response) => (response.ok ? response.json() : null))
            .then((body) => {
              if (!live || body?.ok !== true) return;
              if (Array.isArray(body.queue)) setQueue(body.queue);
            })
            .catch(() => {});
        };
        load();
        if (!visible) {
          return () => {
            live = false;
          };
        }
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          load();
        }, POLL_MS);
        return () => {
          live = false;
          clearInterval(timer);
        };
      }, [sessionId, visible]);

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
        setBusy(true);
        setNote('');
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, text }),
          });
          const body = await response.json().catch(() => ({}));
          if (body?.ok === true) {
            if (Array.isArray(body.queue)) setQueue(body.queue);
            setText('');
            setNote('');
            return;
          }
          setNote(copy.failed);
        } catch {
          setNote(copy.failed);
        } finally {
          setBusy(false);
        }
      };

      const removeAt = async (index) => {
        if (sessionId === '') return;
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, action: 'remove', index }),
          });
          const body = await response.json().catch(() => ({}));
          if (Array.isArray(body?.queue)) setQueue(body.queue);
        } catch {
          // Best effort: the next poll re-reads the queue anyway.
        }
      };

      const clearAll = async () => {
        if (sessionId === '') return;
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId, action: 'clear' }),
          });
          const body = await response.json().catch(() => ({}));
          setQueue(Array.isArray(body?.queue) ? body.queue : []);
        } catch {
          setQueue([]);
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
                h('span', { style: styles.itemText, title: item.text ?? '' }, preview(item.text ?? '')),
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
              component: AiVoicePage,
            }),
          'assistant-message: sidebar page',
        );
      },
    };
  },
});
