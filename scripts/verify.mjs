#!/usr/bin/env node
/**
 * Reproducible verification for dsh-assistant-message.
 *
 * Zero dependencies. Run it with: node scripts/verify.mjs
 * It checks the identity wiring, the Host queue + turn-scoped consumption
 * behaviour, and the Client registration/render contract.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(root, name), 'utf8');

const failures = [];
const check = (name, ok, detail) => {
  console.log((ok === true ? 'PASS  ' : 'FAIL  ') + name + (ok === true || !detail ? '' : ' :: ' + detail));
  if (ok !== true) failures.push(name);
};

/* ------------------------------------------------------------------ */
/* 1. identity wiring                                                  */
/* ------------------------------------------------------------------ */
const pkg = JSON.parse(read('package.json'));
const patch = read('cordis.patch.yml');
const clientSource = read('client.js');
const hostSource = read('index.js');
const pick = (re, s) => {
  const m = s.match(re);
  return m ? m[1] : null;
};
const ids = {
  packageName: pkg.name,
  patchName: pick(/name:\s*(\S+)/, patch),
  patchId: pick(/id:\s*(\S+)/, patch),
  moduleId: pick(/__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/, clientSource),
  hostName: pick(/const name = '([^']+)'/, hostSource),
  clientRoute: pick(/const ROUTE = '([^']+)'/, clientSource),
  hostRoute: pick(/const ROUTE_PATH = '([^']+)'/, hostSource),
  tabId: pick(/registerTab\(\{\s*id: '([^']+)'/, clientSource),
};
check('package / bundle patch / client module share one id',
  ids.packageName === ids.patchName && ids.patchName === ids.moduleId,
  JSON.stringify(ids));
check('host plugin / patch row / sidebar tab share one id',
  ids.hostName === ids.patchId && ids.patchId === ids.tabId,
  JSON.stringify(ids));
check('both halves use the same route', ids.clientRoute === ids.hostRoute, JSON.stringify(ids));
check('package declares the bundle patch', pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml');
check('package declares no DSH version gate',
  pkg.engines?.dsh === undefined
  && !Object.entries(pkg.peerDependencies || {}).some(([name]) =>
    name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')));
check('package declares the web client module',
  pkg.dsh?.client?.platform === 'web' && Array.isArray(pkg.dsh.client.inject)
  && pkg.dsh.client.inject.every((name) => typeof name === 'string') && pkg.exports?.['./client'] !== undefined);
check('client component carries no legacy AiVoice naming', !/AiVoice/.test(clientSource));

/* ------------------------------------------------------------------ */
/* 2. host: queue + turn-scoped consumption                            */
/* ------------------------------------------------------------------ */
const host = await import(pathToFileURL(join(root, 'index.js')).href);
const handlers = new Map();
const disposers = [];
const hostEffectLabels = [];
let route;
let currentAgent = { id: 'sess-A' };
host.apply({
  effect: (fn, label) => {
    hostEffectLabels.push(label);
    const cleanup = fn();
    if (typeof cleanup === 'function') disposers.push(cleanup);
    return cleanup;
  },
  connection: { fetch: { register: (spec) => { route = spec; return () => {}; } } },
  on: (event, handler) => { handlers.set(event, handler); return () => {}; },
  agents: { currentInitiator: () => currentAgent },
});
check('host effect labels are namespaced to dsh-assistant-message',
  hostEffectLabels.length >= 4 && hostEffectLabels.every((label) => typeof label === 'string' && label.startsWith('dsh-assistant-message:')),
  JSON.stringify(hostEffectLabels));
const streamHandler = handlers.get('llm/stream');
const sessionHandler = handlers.get('session/event');
check('host registers the staging route', route !== undefined && route.methods.indexOf('POST') !== -1);
check('host registers only Fetch methods DSH 0.3.0-rc.2 declares',
  JSON.stringify(route.methods) === JSON.stringify(['GET', 'HEAD', 'POST']));
check('host registers the reply replacement', typeof streamHandler === 'function');
check('host registers turn tracking', typeof sessionHandler === 'function');

const base = 'http://localhost' + route.path;
const realNow = Date.now;
let now = 1000;
Date.now = () => now;

const post = async (session, text) => {
  const res = await route.fetch(new Request(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session, text }),
  }));
  return res.json();
};
const getTexts = async (session) => {
  const res = await route.fetch(new Request(base + '?sessionId=' + encodeURIComponent(session)));
  const body = await res.json();
  return (body.queue || []).map((item) => item.text);
};
const removeIndex = async (session, index) => {
  const res = await route.fetch(new Request(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session, action: 'remove', index }),
  }));
  return res.json();
};
const clearQueue = async (session) => {
  const res = await route.fetch(new Request(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session, action: 'clear' }),
  }));
  return res.json();
};
const turnStart = (session, turn, time) => sessionHandler({ id: session }, { type: 'turn/start', time, data: { turn } });
const turnEnd = (session, turn) => sessionHandler({ id: session }, { type: 'turn/end', time: now, data: { turn } });
const consume = async (sessionOrAgent, options) => {
  currentAgent = typeof sessionOrAgent === 'string' ? { id: sessionOrAgent } : sessionOrAgent;
  let nextCalled = 0;
  const ret = streamHandler(options || {}, () => { nextCalled += 1; return 'PROVIDER'; });
  if (ret === 'PROVIDER') return { provider: true, nextCalled, text: null };
  let text = '';
  for await (const chunk of ret) {
    if (chunk.type === 'text-delta') text += chunk.text;
  }
  return { provider: false, nextCalled, text };
};

await post('sess-A', 'a1');
await post('sess-A', 'a2');
await post('sess-A', 'a3');
turnStart('sess-A', 1, 2000);
const a1 = await consume('sess-A');
check('a turn consumes the queue head', a1.text === 'a1' && a1.nextCalled === 0);
check('the rest of the queue survives', JSON.stringify(await getTexts('sess-A')) === JSON.stringify(['a2', 'a3']));
const a2 = await consume('sess-A');
check('a retry of the same turn passes through', a2.provider === true);
check('a retry consumes nothing', JSON.stringify(await getTexts('sess-A')) === JSON.stringify(['a2', 'a3']));

turnEnd('sess-A', 1);
now = 3000;
turnStart('sess-C', 1, 3000);
now = 4000;
await post('sess-C', 'c1');
check('text staged mid-turn waits', (await consume('sess-C')).provider === true);
check('mid-turn text is kept', JSON.stringify(await getTexts('sess-C')) === JSON.stringify(['c1']));
now = 5000;
turnEnd('sess-C', 1);
turnStart('sess-C', 2, 5000);
check('the next turn consumes mid-turn text', (await consume('sess-C')).text === 'c1');

now = 6000;
turnStart('sess-D', 1, 6000);
check('an empty first call claims the turn', (await consume('sess-D')).provider === true);
now = 6500;
await post('sess-D', 'd1');
check('a retry cannot eat text staged afterwards', (await consume('sess-D')).provider === true);
check('that text stays queued', JSON.stringify(await getTexts('sess-D')) === JSON.stringify(['d1']));
now = 7000;
turnEnd('sess-D', 1);
turnStart('sess-D', 2, 7000);
check('the following turn takes it', (await consume('sess-D')).text === 'd1');

await post('sess-E', 'e1');
check('without turn events the hook falls back to consuming', (await consume('sess-E')).text === 'e1');

await post('sess-F', 'f1');
now += 11 * 60 * 1000;
check('ttl drops staged texts', JSON.stringify(await getTexts('sess-F')) === '[]');
check('expired texts never reach a turn', (await consume('sess-F')).provider === true);

now += 1000;
await post('sess-G', 'g1');
await post('sess-G', 'g2');
await post('sess-G', 'g3');
check('queue read', JSON.stringify(await getTexts('sess-G')) === JSON.stringify(['g1', 'g2', 'g3']));
check('remove one by index', JSON.stringify((await removeIndex('sess-G', 1)).queue.map((i) => i.text)) === JSON.stringify(['g1', 'g3']));
check('out-of-range index is a no-op', JSON.stringify((await removeIndex('sess-G', 9)).queue.map((i) => i.text)) === JSON.stringify(['g1', 'g3']));
const missingIndexResponse = await route.fetch(new Request(base, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'sess-G', action: 'remove' }),
}));
check('remove requires a non-negative integer index',
  missingIndexResponse.status === 400 && (await missingIndexResponse.json()).reason === 'bad-index'
  && JSON.stringify(await getTexts('sess-G')) === JSON.stringify(['g1', 'g3']));
check('clear the queue', JSON.stringify((await clearQueue('sess-G')).queue) === '[]');

now += 1000;
turnStart('sess-H', 1, now);
await post('sess-H', 'h1');
check('the initiator session id wins over the agent id',
  (await consume({ id: 'agent-x', session: { id: 'sess-H' } })).text === 'h1');
check('an agent without a session id never consumes', (await consume({ id: '' })).provider === true);

/* auxiliary calls carry `purpose`; a title/compaction call must never take an
   entry, even when the turn is over and the async context still names the agent */
now += 1000;
turnStart('sess-I', 1, now);
await post('sess-I', 'i1');
await post('sess-I', 'i2');
turnEnd('sess-I', 1);
const titleCall = await consume({ id: 'sess-I' }, { purpose: 'session-title', sessionId: 'sess-I' });
check('a session-title call passes through', titleCall.provider === true);
check('a session-title call takes nothing',
  JSON.stringify(await getTexts('sess-I')) === JSON.stringify(['i1', 'i2']));
const compactionCall = await consume({ id: 'sess-I' }, { purpose: 'compaction', sessionId: 'sess-I' });
check('a compaction call passes through', compactionCall.provider === true);
check('a compaction call takes nothing',
  JSON.stringify(await getTexts('sess-I')) === JSON.stringify(['i1', 'i2']));
const reviewCall = await consume({ id: 'sess-I' }, { purpose: 'auto-review', sessionId: 'sess-I' });
check('an auto-review call passes through', reviewCall.provider === true);
check('an auto-review call takes nothing',
  JSON.stringify(await getTexts('sess-I')) === JSON.stringify(['i1', 'i2']));

/* the request's own sessionId resolves the queue without an initiator */
now += 1000;
turnStart('sess-J', 1, now);
await post('sess-J', 'j1');
check('the request sessionId alone is enough',
  (await consume(undefined, { sessionId: 'sess-J' })).text === 'j1');
check('a request naming another session takes nothing',
  (await consume(undefined, { sessionId: 'sess-Z' })).provider === true);

/* conditional GET (ETag / 304) and lightweight HEAD */
now += 1000;
const emptyGet = await route.fetch(new Request(base + '?sessionId=sess-etag'));
const emptyEtag = emptyGet.headers.get('etag');
check('GET returns an ETag header', typeof emptyEtag === 'string' && emptyEtag.length > 0, String(emptyEtag));
const notModifiedEmpty = await route.fetch(new Request(base + '?sessionId=sess-etag', {
  headers: { 'if-none-match': emptyEtag },
}));
check('unchanged empty queue returns 304 without body',
  notModifiedEmpty.status === 304 && (await notModifiedEmpty.text()) === '');
const headOk = await route.fetch(new Request(base + '?sessionId=sess-etag', { method: 'HEAD' }));
check('HEAD returns 200 with ETag and empty body',
  headOk.status === 200 && headOk.headers.get('etag') === emptyEtag && (await headOk.text()) === '');
const headNoSession = await route.fetch(new Request(base, { method: 'HEAD' }));
check('HEAD without sessionId returns 400 with empty body',
  headNoSession.status === 400 && (await headNoSession.text()) === '');
await post('sess-etag', 'hello');
const afterStageGet = await route.fetch(new Request(base + '?sessionId=sess-etag', {
  headers: { 'if-none-match': emptyEtag },
}));
const stagedEtag = afterStageGet.headers.get('etag');
check('staging invalidates the previous ETag',
  afterStageGet.status === 200 && stagedEtag !== emptyEtag
  && JSON.stringify((await afterStageGet.json()).queue.map((i) => i.text)) === JSON.stringify(['hello']));
const notModifiedStaged = await route.fetch(new Request(base + '?sessionId=sess-etag', {
  headers: { 'if-none-match': stagedEtag },
}));
check('unchanged non-empty queue returns 304', notModifiedStaged.status === 304);
await consume(undefined, { sessionId: 'sess-etag' });
const afterConsumeGet = await route.fetch(new Request(base + '?sessionId=sess-etag', {
  headers: { 'if-none-match': stagedEtag },
}));
check('consumption invalidates the ETag',
  afterConsumeGet.status === 200 && (await afterConsumeGet.json()).queue.length === 0);

/* memory bounds: per-session queue cap and cross-session LRU cap */
now += 1000;
for (let i = 0; i < 128; i += 1) await post('sess-cap', 'm' + i);
const overflowRes = await route.fetch(new Request(base, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId: 'sess-cap', text: 'overflow' }),
}));
check('per-session queue is bounded at 128 items',
  overflowRes.status === 400 && (await overflowRes.json()).reason === 'queue-full');
await clearQueue('sess-cap');

now += 1000;
for (let i = 0; i < 260; i += 1) await post('sess-bound-' + i, 'v' + i);
check('oldest idle session is evicted above 256 sessions',
  JSON.stringify(await getTexts('sess-bound-0')) === '[]'
  && JSON.stringify(await getTexts('sess-bound-259')) === JSON.stringify(['v259']));

/* lifecycle isolation and disposal cleanup */
let route2;
const disposers2 = [];
host.apply({
  effect: (fn) => {
    const cleanup = fn();
    if (typeof cleanup === 'function') disposers2.push(cleanup);
    return cleanup;
  },
  connection: { fetch: { register: (spec) => { route2 = spec; return () => {}; } } },
  on: () => () => {},
  agents: { currentInitiator: () => undefined },
});
const isolatedRes = await route2.fetch(new Request(base + '?sessionId=sess-bound-259'));
check('separate plugin instances do not share queue state', (await isolatedRes.json()).queue.length === 0);
disposers2.forEach((fn) => fn());
disposers.forEach((fn) => fn());
const afterDisposeGet = await route.fetch(new Request(base + '?sessionId=sess-bound-259'));
check('disposing the host plugin clears all queued state', (await afterDisposeGet.json()).queue.length === 0);

Date.now = realNow;

/* ------------------------------------------------------------------ */
/* 3. client: registration + render contract                           */
/* ------------------------------------------------------------------ */
const loadClient = (reactImpl) => {
  let captured = null;
  globalThis.window = { __ModuleLoader__: { load: (module) => { captured = module; } } };
  new Function(clientSource)();
  const mod = captured.factory((id) => (id === 'react' ? reactImpl : null));
  return { mod, captured };
};
const setLanguage = (language) => {
  Object.defineProperty(globalThis, 'navigator', { value: { language }, configurable: true });
};

const stubReact = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: () => [null, () => {}],
  useRef: () => ({ current: null }),
  useEffect: () => {},
};
const tabs = [];
const clientEffectLabels = [];
const loaded = loadClient(stubReact);
setLanguage('zh-CN');
loaded.mod.apply({
  effect: (fn, label) => { clientEffectLabels.push(label); fn(); return () => {}; },
  get slots() { throw new Error('apply() touched ctx.slots'); },
  betterSidebar: { registerTab: (descriptor) => { tabs.push(descriptor); return () => {}; } },
});
check('client effect labels are namespaced to dsh-assistant-message',
  clientEffectLabels.length >= 1 && clientEffectLabels.every((label) => typeof label === 'string' && label.startsWith('dsh-assistant-message:')),
  JSON.stringify(clientEffectLabels));
const descriptor = tabs[0] || {};
check('client module id matches the package', loaded.captured.id === pkg.name);
check('client injects the sidebar service only',
  Array.isArray(loaded.mod.inject) && JSON.stringify(loaded.mod.inject) === JSON.stringify(['betterSidebar']));
check('client registers exactly one tab', tabs.length === 1);
check('tab id / order / single', descriptor.id === ids.hostName && descriptor.order === 300 && descriptor.single === true);
check('tab title is localized', typeof descriptor.title === 'function' && descriptor.title() === '\u52a9\u624b\u6d88\u606f');
setLanguage('en-US');
check('tab title follows the language', descriptor.title() === 'Assistant Message');
setLanguage('zh-CN');
check('tab description is present', typeof descriptor.description === 'function' && String(descriptor.description()).length > 0);

/* render contract with fake hooks, so the queue list can be inspected */
const slotStore = Object.create(null);
let slotIndex = 0;
const fakeHooks = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
  useState: (init) => {
    const key = slotIndex++;
    if (!(key in slotStore)) slotStore[key] = typeof init === 'function' ? init() : init;
    return [slotStore[key], (next) => { slotStore[key] = typeof next === 'function' ? next(slotStore[key]) : next; }];
  },
  useRef: (init) => ({ current: init }),
  useEffect: () => {},
};
const fake = loadClient(fakeHooks);
let Page = null;
fake.mod.apply({ effect: (fn) => fn(), betterSidebar: { registerTab: (d) => { Page = d.component; return () => {}; } } });
const calls = [];
globalThis.fetch = async (url, init) => {
  const options = init || {};
  calls.push({ url: String(url), method: options.method || 'GET', body: options.body });
  return { ok: true, json: async () => ({ ok: true, sessionId: 'sess-1', queue: slotStore[3] || [] }) };
};
const draw = () => { slotIndex = 0; return Page({ scope: { sessionId: 'sess-1' }, visible: true }); };
const collectText = (node, out = []) => {
  if (node === null || node === undefined) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((child) => collectText(child, out)); return out; }
  collectText(node.children, out);
  return out;
};
const collectNodes = (node, out = []) => {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((child) => collectNodes(child, out)); return out; }
  out.push(node);
  collectNodes(node.children || [], out);
  return out;
};
const buttonsOf = (tree) => collectNodes(tree).filter((node) => node.type === 'button');

const emptyText = collectText(draw()).join('|');
check('empty queue renders the hint', emptyText.indexOf('\u8fd8\u6ca1\u6709\u6392\u961f\u7684\u53e5\u5b50\u3002') !== -1);
slotStore[3] = [{ text: 'one', at: 1 }, { text: 'two', at: 2 }, { text: 'three', at: 3 }];
const filledText = collectText(draw()).join('|');
check('queue rows render in order',
  filledText.indexOf('one') !== -1 && filledText.indexOf('two') !== -1 && filledText.indexOf('three') !== -1);
check('queue counter renders', filledText.indexOf('\u5df2\u6392\u961f 3 \u6761') !== -1);
check('only the head is marked as next', (filledText.match(/\u4e0b\u4e00\u53e5/g) || []).length === 1);
const removeButtons = buttonsOf(draw()).filter((button) => button.props['aria-label'] === '\u79fb\u9664');
calls.length = 0;
if (removeButtons.length === 3) await removeButtons[1].props.onClick();
await new Promise((resolve) => setTimeout(resolve, 20));
const removeBody = JSON.parse((calls[0] || {}).body || '{}');
check('removing a row posts its index',
  calls.length === 1 && calls[0].method === 'POST' && calls[0].url === ids.clientRoute
  && removeBody.sessionId === 'sess-1' && removeBody.action === 'remove' && removeBody.index === 1);
const clearButton = buttonsOf(draw()).find((button) => collectText(button).join('') === '\u6e05\u7a7a');
calls.length = 0;
if (clearButton !== undefined) await clearButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 20));
const clearBody = JSON.parse((calls[0] || {}).body || '{}');
check('clearing posts a clear action',
  calls.length === 1 && calls[0].method === 'POST' && calls[0].url === ids.clientRoute
  && clearBody.sessionId === 'sess-1' && clearBody.action === 'clear');
slotStore[0] = 'queued text';
const queueButton = buttonsOf(draw()).find((button) => collectText(button).join('') === '\u52a0\u5165\u961f\u5217');
calls.length = 0;
if (queueButton !== undefined) await queueButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 20));
const posted = calls.find((call) => call.method === 'POST') || {};
check('queueing posts the session and the text',
  posted.url === ids.clientRoute && JSON.parse(posted.body || '{}').text === 'queued text');
check('the input clears after queueing', slotStore[0] === '');

/* long text truncation in preview and tooltip */
const huge = 'x'.repeat(2000);
slotStore[3] = [{ text: huge, at: 10 }];
const textSpan = collectNodes(draw()).find((node) => node.type === 'span' && typeof node.props.title === 'string');
check('long staged text preview and tooltip are bounded',
  textSpan !== undefined
  && collectText(textSpan).join('').length <= 49
  && textSpan.props.title.length <= 503);

/* adaptive polling, ETag/304, sameQueue bailout, and cleanup */
{
  const effectCleanups = [];
  const stateSlots = Object.create(null);
  const refSlots = Object.create(null);
  let stateIdx = 0;
  let refIdx = 0;
  let queueUpdateCount = 0;
  const scheduledTimers = new Set();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let nextTimerId = 1;
  globalThis.setTimeout = (fn, ms) => {
    const id = { id: nextTimerId++, fn, ms };
    scheduledTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => { scheduledTimers.delete(id); };

  const docListeners = new Map();
  const winListeners = new Map();
  const prevDoc = globalThis.document;
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (name, fn) => {
      if (!docListeners.has(name)) docListeners.set(name, new Set());
      docListeners.get(name).add(fn);
    },
    removeEventListener: (name, fn) => { docListeners.get(name)?.delete(fn); },
  };
  const effectReact = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
    useState: (init) => {
      const key = stateIdx++;
      if (!(key in stateSlots)) stateSlots[key] = typeof init === 'function' ? init() : init;
      return [stateSlots[key], (next) => {
        const prev = stateSlots[key];
        const value = typeof next === 'function' ? next(prev) : next;
        if (key === 3 && value !== prev) queueUpdateCount += 1;
        stateSlots[key] = value;
      }];
    },
    useRef: (init) => {
      const key = refIdx++;
      if (!(key in refSlots)) refSlots[key] = { current: init };
      return refSlots[key];
    },
    useEffect: (fn) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') effectCleanups.push(cleanup);
    },
  };
  const effMod = loadClient(effectReact);
  globalThis.window.addEventListener = (name, fn) => {
    if (!winListeners.has(name)) winListeners.set(name, new Set());
    winListeners.get(name).add(fn);
  };
  globalThis.window.removeEventListener = (name, fn) => { winListeners.get(name)?.delete(fn); };
  let EffPage = null;
  effMod.mod.apply({ effect: (fn) => fn(), betterSidebar: { registerTab: (d) => { EffPage = d.component; return () => {}; } } });

  let fetchCount = 0;
  let jsonCalls = 0;
  let mockStatus = 200;
  let mockQueue = [];
  let mockEtag = '"0"';
  let lastIfNoneMatch = null;
  globalThis.fetch = async (_url, init = {}) => {
    fetchCount += 1;
    lastIfNoneMatch = init.headers?.['if-none-match'] ?? null;
    return {
      status: mockStatus,
      ok: mockStatus >= 200 && mockStatus < 300,
      headers: { get: (k) => (k.toLowerCase() === 'etag' ? mockEtag : null) },
      json: async () => {
        jsonCalls += 1;
        return { ok: true, sessionId: 'sess-poll', queue: mockQueue.map((item) => ({ ...item })) };
      },
    };
  };

  const renderEff = (props) => {
    while (effectCleanups.length > 0) effectCleanups.pop()();
    stateIdx = 0;
    refIdx = 0;
    return EffPage(props);
  };

  const flush = () => new Promise((resolve) => realSetTimeout(resolve, 0));

  /* hidden tab performs zero fetches and arms zero timers */
  renderEff({ scope: { sessionId: 'sess-poll' }, visible: false });
  check('hidden sidebar tab performs no fetch and arms no poll timer',
    fetchCount === 0 && scheduledTimers.size === 0);

  /* visible tab with empty queue fetches once and arms zero poll timers */
  renderEff({ scope: { sessionId: 'sess-poll' }, visible: true });
  await flush();
  check('visible tab with empty queue fetches once and arms no poll timer',
    fetchCount === 1 && scheduledTimers.size === 0);

  /* visible tab with non-empty queue arms poll timer, sends If-None-Match, skips 304 JSON parse */
  mockQueue = [{ text: 'queued-1', at: 100 }];
  mockEtag = '"7"';
  stateSlots[3] = [{ text: 'queued-1', at: 100 }];
  queueUpdateCount = 0;
  renderEff({ scope: { sessionId: 'sess-poll' }, visible: true });
  await flush();
  check('identical queue from Host skips redundant React state update',
    queueUpdateCount === 0, `queueUpdateCount=${queueUpdateCount}`);
  check('visible tab with non-empty queue arms one poll timer',
    scheduledTimers.size === 1, `timers=${scheduledTimers.size}`);

  /* trigger scheduled poll with 304 Not Modified */
  mockStatus = 304;
  const prevJsonCalls = jsonCalls;
  const [pollTimer] = [...scheduledTimers];
  scheduledTimers.delete(pollTimer);
  pollTimer.fn();
  await flush();
  check('poll sends cached ETag via If-None-Match and skips json() on 304',
    lastIfNoneMatch === '"7"' && jsonCalls === prevJsonCalls && queueUpdateCount === 0,
    JSON.stringify({ lastIfNoneMatch, jsonCalls, prevJsonCalls, queueUpdateCount }));

  /* unmount cleanup releases all timers and listeners */
  while (effectCleanups.length > 0) effectCleanups.pop()();
  const remainingDocListeners = [...docListeners.values()].reduce((n, s) => n + s.size, 0);
  const remainingWinListeners = [...winListeners.values()].reduce((n, s) => n + s.size, 0);
  check('unmount cleans up all timers and event listeners',
    scheduledTimers.size === 0 && remainingDocListeners === 0 && remainingWinListeners === 0);

  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  globalThis.document = prevDoc;
}

/* ------------------------------------------------------------------ */
/* 4. server-side render smoke (optional)                              */
/* ------------------------------------------------------------------ */
try {
  const react = await import('react');
  const reactDomServer = await import('react-dom/server');
  const real = loadClient(react.default || react);
  let RealPage = null;
  real.mod.apply({ effect: (fn) => fn(), betterSidebar: { registerTab: (d) => { RealPage = d.component; return () => {}; } } });
  const html = reactDomServer.renderToStaticMarkup(
    (react.default || react).createElement(RealPage, { scope: { sessionId: 'sess-1' }, visible: true }),
  );
  check('page renders with real React', html.length > 0 && html.indexOf('<textarea') !== -1);
} catch (error) {
  console.log('SKIP  real React is not installed (npm i react react-dom to enable this check)');
}

/* ------------------------------------------------------------------ */
console.log('');
if (failures.length > 0) {
  console.error('FAILED: ' + failures.length + ' check(s): ' + failures.join(', '));
  process.exit(1);
}
console.log('OK  all checks passed');
