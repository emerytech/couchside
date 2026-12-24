import test from 'node:test';
import assert from 'node:assert/strict';
import { keepsPadSurface, remoteJoystickDirection, remoteCircleDiameter } from '../remoteNavigation.ts';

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

test('TV joystick chooses cardinal repeat direction; resting or invalid movement sends nothing',()=>{
 assert.equal(remoteJoystickDirection(2,.5),'right');assert.equal(remoteJoystickDirection(-2,1),'left');
 assert.equal(remoteJoystickDirection(.4,-3),'up');assert.equal(remoteJoystickDirection(-.2,4),'down');
 assert.equal(remoteJoystickDirection(0,0),null);assert.equal(remoteJoystickDirection(NaN,1),null);
});

test('LG cursor utilities have a dedicated row outside the scrollable inputs', async () => {
  const { readFileSync } = await import('node:fs');
  const component = (name: string) =>
    readFileSync(new URL(`../../components/${name}.tsx`, import.meta.url), 'utf8');
  const remote = component('RemoteView');
  assert.match(remote, /styles\.sourceRow[\s\S]+<\/ScrollView>[\s\S]+<AirMouseControls\s+quickClick/);
  assert.doesNotMatch(remote, /<AirMouseControls[^>]*\bfloating\b/);
  const air = component('AirMouseControls');
  const dock = air.slice(air.indexOf('if (props.quickClick)'), air.indexOf('return <View pointerEvents="box-none"'));
  assert.match(dock, /toggleOn && <Pressable[\s\S]+Click TV cursor[\s\S]+onPress=\{clickPointer\}[\s\S]+\{launcher\}/);
  assert.doesNotMatch(dock, /position:.*absolute/);
});
