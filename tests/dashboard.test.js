/*
 * Smoke test for the dashboard: runs docs/app.js against a minimal DOM stub,
 * renders every view, and checks for runtime errors and broken SVG numbers.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function makeEnv(hash) {
  const els = {};
  const el = (id) => (els[id] = els[id] || {
    id, innerHTML: '', textContent: '', style: {}, value: '', dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, focus() {}, setSelectionRange() {}, setAttribute() {}, contains: () => false, offsetWidth: 100, offsetHeight: 40,
  });
  const store = {};
  const window = {
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    location: { hash, href: 'file:///docs/index.html' + hash },
    addEventListener() {}, scrollTo() {}, open() {}, innerWidth: 1440, innerHeight: 900,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => '#123456' }),
    setInterval() {}, setTimeout() {}, clearTimeout() {},
    navigator: { clipboard: { writeText: async () => {} } },
    URL, URLSearchParams, Blob: class {}, console,
  };
  window.document = {
    documentElement: { dataset: {}, scrollWidth: 1440 },
    getElementById: el, querySelectorAll: () => [], addEventListener() {}, createElement: () => el('tmp' + Math.random()), body: { appendChild() {} },
    activeElement: { matches: () => false },
  };
  window.window = window;
  window.globalThis = window;
  Object.assign(window, { document: window.document, getComputedStyle: window.getComputedStyle, localStorage: window.localStorage, location: window.location, matchMedia: window.matchMedia, setInterval: window.setInterval, navigator: window.navigator });
  return { window, els };
}

function load(hash) {
  const { window, els } = makeEnv(hash);
  const ctx = vm.createContext(window);
  for (const f of ['data.js', 'lib/scoring.js', 'lib/remediation.js', 'charts.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8'), ctx, { filename: f });
  }
  return els.app.innerHTML;
}

test('snapshot builds offline', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'pipeline/build.js'), '--offline', '--out', fs.mkdtempSync('/tmp/ap-')]);
});

for (const [hash, expect] of [
  ['#overview', 'How the queue is ranked'],
  ['#queue', 'Patch queue'],
  ['#assets', 'Assets'],
  ['#asset/vpn-gw-01', 'Exposure path'],
  ['#asset/build-cache', 'Health, last 48 hours'],
  ['#sla', 'SLA policy and performance'],
]) {
  test(`renders ${hash}`, () => {
    const html = load(hash);
    assert.ok(html.includes(expect), `missing "${expect}"`);
    assert.ok(!/NaN|undefined|Infinity/.test(html.replace(/data-tip="[^"]*"/g, '')), 'NaN/undefined/Infinity in output');
  });
}
