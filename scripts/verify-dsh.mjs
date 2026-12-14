#!/usr/bin/env node
/**
 * Optional contract smoke test against a locally installed DSH 0.3.0-rc.2.
 *
 * Unlike scripts/verify.mjs (which is dependency-free), this loads the real
 * Cordis, Connection and compatibility code from the installed DSH bundle.
 * It never reads or writes a profile. Run it with DSH's Electron runtime so
 * the app.asar is readable:
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/verify-dsh.mjs
 *
 * Use --dsh-packages <dir> or DSH_PACKAGES_DIR to name the @deepseek-ai
 * directory when the executable path does not reveal it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const failures = [];
const check = (name, ok, detail) => {
  console.log((ok === true ? 'PASS  ' : 'FAIL  ') + name + (ok === true || !detail ? '' : ' :: ' + detail));
  if (ok !== true) failures.push(name);
};

function packagesFromArgs() {
  const i = process.argv.indexOf('--dsh-packages');
  if (i !== -1 && process.argv[i + 1]) return resolve(process.argv[i + 1]);
  const arg = process.argv.find((value) => value.startsWith('--dsh-packages='));
  return arg ? resolve(arg.slice('--dsh-packages='.length)) : undefined;
}
const candidates = [];
const fromArgs = packagesFromArgs();
if (fromArgs) candidates.push(fromArgs);
if (process.env.DSH_PACKAGES_DIR) candidates.push(resolve(process.env.DSH_PACKAGES_DIR));
for (const executable of [process.execPath, process.env.DSH_NODE_EXECUTABLE]) {
  if (!executable) continue;
  // Packaged DSH layout: <install>/DeepSeek Harness.exe + resources/app.asar/dsh.
  candidates.push(join(dirname(executable), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'));
}
if (process.resourcesPath) candidates.push(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'));
const dshPackages = candidates.find((dir) => existsSync(join(dir, 'cordis', 'package.json')));
if (dshPackages === undefined) {
  console.error('SKIP  DSH packages not found. Pass --dsh-packages <.../@deepseek-ai> and run under ELECTRON_RUN_AS_NODE=1.');
  process.exit(2);
}
console.log('DSH packages: ' + dshPackages);
const load = (name, entry = 'lib/index.js') => import(pathToFileURL(join(dshPackages, name, entry)).href);

/* 1. The installed runtime version and plugin compatibility gate. */
const appBoot = await load('dsh-app-boot');
const runtimeVersion = appBoot.getDshRuntimeVersion();
check('running installed DSH is 0.3.0-rc.2', runtimeVersion === '0.3.0-rc.2', runtimeVersion);
check('manifest has no engines.dsh / dsh peer requirement',
  pkg.engines === undefined && pkg.peerDependencies === undefined,
  JSON.stringify({ engines: pkg.engines, peerDependencies: pkg.peerDependencies }));
check('no DSH requirement rejects 0.3.0-rc.2',
  appBoot.evaluatePluginCompatibility(pkg, {}, runtimeVersion) === undefined,
  JSON.stringify(appBoot.evaluatePluginCompatibility(pkg, {}, runtimeVersion)));
const clientManifest = pkg.dsh && pkg.dsh.client;
check('dsh.client declares a web entry with valid field types',
  clientManifest !== undefined && clientManifest.platform === 'web'
  && typeof clientManifest.immediately === 'boolean'
  && Array.isArray(clientManifest.inject) && clientManifest.inject.every((item) => typeof item === 'string'),
  JSON.stringify(clientManifest));
check('every dsh.client inject row resolves to an installed package',
  Array.isArray(clientManifest?.inject) && clientManifest.inject.every((name) => existsSync(join(dirname(dshPackages), name, 'package.json'))),
  JSON.stringify(clientManifest?.inject));

/* 2. Load the real Cordis + Connection services and our Host plugin. */
const { Context, Service } = await load('cordis');
const connectionPlugin = await load('dsh-client-connection');
const host = await import(pathToFileURL(join(root, 'index.js')).href);
const ctx = new Context();
let currentAgent = { id: 'dsh-contract-verifier' };
class AgentsStub extends Service {
  constructor(owner) { super(owner, 'agents'); }
  currentInitiator() { return currentAgent; }
}
await ctx.plugin(connectionPlugin);
await ctx.plugin(AgentsStub);
const hostFiber = ctx.plugin(host);
await hostFiber;
const handler = ctx.connection.createSharedFetchHandler('/api');
const peer = ctx.connection.browserPeer;
const routePath = '/api/local/assistant-message/pending';
const owner = ctx.connection;
const routes = owner.fetchRoutes;
const registered = routes && typeof routes.get === 'function' ? routes.get(routePath) : undefined;
check('real Connection holds the exact staging route',
  registered !== undefined,
  routes ? JSON.stringify([...routes.keys()]) : 'fetchRoutes unavailable');
check('the route uses only ConnectionFetchMethod values',
  registered !== undefined && JSON.stringify([...registered.methods]) === JSON.stringify(['GET', 'HEAD', 'POST']),
  registered ? JSON.stringify([...registered.methods]) : 'no route');
const base = 'http://localhost' + routePath;
const request = async (method, body) => {
  const url = method === 'GET' ? base + '?sessionId=' + encodeURIComponent(currentAgent.id) : base;
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  return handler.fetch(new Request(url, init), peer);
};
const jsonOf = async (method, body) => {
  const response = await request(method, body);
  return { status: response.status, body: await response.json() };
};
const session = currentAgent.id;
let reply = await jsonOf('GET');
check('real GET reads an empty Session queue', reply.status === 200 && reply.body.ok === true && reply.body.queue.length === 0, JSON.stringify(reply));
for (const text of ['one', 'two', 'three']) {
  reply = await jsonOf('POST', { sessionId: session, text });
}
check('real POST stages in FIFO order', JSON.stringify(reply.body.queue.map((item) => item.text)) === JSON.stringify(['one', 'two', 'three']), JSON.stringify(reply));
reply = await jsonOf('POST', { sessionId: session, action: 'remove', index: 1 });
check('real POST remove uses an index', JSON.stringify(reply.body.queue.map((item) => item.text)) === JSON.stringify(['one', 'three']), JSON.stringify(reply));
reply = await jsonOf('POST', { sessionId: session, action: 'remove' });
check('real POST remove rejects a missing index without changing the queue', reply.status === 400 && JSON.stringify(reply.body) === JSON.stringify({ ok: false, reason: 'bad-index' }), JSON.stringify(reply));
reply = await jsonOf('POST', { sessionId: session, action: 'clear' });
check('real POST clear empties the queue', reply.body.ok === true && reply.body.queue.length === 0, JSON.stringify(reply));
reply = await jsonOf('POST', { sessionId: session, text: 'answer from the queue' });
const turnStart = Date.now();
ctx.emit('session/event', { id: session }, { type: 'turn/start', time: turnStart, data: { turn: 1 } });
let providerCalls = 0;
const provider = async function* () {
  providerCalls += 1;
  yield { type: 'finish', reason: { kind: 'stop' } };
};
const chunks = [];
for await (const chunk of ctx.waterfall('llm/stream', { sessionId: session }, provider)) chunks.push(chunk);
check('real Cordis llm/stream waterfall replaces the main call without a provider',
  providerCalls === 0 && chunks.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'answer from the queue'),
  JSON.stringify({ providerCalls, chunks }));
check('synthetic stream has the assembler block-start/text-delta/block-end/finish shape',
  JSON.stringify(chunks) === JSON.stringify([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'answer from the queue' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'answer from the queue' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]), JSON.stringify(chunks));
let retryChunks = 0;
for await (const chunk of ctx.waterfall('llm/stream', { sessionId: session }, provider)) retryChunks += chunk.type === 'finish' ? 1 : 0;
check('a retry in the same turn reaches the provider', providerCalls === 1 && retryChunks === 1, JSON.stringify({ providerCalls, retryChunks }));
reply = await jsonOf('GET');
check('the real route sees the consumed queue', reply.status === 200 && reply.body.queue.length === 0, JSON.stringify(reply));
await hostFiber.dispose();
const afterDispose = await request('GET');
check('host disposal removes the route from real Connection', afterDispose.status === 404, String(afterDispose.status));
await ctx.fiber.dispose();

console.log('');
if (failures.length > 0) {
  console.error('FAILED: ' + failures.length + ' check(s): ' + failures.join(', '));
  process.exit(1);
}
console.log('OK  all DSH 0.3.0-rc.2 contract checks passed');
