// Node test reporter for GitHub Actions, beside `spec`: an error annotation for each failing test and a notice with the
// slowest ones, because knights can read annotations but not job logs. Prints nothing without GITHUB_ACTIONS.
const path = require('path');
const { annotation, shorten } = require('./notice.cjs');

const MAX_ERRORS = 10; // GitHub shows this many per step
const SLOWEST = 10;
const MESSAGE_LINES = 6;
const STDERR_LINES = 40;

const command = (level, title, text) => `\n${annotation(title, shorten(title, text), level)}\n`;

const firstLines = (text) => text.split('\n').filter((l) => l.trim()).slice(0, MESSAGE_LINES);

// A file that crashes only says "test failed": the reason is in what it wrote to stderr, from the last line that names an
// error on, or else at the end.
function reason(stderr) {
  const lines = stderr.join('').split('\n').filter((l) => l.trim()).slice(-STDERR_LINES);
  const from = lines.findLastIndex((l) => /^\S*Error\b/.test(l));
  return from < 0 ? lines.slice(-MESSAGE_LINES) : lines.slice(from, from + MESSAGE_LINES);
}

module.exports = async function* report(source) {
  if (!process.env.GITHUB_ACTIONS) {
    for await (const event of source) void event;
    return;
  }
  const names = new Map(); // file -> the names of the tests being reported, one per nesting level
  const stderr = new Map(); // file -> the last it wrote there
  const times = [];
  const parents = new Set(); // the tests that have subtests
  const held = []; // failures past the ninth
  let failures = 0;
  const relative = (file) => path.relative(process.cwd(), path.resolve(file));

  for await (const { type, data } of source) {
    const file = data && data.file ? relative(data.file) : '';
    if (type === 'test:stderr') {
      const kept = stderr.get(file) || [];
      kept.push(data.message);
      stderr.set(file, kept.slice(-STDERR_LINES));
    }
    if (type !== 'test:start' && type !== 'test:pass' && type !== 'test:fail') continue;
    const stack = names.get(file) || [];
    names.set(file, stack);
    stack.length = data.nesting;
    stack[data.nesting] = data.name;
    if (type === 'test:start') continue;

    // The event of a file itself is named after it: it crashed, hung or has no tests.
    const whole = data.nesting === 0 && relative(data.name) === file;
    const title = whole ? file : [file, ...stack].join(' > ');
    for (let i = 1; i < stack.length; i++) parents.add([file, ...stack.slice(0, i)].join(' > '));
    if (data.skip === undefined) times.push({ title, ms: data.details.duration_ms });
    if (type !== 'test:fail' || data.todo !== undefined) continue;
    const { error } = data.details;
    if (error.failureType === 'subtestsFailed') continue;
    const cause = error.cause ?? error;
    let lines = firstLines(String(cause.message ?? cause));
    // A crash is not a failure: name the signal. Node has it on the error of a whole file; execFileSync puts it on the
    // error it throws, which assert.throws() keeps as `actual`. A hang is killed by a signal too, and keeps its message.
    const signal = error.failureType !== 'testTimeoutFailure' && (error.signal ?? cause.signal ?? cause.actual?.signal);
    if (signal) lines = [`died from ${signal}`, ...(whole ? [] : lines)];
    if (whole) lines = [...lines, ...reason(stderr.get(file) || [])];
    const failure = { title, lines };
    if (++failures < MAX_ERRORS) yield command('error', 'Test', `${title}: ${lines.join('\n')}`);
    else held.push(failure);
  }

  if (held.length === 1) yield command('error', 'Test', `${held[0].title}: ${held[0].lines.join('\n')}`);
  if (held.length > 1) {
    const list = held.map((f) => `${f.title}: ${f.lines[0] || ''}`);
    yield command('error', 'Test', `${held.length} more failures:\n${list.join('\n')}`);
  }
  const slowest = times.filter((t) => !parents.has(t.title)).sort((a, b) => b.ms - a.ms).slice(0, SLOWEST);
  if (slowest.length) yield command('notice', 'Test times', slowest.map((t) => `${(t.ms / 1000).toFixed(1)} s  ${t.title}`).join('\n'));
};
