import test from 'node:test';
import assert from 'node:assert/strict';
import { WebosSession, type ByteSocket } from '../tvdirect/webos.ts';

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
