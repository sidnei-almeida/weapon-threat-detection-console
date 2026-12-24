const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DetectionTimeline = require('../public/js/detectionTimeline');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* A <video> that seeks quickly but reports the shown frame late, as
   Firefox-based browsers do. */
class LateVideo extends EventTarget {
  constructor(noticeMs) {
    super();
    Object.assign(this, {
      noticeMs, readyState: 4, duration: 2, videoWidth: 640, videoHeight: 360, callbacks: new Map(), time: 0, nextId: 0,
    });
  }

  get currentTime() { return this.time; }

  set currentTime(t) {
    setTimeout(() => {
      this.time = t;
      this.dispatchEvent(new Event('seeked'));
      setTimeout(() => {
        const waiting = [...this.callbacks.values()];
        this.callbacks.clear();
        waiting.forEach((callback) => callback(0, { mediaTime: t }));
      }, this.noticeMs);
    }, 2);
  }

  requestVideoFrameCallback(callback) {
    this.nextId += 1;
    this.callbacks.set(this.nextId, callback);
    return this.nextId;
  }

  cancelVideoFrameCallback(id) { this.callbacks.delete(id); }

  removeAttribute() {}

  load() {}
}

async function analyzeClip(noticeMs) {
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: () => new LateVideo(noticeMs),
  });
  const window = { DetectionTimeline };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/clipScout.js'), 'utf8'), {
    window,
    document,
    console,
    performance,
    setTimeout,
    clearTimeout,
    createImageBitmap: async (video) => ({ width: 640, height: 360, contentT: video.currentTime, close() {} }),
  });

  let timeline;
  const scout = window.ClipScout.start({
    url: 'clip.mp4',
    fps: 12,
    analyze: async (bitmap) => {
      await wait(3);
      const boundingBox = { x: 1, y: 1, width: 1, height: 1 };
      return { detections: [{ objectClass: 'Weapon: Gun', confidence: 1, boundingBox, contentT: bitmap.contentT }] };
    },
    playhead: () => ({ t: 0, playing: false }),
    onProgress: (progress) => { timeline = progress.timeline; },
  });

  /* Remember which picture each stored time came from. */
  const create = DetectionTimeline.create;
  const pictures = [];
  window.DetectionTimeline = {
    create: (options) => {
      const made = create(options);
      const { add } = made;
      made.add = (t, result) => {
        pictures.push({ t, contentT: result.detections[0].contentT });
        add(t, result);
      };
      return made;
    },
  };
  await scout.finished;
  return { timeline, pictures };
}

[0, 30, 80].forEach((noticeMs) => {
  test(`every result is stored at the time of its own picture (notice ${noticeMs} ms late)`, async () => {
    const { timeline, pictures } = await analyzeClip(noticeMs);
    assert.equal(timeline.size, 24, 'one result per slot');
    pictures.forEach(({ t, contentT }) => {
      assert.ok(Math.abs(t - contentT) < 0.05, `picture of ${contentT.toFixed(2)} s stored at ${t.toFixed(2)} s`);
    });
  });
});
