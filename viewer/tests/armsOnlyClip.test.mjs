import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { armsOnlyClip } from '../src/character.js';

const swim = new THREE.AnimationClip('Swim_Fwd_Loop', 2, [
  new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 1, 2], [0, 0, 0, 1, 0.5, 0, 0, 0.87, 0, 0, 0, 1]),
  new THREE.VectorKeyframeTrack('pelvis.position', [0, 1, 2], [0, 1, 0, 0, 1.2, 0, 0, 1, 0]),
  new THREE.QuaternionKeyframeTrack('upperarm_r.quaternion', [0, 1, 2], [0, 0, 0, 1, 0, 0.7, 0, 0.71, 0, 0, 0, 1]),
]);

test('the arms-only stroke keeps the arms moving and the hips and legs still', () => {
  const clip = armsOnlyClip(swim, 'Swim_Arms_Loop');
  assert.equal(clip.name, 'Swim_Arms_Loop');
  assert.equal(clip.duration, 2);
  const track = (n) => clip.tracks.find((t) => t.name === n);
  assert.deepEqual(Array.from(track('thigh_l.quaternion').values), [0, 0, 0, 1, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(track('pelvis.position').values), [0, 1, 0, 0, 1, 0]);
  assert.equal(track('upperarm_r.quaternion'), swim.tracks[2]); // untouched
  assert.equal(swim.tracks[0].values.length, 12); // the swim clip itself is not changed
});

test('the still legs can be held at a chosen moment of the stroke', () => {
  const clip = armsOnlyClip(swim, 'Swim_Arms_Loop', 1);
  const track = (n) => clip.tracks.find((t) => t.name === n);
  const q = Array.from(track('thigh_l.quaternion').values.slice(0, 4));
  assert.ok(Math.abs(q[0] - 0.5) < 1e-6 && Math.abs(q[3] - 0.87) < 1e-6, `thigh held at t=1, got ${q}`);
  const pelvis = Array.from(track('pelvis.position').values);
  [0, 1.2, 0, 0, 1.2, 0].forEach((v, i) => assert.ok(Math.abs(pelvis[i] - v) < 1e-6, `pelvis held at t=1, got ${pelvis}`));
});
