const test = require('node:test');
const assert = require('node:assert/strict');
const { record, formatAge } = require('../public/js/detectionHistory');

const gun = (at, cameraId = 'CAM-01') => ({ objectClass: 'Weapon: Gun', cameraId, threat: true, at });

test('frames of the same sighting share one row that keeps the last time seen', () => {
  const sightings = [];
  for (let at = 0; at <= 10000; at += 100) record(sightings, gun(at));
  assert.equal(sightings.length, 1);
  assert.equal(sightings[0].lastSeen, 10000);
});

test('another camera, another object or a long absence starts a new row', () => {
  const sightings = [];
  record(sightings, gun(0));
  record(sightings, gun(100, 'CAM-02'));
  record(sightings, { ...gun(200, 'CAM-02'), objectClass: 'Weapon: Knife' });
  record(sightings, gun(9000, 'CAM-02'));
  assert.deepEqual(sightings.map(({ objectClass, cameraId, lastSeen }) => [objectClass, cameraId, lastSeen]), [
    ['Weapon: Gun', 'CAM-02', 9000],
    ['Weapon: Knife', 'CAM-02', 200],
    ['Weapon: Gun', 'CAM-02', 100],
    ['Weapon: Gun', 'CAM-01', 0],
  ]);
});

test('two objects reported in turns keep their rows still', () => {
  const sightings = [];
  for (let at = 0; at < 4000; at += 200) {
    record(sightings, at % 400 ? gun(at) : { ...gun(at), objectClass: 'Weapon: Knife' });
  }
  assert.deepEqual(sightings.map((s) => s.objectClass), ['Weapon: Gun', 'Weapon: Knife']);
});

test('only the last four sightings stay', () => {
  const sightings = [];
  for (let i = 0; i < 6; i += 1) record(sightings, gun(i * 5000));
  assert.deepEqual(sightings.map((s) => s.lastSeen), [25000, 20000, 15000, 10000]);
});

test('ages read as now, seconds, minutes and hours', () => {
  assert.deepEqual([0, 1999, 2000, 59999, 60000, 3599999, 7200000].map(formatAge), ['now', 'now', '2s ago', '59s ago', '1m ago', '59m ago', '2h ago']);
});
