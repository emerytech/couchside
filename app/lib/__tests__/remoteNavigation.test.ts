import test from 'node:test';
import assert from 'node:assert/strict';
import { keepsPadSurface, remoteCircleDiameter } from '../remoteNavigation.ts';

test('remote pad fits between the corner controls and grows on wide screens', () => {
  assert.equal(remoteCircleDiameter(400, 300), 296);
  assert.equal(remoteCircleDiameter(600, 500), 320);
  assert.equal(remoteCircleDiameter(280, 400), 196);
  assert.equal(remoteCircleDiameter(400, 180), 176);
  assert.equal(remoteCircleDiameter(NaN, 0), 240);
});

test('unfolded Remote opens with buttons, including after changing modes', () => {
  assert.equal(keepsPadSurface(951, 669, 'remote', false), true);
  assert.equal(keepsPadSurface(951, 669, 'trackpad', false), false);
  assert.equal(keepsPadSurface(951, 669, 'trackpad', true), true);
  assert.equal(keepsPadSurface(951, 669, 'remote', true), true);
  assert.equal(keepsPadSurface(932, 430, 'remote', false), false);
  assert.equal(keepsPadSurface(669, 951, 'remote', true), false);
});
