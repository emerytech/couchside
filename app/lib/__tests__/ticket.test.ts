import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureImageTicket, getImageTicket, mintUploadTicket, subscribeImageTickets } from '../ticket.ts';
import { PinnedSocketClosedError, PinnedTimeoutError } from '../boxTlsConn.ts';

const conn = { host: 'box.local', port: 8787, token: 'synthetic', secure: true,
  tlsPort: 8788, pinModulus: 'a'.repeat(512) };
const ticket = 'b'.repeat(32);
const reply = { status: 200, headers: {}, bodyBytes: new Uint8Array(), body: JSON.stringify({ ticket }) };

test('picker stale socket: ticket retries once using the same pinned target', async () => {
  const calls: unknown[][] = [];
  const result = await mintUploadTicket(conn, '10.1.1.89', async (...args) => {
    calls.push(args);
    if (calls.length === 1) throw new PinnedSocketClosedError();
    return reply;
  });
  assert.equal(result, ticket);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[1][0], '10.1.1.89');
  assert.equal(calls[1][1], 8788);
  assert.equal(calls[1][2], conn.pinModulus);
  assert.equal((calls[1][3] as { path: string }).path, '/api/ticket?once=1');
});

test('ticket reconnect is bounded to one retry', async () => {
  let calls = 0;
  assert.equal(await mintUploadTicket(conn, conn.host, async () => {
    calls++; throw new PinnedSocketClosedError();
  }), null);
  assert.equal(calls, 2);
});

for (const error of [Object.assign(new Error('pin mismatch'), { name: 'PinMismatchError' }),
  new PinnedTimeoutError(true), new PinnedTimeoutError(false), new Error('other failure')]) {
  test(`does not retry ${error.name}: ${error.message}`, async () => {
    let calls = 0;
    assert.equal(await mintUploadTicket(conn, conn.host, async () => { calls++; throw error; }), null);
    assert.equal(calls, 1);
  });
}
for (const response of [{ ...reply, status: 401 }, { ...reply, body: '{}' },
  { ...reply, body: 'not JSON' }, { ...reply, body: JSON.stringify({ ticket: 'bad' }) }]) {
  test(`invalid ticket reply fails without retry: ${response.status} ${response.body}`, async () => {
    let calls = 0;
    assert.equal(await mintUploadTicket(conn, conn.host, async () => { calls++; return response; }), null);
    assert.equal(calls, 1);
  });
}
test('unsecured box does not request a ticket', async () => {
  assert.equal(await mintUploadTicket({ ...conn, secure: false }, conn.host,
    async () => { assert.fail('must not connect'); }), null);
});

test('Play waits for one cover ticket and isolates the resolved host and pairing', async () => {
  const host = '192.0.2.89';
  const read = () => getImageTicket(host, conn.port, 'first');
  const seen: (string | null)[] = [];
  const unsubscribe = subscribeImageTickets(() => seen.push(read()));
  let calls = 0;
  let finish!: (value: typeof reply) => void;
  const mint = () => ensureImageTicket(conn, host, 'first', async target => {
    calls++;
    assert.equal(target, host);
    return new Promise<typeof reply>(resolve => { finish = resolve; });
  });
  try {
    mint(); mint();
    assert.equal(read(), null);
    assert.deepEqual(seen, []);
    finish(reply);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(seen, [ticket]);
    assert.equal(getImageTicket(host, conn.port, 'replacement'), null);
    assert.equal(getImageTicket(conn.host, conn.port, 'first'), null);
    assert.equal(getImageTicket(host, conn.port), null);
    mint();
    assert.equal(calls, 1);
  } finally {
    unsubscribe();
  }
  ensureImageTicket(conn, host, 'replacement', async () => reply);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getImageTicket(host, conn.port, 'replacement'), ticket);
  assert.deepEqual(seen, [ticket]);
});

test('Play can request artwork again after a failed ticket without switching PCs', async () => {
  const scope = 'refresh-test';
  let calls = 0;
  const refresh = async () => {
    ensureImageTicket(conn, conn.host, scope, async () => {
      if (++calls === 1) throw new PinnedSocketClosedError();
      return reply;
    });
    await new Promise(resolve => setImmediate(resolve));
    return getImageTicket(conn.host, conn.port, scope);
  };
  assert.equal(await refresh(), null);
  assert.equal(calls, 1);
  assert.equal(await refresh(), ticket);
  assert.equal(await refresh(), ticket);
  assert.equal(calls, 2);
});
