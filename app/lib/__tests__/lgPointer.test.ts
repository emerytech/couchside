import test from 'node:test';
import assert from 'node:assert/strict';
import { WebosSession, type ByteSocket } from '../tvdirect/webos.ts';
import { POINTER_CLICK_FRAME, WEBOS_POINTER_URI } from '../tvdirect/webosproto.ts';
import { encodeText, frameText, makeDecoder } from '../tvdirect/ws.ts';

function fixture() {
  const sockets: Array<ByteSocket & { writes: number; closed: boolean; disconnect(): void }> = [];
  let respond = false;
  const session = new WebosSession('tv.local', {
    crypto: { randomBytes: n => new Uint8Array(n) },
    rawConnect: () => async () => {
      let data!: (b: Uint8Array) => void, disconnect!: () => void;
      const socket = {
        writes: 0, closed: false,
        onData(cb: typeof data) { data = cb; },
        onClose(cb: typeof disconnect) { disconnect = cb; },
        disconnect() { disconnect(); },
        close() { this.closed = true; },
        write() {
          if (++this.writes === 1 && respond) data(new TextEncoder().encode('HTTP/1.1 101 Switching Protocols\r\n\r\n'));
        },
      };
      sockets.push(socket);
      return socket;
    },
  });
  Object.assign(session, { pointerPath: '/pointer', request: async () => ({payload:{socketPath:'/pointer'}}) });
  return {session, sockets, respond() { respond = true; }};
}

for (const reason of ['timeout', 'stop']) {
  test('stalled LG upgrade settles on ' + reason + ' and the next click reconnects', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const f = fixture();
    const pending = f.session.clickPointer(() => true);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.sockets[0].writes, 1);
    if (reason === 'timeout') t.mock.timers.tick(6001);
    else f.session.stopPointer();
    assert.equal((await pending).ok, false);
    assert.ok(f.sockets[0].closed);
    f.respond();
    assert.ok((await f.session.clickPointer(() => true)).ok);
    f.sockets[1].disconnect();
    assert.ok((await f.session.clickPointer(() => true)).ok);
    assert.equal(f.sockets[2].writes, 2);
    f.session.close();
  });
}

test('stop during TLS dial closes a late socket without writing', async () => {
  let finish!: (socket: ByteSocket) => void;
  const session = new WebosSession('tv.local', {
    crypto: { randomBytes: n => new Uint8Array(n) },
    rawConnect: () => () => new Promise(resolve => { finish = resolve; }),
  });
  Object.assign(session, {pointerPath:'/pointer'});
  const pending = session.clickPointer(() => true);
  session.stopPointer();
  assert.equal((await pending).ok, false);
  let closed = false;
  finish({write(){assert.fail();},onData(){},onClose(){},close(){closed=true;}});
  await Promise.resolve();
  assert.ok(closed);
});

test('stop while discovering the pointer path does not wait for or use the reply', async () => {
  const f = fixture();
  let finish!: (r: unknown) => void;
  Object.assign(f.session, {pointerPath:null, request:() => new Promise(resolve => { finish = resolve; })});
  const pending = f.session.clickPointer(() => true);
  f.session.stopPointer();
  assert.equal((await pending).ok, false);
  finish({payload:{socketPath:'/late'}});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.sockets.length, 0);
});

// A real SSAP exchange over fake byte sockets. Delay the register reply so a
// second input can arrive between the HTTP upgrade and the TV's acceptance.
function tvSocket() {
  let receive!: (b: Uint8Array) => void;
  const decoder = makeDecoder();
  const frames: string[] = [];
  return {
    closed: false, writes: 0, frames,
    onData(cb: typeof receive) { receive = cb; },
    onClose() {},
    close() { this.closed = true; },
    write(bytes: Uint8Array) {
      if (++this.writes === 1) {
        receive(new TextEncoder().encode('HTTP/1.1 101 Switching Protocols\r\n\r\n'));
      } else {
        frames.push(...decoder.push(bytes).map(frameText));
      }
    },
    reply(index: number, type: string, payload = {}) {
      const { id } = JSON.parse(frames[index]);
      receive(encodeText(JSON.stringify({ id, type, payload }), new Uint8Array(4)));
    },
  };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function pairedSession(dial: () => Promise<ByteSocket>) {
  return new WebosSession('tv.local', {
    crypto: { randomBytes: n => new Uint8Array(n) },
    rawConnect: () => dial,
  }, { clientKey: 'fixture' });
}

test('removing the TV during the first control dial retires the late socket before upgrade', async () => {
  let finish!: (socket: ByteSocket) => void;
  const session = pairedSession(() => new Promise(resolve => { finish = resolve; }));
  const click = session.clickPointer(() => true);
  session.close();
  assert.equal((await click).ok, false);
  const late = tvSocket();
  finish(late);
  await flush();
  assert.ok(late.closed);
  assert.equal(late.writes, 0);
});

test('pointer retry and volume share pending registration and send only live commands', async t => {
  const sockets = [tvSocket(), tvSocket()];
  let dials = 0;
  const session = pairedSession(async () => sockets[dials++]);
  t.after(() => session.close());
  const [control, pointer] = sockets;
  const move = session.movePointer(5, 8, () => true);
  await flush();
  assert.equal(JSON.parse(control.frames[0]).type, 'register');
  session.stopPointer();
  assert.equal((await move).ok, false);
  const click = session.clickPointer(() => true);
  const volume = session.op('volume_up');
  await flush();
  assert.equal(dials, 1);
  assert.equal(control.frames.length, 1);
  control.reply(0, 'registered');
  await flush();
  const uris = control.frames.slice(1).map(frame => JSON.parse(frame).uri);
  assert.deepEqual(uris.sort(), [WEBOS_POINTER_URI, 'ssap://audio/volumeUp'].sort());
  for (const i of [1, 2]) control.reply(i, 'response', { socketPath: '/pointer' });
  assert.ok((await volume).ok);
  assert.ok((await click).ok);
  assert.deepEqual(pointer.frames, [POINTER_CLICK_FRAME]);
  assert.equal(control.closed, false);
});

test('registration refused after pointer stop is discarded before the next TV command', async t => {
  const first = tvSocket(), retry = tvSocket();
  const sockets = [first, retry];
  const session = pairedSession(async () => sockets.shift()!);
  t.after(() => session.close());
  const click = session.clickPointer(() => true);
  await flush();
  session.stopPointer();
  await click;
  first.reply(0, 'error');
  await flush();
  assert.ok(first.closed);
  const volume = session.op('volume_down');
  await flush();
  assert.equal(JSON.parse(retry.frames[0]).type, 'register');
  retry.reply(0, 'registered');
  await flush();
  assert.equal(JSON.parse(retry.frames[1]).uri, 'ssap://audio/volumeDown');
  retry.reply(1, 'response');
  assert.ok((await volume).ok);
});

test('a failed command from a closed registration cannot tear down its replacement', async t => {
  const first = tvSocket(), retry = tvSocket();
  const sockets = [first, retry];
  const session = pairedSession(async () => sockets.shift()!);
  t.after(() => session.close());
  const old = session.op('volume_up');
  await flush();
  session.close();
  const fresh = session.op('volume_down');
  await flush();
  assert.ok(first.closed);
  assert.equal((await old).ok, false);
  assert.equal(retry.closed, false);
  retry.reply(0, 'registered');
  await flush();
  assert.equal(JSON.parse(retry.frames[1]).uri, 'ssap://audio/volumeDown');
  retry.reply(1, 'response');
  assert.ok((await fresh).ok);
});

test('first pairing waits beyond the upgrade timeout for TV acceptance and returns the new key', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = tvSocket();
  const session = new WebosSession('tv.local', {
    crypto: { randomBytes: n => new Uint8Array(n) },
    rawConnect: () => async () => socket,
  });
  const pending = session.pair();
  await flush();
  t.mock.timers.tick(30000);
  assert.equal(JSON.parse(socket.frames[0]).payload['client-key'], undefined);
  socket.reply(0, 'registered', { 'client-key': 'paired' });
  assert.equal((await pending).clientKey, 'paired');
  session.close();
  assert.ok(socket.closed);
});
