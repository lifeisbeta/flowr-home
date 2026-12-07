import test from 'node:test';
import assert from 'node:assert/strict';
import { intensityToSpeed, speedToIntensity, currentState, fillPercent, tileName } from '../lib/mapping.js';

test('intensity round-trips through the speed slider', () => {
  for (const i of ['low', 'medium', 'high', 'max']) assert.equal(speedToIntensity(intensityToSpeed(i)), i);
  assert.equal(speedToIntensity(10), 'low');
  assert.equal(speedToIntensity(26), 'medium');
  assert.equal(speedToIntensity(60), 'high');
  assert.equal(speedToIntensity(99), 'max');
});

test('purifier state follows Flowr', () => {
  const base = { enabled: true, away: false, online: true, heating: true };
  assert.equal(currentState(base), 2);
  assert.equal(currentState({ ...base, heating: false }), 1);
  assert.equal(currentState({ ...base, enabled: false }), 0);
  assert.equal(currentState({ ...base, away: true }), 0);
  assert.equal(currentState({ ...base, online: false }), 0);
});

test('fill and names', () => {
  assert.equal(fillPercent({ fill: 0.834 }), 83);
  assert.equal(fillPercent({ fill: 2 }), 100);
  assert.equal(tileName({ name: 'Living Room', scent: '' }), 'Living Room');
  assert.equal(tileName({ name: 'Living Room', scent: 'Mahogany Teakwood' }), 'Mahogany Teakwood');
});
