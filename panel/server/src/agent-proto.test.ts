import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encodeFrame, FrameDecoder, MAX_HEAD, type Frame } from './agent-proto.js';

test('任意切分的数据流都能还原出原来的帧', () => {
  const frames = [
    { head: { id: 1, ok: true, consumed: true }, payload: Buffer.alloc(0) },
    { head: { id: 2, ok: false, code: 'no_focus', error: '应用窗口没有键盘焦点' }, payload: Buffer.alloc(0) },
    { head: { id: 3, ok: true }, payload: randomBytes(1) },
    { head: { id: 4, ok: true, note: '中文😀' }, payload: randomBytes(300_000) },
  ];
  const wire = Buffer.concat(frames.map((f) => encodeFrame(f.head, f.payload)));
  for (const maxChunk of [1, 3, 7, 8, 9, 64, 4096, 65536, wire.length]) {
    const d = new FrameDecoder();
    const got: Frame[] = [];
    for (let i = 0; i < wire.length; ) {
      const n = Math.max(1, Math.floor(Math.random() * maxChunk) + 1);
      got.push(...d.push(wire.subarray(i, i + n)));
      i += n;
    }
    assert.equal(got.length, frames.length, `块大小 ≤${maxChunk}`);
    got.forEach((g, i) => {
      assert.deepEqual(g.head, frames[i].head);
      assert.ok(g.payload.equals(frames[i].payload));
    });
  }
});

test('大载荷按 64KB 分段到达：一次拼接，不随段数平方增长', () => {
  const payload = randomBytes(32 << 20);
  const wire = encodeFrame({ id: 9, ok: true }, payload);
  const d = new FrameDecoder();
  const t0 = Date.now();
  const got: Frame[] = [];
  for (let i = 0; i < wire.length; i += 65536) got.push(...d.push(wire.subarray(i, i + 65536)));
  assert.equal(got.length, 1);
  assert.ok(got[0].payload.equals(payload));
  assert.ok(Date.now() - t0 < 5000, `用时 ${Date.now() - t0}ms`);
});

test('不合法的帧直接报错', () => {
  const zeroHead = Buffer.alloc(8);
  assert.throws(() => new FrameDecoder().push(zeroHead), /不合法的帧/);
  const hugeHead = Buffer.alloc(8);
  hugeHead.writeUInt32BE(MAX_HEAD + 1, 0);
  assert.throws(() => new FrameDecoder().push(hugeHead), /不合法的帧/);
  const badJson = Buffer.concat([Buffer.from([0, 0, 0, 3, 0, 0, 0, 0]), Buffer.from('{x}')]);
  assert.throws(() => new FrameDecoder().push(badJson), /JSON/);
});
