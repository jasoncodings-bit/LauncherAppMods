const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cfg = require('../lib/bepinex-config');

const SAMPLE = [
  '## Settings file was created by plugin Zombie Cure v1.2.0',
  '## Plugin GUID: com.example.zombiecure',
  '',
  '[General]',
  '',
  '## Turns the cure on',
  '# Setting type: Boolean',
  '# Default value: true',
  'Enabled = true',
  '',
  '## How fast the cure spreads',
  '## (per second)',
  '# Setting type: Single',
  '# Default value: 1.5',
  '# Acceptable value range: From 0 to 10',
  'Spread Speed = 1.5',
  '',
  '[Visuals]',
  '',
  '# Setting type: Mode',
  '# Default value: Normal',
  '# Acceptable values: Off, Normal, Fancy',
  'Glow = Fancy',
  '',
  '# Setting type: String',
  '# Default value: ',
  'Title = Hello = World',
  '',
].join('\r\n');

test('parse reads plugin header, sections and typed entries', () => {
  const p = cfg.parse(SAMPLE);
  assert.equal(p.plugin, 'Zombie Cure');
  assert.equal(p.version, '1.2.0');
  assert.equal(p.guid, 'com.example.zombiecure');
  assert.deepEqual(p.sections.map((s) => s.name), ['General', 'Visuals']);
  const [en, speed] = p.sections[0].entries;
  assert.equal(en.kind, 'bool');
  assert.equal(en.description, 'Turns the cure on');
  assert.equal(speed.key, 'Spread Speed');
  assert.equal(speed.kind, 'number');
  assert.deepEqual(speed.range, { min: 0, max: 10 });
  assert.equal(speed.description, 'How fast the cure spreads\n(per second)');
  const [glow, title] = p.sections[1].entries;
  assert.equal(glow.kind, 'enum');
  assert.deepEqual(glow.acceptable, ['Off', 'Normal', 'Fancy']);
  assert.equal(title.value, 'Hello = World');
  assert.equal(title.default, '');
});

test('applyChanges only rewrites changed lines and keeps CRLF', () => {
  const out = cfg.applyChanges(SAMPLE, [
    { section: 'General', key: 'Spread Speed', value: '3' },
    { section: 'Visuals', key: 'Glow', value: 'Off' },
  ]);
  assert.equal(out, SAMPLE.replace('Spread Speed = 1.5', 'Spread Speed = 3').replace('Glow = Fancy', 'Glow = Off'));
  assert.throws(() => cfg.applyChanges(SAMPLE, [{ section: 'General', key: 'Nope', value: '1' }]), /wasn’t found/);
  assert.throws(() => cfg.applyChanges(SAMPLE, [{ section: 'General', key: 'Enabled', value: 'a\nb' }]), /line breaks/);
});

test('list, read and save files in BepInEx\\config', () => {
  const game = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-cfg-'));
  const dir = path.join(game, 'BepInEx', 'config');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'com.example.zombiecure.cfg'), SAMPLE);
  fs.writeFileSync(path.join(dir, 'BepInEx.cfg'), '[Logging]\nEnabled = true\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');

  const files = cfg.listFiles(game);
  assert.deepEqual(files.map((f) => [f.name, f.core, f.settings]), [['Zombie Cure', false, 4], ['BepInEx', true, 1]]);

  const f = cfg.readFile(game, 'com.example.zombiecure.cfg');
  const saved = cfg.saveFile(game, f.rel, { changes: [{ section: 'General', key: 'Enabled', value: 'false' }] }, f.stamp);
  assert.equal(saved.sections[0].entries[0].value, 'false');
  assert.ok(fs.readFileSync(path.join(dir, f.rel), 'utf8').includes('Enabled = false\r\n'));

  // stale stamp: refused
  assert.throws(() => cfg.saveFile(game, f.rel, { changes: [] }, '1:1'), /changed on disk/);
  // whole-text save keeps the file's line endings
  cfg.saveFile(game, f.rel, { text: '[A]\nX = 1\n' }, saved.stamp);
  assert.equal(fs.readFileSync(path.join(dir, f.rel), 'utf8'), '[A]\r\nX = 1\r\n');

  // only .cfg files inside the config folder
  assert.throws(() => cfg.readFile(game, '..\\..\\BepInEx\\config\\..\\core.cfg'), /isn’t a config file/);
  assert.throws(() => cfg.readFile(game, 'notes.txt'), /isn’t a config file/);
  assert.throws(() => cfg.saveFile(game, '../../evil.cfg', { text: 'x' }), /isn’t a config file/);
  fs.rmSync(game, { recursive: true, force: true });
});
