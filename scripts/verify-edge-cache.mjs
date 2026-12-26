import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

// Edge 122 can remain open after --dump-dom. Wait for the local page itself,
// then close just the browser started with this previously unused directory.
async function withEdge(edge, folder, url, ready, test) {
  mkdirSync(dirname(folder), {recursive:true});
  mkdirSync(folder);
  const child = spawn(edge, [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-sync', '--user-data-dir=' + folder, '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', 'about:blank',
  ], {windowsHide:true, stdio:'ignore'});
  const exit = once(child, 'exit');
  const signal = AbortSignal.timeout(120000);
  let socket;
  try {
    const endpoint = join(folder, 'DevToolsActivePort');
    while (!existsSync(endpoint)) {
      assert.equal(child.exitCode, null, 'Edge closed during startup');
      await delay(250, undefined, {signal});
    }
    const [port, path] = readFileSync(endpoint, 'utf8').trim().split(/\r?\n/);
    assert.match(port, /^\d+$/);
    assert.match(path, /^\/devtools\/browser\/[0-9a-f-]+$/i);
    socket = new WebSocket('ws://127.0.0.1:' + port + path);
    await once(socket, 'open', {signal});
    socket.send(JSON.stringify({id:1, method:'Target.createTarget', params:{url}}));
    await Promise.race([ready, once(signal, 'abort').then(() => signal.throwIfAborted()),
      exit.then(() => assert.fail('Edge exited before serving the local page'))]);
    await test();
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({id:2, method:'Browser.close'}));
      await Promise.race([exit, delay(30000, undefined, {ref:false})]);
      socket.close();
    }
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const [code] = await exit;
    assert.equal(code, 0, 'Edge did not shut down cleanly');
  }
}

// Run only with the fresh LOCALAPPDATA created by verify-windows.ps1 -EdgeCache.
export async function verifyEdgeCache(data) {
  const local = process.env.LOCALAPPDATA;
  assert.match(local, /\\focused-[0-9a-f]{32}\\local$/i);
  assert.equal(process.env.APPDATA, join(dirname(local), 'roaming'));
  assert.equal((await data('game_processes')).low_integrity, false, 'Requires a standard Windows account');
  const running = async () => (await data('processes')).some(p => p.name.toLowerCase() === 'msedge.exe');
  assert.equal(await running(), false, 'Use a test desktop without existing Edge processes');
  const edge = ['ProgramFiles(x86)', 'ProgramFiles'].filter(key => process.env[key])
    .map(key => join(process.env[key], 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);
  assert.ok(edge, 'Microsoft Edge is required');
  const userData = join(local, 'Microsoft', 'Edge', 'User Data');
  const profile = join(userData, 'Default');
  const cache = join(profile, 'Cache', 'Cache_Data');
  const marker = randomUUID();
  const payload = 'fetch("/ready/' + marker + '");/*' + marker.repeat(8192) + '*/';
  const loaded = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.url === '/fixture.js') {
      res.writeHead(200, {'Content-Type':'text/javascript', 'Cache-Control':'public, max-age=604800', 'Content-Length':payload.length});
      res.end(payload);
    } else if (req.url === '/') {
      res.writeHead(200, {'Content-Type':'text/html', 'Cache-Control':'no-store', 'Set-Cookie':'fixture=1; Max-Age=3600'});
      res.end('<!doctype html><title>Loading</title><script src="/fixture.js"></script>');
    } else if (req.url === '/ready/' + marker) {
      res.writeHead(204).end();
      loaded.resolve();
    } else if (req.url === '/hold') {
      res.end('Second Edge profile');
      hold.resolve();
    } else {
      res.writeHead(404).end();
    }
  });
  const scan = () => data('scan', {group:'browser_cache'});
  const isolate = async path => {
    const batch = await scan();
    assert.deepEqual(batch.files.map(f => [f.source, f.path]), [['Microsoft Edge', path]]);
    const result = await data('clean', {batch:batch.batch, ids:[batch.files[0].id], confirmed:true, mode:'quarantine'});
    return result.results[0];
  };
  const visit = async (folder, route, ready, test) => {
    await withEdge(edge, folder, 'http://127.0.0.1:' + server.address().port + route, ready, test);
    for (let i = 0; i < 40 && await running(); i++) await delay(500);
    assert.equal(await running(), false, 'Edge must have exited before accessing its test files');
  };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await visit(userData, '/', loaded.promise, async () => {
      console.log('PASS real Edge loaded the unique local script');
      await delay(2000); // Let pending cache writes reach the disk before closing.
    });
    const files = readdirSync(cache, {withFileTypes:true}).filter(d => d.isFile()).map(d => join(cache, d.name));
    const matches = files.filter(path => readFileSync(path).includes(payload));
    assert.equal(matches.length, 1, 'Expected one real disk cache entry with the entire local script');
    const [path] = matches;
    const digest = hash(path);
    const protectedFiles = [
      ...files.filter(file => file !== path), join(profile, 'Network', 'Cookies'), join(profile, 'Preferences'),
      ...['Login Data', 'History'].map(name => join(profile, name)).filter(existsSync),
    ];
    assert.ok(protectedFiles.includes(join(cache, 'index')));
    const before = protectedFiles.map(hash);
    assert.deepEqual((await scan()).files, [], 'Fresh Edge files must not be offered for cleanup');
    utimesSync(path, new Date(), new Date(Date.now() - 72 * 3600_000));
    console.log('PASS fresh Edge cache excluded, selected only the local response by content', digest);

    // Keep a second, independent Edge profile open without touching the first one.
    await visit(join(local, 'second-profile'), '/hold', hold.promise, async () => {
      const blocked = await isolate(path);
      assert.equal(blocked.status, '跳过');
      assert.match(blocked.message, /Microsoft Edge 正在运行/);
    });
    assert.equal(hash(path), digest);
    assert.deepEqual(await data('quarantine_list'), []);
    console.log('PASS real Edge process prevented cache isolation across profiles');

    const moved = await isolate(path);
    assert.equal(moved.status, '成功', moved.message);
    assert.equal(existsSync(path), false);
    const saved = await data('quarantine_list');
    assert.equal(saved.length, 1);
    assert.ok(saved[0].available && saved[0].original === path);
    assert.deepEqual(protectedFiles.map(hash), before);
    await data('quarantine_manage', {id:saved[0].id, purge:false, confirmed:true});
    assert.equal(hash(path), digest);
    assert.deepEqual(await data('quarantine_list'), []);
    assert.deepEqual(protectedFiles.map(hash), before);
    console.log('PASS Edge cache quarantine and restore verified by SHA-256 with', before.length, 'protected files unchanged');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
