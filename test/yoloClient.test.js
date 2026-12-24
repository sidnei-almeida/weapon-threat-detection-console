const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* Loads the client with workers that start or fail as listed in `outcomes`. */
function loadClient(outcomes) {
  const workers = [];
  class FakeWorker extends EventTarget {
    constructor() {
      super();
      this.outcome = outcomes[workers.length];
      this.terminated = false;
      workers.push(this);
      if (this.outcome === 'crash') setTimeout(() => this.onerror({ message: 'script did not load' }), 1);
    }

    postMessage({ type }) {
      if (type !== 'init' || this.outcome === 'crash') return;
      const data = this.outcome === 'ready'
        ? { type: 'ready', backend: 'wasm-x4' }
        : { type: 'init-error', message: 'no available backend found' };
      setTimeout(() => this.dispatchEvent(Object.assign(new Event('message'), { data })), 1);
    }

    terminate() { this.terminated = true; }
  }

  const ort = { env: { wasm: {} }, InferenceSession: { create: async () => ({}) } };
  const window = { ort };
  const context = {
    window,
    ort,
    Worker: FakeWorker,
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({}),
    navigator: { hardwareConcurrency: 8 },
    document: {
      createElement: () => ({}),
      head: { appendChild: (script) => setTimeout(() => script.onload?.(), 1) },
    },
    console: { warn() {}, log() {} },
    performance,
    setTimeout,
    clearTimeout,
    crossOriginIsolated: true,
  };
  context.self = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/yoloClient.js'), 'utf8'), context);
  return { client: window.YoloClient, workers };
}

test('a worker that starts is used right away', async () => {
  const { client, workers } = loadClient(['ready']);
  await client.warmUp();
  assert.equal(client.getBackend(), 'wasm-x4');
  assert.equal(workers.length, 1);
});

['crash', 'init-error'].forEach((failure) => {
  test(`a worker that fails once (${failure}) is replaced by a new one`, async () => {
    const { client, workers } = loadClient([failure, 'ready']);
    await client.warmUp();
    assert.equal(client.getBackend(), 'wasm-x4');
    assert.deepEqual(workers.map((w) => w.terminated), [true, false]);
  });
});

test('after two failures the main thread takes over', async () => {
  const { client, workers } = loadClient(['init-error', 'crash', 'ready']);
  await client.warmUp();
  assert.equal(client.getBackend(), 'main-thread');
  assert.equal(client.isActive(), true);
  assert.deepEqual(workers.map((w) => w.terminated), [true, true]);
});
