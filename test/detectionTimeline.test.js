const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../public/js/detectionTimeline');

const SIZE = { imageWidth: 100, imageHeight: 100 };
const gunAt = (x, confidence = 0.8) => ({
  objectClass: 'Weapon: Gun',
  confidence,
  boundingBox: { x, y: 50, width: 10, height: 10 },
});
const frame = (...detections) => ({ detections, ...SIZE });
const clip = () => create({ duration: 10, stepS: 1 / 12 });
const near = (actual, expected, tolerance = 0.002) => assert.ok(
  Math.abs(actual - expected) <= tolerance,
  `${actual} is not close to ${expected}`,
);

test('a box between two results sits between their positions', () => {
  const timeline = clip();
  timeline.add(1, frame(gunAt(20)));
  timeline.add(1.4, frame(gunAt(28)));
  const [box] = timeline.sample(1.1);
  near(box.current.x + box.current.width / 2, 0.22);
});

test('steady movement is not delayed by smoothing', () => {
  const timeline = clip();
  for (let i = 0; i <= 24; i += 1) timeline.add(i / 12, frame(gunAt(20 + i)));
  const [box] = timeline.sample(1);
  near(box.current.x + box.current.width / 2, 0.32);
  const [edge] = timeline.sample(2);
  near(edge.current.x + edge.current.width / 2, 0.44);
});

test('results may arrive in any order', () => {
  const timeline = clip();
  [2, 0, 1].forEach((t) => timeline.add(t, frame(gunAt(20 + t))));
  assert.deepEqual([0, 1, 2].map((i) => timeline.keyframe(i).t), [0, 1, 2]);
  assert.equal(timeline.keyframeIndexAt(1.5), 1);
  assert.equal(timeline.keyframeIndexAt(-1), -1);
});

test('one missed result does not blink the box out', () => {
  const timeline = clip();
  timeline.add(1, frame(gunAt(20)));
  timeline.add(1.1, frame());
  timeline.add(1.2, frame(gunAt(22)));
  const boxes = timeline.sample(1.1);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].alpha, 1);
});

test('a box is gone once the object has left', () => {
  const timeline = clip();
  timeline.add(1, frame(gunAt(20)));
  for (let i = 1; i <= 12; i += 1) timeline.add(1 + i / 12, frame());
  assert.equal(timeline.sample(1.5).length, 0);
});

test('two objects of one class keep their own boxes', () => {
  const timeline = clip();
  timeline.add(1, frame(gunAt(20), gunAt(70)));
  timeline.add(1.1, frame(gunAt(71), gunAt(21)));
  const centers = timeline.sample(1.05).map((b) => b.current.x + b.current.width / 2).sort();
  assert.equal(centers.length, 2);
  near(centers[0], 0.205);
  near(centers[1], 0.705);
});

test('analysis covers the clip coarsely first, then every slot once', () => {
  const timeline = clip();
  const claimed = [];
  for (let claim = timeline.claimNext(0, 4); claim; claim = timeline.claimNext(0, 4)) {
    claimed.push(claim.slot);
    assert.ok(claimed.length <= 200, 'never ends');
  }
  assert.equal(timeline.complete, true);
  assert.equal(new Set(claimed).size, claimed.length);
  assert.equal(claimed[0], 0);
  const firstPass = claimed.slice(0, 31).sort((a, b) => a - b);
  const widest = Math.max(...firstPass.slice(1).map((slot, i) => slot - firstPass[i]));
  assert.ok(widest <= 5, `gap of ${widest} slots after the first pass`);
});

test('what is still to be shown is analyzed before what has passed', () => {
  const timeline = clip();
  const claimed = [];
  for (let i = 0; i < 90; i += 1) claimed.push(timeline.claimNext(3, 4).slot);
  assert.equal(claimed[0], 36);
  assert.ok(claimed.slice(0, 84).every((slot) => slot >= 36));
  assert.ok(claimed.slice(84).every((slot) => slot < 36));
});

test('a failed frame can be analyzed again', () => {
  const timeline = clip();
  const claim = timeline.claimNext(0, 1);
  timeline.release(claim.slot);
  assert.equal(timeline.claimNext(0, 1).slot, claim.slot);
});

test('facts never include what has not been shown yet', () => {
  const timeline = clip();
  for (let i = 0; i <= 24; i += 1) timeline.add(i / 12, frame(gunAt(20 + i)));
  const [track] = timeline.tracksUntil(1);
  assert.equal(track.points.length, 13);
  near(track.endT, 1);
  assert.equal(timeline.tracksUntil(-1).length, 0);
});

test('an object is described by position, size, movement and confidence', () => {
  const timeline = clip();
  const shown = [];
  for (let i = 0; i <= 12; i += 1) {
    shown.push(gunAt(20 + i * 2, i % 2 ? 0.6 : 0.8));
    timeline.add(i / 12, frame(shown[i]));
  }
  const facts = timeline.describe(shown[12]);
  assert.equal(facts.region, 'center');
  assert.equal(facts.motion, 'right');
  assert.equal(facts.sightings, 13);
  near(facts.areaShare, 0.01);
  near(facts.visibleS, 1);
  near(facts.lowest, 0.6);
  near(facts.highest, 0.8);
});

test('the heat map adds up time where the object was', () => {
  const timeline = clip();
  for (let i = 0; i < 12; i += 1) timeline.add(i / 12, frame(gunAt(25)));
  timeline.add(1, frame());
  const cells = timeline.heat(2, 1, 5);
  near(cells[0], 1, 0.01);
  assert.equal(cells[1], 0);
});

test('playback is covered only with analyzed frames ahead of it', () => {
  const timeline = clip();
  assert.equal(timeline.isCovered(0, 1), false);
  timeline.add(0, frame());
  timeline.add(0.5, frame());
  assert.equal(timeline.isCovered(0.2, 1), true);
  assert.equal(timeline.isCovered(0.2, 2), false);
  assert.equal(timeline.isCovered(0.6, 1), false);
  timeline.add(9.95, frame());
  assert.equal(timeline.isCovered(9.96, 1), true);
});
