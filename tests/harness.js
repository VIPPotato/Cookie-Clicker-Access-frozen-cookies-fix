// Test harness for Cookie Clicker Access regression checks.
// Loads main.js in a fake Game/DOM environment and exercises the changed logic.
// Run: node harness.js   (exit 0 = all green)
'use strict';
const fs = require('fs');

const MAIN = process.env.CC_MAIN ||
  require('path').join(__dirname, '..', 'main.js');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; failures.push(name + (detail ? ' -> ' + detail : '')); console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}
function eq(name, actual, expected) {
  ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected));
}
// Run a block of assertions. A missing function or a throw is a section failure,
// not a crash, so the suite still reports when pointed at the pre-fix build.
function section(title, fn) {
  console.log('\n--- ' + title + ' ---');
  try { fn(); }
  catch (e) {
    fail++;
    failures.push(title + ' ABORTED: ' + e.message);
    console.log('  FAIL  section aborted: ' + e.message);
  }
}
function need(names) {
  for (const n of [].concat(names)) {
    if (typeof MOD[n] !== 'function') throw new Error('MOD.' + n + ' does not exist');
  }
}

// ---------- Minimal DOM ----------
class El {
  constructor(tag) {
    this.tagName = (tag || 'div').toUpperCase();
    this.attrs = {};
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '', display: '', pointerEvents: '' };
    this._text = '';
    this._html = '';
    this._listeners = {};
    this.id = '';
    this._classes = [];
  }
  get parentElement() { return this.parentNode; }
  get className() { return this._classes.join(' '); }
  set className(v) { this._classes = String(v).split(/\s+/).filter(Boolean); }
  get classList() {
    const self = this;
    return {
      contains: c => self._classes.indexOf(c) !== -1,
      add: c => { if (self._classes.indexOf(c) === -1) self._classes.push(c); },
      remove: c => { self._classes = self._classes.filter(x => x !== c); }
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; if (k === 'id') this.id = ''; }
  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
  contains(el) { return el === this || this._all().includes(el); }
  get isConnected() { return this === DOC.body || DOC.body.contains(this); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i === -1) this.children.push(n); else this.children.splice(i, 0, n);
    return n;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  get nextElementSibling() { return this.nextSibling; }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i > 0 ? this.parentNode.children[i - 1] : null;
  }
  closest(sel) {
    const seen = new Set();
    for (let el = this; el && !seen.has(el); el = el.parentElement) {
      seen.add(el);
      if (sel.split(',').some(part => matchOne(el, part))) return el;
    }
    return null;
  }
  get firstChild() { return this.children[0] || null; }
  get childNodes() { return this.children; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() {
    if (this.children.length) return this.children.map(c => c.textContent).join('');
    return this._text;
  }
  set innerHTML(v) { this._html = String(v); if (v === '') this.children = []; }
  get innerHTML() { return this._html; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener(t, fn) { this._listeners[t] = (this._listeners[t] || []).filter(listener => listener !== fn); }
  dispatch(t, ev) { (this._listeners[t] || []).forEach(fn => fn.call(this, ev || {})); }
  click() { this.dispatch('click', { stopPropagation() {}, preventDefault() {}, target: this }); }
  focus() { DOC._focused = this; }
  _all() { let out = []; for (const c of this.children) { out.push(c); out = out.concat(c._all()); } return out; }
  querySelectorAll(sel) { return matchAll(this, sel); }
  querySelector(sel) { const r = matchAll(this, sel); return r.length ? r[0] : null; }
}

function matchOne(el, part) {
  part = part.trim();
  if (!part) return false;
  const notM = part.match(/^(.*):not\(\[([^\]]+)\]\)$/);
  if (notM) return matchOne(el, notM[1] || '*') && !el.hasAttribute(notM[2]);
  const attrM = part.match(/^([a-zA-Z0-9.#*_-]*)\[([a-zA-Z0-9-]+)(?:\s*(\*=|\^=|\$=|=)\s*"([^"]*)")?\]$/);
  if (attrM) {
    const [, base, attr, op, val] = attrM;
    if (base && !matchOne(el, base)) return false;
    if (!el.hasAttribute(attr)) return false;
    const actual = el.getAttribute(attr);
    if (!op) return true;
    if (op === '*=') return actual.includes(val);
    if (op === '^=') return actual.startsWith(val);
    if (op === '$=') return actual.endsWith(val);
    return actual === val;
  }
  if (part === '*') return true;
  if (part[0] === '#') return el.id === part.slice(1);
  // Tag names can contain digits (h3, h5). An [a-zA-Z]-only pattern silently
  // matched nothing, so every querySelector('h3') in the mod returned null and
  // the tests agreed with each other while disagreeing with the browser.
  const m = part.match(/^([a-zA-Z][a-zA-Z0-9]*)?((?:\.[A-Za-z0-9_-]+)*)$/);
  if (!m) return false;
  const [, tag, cls] = m;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  for (const c of cls.split('.').filter(Boolean)) if (!el.classList.contains(c)) return false;
  return true;
}

function matchAll(root, sel) {
  const out = [];
  for (const group of sel.split(',')) {
    const g = group.trim();
    const isChild = g.indexOf('>') !== -1;
    const parts = isChild ? g.split('>').map(s => s.trim()) : g.split(/\s+/);
    for (const el of root._all()) {
      if (!matchOne(el, parts[parts.length - 1])) continue;
      if (parts.length === 1) { if (out.indexOf(el) === -1) out.push(el); continue; }
      if (isChild) {
        if (el.parentNode && matchOne(el.parentNode, parts[parts.length - 2]) && out.indexOf(el) === -1) out.push(el);
      } else {
        let a = el.parentNode, found = false;
        while (a) { if (matchOne(a, parts[parts.length - 2])) { found = true; break; } a = a.parentNode; }
        if (found && out.indexOf(el) === -1) out.push(el);
      }
    }
  }
  return out;
}

const DOC = {
  _focused: null,
  documentElement: new El('html'),
  body: new El('body'),
  createElement: t => new El(t),
  getElementById: id => DOC.body._all().find(e => e.id === id) || null,
  querySelectorAll: sel => DOC.body.querySelectorAll(sel),
  querySelector: sel => DOC.body.querySelector(sel),
  addEventListener() {},
  get activeElement() { return DOC._focused; }
};

// ---------- Globals main.js expects ----------
global.document = DOC;
global.window = { addEventListener() {} };
global.App = { mods: {} }; // explicit synthetic Steam host, not a live lookup
global.l = id => DOC.getElementById(id);
global.loc = s => s;
global.Beautify = n => String(n);
global.romanize = n => 'R' + n;
global.PlaySound = () => {};

// Nested delays start at the callback's virtual time, not at time zero.
const timers = [];
let timerSeq = 0, clock = 0;
global.setTimeout = (fn, delay) => {
  timers.push({ fn, due: clock + (delay || 0), seq: ++timerSeq });
  return timerSeq;
};
global.clearTimeout = id => {
  const index = timers.findIndex(t => t.seq === id);
  if (index >= 0) timers.splice(index, 1);
};
function runTimers(ms = Infinity) {
  const until = clock + ms;
  let n = 0;
  while (timers.length) {
    timers.sort((a, b) => (a.due - b.due) || (a.seq - b.seq));
    if (timers[0].due > until) break;
    if (++n > 50) throw new Error('timer drain did not settle');
    const t = timers.shift();
    clock = t.due;
    t.fn();
  }
  if (Number.isFinite(until)) clock = until;
}

let MOD = null;
global.Game = {
  ready: true,
  registerMod(name, obj) { MOD = obj; },
  registerHook() {},
  prefs: { screenreader: 1 },
  onMenu: '', promptOn: 0,
  Milks: [], AllMilks: [], milkType: 0, milkProgress: 0, ascensionMode: 0,
  AchievementsOwned: 0,
  UpgradesById: {}, AchievementsById: {}, Upgrades: {}, UpgradesInStore: [],
  Objects: {}, ObjectsById: {}, cookiesMultByType: {}, dragonAuras: {},
  permanentUpgrades: [-1, -1, -1, -1, -1],
  SelectingPermanentUpgrade: -1, nextAscensionMode: 0,
  ascensionModes: {}, seasons: {}, lumps: 0,
  Has: () => 0, HasAchiev: () => 0, CountsAsUpgradeOwned: () => 1,
  Notify() {}, ClosePrompt() {}, Prompt() {},
  ToggleSpecialMenu() {}, ShowMenu() {}, UpdateMenu() {}, DrawBuildings() {},
  RebuildUpgrades() {}, crateTooltip: () => '', getDynamicTooltip: () => '',
  SelectDragonAura() {}, AssignPermanentSlot() {}, PutUpgradeInPermanentSlot() {},
  PickAscensionMode() {}, UpdateAscensionModePrompt() {}
};

// ---------- Load the mod ----------
let source;
try { source = fs.readFileSync(MAIN, 'utf8'); new Function(source)(); }
catch (e) { console.log('LOAD FAILED: ' + e.message); process.exit(1); }
if (!MOD) { console.log('LOAD FAILED: registerMod never called'); process.exit(1); }
console.log('Loaded ' + MAIN);
console.log('Mod object: ' + Object.keys(MOD).length + ' members.\n');

// Exercise the real drain before installing the submission recorder below.
section('Live region: priority, pacing and modal ownership', function () {
  need(['createLiveRegion', '_processQueue', 'announce', 'announceUrgent', 'gardenAnnounce']);
  const mod = Object.create(MOD);
  mod.createLiveRegion();
  const region = l('srAnnouncer');
  const writes = [];
  Object.defineProperty(region, 'textContent', {
    get() { return this._text; },
    set(text) { this._text = text; if (text) writes.push(text); }
  });
  try {
    mod.announce('Pending background');
    runTimers(25);
    Game.promptOn = 1;
    mod.announce('Prompt choice', true);
    runTimers();
    eq('a prompt opening before the write drops only background text', writes.join('|'), 'Prompt choice');
    writes.length = 0;
    mod.gardenAnnounce('A plant matured');
    mod.announceUrgent('Shimmer!');
    runTimers();
    eq('Garden chatter respects a prompt while urgent alerts pass', writes.join('|'), 'Shimmer!');
    Game.promptOn = 0; writes.length = 0;

    mod.announce('Short'); runTimers(50);
    eq('the first message reaches the fake live region', region.textContent, 'Short');
    runTimers(1000);
    mod.announceUrgent('Priority');
    mod.announce('Next');
    runTimers(50);
    eq('an urgent event interrupts an active read', region.textContent, 'Priority');
    runTimers(500);
    eq('an interrupted timer cannot cut the urgent read short', region.textContent, 'Priority');
    runTimers();
    eq('one drain delivers the waiting message once', writes.join('|'), 'Short|Priority|Next');

    writes.length = 0;
    mod.announce('Waiting');
    mod.announceUrgent('First alert.');
    mod.announceUrgent('Second alert.');
    runTimers(50);
    eq('one live write retains both alerts from the same tick', writes.join('|'), 'First alert. Second alert.');
    mod.gardenAnnounce('Garden update');
    runTimers(50);
    eq('a Garden update cannot overwrite the active alert', region.textContent, 'First alert. Second alert.');
    runTimers();
    eq('unwritten background messages keep their order after the alerts', writes.join('|'),
      'First alert. Second alert.|Waiting|Garden update');
    writes.length = 0;
    mod.announce('Old background');
    mod.announce('Game saved.', true);
    mod.showUpgradeSelectionDialog(0);
    l('a11yUpgradeDialog').querySelectorAll('button').at(-1).click();
    runTimers();
    eq('a quick open and cancel drops stale chatter and instructions, not save feedback',
      writes.join('|'), 'Game saved.');
    eq('no timer left after the last read', timers.length, 0);
  } finally {
    Game.promptOn = 0; timers.length = 0; region.remove();
    l('a11yUpgradeDialog')?.remove(); DOC._focused = null;
  }
});

function installGamePromptWrapper(mod) {
  // Only slice the local mod already evaluated above, never page or player input.
  // Match the Frozen Cookies fixture boundaries without starting the game.
  const start = source.indexOf('// Wrap Game.ShowMenu to announce menu open/close');
  const end = source.indexOf('// Notification system:', start);
  if (start < 0 || end < 0) throw new Error('Missing prompt wrapper boundaries');
  new Function('MOD', source.slice(start, end))(mod);
}

section('Game.Prompt wrapper: only the current open prompt may set default focus', function () {
  const oldShow = Game.ShowMenu, oldPrompt = Game.Prompt;
  const mod = Object.create(MOD);
  const prompt = new El('div'), content = new El('div'), outside = new El('button');
  prompt.id = 'prompt'; content.id = 'promptContent';
  prompt.appendChild(content); DOC.body.appendChild(prompt); DOC.body.appendChild(outside);
  let heading, field, option, clicks = 0;
  try {
    Game.Prompt = function (title) {
      this.promptOn = 1;
      content.textContent = '';
      heading = new El('h3'); heading.textContent = title; content.appendChild(heading);
      field = new El('input'); content.appendChild(field);
      option = new El('a'); option.className = 'option'; content.appendChild(option);
      option.addEventListener('click', () => clicks++);
      return title;
    };
    installGamePromptWrapper(mod);
    // The browser fixture installs the wrapper with a recorder and no live region.
    let error = '';
    try { Game.Prompt('Recorder'); } catch (e) { error = e.message; }
    eq('installing just the wrappers does not require the live queue', error, '');
    mod._announceQueue = []; Game.promptOn = 0; runTimers();
    outside.focus();
    eq('prompt wrapper returns the original result', Game.Prompt('First'), 'First');
    runTimers(60); Game.Prompt('Second'); runTimers(40);
    ok('the first deadline cannot focus a replacement prompt', DOC.activeElement === outside);
    runTimers(60);
    ok('the replacement prompt receives its own default focus', DOC.activeElement === heading);
    Game.Prompt('Edit'); field.focus(); runTimers();
    ok('delayed default focus respects an active input', DOC.activeElement === field);
    eq('respecting input focus still labels the prompt options', option.getAttribute('role'), 'button');
    for (const repeat of [false, true]) option.dispatch('keydown', { key: 'Enter', repeat, preventDefault() {} });
    eq('holding Enter cannot repeatedly confirm an option', clicks, 1);
    Game.Prompt('Closed'); Game.promptOn = 0; outside.focus(); runTimers();
    ok('a dismissed prompt cannot reclaim focus', DOC.activeElement === outside);
  } finally {
    Game.ShowMenu = oldShow; Game.Prompt = oldPrompt; Game.promptOn = 0;
    prompt.remove(); outside.remove(); DOC._focused = null; timers.length = 0;
  }
});

// Capture submissions in the remaining sections (also supports older main.js).
const spoken = [];
MOD._processQueue = function () {};
const messageText = t => typeof t === 'string' ? t : t.text;
MOD._announceQueue = [];
MOD._announceQueue.push = t => spoken.push(messageText(t));
MOD._announceQueue.unshift = t => spoken.unshift(messageText(t));
function clearSpoken() { spoken.length = 0; }

section('Achievements: starting with zero is a valid baseline', function () {
  need(['updateAchievementTracker']);
  const oldList = Game.AchievementsById, oldCount = Game.AchievementsOwned;
  const mod = Object.create(MOD);
  mod.lastAchievementCount = 0;
  try {
    const first = { name: 'First', dname: 'First cookie', won: false, desc: 'Bake one.' };
    Game.AchievementsById = [first]; Game.AchievementsOwned = 0;
    mod.updateAchievementTracker(); mod.updateAchievementTracker();
    eq('an empty achievement list stays silent', spoken.length, 0);
    first.won = true; Game.AchievementsOwned = 1;
    mod.updateAchievementTracker(); mod.updateAchievementTracker();
    eq('the first earned achievement is announced exactly once', spoken.join('|'), 'Achievement: First cookie. Bake one.');
    clearSpoken();
    const loaded = Object.create(MOD);
    loaded.lastAchievementCount = 0;
    Game.AchievementsById = [{ ...first, announced: false }];
    loaded.updateAchievementTracker();
    eq('already earned achievements are silent on load', spoken.length, 0);
  } finally {
    Game.AchievementsById = oldList; Game.AchievementsOwned = oldCount; clearSpoken();
  }
});

// =====================================================================
section("1. getMilkInfo: flavour follows the Milk selector", function () {
  need(['getMilkInfo']);
  Game.Milks = [{ name: 'Plain milk' }, { name: 'Chocolate milk' }, { name: 'Raspberry milk' }];
  Game.AllMilks = [{ name: 'Automatic' }, { name: 'Plain milk' }, { name: 'Chocolate milk' }, { name: 'Zebra milk' }];
  Game.milkProgress = 2.0;      // rank 2 -> Game.Milks[2] = Raspberry milk
  Game.AchievementsOwned = 50;

  Game.milkType = 0; Game.ascensionMode = 0;
  eq('automatic mode reports the rank milk', MOD.getMilkInfo().milkName, 'Raspberry milk');
  Game.milkType = 3;
  eq('selector choice wins (Zebra, not rank)', MOD.getMilkInfo().milkName, 'Zebra milk');
  Game.ascensionMode = 1;
  eq('Born again ignores the selector', MOD.getMilkInfo().milkName, 'Raspberry milk');
  Game.ascensionMode = 0;
  Game.milkType = 99;
  eq('out-of-range milkType falls back to rank', MOD.getMilkInfo().milkName, 'Raspberry milk');
  Game.milkType = 2;
  eq('getMilkInfo agrees with the Milk selector label source',
    MOD.getMilkInfo().milkName, Game.AllMilks[2].name);
  eq('rank and percent stay achievement based', MOD.getMilkInfo().rank, 3);
  eq('percent is achievement based', MOD.getMilkInfo().percent, 200);
  Game.milkType = 0;

  // =====================================================================
});
section("2. addStatsHeadings: heading outline over the stats menu", function () {
  need(['addStatsHeadings', 'enhanceMenuHeadings']);
  function buildStatsMenu() {
    DOC.body.children = [];
    DOC._focused = null;
    const menu = new El('div'); menu.id = 'menu'; DOC.body.appendChild(menu);
    const section = new El('div'); section.className = 'section'; section.textContent = 'Statistics';
    menu.appendChild(section);
    const subs = {};
    function subsection(titleText) {
      const sub = new El('div'); sub.className = 'subsection';
      const t = new El('div'); t.className = 'title'; t.textContent = titleText;
      sub.appendChild(t); menu.appendChild(sub); subs[titleText] = sub; return sub;
    }
    const general = subsection('General');
    // A .title that is inline DATA, not a section header (game reuses the class).
    const listing = new El('div'); listing.className = 'listing';
    const dataTitle = new El('span'); dataTitle.className = 'title'; dataTitle.textContent = 'Prestige level: 42';
    listing.appendChild(dataTitle); general.appendChild(listing);

    const upg = subsection('Upgrades');
    const pres = subsection('Prestige');
    const ach = subsection('Achievements');

    function crate(id, kind, extraClass) {
      const c = new El('button');
      c.className = 'crate ' + kind + (extraClass ? ' ' + extraClass : '');
      c.setAttribute('data-id', String(id));
      return c;
    }
    function crateBox(parent, crates) {
      const box = new El('div'); box.className = 'listing crateBox';
      crates.forEach(c => box.appendChild(c));
      parent.appendChild(box); return box;
    }
    Game.UpgradesById = {
      1: { id: 1, pool: 'debug', name: 'Debug upgrade' },
      2: { id: 2, pool: '', name: 'Plain upgrade' },
      3: { id: 3, pool: 'cookie', name: 'A cookie' },
      4: { id: 4, pool: 'prestige', name: 'Heavenly' }
    };
    Game.AchievementsById = {
      10: { id: 10, pool: 'normal', name: 'Wake and bake' },
      11: { id: 11, pool: 'shadow', name: 'Third party' },
      12: { id: 12, pool: 'dungeon', name: 'Dungeon thing' }
    };
    const boxes = {
      boxDebug: crateBox(upg, [crate(1, 'upgrade')]),
      boxNormal: crateBox(upg, [crate(2, 'upgrade'), crate(2, 'upgrade')]),
      boxCookie: crateBox(upg, [crate(3, 'upgrade')]),
      boxPrestige: crateBox(pres, [crate(4, 'upgrade', 'heavenly')]),
      boxAchNormal: crateBox(ach, [crate(10, 'achievement'), crate(10, 'achievement'), crate(10, 'achievement')]),
      boxAchShadow: crateBox(ach, [crate(11, 'achievement', 'shadow')]),
      boxAchDungeon: crateBox(ach, [crate(12, 'achievement')])
    };
    const emptyBox = crateBox(ach, []);   // no crates at all
    return { menu, section, dataTitle, boxes, emptyBox, subs };
  }
  function headingBefore(box) {
    const p = box.parentNode, i = p.children.indexOf(box);
    return i > 0 ? p.children[i - 1] : null;
  }

  let S = buildStatsMenu();
  Game.onMenu = 'stats';
  MOD.addStatsHeadings();

  eq('.section becomes a level 2 heading', S.section.getAttribute('aria-level'), '2');
  eq('.section gets heading role', S.section.getAttribute('role'), 'heading');
  const hDebug = headingBefore(S.boxes.boxDebug);
  ok('crate box gets a preceding heading', !!hDebug && hDebug.getAttribute('role') === 'heading');
  eq('box heading is level 4', hDebug && hDebug.getAttribute('aria-level'), '4');
  eq('debug pool named + counted', hDebug.textContent, 'Debug upgrades, 1 items');
  eq('normal upgrades box', headingBefore(S.boxes.boxNormal).textContent, 'Unlocked upgrades, 2 items');
  eq('cookie upgrades box', headingBefore(S.boxes.boxCookie).textContent, 'Cookie upgrades, 1 items');
  eq('prestige upgrades box', headingBefore(S.boxes.boxPrestige).textContent, 'Prestige upgrades, 1 items');
  eq('normal achievements box', headingBefore(S.boxes.boxAchNormal).textContent, 'Achievements, 3 items');
  eq('shadow box is NOT reported as "Achievements, 0 items"',
    headingBefore(S.boxes.boxAchShadow).textContent, 'Shadow achievements, 1 items');
  eq('dungeon achievements box', headingBefore(S.boxes.boxAchDungeon).textContent, 'Dungeon achievements, 1 items');
  eq('box itself becomes a group', S.boxes.boxAchShadow.getAttribute('role'), 'group');
  eq('group is labelled', S.boxes.boxAchShadow.getAttribute('aria-label'), 'Shadow achievements');
  ok('inline data .title is not promoted to a heading', S.dataTitle.getAttribute('role') === null);
  ok('an empty crate box gets no heading', headingBefore(S.emptyBox) === null ||
    headingBefore(S.emptyBox).getAttribute('aria-level') !== '4');

  const lvl4Before = S.menu._all().filter(e => e.getAttribute('aria-level') === '4').length;
  MOD.addStatsHeadings();
  eq('second pass adds no duplicate headings',
    S.menu._all().filter(e => e.getAttribute('aria-level') === '4').length, lvl4Before);

  S = buildStatsMenu(); Game.onMenu = 'prefs';
  MOD.addStatsHeadings();
  eq('no work when the stats menu is not open', S.section.getAttribute('role'), null);
  Game.onMenu = 'stats';

  S = buildStatsMenu(); Game.AchievementsById = {};
  MOD.addStatsHeadings();
  eq('shadow CLASS fallback when the pool lookup fails',
    headingBefore(S.boxes.boxAchShadow).textContent, 'Shadow achievements, 1 items');

  S = buildStatsMenu();
  MOD.enhanceMenuHeadings(S.menu);
  const subTitles = matchAll(S.menu, '.subsection > .title');
  eq('found all four subsection titles', subTitles.length, 4);
  ok('every subsection title is level 3', subTitles.every(t => t.getAttribute('aria-level') === '3'));
  ok('enhanceMenuHeadings leaves the inline data title alone', S.dataTitle.getAttribute('aria-level') === null);

  // =====================================================================
});
section("3. announce(): modal suppression", function () {
  need(['announce', 'announceUrgent', 'modalPanelOpen']);
  Game.promptOn = 0; clearSpoken();
  MOD.announce('background chatter');
  eq('speaks normally with no modal open', spoken.length, 1);

  Game.promptOn = 1; clearSpoken();
  MOD.announce('background chatter');
  eq('dropped while the game prompt is open', spoken.length, 0);
  MOD.announce('dialog says this', true);
  eq('force overrides suppression', spoken.length, 1);
  Game.promptOn = 0;

  const fakeDialog = new El('div'); fakeDialog.id = 'a11yUpgradeDialog'; DOC.body.appendChild(fakeDialog);
  clearSpoken();
  MOD.announce('background chatter');
  eq('dropped while our own dialog is open', spoken.length, 0);
  ok('modalPanelOpen() true for our dialog', MOD.modalPanelOpen() === true);
  fakeDialog.remove();
  ok('modalPanelOpen() false once the dialog is gone', MOD.modalPanelOpen() === false);
  clearSpoken();
  MOD.announce('back to normal');
  eq('speaks again after the dialog closes', spoken.length, 1);

  Game.promptOn = 1; clearSpoken();
  MOD._lastUrgentText = ''; MOD._lastUrgentTime = 0; MOD._announceProcessing = false;
  MOD.announceUrgent('GOLDEN COOKIE');
  eq('urgent is never suppressed by a modal', spoken.length, 1);
  Game.promptOn = 0;

  const savedPrompt = Object.getOwnPropertyDescriptor(Game, 'promptOn');
  Object.defineProperty(Game, 'promptOn', { get() { throw new Error('boom'); }, configurable: true });
  let threw = false;
  try { MOD.modalPanelOpen(); } catch (e) { threw = true; }
  ok('modalPanelOpen swallows a hostile Game.promptOn', !threw);
  Object.defineProperty(Game, 'promptOn', savedPrompt || { value: 0, writable: true, configurable: true });
  Game.promptOn = 0;

  // =====================================================================
});
section("4. Pantheon placement: verify then announce", function () {
  need(['createSpiritSlotButtons']);
  function makePantheon(slots, swaps) {
    const gods = {
      asceticism: { id: 0, name: 'Asceticism', slot: -1 },
      decadence: { id: 1, name: 'Decadence', slot: -1 },
      ruin: { id: 2, name: 'Ruin', slot: -1 }
    };
    const M = {
      gods, godsById: { 0: gods.asceticism, 1: gods.decadence, 2: gods.ruin },
      slot: slots.slice(), swaps: swaps, swapsUsed: 0, slotGodCalls: 0, lastSwapT: 99,
      // Mirrors minigamePantheon.js slotGod(): moves the god, swapping occupants.
      slotGod(god, slot) {
        M.slotGodCalls++;
        if (slot === god.slot) return;
        if (slot !== -1 && M.slot[slot] !== -1) {
          M.godsById[M.slot[slot]].slot = god.slot;
          if (god.slot !== -1) M.slot[god.slot] = M.slot[slot];
        } else if (god.slot !== -1) M.slot[god.slot] = -1;
        if (slot !== -1) M.slot[slot] = god.id;
        god.slot = slot;
      },
      useSwap(n) { M.swapsUsed += n; M.swaps = Math.max(0, M.swaps - n); }
    };
    for (let i = 0; i < M.slot.length; i++) if (M.slot[i] !== -1) M.godsById[M.slot[i]].slot = i;
    return M;
  }
  const SLOTS = ['Diamond', 'Ruby', 'Jade'];
  function pantheonRun(pan, godId, slotIndex) {
    Game.Objects['Temple'] = { id: 7, name: 'Temple', minigame: pan };
    MOD.enhancePantheonMinigame = function () {};   // avoid a full DOM rebuild in test
    DOC.body.children = [];
    const host = new El('div'); DOC.body.appendChild(host);
    const roster = new El('div'); roster.id = 'testPantheonRoster'; host.appendChild(roster);
    for (let i = 0; i < 3; i++) {
      const slot = new El('div'); slot.id = 'templeSlot' + i; host.appendChild(slot);
    }
    for (const god of Object.values(pan.godsById)) {
      const placeholder = new El('div'); placeholder.id = 'templeGodPlaceholder' + god.id;
      roster.appendChild(placeholder);
      const icon = new El('div'); icon.id = 'templeGod' + god.id;
      if (god.slot >= 0) l('templeSlot' + god.slot).appendChild(icon);
      else roster.insertBefore(icon, placeholder);
    }
    const anchor = l('templeGodPlaceholder' + godId);
    MOD.createSpiritSlotButtons(pan.godsById[godId], anchor, pan, SLOTS);
    const container = anchor.nextSibling;          // inserted after the anchor
    if (!container) throw new Error('slot buttons were never inserted');
    clearSpoken();
    container.children[slotIndex].click();
    return spoken.slice();
  }

  let pan = makePantheon([-1, -1, -1], 3);
  let said = pantheonRun(pan, 0, 0);
  eq('places into an empty slot', pan.slot[0], 0);
  eq('spends exactly one swap', pan.swapsUsed, 1);
  eq('announces the placement', said[0], 'Asceticism placed in Diamond slot');
  eq('accepted placement refreshes the native swap readout', pan.lastSwapT, 0);
  ok('empty-slot placement moves its native icon too', l('templeGod0').parentNode === l('templeSlot0'));

  pan = makePantheon([0, -1, -1], 3);
  said = pantheonRun(pan, 0, 0);
  eq('already in that slot says so plainly', said[0], 'Asceticism is already in the Diamond slot');
  eq('already in slot spends no swap', pan.swapsUsed, 0);
  eq('already in slot never calls slotGod', pan.slotGodCalls, 0);

  // Refusal is still required without worship swaps, not merely because occupied.
  // The old occupied-with-swaps assertion pinned a restriction native dropGod lacks.
  pan = makePantheon([1, -1, -1], 0);
  said = pantheonRun(pan, 0, 0);
  eq('occupied-slot placement without swaps is refused', said[0], 'Cannot place Asceticism. No worship swaps available.');
  eq('refusal spends no swap', pan.swapsUsed, 0);
  eq('refusal leaves the incumbent in its slot', pan.slot[0], 1);
  eq('refusal never invokes slotGod', pan.slotGodCalls, 0);
  eq('refusal does not reset the swap readout', pan.lastSwapT, 99);

  pan = makePantheon([1, -1, -1], 3);
  said = pantheonRun(pan, 0, 0);
  eq('a roster spirit can replace an occupied slot', pan.slot[0], 0);
  eq('the displaced spirit returns to the roster in game state', pan.godsById[1].slot, -1);
  eq('a replacement costs exactly one worship swap', pan.swapsUsed, 1);
  eq('replacement announces its verified result', said[0], 'Asceticism placed in Diamond slot');
  ok('replacement moves the selected native icon into the slot', l('templeGod0').parentNode === l('templeSlot0'));
  ok('replacement returns the displaced native icon to its placeholder',
    l('templeGod1').nextSibling === l('templeGodPlaceholder1'));
  eq('returned spirit placeholder remains hidden', l('templeGodPlaceholder1').style.display, 'none');

  pan = makePantheon([1, 0, 2], 2);
  said = pantheonRun(pan, 0, 0);
  eq('two occupied slots exchange their spirit IDs', JSON.stringify(pan.slot), JSON.stringify([0, 1, 2]));
  eq('the displaced spirit inherits the previous slot', pan.godsById[1].slot, 1);
  eq('an exchange spends one swap, not two', pan.swapsUsed, 1);
  eq('one available swap remains after the exchange', pan.swaps, 1);
  eq('an exchange is confirmed once', said.length, 1);
  ok('both native icons follow their new slots',
    l('templeGod0').parentNode === l('templeSlot0') && l('templeGod1').parentNode === l('templeSlot1'));
  ok('the unrelated third spirit does not move', l('templeGod2').parentNode === l('templeSlot2'));

  pan = makePantheon([1, 0, -1], 0);
  said = pantheonRun(pan, 0, 0);
  eq('an occupied-to-occupied exchange is refused without swaps', pan.slotGodCalls, 0);
  eq('a refused exchange leaves both slots unchanged', JSON.stringify(pan.slot), JSON.stringify([1, 0, -1]));
  eq('a refused exchange spends nothing', pan.swapsUsed, 0);

  pan = makePantheon([-1, -1, -1], 0);
  said = pantheonRun(pan, 0, 1);
  eq('no swaps left is refused with a reason', said[0], 'Cannot place Asceticism. No worship swaps available.');
  eq('no swaps leaves the slot empty', pan.slot[1], -1);
  eq('no swaps spends nothing', pan.swapsUsed, 0);

  pan = makePantheon([-1, -1, -1], 3);
  pan.slotGod = function () { pan.slotGodCalls++; };      // silently does nothing
  said = pantheonRun(pan, 0, 2);
  eq('a silent slotGod failure is reported, not assumed',
    said[0], 'Could not place Asceticism in the Jade slot');
  eq('a failed placement spends no swap', pan.swapsUsed, 0);

  pan = makePantheon([1, 0, -1], 3);
  pan.slotGod = function () { pan.slotGodCalls++; };
  said = pantheonRun(pan, 0, 0);
  eq('a failed exchange is not announced as success', said[0], 'Could not place Asceticism in the Diamond slot');
  eq('a failed exchange spends no swap', pan.swapsUsed, 0);
  ok('a failed exchange moves neither native icon',
    l('templeGod0').parentNode === l('templeSlot1') && l('templeGod1').parentNode === l('templeSlot0'));

  pan = makePantheon([-1, -1, -1], 3);
  pan.slotGod = function () { throw new Error('game blew up'); };
  said = pantheonRun(pan, 1, 0);
  eq('a throwing slotGod is announced, not silent', said[0], 'Error placing Decadence');

  // =====================================================================
});
section("5. Dragon aura prompt safety net", function () {
  need(['labelDragonAuraPrompt', 'wrapPermanentSlotFunctions']);
  Game.dragonAuras = {
    0: { name: 'No aura', dname: 'No aura', desc: 'Select an aura.' },
    1: { name: 'Breath of Milk', dname: 'Milchhauch', desc: 'Kittens are <b>5%</b> more effective.' },
    4: { name: 'Reaper of Fields', dname: 'Feldschnitter', desc: 'Golden cookies may trigger a <b>Dragon Harvest</b>.' }
  };
  Game.dragonAura = 1; Game.dragonAura2 = 0;
  Game.SelectingDragonAura = 1;
  function buildAuraPrompt(touch) {
    DOC.body.children = []; DOC._focused = null;
    const pc = new El('div'); pc.id = 'promptContentPickDragonAura'; DOC.body.appendChild(pc);
    [0, 1, 4].forEach(i => {
      const c = new El('div'); c.className = 'crate enabled';
      c.setAttribute(touch ? 'ontouchend' : 'onclick', "PlaySound('snd/tick.mp3');Game.SetDragonAura(" + i + ",0);");
      pc.appendChild(c);
    });
    const junk = new El('div'); junk.className = 'crate'; pc.appendChild(junk);  // no handler
    return pc;
  }
  let pc = buildAuraPrompt(false);
  clearSpoken();
  MOD.labelDragonAuraPrompt(0, 'open');
  let labelled = matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label'));
  eq('labels every aura crate that has a handler', labelled.length, 3);
  // dname, not name: the game localizes aura names at src/main.js:14851, and
  // every other aura readout in the mod reads dname.
  // The space before the full stop is stripHtml's doing (main.js:5183 replaces
  // each tag with a space); it is pre-existing, mod-wide, and out of scope here.
  eq('label uses the localized name (dname), not the English key',
    labelled[2].getAttribute('aria-label'),
    'Feldschnitter. Golden cookies may trigger a Dragon Harvest .');
  eq('the equipped aura is marked as current', labelled[1].getAttribute('aria-label'),
    'Current aura. Milchhauch. Kittens are 5% more effective.');
  eq('aura crate gets a button role', labelled[0].getAttribute('role'), 'button');
  eq('aura crate gets a tab stop', labelled[0].getAttribute('tabindex'), '0');
  eq('announces the aura count and how to apply', spoken[0],
    '3 dragon auras available. Tab through them, press Enter to choose one, then Confirm to apply.');
  ok('focus lands on the first labelled crate', DOC._focused === labelled[0]);
  ok('a handler-less crate is left alone', matchAll(pc, '.crate')[3].getAttribute('aria-label') === null);

  // A pending selection that is not the equipped aura reads as "Selected.",
  // matching the inline dragon panel picker's wording.
  Game.SelectingDragonAura = 4;
  MOD.labelDragonAuraPrompt(0, 'quiet');
  eq('a pending, not yet applied pick reads as Selected',
    matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label'))[2].getAttribute('aria-label'),
    'Selected. Feldschnitter. Golden cookies may trigger a Dragon Harvest .');
  Game.SelectingDragonAura = 1;

  // Slot 1 reads dragonAura2, so the "current" marker must follow the slot.
  MOD.labelDragonAuraPrompt(1, 'quiet');
  eq('slot 1 marks dragonAura2 as current, not dragonAura',
    matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label'))[0].getAttribute('aria-label'),
    'Current aura. No aura. Select an aura.');

  const bogus = new El('div'); bogus.className = 'crate';
  bogus.setAttribute('onclick', 'Game.SetDragonAura(99,0);');
  pc.appendChild(bogus);
  clearSpoken();
  MOD.labelDragonAuraPrompt(0, 'quiet');
  ok('an unknown aura id is skipped, not invented', bogus.getAttribute('aria-label') === null);
  eq('a quiet pass stays silent', spoken.length, 0);

  pc = buildAuraPrompt(true);
  clearSpoken();
  MOD.labelDragonAuraPrompt(0, 'open');
  eq('reads the ontouchend handler too (Game.clickStr on touch)',
    matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label')).length, 3);
  {
    const target = matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label'))[0];
    let clicked = 0;
    target.addEventListener('click', () => { clicked++; });
    target.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    ok('Enter activates an aura crate', clicked === 1);
    let clicked2 = false;
    const t2 = matchAll(pc, '.crate').filter(c => c.getAttribute('aria-label'))[1];
    t2.addEventListener('click', () => { clicked2 = true; });
    t2.dispatch('keydown', { key: ' ', preventDefault() {} });
    ok('Space activates an aura crate', clicked2);
    // Relabelling re-runs on every refresh pass, so the keydown listener must
    // be attached once per node or one Enter would fire two clicks.
    clicked = 0;
    MOD.labelDragonAuraPrompt(0, 'quiet');
    MOD.labelDragonAuraPrompt(0, 'quiet');
    target.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    eq('relabelling does not stack a second keydown listener', clicked, 1);
  }
  DOC.body.children = []; clearSpoken();
  let auraThrew = false;
  try { MOD.labelDragonAuraPrompt(0, 'open'); } catch (e) { auraThrew = true; }
  ok('missing aura prompt is a silent no-op', !auraThrew && spoken.length === 0);

  {
    // Game.Prompt rewrites promptL.innerHTML wholesale (src/main.js:6334), and
    // SetDragonAura re-enters SelectDragonAura with update = 1 on every crate
    // click (src/main.js:14916). So a refresh destroys our labelled crates and
    // hands back fresh, unlabelled ones: the wrapper MUST relabel on a refresh.
    let rebuilt = null;
    Game.SelectDragonAura = function (slot, update) {
      rebuilt = buildAuraPrompt(false);   // simulate the innerHTML rebuild
    };
    delete Game.SelectDragonAura._a11yWrapped;
    MOD.wrapPermanentSlotFunctions();
    ok('SelectDragonAura is wrapped', Game.SelectDragonAura._a11yWrapped === true);
    const wrapped = Game.SelectDragonAura;
    MOD.wrapPermanentSlotFunctions();
    ok('re-wrapping SelectDragonAura is refused', Game.SelectDragonAura === wrapped);

    timers.length = 0; clearSpoken();
    Game.SelectingDragonAura = 1;
    Game.SelectDragonAura(0, false);
    let live = matchAll(rebuilt, '.crate').filter(c => c.getAttribute('aria-label'));
    eq('opening the prompt labels the crates', live.length, 3);
    ok('opening focuses the first crate', DOC._focused === live[0]);

    // The refresh pass: this is the case the old code skipped entirely.
    timers.length = 0; clearSpoken();
    Game.SelectingDragonAura = 4;            // as SetDragonAura would set it
    Game.SelectDragonAura(0, 1);
    live = matchAll(rebuilt, '.crate').filter(c => c.getAttribute('aria-label'));
    eq('a refresh relabels the rebuilt crates', live.length, 3);
    eq('a refresh confirms what was picked', spoken[0],
      'Selected: Feldschnitter. Choose Confirm to apply.');
    ok('a refresh restores focus to the picked crate',
      DOC._focused === live[2], 'focused=' + (DOC._focused && DOC._focused.getAttribute('aria-label')));
    // The deferred pass must not speak a second time.
    const spokenAfterRefresh = spoken.length;
    runTimers();
    eq('the deferred pass adds no extra speech', spoken.length, spokenAfterRefresh);
  }

  {
    // The generic Game.Prompt handler focuses the h3 100 ms after every build
    // (main.js:273), while a refresh restores focus to the picked crate at
    // 0 ms. Without the claim flag the later heading focus wins, so the
    // player's keypress reads the dialog title instead of their choice.
    need(['focusPromptDefault']);
    let rebuilt = null;
    Game.SelectDragonAura = function (slot, update) {
      rebuilt = buildAuraPrompt(false);                 // innerHTML rebuild
      const h = new El('h3'); h.textContent = "Set your dragon's aura";
      rebuilt.appendChild(h);
    };
    delete Game.SelectDragonAura._a11yWrapped;
    MOD.promptFocusClaimed = false;                     // as Game.Prompt resets
    MOD.wrapPermanentSlotFunctions();

    timers.length = 0; clearSpoken();
    Game.SelectingDragonAura = 4;
    Game.SelectDragonAura(0, 1);                        // the refresh pass
    const live = matchAll(rebuilt, '.crate').filter(c => c.getAttribute('aria-label'));
    ok('a refresh claims prompt focus', MOD.promptFocusClaimed === true);
    // Now run the real generic handler, as the 100 ms timer does in game.
    const moved = MOD.focusPromptDefault(rebuilt, []);
    ok('the generic handler stands down after a claim', moved === false);
    ok('focus stays on the picked crate, not the heading', DOC._focused === live[2],
      'focused=' + (DOC._focused && (DOC._focused.getAttribute('aria-label') || DOC._focused.tagName)));

    // With no claim, the same handler must still focus the heading: the
    // stand-down must not break ordinary prompts.
    MOD.promptFocusClaimed = false;
    DOC._focused = null;
    ok('an unclaimed prompt still focuses its heading',
      MOD.focusPromptDefault(rebuilt, []) === true &&
      DOC._focused === rebuilt.querySelector('h3'));
    // Headingless prompt falls back to the first option link.
    MOD.promptFocusClaimed = false;
    DOC._focused = null;
    const bare = new El('div');
    const opt = new El('a'); opt.className = 'option';
    ok('a headingless prompt focuses the first option',
      MOD.focusPromptDefault(bare, [opt]) === true && DOC._focused === opt);
  }

  // =====================================================================
});
function makePickerRoot() {
  DOC.body.children = []; DOC._focused = null;
  return DOC.body.appendChild(new El('div'));
}

function buildPermaPrompt(n, wrap = makePickerRoot(), selected = -1) {
  const pc = new El('div'); pc.id = 'promptContentPickPermaUpgrade'; wrap.appendChild(pc);
  const heading = pc.appendChild(new El('h3'));
  heading.textContent = 'Pick an upgrade to make permanent';
  const preview = pc.appendChild(new El('div')); preview.id = 'upgradeToSlotWrap';
  preview.style.display = selected === -1 ? 'none' : 'block';
  const list = pc.appendChild(new El('div')); list.className = 'block crateBox';
  Game.UpgradesById = {};
  Game.SelectingPermanentUpgrade = selected;
  function makeCrate(i, id) {
    Game.UpgradesById[i] = { id: i, name: 'Upgrade ' + i, desc: 'Does <b>thing</b> ' + i + '.' };
    const c = new El('button');
    c.id = id; c.className = 'crate upgrade enabled';
    c.setAttribute('data-id', String(i));
    const lab = new El('label'); lab.className = 'srOnly'; c.appendChild(lab);
    return c;
  }
  // The host keeps a real button in the preview even when its wrapper is hidden.
  const previewCrate = preview.appendChild(makeCrate(selected === -1 ? 0 : selected, 'upgradeToSlot'));
  previewCrate.focus = function () {
    if (preview.style.display !== 'none') El.prototype.focus.call(this);
  };
  const choices = [];
  for (let i = 1; i <= n; i++) choices.push(list.appendChild(makeCrate(i, 'upgradeForPermanent' + i)));
  const opt = new El('a'); opt.className = 'option'; opt.textContent = 'Confirm'; wrap.appendChild(opt);
  const cancel = new El('a'); cancel.className = 'option'; cancel.textContent = 'Cancel'; wrap.appendChild(cancel);
  return { pc, wrap, opt, cancel, heading, preview, previewCrate, choices };
}

section("6. Permanent slot picker: focus + count", function () {
  need(['labelPermanentUpgradePrompt', 'focusPromptDefault']);
  const mod = Object.create(MOD);
  const oldUpgrades = Game.UpgradesById, oldSelection = Game.SelectingPermanentUpgrade;
  function open(count, selected = -1) {
    mod.promptFocusClaimed = false;
    clearSpoken();
    return buildPermaPrompt(count, makePickerRoot(), selected);
  }
  try {
    let PP = open(4);
    mod.labelPermanentUpgradePrompt();
    eq('announces how many upgrades are on offer', spoken[0], '4 upgrades available to slot');
    const permaCrates = PP.choices;
    ok('focus lands on the first crate', DOC.activeElement === permaCrates[0] && mod.promptFocusClaimed);
    eq('crate carries name + description', permaCrates[0].getAttribute('aria-label'), 'Upgrade 1. Does thing 1.');
    eq('srOnly label is filled too', permaCrates[0].children[0].textContent, 'Upgrade 1. Does thing 1.');
    eq('option link becomes a button', PP.opt.getAttribute('role'), 'button');
    eq('hidden preview is not labelled as a choice', PP.previewCrate.getAttribute('aria-label'), null);

    permaCrates[2].focus();
    clearSpoken();
    mod.labelPermanentUpgradePrompt();
    ok('re-labelling does not yank focus back to the top', DOC.activeElement === permaCrates[2]);
    eq('re-labelling stays silent', spoken.length, 0);

    PP = open(1, 99);
    mod.labelPermanentUpgradePrompt();
    eq('singular wording for a single upgrade', spoken[0], '1 upgrade available to slot');
    ok('occupied preview does not take initial focus', DOC.activeElement === PP.choices[0]);
    eq('occupied preview retains its separate selected label', PP.previewCrate.getAttribute('aria-label'),
      'Selected upgrade: Upgrade 99. Does thing 99.');

    PP = open(0, 99);
    mod.labelPermanentUpgradePrompt();
    eq('an empty list is still announced', spoken[0], '0 upgrades available to slot');
    ok('an empty list focuses nothing', DOC.activeElement === null && !mod.promptFocusClaimed);
    ok('an empty list leaves the heading focus fallback available',
      mod.focusPromptDefault(PP.pc, [PP.opt, PP.cancel]) && DOC.activeElement === PP.heading);

    PP = open(1);
    PP.choices[0].focus = () => {}; // A browser focus request can silently fail.
    mod.labelPermanentUpgradePrompt();
    ok('a refused focus request does not claim prompt focus', !mod.promptFocusClaimed);
    ok('a refused focus request leaves the heading fallback available',
      mod.focusPromptDefault(PP.pc, [PP.opt, PP.cancel]) && DOC.activeElement === PP.heading);
  } finally {
    Game.UpgradesById = oldUpgrades; Game.SelectingPermanentUpgrade = oldSelection;
  }

  // =====================================================================
});
section('Custom permanent slot dialog: refresh, exit and reopen', function () {
  need(['enhancePermanentUpgradeSlots', 'showUpgradeSelectionDialog']);
  const slots = Game.permanentUpgrades, upgrades = Game.UpgradesById;
  const slot = new El('div'); slot.id = 'permanentUpgradeSlot0';
  function key(el, key, extra = {}) {
    const event = { key, target: DOC.activeElement, ...extra,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    el.dispatch('keydown', event);
    return event;
  }
  function open() {
    clearSpoken(); slot.focus(); key(slot, 'Enter');
    return l('a11yUpgradeDialog');
  }
  try {
    DOC.body.children = []; DOC.body.appendChild(slot);
    Game.permanentUpgrades = [-1, -1, -1, -1, -1];
    Game.UpgradesById = [0, 1].map(id => ({ id, bought: 1, name: 'Item ' + id, dname: 'Choice ' + id }));
    MOD.enhancePermanentUpgradeSlots(); MOD.enhancePermanentUpgradeSlots();
    let dialog = open();
    const [clear, first, second, cancel] = dialog.querySelectorAll('button');
    ok('slot dialog starts on the first upgrade button', DOC.activeElement === first);
    eq('upgrade keeps native button semantics', first.getAttribute('role'), null);
    key(first, 'ArrowDown');
    ok('Down moves to the next upgrade without changing the slot', DOC.activeElement === second && Game.permanentUpgrades[0] === -1);
    cancel.focus(); key(dialog, 'Tab');
    ok('Tab at Cancel wraps inside the dialog', DOC.activeElement === clear);
    clear.focus(); key(dialog, 'Tab', { shiftKey: true });
    ok('Shift Tab at Clear returns to Cancel', DOC.activeElement === cancel);
    second.focus(); second.click();
    eq('selection sets the intended slot', Game.permanentUpgrades[0], 1);
    ok('selection returns focus to the updated slot', DOC.activeElement === slot && slot.getAttribute('aria-label').includes('Choice 1'));
    dialog = open();
    eq('reopening after selection announces one dialog', spoken.length, 1);
    const staleClear = dialog.querySelector('button');
    const escape = key(dialog, 'Escape');
    ok('Escape is consumed before reaching background close handlers', escape.defaultPrevented && escape.stopped);
    ok('Escape dismisses only this dialog and restores the opener', !l('a11yUpgradeDialog') && DOC.activeElement === slot);
    staleClear.click();
    eq('a dismissed dialog cannot clear the slot', Game.permanentUpgrades[0], 1);
    dialog = open(); dialog.querySelectorAll('button').at(-1).click();
    ok('Cancel returns to the opener without a change', DOC.activeElement === slot && Game.permanentUpgrades[0] === 1);
    dialog = open(); dialog.querySelector('button').click();
    ok('Clear returns to the labelled empty slot', DOC.activeElement === slot && Game.permanentUpgrades[0] === -1 && slot.getAttribute('aria-label').includes('Empty'));
    Game.permanentUpgrades[0] = 0; MOD.enhancePermanentUpgradeSlots();
    ok('a later refresh reads current slot contents without rebinding', slot.getAttribute('aria-label').includes('Choice 0'));
    dialog = open();
    eq('reopening after clear still announces one dialog', spoken.length, 1);
    eq('one click listener survives repeated refreshes', slot._listeners.click.length, 1);
    eq('one key listener survives repeated refreshes', slot._listeners.keydown.length, 1);
  } finally {
    Game.permanentUpgrades = slots; Game.UpgradesById = upgrades;
    DOC.body.children = []; DOC._focused = null; clearSpoken();
  }
});

const pickerTestModes = {
  0: { name: 'None', dname: 'Keine', desc: 'No special modifier.' },
  1: { name: 'Born again', dname: 'Neugeboren', desc: 'Everything is <b>reset</b>.' }
};

function buildChallengePrompt(wrap = makePickerRoot()) {
  const byId = {};
  const pc = new El('div'); pc.id = 'promptContentPickChallengeMode'; wrap.appendChild(pc);
  const h = new El('h3'); h.textContent = 'Select a challenge mode'; pc.appendChild(h);
  for (const i in Game.ascensionModes) {
    const c = new El('div'); c.className = 'crate enabled';
    c.id = 'challengeModeSelector' + i;
    pc.appendChild(c); byId[c.id] = c;
  }
  const opt = new El('a'); opt.className = 'option'; opt.textContent = 'Confirm'; wrap.appendChild(opt);
  return { pc, wrap, opt, byId };
}

section("7. Challenge mode prompt: rebuild survival", function () {
  need(['labelChallengeModePrompt']);
  // Game.PickAscensionMode re-enters ITSELF on every crate click
  // (src/main.js:4036) and Game.Prompt rewrites promptL.innerHTML wholesale
  // (src/main.js:6334), so each pick hands back brand new, unlabelled crates.
  Game.ascensionModes = pickerTestModes;
  Game.nextAscensionMode = 0;

  let CP = buildChallengePrompt(), byId = CP.byId;
  clearSpoken();
  MOD.promptFocusClaimed = false;
  MOD.labelChallengeModePrompt('open');
  eq('labels each challenge mode crate with its localized name',
    byId.challengeModeSelector1.getAttribute('aria-label'), 'Neugeboren. Everything is reset .');
  eq('marks the currently selected mode',
    byId.challengeModeSelector0.getAttribute('aria-label'),
    'Keine. Currently selected. No special modifier.');
  eq('crate gets a button role', byId.challengeModeSelector0.getAttribute('role'), 'button');
  eq('crate gets a tab stop', byId.challengeModeSelector0.getAttribute('tabindex'), '0');
  eq('option link becomes a button', CP.opt.getAttribute('role'), 'button');
  // On a first open the generic Game.Prompt handler reads the whole dialog, so
  // the labeller must NOT claim focus and must stay silent.
  eq('opening the prompt adds no speech of its own', spoken.length, 0);
  ok('opening leaves focus to the generic prompt handler',
    MOD.promptFocusClaimed === false);

  {
    const target = byId.challengeModeSelector1;
    let clicked = 0;
    target.addEventListener('click', () => { clicked++; });
    target.dispatch('keydown', { key: 'Enter', preventDefault() {}, target });
    ok('Enter activates a challenge mode crate', clicked === 1);
    target.dispatch('keydown', { key: ' ', preventDefault() {}, target });
    ok('Space activates a challenge mode crate', clicked === 2);
    MOD.labelChallengeModePrompt('open');
    MOD.labelChallengeModePrompt('open');
    clicked = 0;
    target.dispatch('keydown', { key: 'Enter', preventDefault() {}, target });
    eq('relabelling does not stack a second keydown listener', clicked, 1);
  }

  // The rebuild: the player picked mode 1, so the game rebuilt the prompt and
  // destroyed the crate they activated. Focus must land on its replacement and
  // the new pick must be spoken, or the keypress produces no speech at all.
  CP = buildChallengePrompt(); byId = CP.byId;
  Game.nextAscensionMode = 1;
  clearSpoken();
  MOD.promptFocusClaimed = false;
  MOD.labelChallengeModePrompt('refresh');
  eq('a rebuild relabels the fresh crates',
    matchAll(CP.pc, '.crate').filter(c => c.getAttribute('aria-label')).length, 2);
  eq('a rebuild confirms what was picked', spoken[0],
    'Selected: Neugeboren. Choose Confirm to apply.');
  ok('a rebuild restores focus to the picked crate',
    DOC._focused === byId.challengeModeSelector1,
    'focused=' + (DOC._focused && DOC._focused.id));
  ok('a rebuild claims focus so the heading handler stands down',
    MOD.promptFocusClaimed === true);
  ok('the generic handler then leaves the crate alone',
    MOD.focusPromptDefault(CP.pc, [CP.opt]) === false &&
    DOC._focused === byId.challengeModeSelector1);

  // A mode with no dname must still read, and an absent crate must not throw.
  Game.ascensionModes = { 0: { name: 'None' }, 7: { name: 'Ghost' } };
  Game.nextAscensionMode = 0;
  CP = buildChallengePrompt(); byId = CP.byId;
  byId.challengeModeSelector7.remove();
  delete byId.challengeModeSelector7;          // crate missing from the DOM
  clearSpoken();
  let cmThrew = false;
  try { MOD.labelChallengeModePrompt('open'); } catch (e) { cmThrew = true; }
  ok('a missing crate is skipped, not fatal', !cmThrew);
  eq('falls back to name when dname is absent',
    byId.challengeModeSelector0.getAttribute('aria-label'), 'None. Currently selected.');
  ok('a description-less label carries no trailing space',
    !/\s$/.test(byId.challengeModeSelector0.getAttribute('aria-label')));

  DOC.body.children = []; clearSpoken();
  let gone = false;
  try { MOD.labelChallengeModePrompt('refresh'); } catch (e) { gone = true; }
  ok('a closed prompt is a silent no-op', !gone && spoken.length === 0);

  // =====================================================================
});
section('Native picker wrappers: only the current open picker owns delayed work', function () {
  const gameKeys = ['Prompt', 'ShowMenu', 'PickAscensionMode', 'AssignPermanentSlot',
    'PutUpgradeInPermanentSlot', 'UpdateAscensionModePrompt', 'SelectDragonAura',
    'promptOn', 'ascensionModes', 'nextAscensionMode', 'UpgradesById', 'SelectingPermanentUpgrade'];
  const oldGame = Object.fromEntries(gameKeys.map(key => [key, Game[key]]));
  const oldChildren = DOC.body.children, oldFocus = DOC._focused, oldL = global.l;
  const oldTimers = timers.splice(0), oldClock = clock, oldSeq = timerSeq, oldSpoken = spoken.slice();
  const mod = Object.create(MOD);
  const receiver = {}, extra = {};
  let challenge, permanent, selected, call;
  try {
    const prompt = makePickerRoot(); prompt.id = 'prompt';
    const content = new El('div'); content.id = 'promptContent'; prompt.appendChild(content);
    const outside = DOC.body.appendChild(new El('button'));
    global.l = id => DOC.getElementById(id);
    Game.promptOn = 0;
    Game.ascensionModes = pickerTestModes;
    Game.ShowMenu = Game.UpdateAscensionModePrompt = Game.SelectDragonAura = function () {};
    Game.Prompt = function (render) {
      Game.promptOn = 1; prompt.style.display = ''; DOC._focused = null;
      for (const child of [...content.children]) child.remove();
      return render(content);
    };
    Game.PickAscensionMode = function (mode) {
      call = [this, ...arguments]; Game.nextAscensionMode = mode;
      return Game.Prompt(wrap => (challenge = buildChallengePrompt(wrap)));
    };
    Game.AssignPermanentSlot = function () {
      call = [this, ...arguments];
      return Game.Prompt(wrap => (permanent = buildPermaPrompt(2, wrap)));
    };
    Game.PutUpgradeInPermanentSlot = function (upgrade, slot) {
      call = [this, ...arguments]; Game.SelectingPermanentUpgrade = upgrade;
      for (const child of [...permanent.preview.children]) child.remove();
      selected = permanent.preview.appendChild(new El('button'));
      selected.className = 'crate'; selected.setAttribute('data-id', upgrade);
      return slot;
    };
    mod.wrapPermanentSlotFunctions();
    installGamePromptWrapper(mod);

    const mode = id => challenge.byId['challengeModeSelector' + id];
    const firstUpgrade = () => permanent.choices[0];
    function dismiss() {
      Game.promptOn = 0; prompt.style.display = 'none'; outside.focus();
    }
    function checkSilentOldDeadline(name, target) {
      ok(name + ' preserves outside focus', DOC.activeElement === outside);
      eq(name + ' stays silent', spoken.join('|'), '');
      eq(name + ' leaves labels alone', target.getAttribute('aria-label'), null);
    }

    clearSpoken();
    const opened = Game.PickAscensionMode.call(receiver, 0, extra);
    ok('challenge wrapper preserves receiver, arguments and result',
      call[0] === receiver && call[1] === 0 && call[2] === extra && opened === challenge);
    runTimers(50);
    eq('current challenge opening labels the new crates', mode(1).getAttribute('role'), 'button');
    runTimers(50);
    ok('challenge opening leaves focus to the generic heading', DOC.activeElement === challenge.pc.querySelector('h3'));
    Game.PickAscensionMode(1); runTimers(50);
    eq('current challenge refresh submits the localized choice once', spoken.join('|'),
      'Selected: Neugeboren. Choose Confirm to apply.');
    runTimers(50);
    ok('the generic deadline leaves focus on the refreshed choice', DOC.activeElement === mode(1));

    clearSpoken();
    Game.PickAscensionMode(1); runTimers(20); Game.PickAscensionMode(0); outside.focus();
    runTimers(30);
    checkSilentOldDeadline('superseded challenge refresh', mode(0));
    runTimers(20);
    eq('latest challenge deadline submits only the current choice', spoken.join('|'),
      'Selected: Keine. Choose Confirm to apply.');
    ok('latest challenge deadline focuses the new selected crate', DOC.activeElement === mode(0));
    runTimers(50); clearSpoken();

    Game.PickAscensionMode(1); dismiss(); runTimers(100);
    checkSilentOldDeadline('dismissed challenge refresh with retained markup', mode(1));

    // Deliberately reuse the same picker node in a new generic prompt build.
    // Element identity alone cannot tell these builds apart.
    Game.PickAscensionMode(0); Game.PickAscensionMode(1); runTimers(20);
    Game.Prompt(wrap => wrap.appendChild(challenge.pc)); outside.focus(); runTimers(30);
    checkSilentOldDeadline('challenge refresh across a reused picker node', mode(1));
    dismiss(); runTimers(); clearSpoken();

    Game.PickAscensionMode(0); Game.PickAscensionMode(1); challenge.pc.remove(); outside.focus();
    runTimers(50);
    checkSilentOldDeadline('removed challenge picker', mode(1));
    dismiss(); runTimers(); clearSpoken();

    const originalSlot = Game.AssignPermanentSlot.call(receiver, 0, extra);
    ok('permanent picker wrapper preserves receiver, arguments and result',
      call[0] === receiver && call[1] === 0 && call[2] === extra && originalSlot === permanent);
    runTimers(20); Game.AssignPermanentSlot(1); outside.focus(); runTimers(30);
    checkSilentOldDeadline('superseded permanent picker opening', firstUpgrade());
    runTimers(20);
    eq('current permanent picker supplies the upgrade label', firstUpgrade().getAttribute('aria-label'),
      'Upgrade 1. Does thing 1.');
    eq('current permanent picker submits the count once', spoken.join('|'), '2 upgrades available to slot');
    runTimers(50);
    ok('current permanent picker focuses its first crate', DOC.activeElement === firstUpgrade());
    ok('permanent choice keeps native button keyboard activation',
      firstUpgrade().tagName === 'BUTTON' && !(firstUpgrade()._listeners.keydown || []).length);

    clearSpoken();
    const originalPut = Game.PutUpgradeInPermanentSlot.call(receiver, 1, 1, extra);
    ok('permanent selection wrapper preserves receiver, arguments and result',
      call[0] === receiver && call[1] === 1 && call[2] === 1 && call[3] === extra && originalPut === 1);
    eq('permanent selection still submits immediate feedback', spoken.join('|'), 'Selected: Upgrade 1');
    runTimers(20); Game.PutUpgradeInPermanentSlot(2, 1); runTimers(30);
    eq('an older selection does not label the replacement preview early', selected.getAttribute('aria-label'), null);
    runTimers(20);
    eq('the current selection labels its own preview', selected.getAttribute('aria-label'),
      'Selected upgrade: Upgrade 2. Does thing 2.');
    ok('selection relabelling keeps focus on the existing control', DOC.activeElement === firstUpgrade());

    Game.PutUpgradeInPermanentSlot(1, 1); dismiss(); clearSpoken(); runTimers(50);
    checkSilentOldDeadline('dismissed permanent selection with retained markup', selected);
    Game.AssignPermanentSlot(2); dismiss(); runTimers(100);
    checkSilentOldDeadline('dismissed permanent picker opening with retained markup', firstUpgrade());

    Game.AssignPermanentSlot(2); runTimers(100);
    const slotsBeforeCancel = Game.permanentUpgrades.join(',');
    let cancels = 0;
    permanent.cancel.addEventListener('click', () => { cancels++; dismiss(); });
    const cancelKey = { key: 'Enter', preventDefault() { this.defaultPrevented = true; } };
    permanent.cancel.dispatch('keydown', cancelKey);
    ok('Cancel reaches the host close action once without changing slots',
      cancels === 1 && cancelKey.defaultPrevented && !Game.promptOn &&
      Game.permanentUpgrades.join(',') === slotsBeforeCancel);
  } finally {
    Object.assign(Game, oldGame); global.l = oldL;
    DOC.body.children = oldChildren; DOC._focused = oldFocus;
    timers.splice(0, timers.length, ...oldTimers); clock = oldClock; timerSeq = oldSeq;
    spoken.splice(0, spoken.length, ...oldSpoken);
  }
});
section("8. Source invariants: no duplicate game-function wrappers", function () {
  // Structural check on the source text, because the harness never calls init()
  // and so cannot see two wrappers installed on the same game function. A
  // duplicate wrapper is silent: both run, the later one wins, and the earlier
  // one's labels are overwritten 50 ms after the player opens the dialog.
  const text = fs.readFileSync(MAIN, 'utf8');
  const counts = {};
  const re = /Game\.([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function/g;
  let m;
  while ((m = re.exec(text)) !== null) counts[m[1]] = (counts[m[1]] || 0) + 1;

  // Known-good multiples: short lived capture wrappers that save the original
  // and restore it in the same call, plus one guarded persistent Popup wrapper.
  const allowed = { Notify: 3, Popup: 2 };
  const offenders = Object.keys(counts)
    .filter(k => counts[k] > (allowed[k] || 1))
    .map(k => k + ' x' + counts[k]);
  ok('each game function is wrapped exactly once', offenders.length === 0,
    offenders.join(', '));

  // PickAscensionMode specifically: it used to be wrapped twice, and the second
  // wrapper called a now deleted labeller that dropped the descriptions.
  eq('Game.PickAscensionMode is wrapped once', counts.PickAscensionMode, 1);
  // Match a definition or a call, not a bare mention: the comment explaining
  // why the duplicate was removed names the old function on purpose.
  ok('the superseded labelChallengeModeSelector is neither defined nor called',
    !/labelChallengeModeSelector\s*(?::\s*function|\()/.test(text));
  // =====================================================================
});
section("9. Display cleanup preserves gameplay controls", function () {
  need(['findAndLabelUnknownDisplays', 'labelMysteryElements', 'updateMainInterfaceDisplays', 'labelBuildingRows']);

  function fixture() {
    DOC.body.children = []; DOC._focused = null;
    function node(parent, tag, id, text) {
      const el = new El(tag); el.id = id;
      if (text !== undefined) el.textContent = text;
      parent.appendChild(el); return el;
    }
    const game = node(DOC.body, 'div', 'game');
    const left = node(game, 'div', 'sectionLeft');
    const middle = node(game, 'div', 'sectionMiddle');
    const right = node(game, 'div', 'sectionRight');
    const numericGroup = node(left, 'div', 'numericGroup');
    const numericText = node(numericGroup, 'span', 'numericText', '123');
    numericText.setAttribute('tabindex', '0');
    const cookies = node(left, 'div', 'cookies', '100 cookies');
    cookies.setAttribute('tabindex', '0');
    const particles = node(left, 'div', 'cookieNumbers', '100');
    const milk = node(left, 'div', 'milk', '100');
    const menu = node(middle, 'div', 'menuButtons');
    node(menu, 'div', 'prefsButton', 'Options');
    const menuReadout = node(menu, 'div', 'menuReadout', 'undefined value');
    const fps = node(menu, 'div', 'fps', '30');
    const fpsCounter = node(menu, 'div', 'fpsCounter', '30 fps');
    const rows = node(middle, 'div', 'rows');
    const row = node(rows, 'div', 'row5');
    const level = node(row, 'div', 'productLevel5', 'lvl 4');
    level.setAttribute('onclick', 'Game.Objects.Bank.levelUp();');
    const toggle = node(row, 'div', 'productMinigameButton5', 'Stock Market');
    toggle.setAttribute('onclick', 'Game.Objects.Bank.switchMinigame();');
    const special = node(row, 'div', 'rowSpecial5');
    special.style.display = 'none';
    const content = node(special, 'div', 'bankContent');
    const header = node(content, 'div', 'bankHeader');
    const office = node(header, 'div', 'bankOffice');
    // Native M.draw() at officeLevel 5 writes this before hiding the button.
    // CSS-hidden descendants still contribute to every ancestor's textContent.
    const upgrade = node(office, 'div', 'bankOfficeUpgrade', 'Upgrade (undefined cursors)');
    upgrade.style.display = 'none';
    const buy = node(content, 'div', 'bankGood-0_10', '10');
    buy.setAttribute('role', 'button');
    buy.setAttribute('tabindex', '0');
    buy.setAttribute('aria-label', 'Buy 10 shares');
    const stock = node(content, 'span', 'bankGood-0-stock', '100');
    const readout = node(right, 'button', 'readout', 'Read value');
    readout.setAttribute('aria-label', 'Read undefined value');
    readout.setAttribute('tabindex', '0');
    const hidden = node(right, 'div', 'intentionalDecoration', '123');
    hidden.setAttribute('aria-hidden', 'true');
    hidden.setAttribute('tabindex', '-1');
    const bank = { id: 5, name: 'Bank', level: 4, onMinigame: false, minigame: { name: 'Stock Market' } };
    Game.ObjectsN = 6; Game.ObjectsById = { 5: bank }; Game.Objects = { Bank: bank };
    MOD.labelBuildingRows();
    return { bank, rows, special, content, header, office, upgrade, level, toggle,
      buy, stock, numericGroup, numericText, menuReadout, fps, fpsCounter, readout, hidden, cookies, particles, milk };
  }
  function exposed(el) {
    const seen = new Set();
    for (let node = el; node && !seen.has(node); node = node.parentElement) {
      seen.add(node);
      if (node.getAttribute('aria-hidden') === 'true' || node.style.display === 'none') return false;
    }
    return true;
  }

  for (const entry of ['findAndLabelUnknownDisplays', 'updateMainInterfaceDisplays', 'labelMysteryElements']) {
    const f = fixture();
    const check = name => entry + ': ' + name;
    MOD[entry]();
    ok(check('building controls remain exposed with the market closed'), exposed(f.level) && exposed(f.toggle));
    for (let cycle = 1; cycle <= 2; cycle++) {
      f.bank.onMinigame = true; f.special.style.display = '';
      MOD.labelBuildingRows(); DOC._focused = f.buy;
      MOD[entry](); MOD[entry]();
      ok(check('open cycle ' + cycle + ' preserves building and trading controls'),
        [f.level, f.toggle, f.buy].every(exposed));
      ok(check('open cycle ' + cycle + ' leaves all gameplay ancestors unhidden'),
        [f.rows, f.special, f.content, f.header, f.office].every(el => el.getAttribute('aria-hidden') !== 'true'));
      ok(check('cleanup does not move focus'), DOC._focused === f.buy);
      eq(check('numeric trading control remains in the tab order'), f.buy.getAttribute('tabindex'), '0');
      f.bank.onMinigame = false; f.special.style.display = 'none';
      MOD.labelBuildingRows(); MOD[entry]();
      ok(check('close cycle ' + cycle + ' preserves building controls'), exposed(f.level) && exposed(f.toggle));
      ok(check('closed market controls remain hidden by the native display state'), !exposed(f.buy));
    }
    ok(check('numeric values and their parent stay readable'), exposed(f.numericGroup) && exposed(f.numericText));
    eq(check('numeric value retains its tab stop'), f.numericText.getAttribute('tabindex'), '0');
    ok(check('numeric stock value is not aria-hidden'), f.stock.getAttribute('aria-hidden') !== 'true');
    ok(check('menu sibling text is not treated as decoration'), exposed(f.menuReadout));
    ok(check('undefined in a label does not hide a control elsewhere'), exposed(f.readout));
    eq(check('existing intentional hiding is preserved'), f.hidden.getAttribute('aria-hidden'), 'true');
    eq(check('existing intentional tabindex is preserved'), f.hidden.getAttribute('tabindex'), '-1');
    eq(check('known FPS decoration is hidden'), f.fps.getAttribute('aria-hidden'), 'true');
    eq(check('native fpsCounter decoration is hidden'), f.fpsCounter.getAttribute('aria-hidden'), 'true');
    ok(check('fully upgraded office button stays CSS-hidden'), !exposed(f.upgrade));
    if (entry === 'labelMysteryElements') {
      eq(check('floating cookie numbers stay hidden'), f.particles.getAttribute('aria-hidden'), 'true');
      eq(check('visual milk stays hidden'), f.milk.getAttribute('aria-hidden'), 'true');
      eq(check('duplicate cookie counter stays out of tab order'), f.cookies.getAttribute('tabindex'), null);
    }
  }
  DOC.body.children = []; DOC._focused = null;
  MOD.findAndLabelUnknownDisplays();
  ok('cleanup tolerates missing decoration elements', true);
  // =====================================================================
});
section("10. Cursor level proxy owns keyboard focus", function () {
  need(['labelBuildingRows']);
  DOC.body.children = []; DOC._focused = null;
  function node(parent, id) {
    const el = new El('div'); el.id = id; parent.appendChild(el); return el;
  }
  const left = node(DOC.body, 'sectionLeft');
  const extra = node(left, 'sectionLeftExtra');
  const original = node(extra, 'productLevel0');
  const originalMinigame = node(extra, 'productMinigameButton0');
  const rows = node(DOC.body, 'rows');
  const bankRow = node(rows, 'row5');
  const bankLevel = node(bankRow, 'productLevel5');
  let levelUps = 0;
  const cursor = { id: 0, name: 'Cursor', level: 1, levelUp() { levelUps++; } };
  const bank = { id: 5, name: 'Bank', level: 4 };
  Game.ObjectsById = { 0: cursor, 5: bank }; Game.ObjectsN = 6;
  Game.Objects = { Cursor: cursor, Bank: bank };
  for (let pass = 1; pass <= 3; pass++) {
    MOD.labelBuildingRows();
    const proxy = l('a11yCursorLevelBtn');
    eq('pass ' + pass + ': original Cursor remains aria-hidden', original.getAttribute('aria-hidden'), 'true');
    eq('pass ' + pass + ': hidden Cursor stays out of Tab order', original.getAttribute('tabindex'), '-1');
    eq('pass ' + pass + ': Cursor proxy remains tabbable', proxy && proxy.getAttribute('tabindex'), '0');
    eq('pass ' + pass + ': other building levels remain tabbable', bankLevel.getAttribute('tabindex'), '0');
    eq('pass ' + pass + ': unused Cursor minigame stays untabbable', originalMinigame.getAttribute('tabindex'), '-1');
  }
  eq('repeated labelling creates one Cursor proxy', rows._all().filter(el => el.id === 'a11yCursorLevelBtn').length, 1);
  const proxy = l('a11yCursorLevelBtn');
  proxy.focus(); MOD.labelBuildingRows();
  ok('relabelling leaves focus on the Cursor proxy', DOC._focused === proxy);
  proxy.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  eq('Enter invokes native levelUp once after repeated labelling', levelUps, 1);
  proxy.dispatch('keydown', { key: ' ', preventDefault() {} });
  eq('Space invokes native levelUp once', levelUps, 2);
  // El.click() records listeners only; invoke the real onclick property here.
  proxy.onclick();
  eq('click still invokes native levelUp once', levelUps, 3);
  DOC.body.children = []; DOC._focused = null;
});
section("11. Season switch labels describe the active season once", function () {
  need(['populateUpgradeLabel', 'getSeasonDropSummary']);
  DOC.body.children = []; DOC._focused = null;
  const store = new El('div'); store.id = 'toggleUpgrades'; DOC.body.appendChild(store);
  const crate = new El('div'); crate.setAttribute('data-id', '182'); store.appendChild(crate);
  const reader = new El('span'); reader.id = 'ariaReader-upgrade-182'; DOC.body.appendChild(reader);
  const seasons = {
    christmas: ['Festive biscuit', 'Christmas', "14/14 Santa's gifts, 3/7 reindeer cookies unlocked"],
    valentines: ['Lovesick biscuit', "Valentine's day", '2/7 heart biscuits unlocked'],
    easter: ['Bunny biscuit', 'Easter', '4/20 eggs unlocked'],
    halloween: ['Ghostly biscuit', 'Halloween', '5/7 halloween cookies unlocked'],
    fools: ["Fool's biscuit", 'Business day', '']
  };
  Game.seasons = Object.fromEntries(Object.entries(seasons).map(([key, value]) => [key, { name: value[1] }]));
  Game.GetHowManySantaDrops = () => 14; Game.GetHowManyReindeerDrops = () => 3;
  Game.GetHowManyHeartDrops = () => 2; Game.GetHowManyEggs = () => 4; Game.GetHowManyHalloweenDrops = () => 5;
  Game.saySeasonSwitchUses = () => "You've switched seasons <b>3 times</b> this ascension.";
  Game.fps = 30; Game.seasonT = 2581800; Game.cookies = 100;
  Game.sayTime = frames => frames === 2581800 ? '23h 54m 20s' : frames === 2581770 ? '23h 54m 19s' : 'different countdown';
  let eternal = false;
  Game.Has = name => name === 'Eternal seasons' && eternal;
  const nativeDisplay = function () {
    return '<div>Time remaining:<br><b>' + (Game.Has('Eternal seasons') ? 'forever' : Game.sayTime(Game.seasonT, -1)) +
      '</b><div>(Click again to cancel season)</div></div>';
  };
  const upgrade = {
    id: 182, pool: 'toggle', bought: 1, getPrice: () => 10, canBuy: () => true,
    displayFuncWhenOwned: nativeDisplay, desc: 'Season details.'
  };
  for (const [key, [name, displayName, progress]] of Object.entries(seasons)) {
    upgrade.name = name; upgrade.season = key; Game.season = key;
    crate.setAttribute('aria-labelledby', reader.id); reader.textContent = 'Old game label';
    MOD.populateUpgradeLabel(upgrade);
    const label = crate.getAttribute('aria-label');
    eq(key + ': one complete season summary', label,
      name + '. Purchased. (Active season: ' + displayName + ' (23h 54m 20s remaining). Click to cancel season).' +
      (progress ? ' ' + progress + '.' : '') + " You've switched seasons 3 times this ascension.");
    eq(key + ': countdown appears once', (label.match(/remaining/g) || []).length, 1);
    eq(key + ': cancel action appears once', (label.match(/cancel season/g) || []).length, 1);
    ok(key + ': missing flavor text creates no empty info row', l('a11y-upgrade-info-182') === null);
    eq(key + ': stale game label no longer names the button', crate.getAttribute('aria-labelledby'), null);
    eq(key + ': button stays keyboard focusable', crate.getAttribute('role') + '/' + crate.getAttribute('tabindex'), 'button/0');
  }
  upgrade.name = 'Festive biscuit'; upgrade.season = 'christmas'; Game.season = 'christmas';
  crate.focus(); clearSpoken();
  MOD.populateUpgradeLabel(upgrade);
  Game.seasonT = 2581770;
  MOD.populateUpgradeLabel(upgrade);
  ok('countdown follows the current game time without an extra second',
    crate.getAttribute('aria-label').includes('(23h 54m 19s remaining)'));
  ok('refresh leaves keyboard focus in place', DOC._focused === crate);
  eq('refresh does not submit a live announcement', spoken.length, 0);
  eq('refresh installs only one keydown listener', crate._listeners.keydown.length, 1);

  eternal = true;
  MOD.populateUpgradeLabel(upgrade);
  ok('Eternal seasons reports forever instead of a countdown',
    crate.getAttribute('aria-label').includes('(forever remaining)') && !crate.getAttribute('aria-label').includes('23h'));
  eternal = false;
  Game.seasonT = -1;
  MOD.populateUpgradeLabel(upgrade);
  ok('a natural season without a timer retains its active name and action',
    crate.getAttribute('aria-label').includes('(Active season: Christmas. Click to cancel season).'));

  upgrade.bought = 0; Game.season = ''; upgrade.desc = '';
  MOD.populateUpgradeLabel(upgrade);
  eq('inactive season keeps price, duration, collection progress and switch count', crate.getAttribute('aria-label'),
    "Festive biscuit. Cost: 10. Affordable. Triggers Christmas season for 24 hours. 14/14 Santa's gifts, 3/7 reindeer cookies unlocked. You've switched seasons 3 times this ascension.");
  Game.cookies = 0;
  MOD.populateUpgradeLabel(upgrade);
  ok('unaffordable season keeps its native cost state', crate.getAttribute('aria-label').includes('Cannot afford.'));

  delete upgrade.season; upgrade.name = 'Other owned upgrade'; upgrade.pool = ''; upgrade.bought = 1;
  upgrade.displayFuncWhenOwned = () => '<b>Other owned effect</b>';
  MOD.populateUpgradeLabel(upgrade);
  eq('non-season owned upgrade retains its native display text', crate.getAttribute('aria-label'),
    'Other owned upgrade. Purchased. Other owned effect.');
  DOC.body.children = []; DOC._focused = null;
});
section("12. Season descriptions remain readable without repeating button essentials", function () {
  need(['populateUpgradeLabel', 'ensureUpgradeInfoText']);
  DOC.body.children = []; DOC._focused = null;
  const store = new El('div'); store.id = 'toggleUpgrades'; DOC.body.appendChild(store);
  const crate = new El('div'); crate.setAttribute('data-id', '183'); store.appendChild(crate);
  Game.Has = () => false;
  Game.cookies = 100; Game.seasonT = 2581800;
  Game.sayTime = () => '23h 53m 48s';
  let switchCount = 3;
  Game.saySeasonSwitchUses = () => "You've switched seasons <b>" + switchCount + " times</b> this ascension.";
  Game.GetHowManyReindeerDrops = () => 6; Game.GetHowManyEggs = () => 17;
  const upgrade = { id: 183, pool: 'toggle', bought: 0, getPrice: () => 10, canBuy: () => true };
  const seasonNames = { christmas: 'Christmas', valentines: "Valentine's day", easter: 'Easter', halloween: 'Halloween', fools: 'Business day' };
  const warning = 'Triggering another season will cancel this one. Cost scales with unbuffed CpS and increases with every season switch.';
  const flavor = 'Business. Serious business. This is absolutely all of your business.';
  let descriptionCalls = 0;
  upgrade.descFunc = function () {
    descriptionCalls++;
    return '<div>' + MOD.getSeasonDropSummary(this.season) + '. ' + Game.saySeasonSwitchUses() + '</div>' + this.ddesc;
  };
  upgrade.displayFuncWhenOwned = () => '<b>Time remaining: 23h 53m 48s</b><div>(Click again to cancel season)</div>';
  for (const [season, displayName] of Object.entries(seasonNames)) {
    upgrade.season = season; upgrade.name = season === 'fools' ? "Fool's biscuit" : season + ' biscuit';
    Game.seasons[season] = { name: displayName };
    const effect = 'Triggers ' + displayName + ' season for the next 24 hours. ' + warning;
    upgrade.desc = 'Triggers <b>' + displayName + ' season</b> for the next 24 hours.<br>' + warning + '<q>' + flavor + '</q>';
    upgrade.ddesc = upgrade.desc;
    const progress = MOD.getSeasonDropSummary(season);
    const suffix = (progress ? ' ' + progress + '.' : '') + " You've switched seasons 3 times this ascension.";
    upgrade.bought = 0; Game.season = '';
    MOD.populateUpgradeLabel(upgrade);
    eq(season + ': inactive button contains native effect, warnings, counts and switch count',
      crate.getAttribute('aria-label'), upgrade.name + '. Cost: 10. Affordable. ' + effect + suffix);
    eq(season + ': inactive description contains only native flavor text', l('a11y-upgrade-info-183')?.textContent, flavor);
    upgrade.bought = 1; Game.season = season;
    MOD.populateUpgradeLabel(upgrade);
    const label = crate.getAttribute('aria-label');
    eq(season + ': active button contains timer, cancel action, counts and switch count', label,
      upgrade.name + '. Purchased. (Active season: ' + displayName + ' (23h 53m 48s remaining). Click to cancel season).' + suffix);
    eq(season + ': active description contains only native flavor text', l('a11y-upgrade-info-183')?.textContent, flavor);
    eq(season + ': switch count appears once', (label.match(/switched seasons/g) || []).length, 1);
    ok(season + ': no raw HTML or flavor text on the button', !/<[^>]+>/.test(label) && !label.includes(flavor));
    const staleInfo = l('a11y-upgrade-info-183') || new El('div');
    staleInfo.id = 'a11y-upgrade-info-183'; staleInfo.textContent = 'Old duplicate details';
    staleInfo.setAttribute('role', 'button'); staleInfo.setAttribute('aria-label', 'Old duplicated label');
    if (!staleInfo.parentNode) store.appendChild(staleInfo);
    crate.focus(); clearSpoken();
    MOD.populateUpgradeLabel(upgrade); MOD.ensureUpgradeInfoText(upgrade);
    ok(season + ': an existing row is reused for the description', l(staleInfo.id) === staleInfo);
    eq(season + ': duplicate details are replaced by native flavor', l(staleInfo.id)?.textContent, flavor);
    ok(season + ': description is focusable text, not a button',
      l(staleInfo.id)?.getAttribute('tabindex') === '0' && !staleInfo.hasAttribute('role') && !staleInfo.hasAttribute('aria-label'));
    ok(season + ': refresh retains the focused button', DOC._focused === crate);
    staleInfo.focus(); MOD.populateUpgradeLabel(upgrade);
    ok(season + ': refresh retains the focused description', DOC._focused === staleInfo && l(staleInfo.id) === staleInfo);
    eq(season + ': refresh submits no announcement', spoken.length, 0);
  }
  eq('season dynamic descriptions are not composed a second time', descriptionCalls, 0);
  switchCount = 4;
  MOD.populateUpgradeLabel(upgrade);
  ok('switch count refreshes on the button', crate.getAttribute('aria-label').includes("You've switched seasons 4 times this ascension."));
  upgrade.bought = 0; Game.season = ''; upgrade.desc = ''; upgrade.ddesc = '';
  MOD.populateUpgradeLabel(upgrade);
  ok('missing native description keeps the trigger duration on the button',
    crate.getAttribute('aria-label').includes('Triggers Business day season for 24 hours.'));
  ok('missing native description does not create an info row', l('a11y-upgrade-info-183') === null);
  upgrade.ddesc = 'Native static effect.<q>Flavor text.</q>';
  upgrade.descFunc = () => { throw new Error('Unavailable dynamic description'); };
  MOD.populateUpgradeLabel(upgrade);
  ok('static native effect is available without invoking dynamic description',
    crate.getAttribute('aria-label').includes('Native static effect.') && !crate.getAttribute('aria-label').includes('Flavor text.'));
  eq('static native flavor stays separately readable', l('a11y-upgrade-info-183')?.textContent, 'Flavor text.');
  upgrade.ddesc = 'Native static effect.<Q class="flavor">First line.<br>Second <b>line</b>.</Q>';
  const originalAffordTime = MOD.getTimeUntilAfford;
  MOD.getTimeUntilAfford = () => 'about 2 minutes'; upgrade.canBuy = () => false;
  MOD.populateUpgradeLabel(upgrade);
  eq('unaffordable season retains clean multiline flavor without an affordability echo',
    l('a11y-upgrade-info-183')?.textContent, 'First line. Second line .');
  MOD.getTimeUntilAfford = originalAffordTime; upgrade.canBuy = () => true;
  delete upgrade.season; upgrade.bought = 0; upgrade.name = 'Golden switch [off]';
  upgrade.desc = 'Native fallback description.';
  delete upgrade.ddesc; delete upgrade.descFunc; delete upgrade.displayFuncWhenOwned;
  MOD.ensureUpgradeInfoText(upgrade);
  eq('other toggles still receive their accessible effect', l('a11y-upgrade-info-183').textContent,
    'Native fallback description. Toggle: Turn ON to gain +50% CpS while Golden Cookies stop spawning.');
  DOC.body.children = []; DOC._focused = null;
});
section('Garden controls: one action per press and navigation from the actual cell', function () {
  need(['updateGardenPanelStatus', 'handleTileActivation', 'toggleGardenInfoPanel']);
  const oldFarm = Game.Objects.Farm, oldMods = Game.mods;
  const oldMenu = Game.onMenu, oldPrompt = Game.promptOn;
  const oldAura = Game.auraMult, oldSay = Game.sayTime, oldFps = Game.fps;
  const farm = { level: 1, onMinigame: true };
  const wheat = { name: 'Wheat', mature: 40, ageTick: 1, ageTickR: 0 };
  const g = farm.minigame = {
    parent: farm, plotLimits: [[2, 2, 4, 4]], stepT: 60, seedSelected: 0,
    plot: Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => [0, 0])),
    plantsById: [wheat], tools: { info: { id: 0 }, freeze: { id: 2 } }
  };
  const calls = [];
  g.canPlant = () => true;
  g.useTool = (seed, x, y) => { calls.push('plant'); g.plot[y][x] = [seed + 1, 0]; return true; };
  g.harvest = (x, y) => { calls.push('remove'); g.plot[y][x] = [0, 0]; };
  const mod = Object.create(MOD);
  mod.gardenPlotSnapshot = {};
  const add = id => { const el = new El('div'); el.id = id; DOC.body.appendChild(el); return el; };
  function key(node, key, target = node, extra = {}) {
    node.dispatch('keydown', { key, target, preventDefault() {}, stopPropagation() {}, ...extra });
  }
  try {
    DOC.body.children = []; DOC._focused = null;
    Game.onMenu = ''; Game.promptOn = 0;
    Game.Objects.Farm = farm; Game.mods = { 'screen reader accessibility': mod };
    Game.auraMult = () => 0; Game.sayTime = () => 'one minute'; Game.fps = 30;
    add('gardenField');
    const info = add('gardenTool-0'), freeze = add('gardenTool-2');
    let freezes = 0;
    freeze.addEventListener('click', () => freezes++);
    mod.updateGardenPanelStatus(); mod.updateGardenPanelStatus();
    const first = l('a11yGridBtn-2-2'), right = l('a11yGridBtn-3-2');
    const grid = first.parentNode.parentNode;
    first.focus(); key(grid, 'ArrowRight', first);
    ok('arrow moves to the adjacent Garden cell', DOC.activeElement === right);
    // Model leaving the grid and tabbing back to its sole tab stop.
    info.focus(); first.focus(); key(grid, 'ArrowDown', first);
    eq('re-entry starts from the focused cell, not the last arrow destination', DOC.activeElement.id, 'a11yGridBtn-2-3');
    right.focus(); key(grid, 'Home', right);
    ok('Home uses the row of a directly focused cell', DOC.activeElement === first);
    key(grid, 'End', first, { ctrlKey: true });
    eq('Control End reaches the final unlocked cell', DOC.activeElement.id, 'a11yGridBtn-3-3');
    eq('navigating Garden cells never acts on plants', calls.length, 0);
    first.focus(); key(first, 'Enter'); key(first, 'Enter', first, { repeat: true });
    eq('holding Enter after planting cannot remove the new plant', calls.join(','), 'plant');
    calls.length = 0;
    g.plot[2][2] = [1, 20]; mod.updateGardenPanelStatus();
    eq('the accessible grid reports progress towards maturity', first.getAttribute('aria-label'),
      'Wheat, sprout, 50% grown. Matures in about one minute. Row 3, column 3');
    g.plot[2][2] = [1, 60]; mod.updateGardenPanelStatus();
    eq('mature progress stops at 100% and the decay estimate remains', first.getAttribute('aria-label'),
      'Wheat, mature, 100% grown. Decays in about one minute. Row 3, column 3');
    key(first, ' '); key(first, ' ', first, { repeat: true });
    eq('a fresh Space harvests once without replanting on repeat', calls.join(','), 'remove');
    calls.length = 0;
    Game.promptOn = 1; key(first, 'Enter'); Game.promptOn = 0;
    Game.onMenu = 'stats'; key(first, ' '); Game.onMenu = '';
    farm.onMinigame = false; first.click(); farm.onMinigame = true;
    eq('a modal, menu or closed Garden blocks background grid actions', calls.length, 0);
    runTimers();
    key(freeze, 'Enter'); key(freeze, 'Enter', freeze, { repeat: true });
    eq('a held Garden tool key sends one native click', freezes, 1);
    for (const route of ['named', 'numeric']) {
      const button = route === 'named' ? info : add('gardenTool-0');
      if (route === 'numeric') g.tools = {};
      mod.updateGardenPanelStatus(); mod.updateGardenPanelStatus();
      let error = '';
      try { key(button, 'Enter'); } catch (e) { error = e.message; }
      eq(route + ' Info key has no obsolete handler', error, '');
      const panel = l('a11yGardenInfoPanel');
      eq(route + ' Info opens exactly once', button.getAttribute('aria-expanded'), 'true');
      if (panel) {
        eq(route + ' Info focuses current effects', DOC.activeElement.textContent, 'Current Garden Effects');
        key(panel, 'Escape');
        ok(route + ' Escape collapses and returns focus', panel.style.display === 'none' && DOC.activeElement === button);
        key(button, ' ');
        eq(route + ' Space reopens the same panel', panel.style.display, 'block');
        button.click();
        eq(route + ' click still collapses the panel', button.getAttribute('aria-expanded'), 'false');
        panel.remove();
      }
      button.remove();
    }
  } finally {
    Game.Objects.Farm = oldFarm; Game.mods = oldMods;
    Game.onMenu = oldMenu; Game.promptOn = oldPrompt;
    Game.auraMult = oldAura; Game.sayTime = oldSay; Game.fps = oldFps;
    DOC.body.children = []; DOC._focused = null; timers.length = 0; clearSpoken();
  }
});

section('Garden harvest feedback: only report confirmed plot changes', function () {
  need(['updateGardenPanelStatus', 'trackGardenPlotChanges', 'handleTileActivation']);
  const keys = ['mods', 'onMenu', 'promptOn', 'auraMult', 'sayTime', 'fps'];
  const oldGame = Object.fromEntries(keys.map(key => [key, Game[key]]));
  const oldFarm = Game.Objects.Farm, oldChildren = DOC.body.children, oldFocus = DOC._focused;
  const oldTimers = timers.splice(0), oldClock = clock, oldSeq = timerSeq, oldSpoken = spoken.slice();
  const farm = { level: 1, onMinigame: true };
  const wheat = { name: 'Wheat', mature: 40, ageTick: 1, ageTickR: 0 };
  const clover = { ...wheat, name: 'Clover' };
  const harvests = [], bulkCalls = [], receipt = {}, extra = {};
  let clearFirst = false, bulkError = null;
  const g = farm.minigame = {
    parent: farm, plotLimits: [[2, 2, 4, 4]], stepT: 60, seedSelected: -1, harvests: 0,
    plot: Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => [0, 0])),
    plantsById: [wheat, clover], tools: { harvestAll: { id: 1 } },
    isTileUnlocked: (x, y) => x >= 2 && x < 4 && y >= 2 && y < 4,
    canPlant: () => true,
    useTool(seed, x, y) { g.plot[y][x] = [seed + 1, 0]; g.seedSelected = -1; return true; },
    harvest(x, y) {
      harvests.push(x + ',' + y);
      if (!clearFirst || x !== 2 || y !== 2) return true; // Return value is not a receipt.
      g.plot[y][x][0] = 0; g.plot[y][x][1] = 0;
    },
    harvestAll() {
      bulkCalls.push([this, ...arguments]);
      if (bulkError) throw bulkError;
      if (clearFirst) g.plot[2][2] = [0, 0];
      return receipt;
    }
  };
  const mod = Object.create(MOD);
  function preparePlot(first = [0, 0], right = [0, 0], below = [0, 0]) {
    g.plot[2][2] = first; g.plot[2][3] = right; g.plot[3][2] = below;
    g.seedSelected = -1; clearFirst = false;
    mod.gardenPlotSnapshot = {}; mod.gardenSnapshotInitialized = false;
    mod.trackGardenPlotChanges();
    harvests.length = 0; bulkCalls.length = 0; clearSpoken();
  }
  function checkNoFalseDecay(name) {
    clearSpoken(); mod.trackGardenPlotChanges();
    eq(name + ' does not report manual removal as decay', spoken.join('|'), '');
  }
  try {
    DOC.body.children = []; DOC._focused = null;
    Game.Objects.Farm = farm; Game.mods = { 'screen reader accessibility': mod };
    Game.onMenu = ''; Game.promptOn = 0;
    Game.auraMult = () => 0; Game.sayTime = () => 'one minute'; Game.fps = 30;
    const field = DOC.body.appendChild(new El('div')); field.id = 'gardenField';
    const all = DOC.body.appendChild(new El('div')); all.id = 'gardenTool-1';
    all.addEventListener('click', () => g.harvestAll());
    mod.updateGardenPanelStatus();
    const first = l('a11yGridBtn-2-2'), mature = l('a11yHarvestMatureBtn');

    preparePlot([1, 60]);
    first.click();
    eq('a truthy single harvest that leaves the plant reports refusal', spoken.join('|'),
      'Could not harvest Wheat from row 3, column 3');
    eq('a refused single harvest dispatches once at the intended coordinates', harvests.join('|'), '2,2');
    eq('a refused single harvest leaves the plant on the plot', g.plot[2][2][0], 1);
    clearSpoken(); harvests.length = 0; clearFirst = true;
    first.click();
    eq('an emptied mature tile reports harvest even without a native result', spoken.join('|'),
      'Harvested Wheat from row 3, column 3');
    eq('a successful single harvest dispatches once', harvests.join('|'), '2,2');
    checkNoFalseDecay('the single harvest');

    preparePlot([2, 10]); clearFirst = true; first.click();
    eq('an emptied immature tile is reported as a removal, not a mature harvest', spoken.join('|'),
      'Removed Clover from row 3, column 3');

    preparePlot([1, 60], [2, 60], [2, 10]); clearFirst = true;
    mature.click();
    eq('mature-only calls each mature coordinate once and skips the growing neighbor', harvests.join('|'), '2,2|3,2');
    eq('mature-only reports only the removed plant in a mixed result', spoken.join('|'), 'Harvested 1 mature plant: Wheat');
    eq('the mature refusal and the growing neighbor remain untouched', JSON.stringify([g.plot[2][3], g.plot[3][2]]), '[[2,60],[2,10]]');
    checkNoFalseDecay('the mature-only harvest');
    clearSpoken();
    g.plot[2][3] = [0, 0]; mod.trackGardenPlotChanges();
    eq('a later unharvested neighbor can still be reported as natural decay', spoken.join('|'),
      'Clover at row 3, column 4 has decayed');
    preparePlot([1, 60]); mature.click();
    eq('mature-only does not claim success when all plants remain', spoken.join('|'), 'No mature plants harvested');
    preparePlot([1, 10]); mature.click();
    eq('mature-only still explains when no mature plants are available', spoken.join('|'), 'No mature plants to harvest');
    eq('mature-only calls no native harvest for only growing plants', harvests.length, 0);

    preparePlot([1, 60], [1, 65], [2, 10]); clearFirst = true;
    const originalResult = g.harvestAll(wheat, true, true, extra);
    ok('bulk harvest preserves the native result', originalResult === receipt);
    ok('bulk harvest makes one call with the original receiver and every argument',
      bulkCalls.length === 1 && bulkCalls[0][0] === g && bulkCalls[0][1] === wheat &&
      bulkCalls[0][2] === true && bulkCalls[0][3] === true && bulkCalls[0][4] === extra);
    eq('bulk harvest reports only the emptied tile with its original stage', spoken.join('|'), 'Harvested 1 plant: Wheat (mature)');
    checkNoFalseDecay('the bulk harvest');

    preparePlot([1, 60]); all.click();
    eq('the native Harvest All button calls its action once', bulkCalls.length, 1);
    eq('an unchanged bulk harvest reports no success', spoken.join('|'), 'No plants harvested');
    preparePlot(); all.click();
    eq('an empty garden still reports that there is nothing to harvest', spoken.join('|'), 'No plants to harvest');

    preparePlot([1, 60]);
    const foreign = {};
    g.harvestAll.call(foreign, extra);
    ok('a borrowed bulk harvest keeps its original receiver', bulkCalls.length === 1 && bulkCalls[0][0] === foreign);
    bulkError = new Error('inert Garden worker refused with an exception');
    let caught;
    bulkCalls.length = 0; clearSpoken();
    try { g.harvestAll(); } catch (e) { caught = e; }
    ok('bulk harvest propagates the original exception without retrying', caught === bulkError && bulkCalls.length === 1);
    eq('a throwing bulk worker submits no success feedback', spoken.join('|'), '');
    runTimers();

    preparePlot(); g.seedSelected = 0; mod.handleTileActivation(2, 2);
    runTimers(100); g.seedSelected = 1; runTimers(700);
    eq('an old seed reminder stays silent after selecting another seed', spoken.join('|'), '');

    preparePlot(); g.seedSelected = 0; mod.handleTileActivation(2, 2); runTimers(300);
    g.seedSelected = 1; mod.handleTileActivation(3, 2); runTimers(500);
    eq('a newer deselection retires the older seed reminder', spoken.join('|'), '');
    runTimers(300);
    eq('the current deselection still submits its own reminder once', spoken.join('|'),
      'Clover seed deselected. Hold Shift while planting to keep seed selected');

    preparePlot(); g.seedSelected = 0; mod.handleTileActivation(2, 2);
    farm.onMinigame = false; runTimers(800);
    eq('a closed Garden no longer submits the old seed reminder', spoken.join('|'), '');
  } finally {
    Object.assign(Game, oldGame); Game.Objects.Farm = oldFarm;
    DOC.body.children = oldChildren; DOC._focused = oldFocus;
    timers.splice(0, timers.length, ...oldTimers); clock = oldClock; timerSeq = oldSeq;
    spoken.splice(0, spoken.length, ...oldSpoken);
  }
});

section('Garden reset and rebuild: one wrapper per native builder', function () {
  need(['enhanceGardenMinigame', 'trackGardenPlotChanges']);
  // Evaluate only exact spans of the trusted local CC_MAIN already loaded above.
  function span(from, to) {
    const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
    if (start < 0 || end < 0) throw new Error('Missing Garden lifecycle boundary: ' + from);
    return source.slice(start, end);
  }
  const discover = new Function('MOD', span('// Detect minigame loads and enhance immediately on first availability',
    '// Run building minigame labels every 30 ticks'));
  const refresh = new Function('MOD', span('// Update Garden panel when Farm minigame is visible',
    '// Enhance jukebox and other toggleBox content'));
  const oldObjects = Game.Objects, oldRegisterHook = Game.registerHook, oldMenu = Game.onMenu, oldPrompt = Game.promptOn;
  const oldTimers = timers.splice(0), oldClock = clock, oldSeq = timerSeq, oldSpoken = spoken.slice();
  const farm = { onMinigame: true }, hooks = [], rebuilt = [], labelled = [];
  const mod = Object.create(MOD);
  const builders = ['buildPanel', 'buildPlot'];
  function setNativeBuilder(g, name) {
    const receipt = g.receipts[name] = {};
    g[name] = function (...args) { rebuilt.push({ g, name, receiver: this, args }); return receipt; };
  }
  function makeGarden(id, plantName, row) {
    const g = {
      id, receipts: {}, harvests: 0, seedSelected: -1,
      plot: Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => [0, 0])),
      plantsById: [{ name: plantName, mature: 40 }], canPlant: () => true,
      isTileUnlocked: (x, y) => x >= 2 && x < 4 && y >= 2 && y < 4,
      useTool(seed, x, y) { g.plot[y][x] = [seed + 1, 0]; g.seedSelected = -1; return true; }
    };
    g.plot[row][2] = [1, 60];
    for (const name of builders) setNativeBuilder(g, name);
    return g;
  }
  function checkBuilders(phase, g) {
    for (const name of builders) {
      rebuilt.length = 0; labelled.length = 0;
      const marker = {};
      const result = g[name](marker, 7);
      ok(phase + ': ' + name + ' calls the original once and preserves its contract',
        rebuilt.length === 1 && rebuilt[0].g === g && rebuilt[0].name === name && rebuilt[0].receiver === g &&
        rebuilt[0].args[0] === marker && rebuilt[0].args[1] === 7 && result === g.receipts[name]);
      runTimers(0);
      eq(phase + ': ' + name + ' relabels its own Garden exactly once', labelled.join('|'), g.id);
    }
  }
  try {
    Game.Objects = { Farm: farm }; Game.onMenu = ''; Game.promptOn = 0;
    Game.registerHook = (type, callback) => hooks.push({ type, callback });
    mod.labelOriginalGardenElements = g => labelled.push(g.id);
    // Keep unrelated reset/UI work inert; the Garden discovery, reset hook,
    // build wrappers and plot tracker are the production code under test.
    for (const method of ['enhanceMinigameHeader', 'updateGardenPanelStatus', 'clearGreenhouseAccessibility',
      'clearFrozenCookiesAccessibility', 'clearFrozenCookiesShortcutShield', 'enhanceMainUI', 'enhanceUpgradeShop',
      'createWrinklerOverlays', 'enhanceSugarLump', 'enhanceDragonUI', 'enhanceSantaUI', 'enhanceQoLSelectors',
      'createActiveBuffsPanel', 'createShimmerPanel', 'createMainInterfaceEnhancements', 'createGameStatsPanel',
      'filterUnownedBuildings']) mod[method] = function () {};
    new Function('MOD', span('// Sugar lump state tracked every frame for click comparison',
      'MOD.stockMarketWrapped = false;'))(mod);
    new Function('MOD', span("Game.registerHook('reset', function(hard)", "Game.Notify('Accessibility Enhanced'"))(mod);
    if (hooks.length !== 1 || hooks[0].type !== 'reset') throw new Error('Expected the one mod reset hook');

    const first = farm.minigame = makeGarden('first', 'Wheat', 2);
    discover(mod);
    const panel = first.buildPanel, plot = first.buildPlot;
    discover(mod);
    ok('repeat discovery keeps both Garden builder identities', first.buildPanel === panel && first.buildPlot === plot);
    clearSpoken(); refresh(mod);
    eq('the original Garden starts with a silent, populated snapshot', spoken.join('|'), '');
    eq('the initial Garden snapshot contains its existing plant', mod.gardenPlotSnapshot['2,2'].name, 'Wheat');
    checkBuilders('original owner', first);

    // Keep both callbacks pending across reset, with the exact same Garden object.
    first.buildPanel(); first.buildPlot();
    first.seedSelected = 0; mod.handleTileActivation(3, 3);
    hooks[0].callback(false);
    discover(mod);
    ok('resetting a reused Garden does not stack new builder wrappers', first.buildPanel === panel && first.buildPlot === plot);
    clearSpoken(); refresh(mod);
    eq('the first populated plot after reset stays silent', spoken.join('|'), '');
    eq('the reset snapshot still contains the existing plant', mod.gardenPlotSnapshot['2,2'].name, 'Wheat');
    labelled.length = 0; runTimers(0);
    eq('pre-reset callbacks do not touch the reused Garden', labelled.join('|'), '');
    checkBuilders('reused owner after reset', first);
    clearSpoken(); runTimers(800);
    eq('reset retires the prior planting reminder even with the same Garden object', spoken.join('|'), '');

    first.plot[2][3] = [1, 10]; clearSpoken(); refresh(mod);
    eq('the next real plot change can still be announced', spoken.join('|'), 'Wheat appeared at row 3, column 4');

    first.buildPanel(); first.buildPlot();
    const second = farm.minigame = makeGarden('second', 'Clover', 3);
    labelled.length = 0; runTimers(0);
    eq('replacing the Garden retires pending callbacks before the next discovery pass', labelled.join('|'), '');
    discover(mod); clearSpoken(); refresh(mod);
    eq('the replacement Garden also starts with a silent snapshot', spoken.join('|'), '');
    eq('the replacement snapshot contains its own plant', mod.gardenPlotSnapshot['2,3'].name, 'Clover');
    checkBuilders('replacement owner without a reset hook', second);

    // Replace just one builder without changing the Garden or its plot baseline.
    second.buildPlot(); const unchangedPanel = second.buildPanel;
    setNativeBuilder(second, 'buildPlot'); discover(mod);
    labelled.length = 0; runTimers(0);
    eq('a retired builder callback stays quiet on the same Garden', labelled.join('|'), '');
    ok('replacing one builder leaves its sibling wrapper alone', second.buildPanel === unchangedPanel);
    checkBuilders('same owner with a replaced builder', second);
    second.plot[3][3] = [1, 10]; clearSpoken(); refresh(mod);
    eq('replacing only a builder does not silently reset the plot baseline', spoken.join('|'),
      'Clover appeared at row 4, column 4');
  } finally {
    Game.Objects = oldObjects; Game.registerHook = oldRegisterHook;
    Game.onMenu = oldMenu; Game.promptOn = oldPrompt;
    timers.splice(0, timers.length, ...oldTimers); clock = oldClock; timerSeq = oldSeq;
    spoken.splice(0, spoken.length, ...oldSpoken);
  }
});

if (process.env.CC_WEB !== '1') {
section("13. Automatic Greenhouse adapter, independent and presentation only", function () {
  need(['updateGreenhouseAccessibility', 'clearGreenhouseAccessibility', 'initGreenhouseAccessibility']);
  DOC.body.children = []; DOC._focused = null; clearSpoken();
  const oldMods = Game.mods, oldFarm = Game.Objects.Farm;
  const oldFailure = MOD._greenhouseFailure;
  const settings = { mode: 'tend', tab: 'settings', bankNew: true, target: '' };
  const greenhouse = { init: 0, version: '1.5', getSettings: () => settings,
    getHelp: key => key === 'settings' ? 'Native settings help.' : '' };
  const farm = { onMinigame: true, minigameLoaded: true, minigame: {} };
  function frame() {
    const root = new El('div'); root.id = 'grandpasGreenhousePanel'; DOC.body.appendChild(root);
    const title = new El('span'); title.className = 'ggTitle'; title.textContent = "Grandpa's Greenhouse"; root.appendChild(title);
    for (const key of ['off', 'tend', 'breed', 'boost', 'plant', 'unlocks']) {
      const button = new El('div'); button.id = 'ggMode-' + key; button.className = 'ggBtn';
      button.setAttribute('data-act', 'mode'); button.setAttribute('data-mode', key);
      button.setAttribute('data-tip', 'Native ' + key + ' help.'); button.textContent = key;
      root.appendChild(button);
    }
    const tab = new El('div'); tab.id = 'ggTab-settings'; tab.className = 'ggBtn';
    tab.setAttribute('data-act', 'tab'); tab.setAttribute('data-tab', 'settings'); tab.textContent = 'Settings'; root.appendChild(tab);
    const pane = new El('div'); pane.id = 'ggTabSettings'; root.appendChild(pane);
    const heading = new El('div'); heading.className = 'ggHead'; heading.textContent = 'Settings';
    heading.setAttribute('data-help', 'settings'); pane.appendChild(heading);
    const group = new El('div'); group.className = 'ggSubHead'; group.textContent = 'Harvesting'; pane.appendChild(group);
    const item = new El('div'); item.className = 'ggSetItem'; pane.appendChild(item);
    const input = new El('input'); input.id = 'ggSet-bankNew'; input.type = 'checkbox'; input.checked = true; item.appendChild(input);
    const help = new El('div'); help.className = 'ggSetHelp'; help.textContent = 'Native harvest help.'; item.appendChild(help);
    const timer = new El('div'); timer.id = 'ggStatus'; timer.textContent = 'Next step in 4m 3s'; root.appendChild(timer);
    return root;
  }
  try {
    Game.mods = {}; Game.Objects.Farm = farm; Game.onMenu = ''; Game.promptOn = 0;

    const root = frame(), tend = l('ggMode-tend'), input = l('ggSet-bankNew');
    MOD.updateGreenhouseAccessibility();
    eq('unregistered lookalike panel is untouched', tend.getAttribute('role'), null);
    Game.mods['grandpas greenhouse'] = greenhouse; greenhouse.init = function () {};
    MOD.updateGreenhouseAccessibility();
    eq('registered but uninitialized mod is untouched', tend.getAttribute('role'), null);
    greenhouse.init = 0;
    const before = JSON.stringify(settings);
    tend.focus(); MOD.updateGreenhouseAccessibility(); MOD.updateGreenhouseAccessibility();
    eq('native mode control is a button, not an automatic tab', tend.getAttribute('role'), 'button');
    eq('current automation mode is pressed', tend.getAttribute('aria-pressed'), 'true');
    eq('other automation mode is not pressed', l('ggMode-off').getAttribute('aria-pressed'), 'false');
    eq('settings page exposes its independent selected state', l('ggTab-settings').getAttribute('aria-pressed'), 'true');
    eq('panel title is a heading', root.querySelector('.ggTitle').getAttribute('aria-level'), '3');
    eq('settings heading is below the panel heading', root.querySelector('.ggHead').getAttribute('aria-level'), '4');
    eq('settings group is below its page heading', root.querySelector('.ggSubHead').getAttribute('aria-level'), '5');
    eq('native checkbox is not replaced by a fake button', input.getAttribute('role'), null);
    eq('native checkbox help is associated', l(input.getAttribute('aria-describedby'))?.textContent, 'Native harvest help.');
    eq('mode tooltip is readable help', l(tend.getAttribute('aria-describedby'))?.textContent, 'Native tend help.');
    eq('countdown has no live role', l('ggStatus').getAttribute('role'), null);
    eq('countdown has no live announcements', l('ggStatus').getAttribute('aria-live'), null);
    eq('enhancement does not change automation or page settings', JSON.stringify(settings), before);
    ok('enhancement keeps focus on its actual host', DOC._focused === tend);
    eq('refresh submits no announcements', spoken.length, 0);
    eq('repeated passes install one keyboard listener', root._listeners.keydown.length, 1);
    let clicks = 0;
    tend.addEventListener('click', () => { clicks++; });
    function key(value, extra) {
      const ev = { key: value, target: tend, preventDefault() {}, stopPropagation() {}, ...extra };
      root.dispatch('keydown', ev);
    }
    key('Enter'); key(' ');
    eq('Enter and Space each invoke the native click once', clicks, 2);
    key('Enter', { repeat: true }); key(' ', { ctrlKey: true });
    eq('held and modified keys do not activate controls', clicks, 2);
    Game.promptOn = 1; key('Enter'); Game.promptOn = 0;
    Game.onMenu = 'stats'; key('Enter'); Game.onMenu = '';
    farm.onMinigame = false; key('Enter'); farm.onMinigame = true;
    eq('covered and closed panels refuse adapted activation', clicks, 2);
    tend.setAttribute('aria-disabled', 'true'); key('Enter'); tend.removeAttribute('aria-disabled');
    tend.style.display = 'none'; key('Enter'); tend.style.display = '';
    eq('disabled and hidden controls refuse adapted activation', clicks, 2);
    settings.mode = 'off'; MOD.updateGreenhouseAccessibility();
    eq('external mode changes are read live', tend.getAttribute('aria-pressed'), 'false');
    eq('external mode change selects the other native button', l('ggMode-off').getAttribute('aria-pressed'), 'true');
    tend.focus(); root.dispatch('focusin', { target: tend });
    root.remove(); DOC._focused = DOC.body;
    const replacement = frame(); MOD.updateGreenhouseAccessibility();
    ok('panel replacement reattaches to the current instance', MOD._greenhouseAccessibility.root === replacement);
    ok('removed-panel keyboard listeners are retired', root._listeners.keydown.length === 0);
    ok('panel replacement restores the same focused control', DOC._focused === l('ggMode-tend'));
    const external = new El('button'); DOC.body.appendChild(external); external.focus();
    MOD.updateGreenhouseAccessibility();
    ok('refresh never steals unrelated focus', DOC._focused === external);
    App.mods['grandpas greenhouse'] = { disabled: true };
    MOD.updateGreenhouseAccessibility();
    eq('disabled native mod restores the original mode role', l('ggMode-tend').getAttribute('role'), null);
    eq('disabled native mod removes owned descriptions', l('ggMode-tend').getAttribute('aria-describedby'), null);
    eq('disabled native mod restores existing help IDs', replacement.querySelector('.ggSetHelp').id, '');
    eq('disabled native mod removes all owned keyboard listeners', replacement._listeners.keydown.length, 0);
    App.mods['grandpas greenhouse'].disabled = false;
    MOD.load('{"greenhouseAccessibilityEnabled":false}');
    MOD.updateGreenhouseAccessibility();
    ok('legacy false cannot opt out of automatic native support', !!MOD._greenhouseAccessibility);
    eq('no adapter enable preference is saved', MOD.save(), '');
    ok('no support-toggle property remains', !('greenhouseAccessibilityEnabled' in MOD));
    MOD.load('');
    ok('empty legacy data leaves automatic support active', !!MOD._greenhouseAccessibility);
    MOD.load('{broken');
    ok('malformed legacy data cannot disable base access or throw', !!MOD._greenhouseAccessibility);
    MOD.clearGreenhouseAccessibility();
    delete Game.mods['grandpas greenhouse']; MOD.updateGreenhouseAccessibility();
    eq('absent mod leaves no adapter state', MOD._greenhouseAccessibility, null);

    // Both 1.6.x versions expose the native Soil settings group.
    const soil = new El('div'); soil.className = 'ggSubHead'; soil.textContent = 'Soil';
    const soilItem = new El('div'); soilItem.className = 'ggSetItem';
    const autoSoil = new El('input'); autoSoil.id = 'ggSet-autoSoil'; autoSoil.type = 'checkbox';
    const soilHelp = new El('div'); soilHelp.className = 'ggSetHelp'; soilHelp.textContent = 'Native soil help.';
    const pane = replacement.querySelector('#ggTabSettings');
    pane.appendChild(soil); pane.appendChild(soilItem);
    soilItem.appendChild(autoSoil); soilItem.appendChild(soilHelp);
    const beforeUpdate = JSON.stringify(settings);
    for (const version of ['1.6.1', '1.6.2']) {
      Game.mods['grandpas greenhouse'] = { ...greenhouse, version };
      clearSpoken(); MOD.updateGreenhouseAccessibility(); MOD.updateGreenhouseAccessibility();
      eq(`Greenhouse ${version} adapts the native mode button`, l('ggMode-tend').getAttribute('role'), 'button');
      eq(`Greenhouse ${version} exposes the Soil group heading`, soil.getAttribute('aria-level'), '5');
      ok(`Greenhouse ${version} associates the native auto-soil help`, l(autoSoil.getAttribute('aria-describedby')) === soilHelp);
      eq(`Greenhouse ${version} keeps the auto-soil checkbox native`, autoSoil.getAttribute('role'), null);
      eq(`Greenhouse ${version} refresh leaves settings unchanged`, JSON.stringify(settings), beforeUpdate);
      eq(`Greenhouse ${version} refresh stays silent`, spoken.length, 0);
    }

    Game.mods['grandpas greenhouse'] = { ...greenhouse, version: '9.9' };
    clearSpoken(); MOD.updateGreenhouseAccessibility(); MOD.updateGreenhouseAccessibility();
    eq('unknown Greenhouse version removes adapter state', MOD._greenhouseAccessibility, null);
    eq('unknown Greenhouse version leaves the native button alone', l('ggMode-tend').getAttribute('role'), null);
    eq('unknown Greenhouse version warns once', spoken.length, 1);

    Game.mods['grandpas greenhouse'] = { ...greenhouse, version: '1.6.1' };
    replacement.querySelector('#ggTab-settings').remove();
    clearSpoken(); MOD.updateGreenhouseAccessibility();
    eq('known Greenhouse version with an incompatible panel stays untouched', l('ggMode-tend').getAttribute('role'), null);
    eq('known Greenhouse version with an incompatible panel warns', spoken.length, 1);
  } finally {
    MOD.clearGreenhouseAccessibility(); delete App.mods['grandpas greenhouse'];
    MOD._greenhouseFailure = oldFailure;
    Game.mods = oldMods; Game.Objects.Farm = oldFarm;
    Game.onMenu = ''; Game.promptOn = 0; DOC.body.children = []; DOC._focused = null;
  }
});
section('14. Frozen Cookies automatic discovery without preferences', function () {
  need(['updateFrozenCookiesAccessibility', 'clearFrozenCookiesAccessibility']);
  const oldMods = Game.mods, oldReady = Game.ready, oldFrozen = window.FrozenCookies;
  const oldFailure = MOD._frozenCookiesFailure;
  DOC.body.children = []; clearSpoken();
  try {
    Game.ready = true; Game.mods = {};
    const menu = new El('div'); menu.id = 'menu'; DOC.body.appendChild(menu);
    const opener = new El('div'); opener.id = 'fcButton'; DOC.body.appendChild(opener);

    window.FrozenCookies = {version:'2.052.8',branch:'erb-'};
    MOD.updateFrozenCookiesAccessibility();
    eq('an early Frozen global without registration is untouched', opener.getAttribute('role'), null);
    Game.mods.frozen_cookies = {init:function () {}};
    MOD.updateFrozenCookiesAccessibility();
    eq('unfinished Frozen registration is untouched', MOD._frozenCookiesAccessibility, null);
    Game.mods.frozen_cookies.init = 0;
    MOD.updateFrozenCookiesAccessibility();
    eq('missing initialized native state stays in discovery', MOD._frozenCookiesAccessibility, null);
    eq('discovery does not announce early readiness as failure', spoken.length, 0);
    window.FrozenCookies.version = '9.9';
    const priorError = console.error; console.error = () => {};
    try { MOD.updateFrozenCookiesAccessibility(); MOD.updateFrozenCookiesAccessibility(); }
    finally { console.error = priorError; }
    eq('unsupported Frozen version gives one local warning', spoken.length, 1);
    eq('unsupported Frozen version leaves the opener untouched', opener.getAttribute('role'), null);
    MOD.load('{"greenhouseAccessibilityEnabled":false,"frozenCookiesAccessibilityEnabled":true}');
    ok('legacy Greenhouse opt-out is ignored', !('greenhouseAccessibilityEnabled' in MOD));
    MOD.load('{"greenhouseAccessibilityEnabled":true,"frozenCookiesAccessibilityEnabled":false}');
    ok('legacy Frozen opt-out is ignored', !('frozenCookiesAccessibilityEnabled' in MOD));
    eq('no saved support choices remain', MOD.save(), '');
    MOD.load('{"greenhouseAccessibilityEnabled":false}');
    eq('older envelopes are retired on the next synthetic save', MOD.save(), '');
    MOD.load('');
    ok('support-toggle UI methods are removed', !MOD.addGreenhouseAccessibilityOption && !MOD.addFrozenCookiesAccessibilityOption);
  } finally {
    MOD.clearFrozenCookiesAccessibility(); MOD.load('');
    if (typeof MOD.clearFrozenCookiesShortcutShield === 'function') MOD.clearFrozenCookiesShortcutShield();
    MOD._frozenCookiesFailure = oldFailure;
    Game.mods = oldMods; Game.ready = oldReady; window.FrozenCookies = oldFrozen;
    DOC.body.children = []; DOC._focused = null;
  }
});
} else {
section('13. Generated web payload has only the base mod', function () {
  for (const method of ['initGreenhouseAccessibility', 'updateGreenhouseAccessibility', 'initFrozenCookiesAccessibility',
    'updateFrozenCookiesAccessibility', 'updateFrozenCookiesShortcutShield', 'frozenCookiesGraphOpen', 'steamOptionalModReady']) {
    eq(method + ' is physically absent', typeof MOD[method], 'undefined');
  }
  eq('base save has no optional support state', MOD.save(), '');
});
}
console.log('\n=============================================');
console.log('PASS ' + pass + '   FAIL ' + fail);
if (fail) { console.log('\nFailures:'); failures.forEach(f => console.log('  - ' + f)); }
console.log('=============================================');
process.exit(fail ? 1 : 0);
