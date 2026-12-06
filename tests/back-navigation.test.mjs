import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBackDispatcher, connectAndroidBack } from '../src/services/backNavigation.ts';
import { backDestination, TOOL_MODES } from '../src/services/homeSummary.ts';
import { AppMode } from '../src/types.ts';

test('Back closes only the highest overlay, not its parent or the app', async () => {
  const back = createBackDispatcher(), calls = [];
  back.register(() => { calls.push('home'); return true; });
  back.register(() => { calls.push('project'); return true; }, 10);
  const remove = back.register(() => { calls.push('dialog'); return true; }, 100);
  await back.dispatch(); assert.deepEqual(calls, ['dialog']);
  remove(); await back.dispatch(); assert.deepEqual(calls, ['dialog', 'project']);
});

test('newest visible dialog wins within its layer and cleanup is idempotent', async () => {
  const back = createBackDispatcher(), calls = [];
  back.register(() => { calls.push('form'); return true; }, 100);
  const remove = back.register(() => { calls.push('preview'); return true; }, 100);
  await back.dispatch(); remove(); remove(); await back.dispatch();
  assert.deepEqual(calls, ['preview', 'form']);
});

test('inactive guards fall through and active purchase or save guards consume Back', async () => {
  const back = createBackDispatcher(); let busy = false, closed = 0;
  back.register(() => { closed++; return true; }, 100);
  back.register(() => busy, 1000);
  busy = true; await back.dispatch(); assert.equal(closed, 0);
  busy = false; await back.dispatch(); assert.equal(closed, 1);
});

test('RAMS saves finish before closing, repeated Back is ignored during that save', async () => {
  const back = createBackDispatcher(), calls = [];
  let finish;
  const saved = new Promise(resolve => { finish = resolve; });
  back.register(() => { calls.push('leave-project'); return true; }, 10);
  back.register(async () => { calls.push('saving'); await saved; calls.push('close-draft'); return true; }, 20);
  const first = back.dispatch(); await back.dispatch();
  assert.deepEqual(calls, ['saving']); finish(); await first;
  assert.deepEqual(calls, ['saving', 'close-draft']);
});

test('a failed save does not fall through to page navigation and Back can be retried', async () => {
  const back = createBackDispatcher(); let failed = true, parent = 0;
  back.register(() => { parent++; return true; });
  back.register(() => { if (failed) throw Error('Not saved'); return true; }, 20);
  await assert.rejects(back.dispatch(), /Not saved/);
  failed = false; await back.dispatch(); assert.equal(parent, 0);
});

test('handlers unmounted during a dispatch are not called', async () => {
  const back = createBackDispatcher(); let called = false;
  const remove = back.register(() => { called = true; return true; });
  back.register(() => { remove(); return false; }, 10);
  await back.dispatch(); assert.equal(called, false);
});

test('all calculation tools return to Design, top-level sections return Home', () => {
  for (const mode of TOOL_MODES) assert.equal(backDestination(mode), AppMode.DESIGN);
  for (const mode of [AppMode.DESIGN, AppMode.HISTORY, AppMode.PROJECTS, AppMode.PRIVACY])
    assert.equal(backDestination(mode), AppMode.HOME);
});

test('Android bridge removes only its listener, including late registration after unmount', async () => {
  let resolveListener, callback, removed = 0, calls = 0;
  const registration = new Promise(resolve => { resolveListener = resolve; });
  const plugin = { addListener(event, listener) { assert.equal(event, 'backButton'); callback = listener; return registration; } };
  const cleanup = connectAndroidBack(plugin, async () => { calls++; });
  callback(); await Promise.resolve(); assert.equal(calls, 1);
  cleanup(); callback(); assert.equal(calls, 1);
  resolveListener({ remove: async () => { removed++; } });
  await Promise.resolve(); assert.equal(removed, 1);
});

test('mounted Android bridge cleans up its resolved listener', async () => {
  let removed = 0;
  const cleanup = connectAndroidBack({ addListener: async () => ({ remove: async () => { removed++; } }) }, async () => {});
  await Promise.resolve(); cleanup(); await Promise.resolve(); assert.equal(removed, 1);
});

test('Android wiring stays native-only and RAMS uses its existing save-and-close action', async () => {
  const root = new URL('../', import.meta.url);
  const app = await readFile(new URL('src/App.tsx', root), 'utf8');
  assert.match(app, /Capacitor.getPlatform\(\) === 'android'[\s\S]*?connectAndroidBack\(CapacitorApp/);
  assert.match(app, /mode === AppMode.HOME\) await CapacitorApp.minimizeApp\(\)/);
  const rams = await readFile(new URL('src/business/rams/RamsPanel.tsx', root), 'utf8');
  assert.match(rams, /useBackHandler\(async \(\) => \{ await run\(close\)/);
  const projects = await readFile(new URL('src/business/Projects.tsx', root), 'utf8');
  assert.match(projects, /window.confirm\('Close this screen\? Unsaved edits may be lost.'/);
});
