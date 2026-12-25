import test from 'node:test';
import assert from 'node:assert/strict';
import { airMousePlacement } from '../airMousePlacement.ts';
import { GAME_PAD_IDS } from '../gamePadCatalog.ts';
import { gamePresetLayout, padLayout, rectsIntersect, stardewLayout, vampireLayout } from '../padLayout.ts';
import {
  advancePreview, canPreviewPad, padPreviewFormat, padPreviewPlacement, previewStalled, previewWithoutDecoder, PREVIEW_START_MS, PREVIEW_STALL_MS,
} from '../padStreamPreview.ts';

const pc = { host: 'gaming.local', port: 8787, lastIp: '192.168.1.12', token: 'fixture-only' };
const caps = { desktop: true, gamepad: true, screenstream: true, screenstream_h264: true };

test('only a focused, healthy landscape Pad holder can start or keep watching', () => {
  const live = { mode: 'gamepad', immersiveLive: true, landscape: true, controllerAvailable: true,
    status: 'connected', stale: false, inputBlocked: null, controlReq: null, dev: 'Microsoft X-Box 360 pad' } as const;
  assert.equal(canPreviewPad(live), true);
  for (const change of [
    { immersiveLive: false }, { landscape: false }, { mode: 'move' }, { mode: 'remote' },
    { controllerAvailable: false }, { stale: true }, { inputBlocked: 'Locked' }, { controlReq: 'Other phone' },
    { dev: null }, { dev: 'keyboard only' }, { dev: 'mock' },
    { status: 'closed' }, { status: 'error' }, { status: 'replaced' }, { status: 'connecting' },
    { status: 'waiting' }, { status: 'released' },
  ] as const) assert.equal(canPreviewPad({ ...live, ...change }), false, JSON.stringify(change));
});

test('the live controller, portal and desktop are required, including after a mode change', () => {
  assert.equal(padPreviewFormat(pc, pc.host), null);
  for (const key of ['desktop', 'gamepad', 'screenstream']) {
    for (const value of [undefined, false, 'true']) {
      assert.equal(padPreviewFormat(pc, pc.host, { ...caps, [key]: value }), null);
    }
  }
  assert.equal(padPreviewFormat(pc, pc.host, caps), 'H.264');
  assert.equal(padPreviewFormat(pc, pc.lastIp, { ...caps, screenstream_h264: false }), 'MJPEG');
});

test('pinned sessions stay on the encrypted client even when H.264 is available', () => {
  const pinned = { ...pc, secure: true, tlsPort: 8788, pinModulus: 'a'.repeat(64) };
  assert.equal(padPreviewFormat(pinned, pc.host, caps), 'MJPEG');
  assert.equal(padPreviewFormat({ ...pinned, secure: false }, pc.host, caps), null);
  assert.equal(padPreviewFormat({ ...pinned, pinModulus: undefined }, pc.host, caps), null);
  assert.equal(padPreviewFormat({ ...pinned, tlsPort: undefined }, pc.host, caps), null);
  assert.equal(padPreviewFormat({ ...pc, fp: 'a'.repeat(64) }, pc.host, caps), null);
});

test('never send video credentials to a different PC, a demo host or a non-LAN address', () => {
  assert.equal(padPreviewFormat(pc, 'other.local', caps), null);
  assert.equal(padPreviewFormat(pc, '192.168.1.13', caps), null);
  for (const host of ['', 'example.org', '127.0.0.1', '8.8.8.8', 'gaming.local/other', '192.168.1.2@other']) {
    assert.equal(padPreviewFormat({ ...pc, host }, host, caps), null);
  }
  assert.equal(padPreviewFormat({ ...pc, token: '' }, pc.host, caps), null);
  assert.equal(padPreviewFormat({ ...pc, port: 0 }, pc.host, caps), null);
});

test('one confirmation starts one preview, and late events cannot start or stop another attempt', () => {
  const confirm = { scope: {}, phase: 'confirm' } as const;
  assert.equal(advancePreview(null, confirm), null, 'cancel / blur before approval');
  const live = advancePreview(confirm, confirm);
  assert.ok(live && live.phase === 'watching');
  assert.equal(advancePreview(live, confirm), live, 'double tap');
  const failed = advancePreview(live, live);
  assert.ok(failed && failed.phase === 'failed');
  assert.equal(advancePreview(failed, live), failed, 'two decoder errors');
  assert.equal(advancePreview(failed, failed), null);
  const retry = { ...live };
  assert.equal(advancePreview(retry, live), retry, 'late error from the first decoder');
});

test('missing WebCodecs switches only the current live attempt to MJPEG once', () => {
  const confirm = { scope: {}, phase: 'confirm' } as const;
  assert.equal(previewWithoutDecoder(confirm, confirm), confirm);
  const live = advancePreview(confirm, confirm)!;
  const jpeg = previewWithoutDecoder(live, live)!;
  assert.equal(jpeg.phase, 'watching');
  assert.equal(jpeg.useJpeg, true);
  assert.equal(previewWithoutDecoder(jpeg, jpeg), jpeg);
  assert.equal(advancePreview(jpeg, live), jpeg, 'late H.264 error');
  assert.equal(previewWithoutDecoder(null, live), null, 'stopped');
  const retry = { ...live };
  assert.equal(previewWithoutDecoder(retry, live), retry, 'late error from a previous attempt');
  const failed = advancePreview(live, live)!;
  assert.equal(previewWithoutDecoder(failed, live), failed, 'no retry on denial');
});

test('the portal can wait for approval but a black or frozen stream is bounded', () => {
  assert.equal(previewStalled(0, null, PREVIEW_START_MS - 1), false);
  assert.equal(previewStalled(0, null, PREVIEW_START_MS), true);
  assert.equal(previewStalled(0, 5000, 5000 + PREVIEW_STALL_MS - 1), false);
  assert.equal(previewStalled(0, 5000, 5000 + PREVIEW_STALL_MS), true);
});

test('Screen and Stop stay clear of all Pad and Air targets across presets, handedness and notches', () => {
  for (const [width, height, side, bottom] of [[579,326,0,0], [844,390,47,21], [956,440,62,21], [1194,834,0,20]]) {
    for (const left of [0,side]) {
      const win = { width, height }, safe = { top: 0, bottom, left, right: side - left };
      const layouts = [padLayout(win, safe), stardewLayout(win, safe, 'standard'),
        stardewLayout(win, safe, 'larger'), vampireLayout(win, safe, 'left'), vampireLayout(win, safe, 'right'),
        ...GAME_PAD_IDS.flatMap(id => [gamePresetLayout(win, safe, id, 'left'), gamePresetLayout(win, safe, id, 'right')])];
      for (const layout of layouts) {
        if (!layout.ok) { assert.equal(padPreviewPlacement(layout, null), null); continue; }
        const hits = layout.nodes.map(n => n.hit);
        const air = airMousePlacement(layout.play, hits);
        const screen = padPreviewPlacement(layout, air);
        assert.ok(screen, `${width}x${height}`);
        assert.ok(screen.w >= 44 && screen.h >= 44);
        if (air) hits.push(air);
        assert.ok(hits.every(r => !rectsIntersect(r, screen)));
      }
    }
  }
});
