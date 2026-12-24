'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = process.env.KTV_MAIN_JS || path.join(__dirname, '../src/main.js');
const code = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
function fn(name) {
  const start = code.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'missing ' + name);
  const from = code.slice(start - 6, start) === 'async ' ? start - 6 : start;
  const end = code.indexOf('\n}', start);
  return code.slice(from, end + 2);
}
function makeDeferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function makePlayer({ position = 5000, duration = 20000, ready = null, attach = null } = {}) {
  const p = {
    calls: [], events: {}, filePath: 'source-A', time: position, duration,
    stateName: 'Playing', playing: true, track: false,
    attachSurface() {},
    on(event, cb) { this.events[event] = cb; },
    emit(event) { this.events[event]?.(); },
    getStatus() { return { filePath: this.filePath, time: this.time, duration: this.duration, playing: this.playing, stateName: this.stateName }; },
    currentTime() { return this.time; },
    isPlayingNow() { return this.playing; },
    load(source) { this.calls.push(['load', source]); this.filePath = source; this.time = 0; },
    play() { this.calls.push(['play']); this.playing = true; },
    seek(position) { this.calls.push(['seek', position]); },
    setVocalMode(mode) { this.calls.push(['mode', mode]); },
    hasAccompanimentTrack() { return this.track; },
    dispose() { this.calls.push(['dispose']); },
  };
  if (ready) p.waitForLoaded = () => ready.promise;
  if (attach) p.attachAccompaniment = async source => {
    p.calls.push(['attach', source]);
    p.track = await attach.promise;
    return p.track;
  };
  return p;
}
function harness(initial, { builds = [], sleepGate = makeDeferred() } = {}) {
  const finished = [], updates = [], refreshes = [], handlers = new Map();
  const context = vm.createContext({
    player: initial, currentSong: { id: 'A' }, advancing: false, supervisor: { setSong() {} },
    state: { getSettings() { return {}; }, updateSettings(v) { updates.push(v); } },
    lyrics: {}, refreshVideoLyrics() { refreshes.push('refresh'); },
    sleep() { return sleepGate.promise; },
    onSongFinished(reason) { finished.push(reason); },
    createPlayer() { return builds.shift() || initial; },
    surface: { handle() { return 'surface'; } }, vlcArgsFromSettings() { return []; },
    console, ipcMain: { handle(k, cb) { handlers.set(k, cb); }, on() {} },
  });
  const ownerGlobals = code.slice(code.indexOf('let playbackGeneration ='), code.indexOf('// 在线媒体任务去重表。'));
  const sourceGlobals = code.slice(code.indexOf('let originalSource ='), code.indexOf('let separatePending ='));
  vm.runInContext(ownerGlobals + '\n' + sourceGlobals + '\n' + ['buildPlayer', 'recreatePlayer', 'tryHotSwitchVocal', 'switchSource', 'registerIpc'].map(fn).join('\n') + '\nregisterIpc();\noriginalSource = "source-A"; accompanimentSource = "source-A-accomp";', context);
  return {
    context, finished, updates, refreshes, sleepGate, handlers,
    setMode(mode) { return handlers.get('player:setVocalMode')(null, mode); },
    triggerNext(p = context.player) { vm.runInContext('playbackGeneration++; currentSong = { id: "B" }; originalSource = "source-B"; accompanimentSource = "source-B-accomp"; usingAccompaniment = false;', context); p.load('source-B'); },
    recreate() { return vm.runInContext('recreatePlayer()', context); },
    wirePlayer() { return vm.runInContext('buildPlayer()', context); },
    currentPlayer() { return context.player; },
  };
}

test('stale source switch does not seek the next song on the same player', async () => {
  const ready = makeDeferred(), p = makePlayer({ ready }), h = harness(p);
  const task = h.setMode('accompaniment');
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(p.calls.filter(c => c[0] === 'load'), [['load', 'source-A-accomp']]);
  h.triggerNext();
  ready.resolve(true);
  await task;
  assert.deepEqual(p.calls.filter(c => c[0] === 'seek'), []);
  assert.equal(h.updates.length, 0);
});

test('old source switch never delays an ended event from the next song', async () => {
  const ready = makeDeferred(), p = makePlayer({ ready }), h = harness(p);
  h.wirePlayer();
  const task = h.setMode('accompaniment');
  await Promise.resolve(); await Promise.resolve();
  h.triggerNext();
  p.stateName = 'Ended';
  p.emit('ended');
  const immediate = h.finished.slice();
  ready.resolve(true);
  await task;
  assert.deepEqual(immediate, ['ended']);
  assert.deepEqual(h.finished, ['ended']);
});

test('stale rebuild never seeks or refreshes lyrics on the next song', async () => {
  const first = makePlayer(), rebuilt = makePlayer(), h = harness(first, { builds: [rebuilt] });
  const task = h.recreate();
  assert.equal(h.currentPlayer(), rebuilt);
  h.triggerNext(rebuilt);
  rebuilt.time = 333;
  h.sleepGate.resolve();
  await task;
  assert.deepEqual(rebuilt.calls.filter(c => c[0] === 'seek'), []);
  assert.equal(h.refreshes.length, 0);
  assert.deepEqual(first.calls, [['dispose']]);
});

test('first rebuild never seeks onto a second player instance', async () => {
  const first = makePlayer(), second = makePlayer(), third = makePlayer(), h = harness(first, { builds: [second, third] });
  const oldRebuild = h.recreate();
  assert.equal(h.currentPlayer(), second);
  const newRebuild = h.recreate();
  await newRebuild;
  assert.equal(h.currentPlayer(), third);
  third.time = 333;
  h.sleepGate.resolve();
  await oldRebuild;
  assert.deepEqual(third.calls.filter(c => c[0] === 'seek'), []);
});

test('stale hot switch never selects the mode for a different song', async () => {
  const attach = makeDeferred(), p = makePlayer({ attach }), h = harness(p);
  const task = h.setMode('accompaniment');
  assert.deepEqual(p.calls, [['attach','source-A-accomp']]);
  h.triggerNext();
  attach.resolve(true);
  await task;
  assert.deepEqual(p.calls.filter(c => c[0] === 'mode'), []);
  assert.equal(h.updates.length, 0);
});

test('failed hot switch on disposed player does not fall back to reloading new instance', async () => {
  const attach = makeDeferred(), p = makePlayer({ attach }), replacement = makePlayer({ position: 0 }), h = harness(p);
  const task = h.setMode('accompaniment');
  h.context.player = replacement;
  attach.resolve(false);
  await task;
  assert.deepEqual(replacement.calls, []);
  assert.equal(h.updates.length, 0);
});

test('normal switch clamps seek to target length; true EOF is handled once', async () => {
  const ready = makeDeferred(), p = makePlayer({ ready, duration: 3000 }), h = harness(p);
  h.wirePlayer();
  const task = h.setMode('accompaniment');
  await Promise.resolve(); await Promise.resolve();
  p.stateName = 'Ended';
  p.emit('ended');
  assert.deepEqual(h.finished, []);
  ready.resolve(true);
  assert.equal(await task, true);
  assert.deepEqual(p.calls.filter(c => c[0] === 'seek'), [['seek', 2500]]);
  assert.deepEqual(h.finished, ['ended']);
  assert.equal(h.updates.length, 1);
});

test('normal rebuild restores position and refreshes lyrics', async () => {
  const p = makePlayer(), rebuilt = makePlayer(), h = harness(p, { builds: [rebuilt] });
  const task = h.recreate();
  rebuilt.time = 300;
  h.sleepGate.resolve();
  assert.equal(await task, true);
  assert.deepEqual(rebuilt.calls.filter(c => c[0] === 'seek'), [['seek', 5000]]);
  assert.equal(h.refreshes.length, 1);
});

test('normal hot switch attaches track and selects requested mode', async () => {
  const attach = makeDeferred(), p = makePlayer({ attach }), h = harness(p);
  const task = h.setMode('accompaniment');
  attach.resolve(true);
  assert.equal(await task, true);
  assert.deepEqual(p.calls, [['attach','source-A-accomp'], ['mode','accompaniment']]);
  assert.equal(h.updates.length, 1);
});
