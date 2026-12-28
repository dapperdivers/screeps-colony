const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');

const REPORTER = path.join(__dirname, '..', 'tools', 'test-reporter.cjs');
const HEAD = "const test = require('node:test');\n";

// Runs these sample files and returns the annotations on stderr, decoded. They are never printed as they are: GitHub
// would take them for real ones.
async function annotations(t, files, { actions = true, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, code] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), code);
  const env = { ...process.env, GITHUB_ACTIONS: 'true' };
  if (!actions) delete env.GITHUB_ACTIONS;
  delete env.NODE_TEST_CONTEXT; // with it, the child would skip the files
  const { stderr } = await run(['--test', ...args, '--test-reporter=spec', '--test-reporter-destination=stdout',
    `--test-reporter=${REPORTER}`, '--test-reporter-destination=stderr', ...Object.keys(files)], { cwd: dir, env });
  if (!actions) return stderr;
  const decode = (s) => s.replace(/%0D/g, '\r').replace(/%0A/g, '\n').replace(/%25/g, '%');
  const all = stderr.split('\n').filter(Boolean).map((line) => {
    const [, level, title, text] = /^::(\w+) title=([^:]+)::(.*)$/.exec(line);
    return { level, title, text: decode(text), bytes: Buffer.byteLength(line) };
  });
  return { errors: all.filter((a) => a.level === 'error'), times: all.filter((a) => a.title === 'Test times') };
}

test('a failing test is named, with line breaks and % in its message', async (t) => {
  const { errors, times } = await annotations(t, {
    'a.test.cjs': `${HEAD}test('fine', () => {});\ntest.skip('left out', () => {});\ntest('broken', () => { throw new Error('50%\\r\\nof %0A it'); });`,
  });
  assert.deepEqual(errors.map((e) => [e.title, e.text]), [['Test', 'a.test.cjs > broken: 50%\r\nof %0A it']]);
  assert.equal(times.length, 1);
  assert.match(times[0].text, /^\d+\.\d s {2}a\.test\.cjs > /);
  assert.doesNotMatch(times[0].text, /left out/);
});

test('a failing subtest is named with its parents, and the parent is not', async (t) => {
  const { errors, times } = await annotations(t, {
    'a.test.cjs': `${HEAD}test('outer', async (t) => { await t.test('middle', async (t) => { await t.test('inner', () => { throw new Error('boom'); }); }); });`,
  });
  assert.deepEqual(errors.map((e) => e.text), ['a.test.cjs > outer > middle > inner: boom']);
  assert.match(times[0].text, /^\S+ s {2}a\.test\.cjs > outer > middle > inner$/);
});

test('a file that crashes, and one that never ends, show up with what they wrote', async (t) => {
  const { errors } = await annotations(t, {
    'crash.test.cjs': "throw new TypeError('cannot start');",
    'exit.test.cjs': "console.error('giving up'); process.exit(1);",
    'hang.test.cjs': `${HEAD}test('never', () => new Promise(() => setInterval(() => {}, 1000)));`,
  }, { args: ['--test-timeout=3000'] });
  const of = (file) => errors.filter((e) => e.text.startsWith(file)).map((e) => e.text).join('\n');
  assert.match(of('crash.test.cjs'), /TypeError: cannot start/);
  assert.match(of('exit.test.cjs'), /giving up/);
  assert.match(of('hang.test.cjs'), /timed out after 3000ms/);
});

test('a crash names the signal: of a test file, and of a child a test waited for', async (t) => {
  const DIE = "process.kill(process.pid, 'SIGSEGV')";
  const child = `require('child_process').execFileSync(process.execPath, ['-e', ${JSON.stringify(DIE)}], { stdio: 'pipe' })`;
  const { errors } = await annotations(t, {
    'file.test.cjs': `${HEAD}test('fine', () => {});\nprocess.stderr.write('a warning\\n', () => ${DIE});`,
    'sync.test.cjs': `${HEAD}test('waits', () => { ${child}; });`,
    'throws.test.cjs': `${HEAD}test('expects', () => require('assert').throws(() => ${child}, (err) => err.status === 2));`,
  });
  const of = (file) => errors.filter((e) => e.text.startsWith(file)).map((e) => e.text).join('\n');
  assert.match(of('file.test.cjs'), /^file\.test\.cjs: died from SIGSEGV\na warning$/);
  assert.match(of('sync.test.cjs'), /^sync\.test\.cjs > waits: died from SIGSEGV\n/);
  assert.match(of('throws.test.cjs'), /^throws\.test\.cjs > expects: died from SIGSEGV\n/);
});

const failing = (n) => ({ 'a.test.cjs': `${HEAD}for (let i = 1; i <= ${n}; i++) test('number ' + i, () => { throw new Error('no ' + i + '\\nmore'); });` });

test('of more than 10 failures, the tenth line has the rest', async (t) => {
  const { errors } = await annotations(t, failing(12));
  assert.equal(errors.length, 10);
  assert.equal(errors[0].text, 'a.test.cjs > number 1: no 1\nmore');
  assert.equal(errors[9].text, '3 more failures:\na.test.cjs > number 10: no 10\na.test.cjs > number 11: no 11\na.test.cjs > number 12: no 12');
});

test('10 failures are printed as they are, and a long one is cut', async (t) => {
  const ten = await annotations(t, failing(10));
  assert.equal(ten.errors.length, 10);
  assert.equal(ten.errors[9].text, 'a.test.cjs > number 10: no 10\nmore');
  const long = await annotations(t, { 'a.test.cjs': `${HEAD}test('long', () => { throw new Error('é'.repeat(9000)); });` });
  assert.ok(long.errors[0].bytes <= 4000, String(long.errors[0].bytes));
});

test('nothing is printed without GITHUB_ACTIONS', async (t) => {
  assert.equal(await annotations(t, failing(2), { actions: false }), '');
});
