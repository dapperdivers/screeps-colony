// A segfault ends the simulator before it can say anything, and a knight can't read job logs. So in GitHub Actions
// `node sim/run.cjs` is a parent that runs the same command as a child, without loading the engine itself. The RESULT
// line is held back until the child has ended: a simulator that crashes after it must never count as a pass.
const { spawn } = require('child_process');
const os = require('os');
const { annotation, shorten } = require('../tools/notice.cjs');

const CHILD = 'SIM_CHILD'; // set in the environment of the child
const KILL_AFTER = 5000; // ms a child told to end has before SIGKILL: shorter than the grace of sim/bench.cjs

const wantsParent = (env) => Boolean(env.GITHUB_ACTIONS) && !env[CHILD];

/** Which run it was, from the arguments of sim/run.cjs, for an annotation. */
function runName(args) {
  const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const valued = (name) => args.includes(name) && `${name} ${opt(name)}`;
  return [
    `map ${opt('--map') ?? 'default'}`,
    ...[opt('--scenario') && `scenario ${opt('--scenario')}`, opt('--level') && `level ${Number(opt('--level'))}`].filter(Boolean),
    ...['--wide', '--poor', '--reserved', '--lapse'].filter((flag) => args.includes(flag)),
    ...[valued('--contest'), args.includes('--split') && '--split', valued('--cores'), valued('--raiders'), valued('--gcl'), valued('--stock'), Number(opt('--late')) > 0 && valued('--late')].filter(Boolean),
    `${/^\d+$/.test(args[0] || '') ? Number(args[0]) : 1500} ticks`,
  ].join(', ');
}

/** The error annotation of a run of sim/run.cjs that failed, as a line for stderr. */
const failure = (args, why) => `\n${annotation('Simulator', shorten('Simulator', `${runName(args)}: ${why}`), 'error')}\n`;

// Runs `script` as a child and ends as it ends: with its exit code, or from the same signal.
function superviseChild(script, args) {
  const child = spawn(process.execPath, [...process.execArgv, script, ...args], {
    env: { ...process.env, [CHILD]: '1' },
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  // A caller that ran out of time has closed the pipes: the child still has to be ended.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});

  let told = false; // to end, by the caller: then a signal is no crash
  let hard; // for a child that doesn't end: it must not outlive this process
  const pass = (signal) => {
    told = true;
    child.kill(signal);
    hard ||= setTimeout(() => child.kill('SIGKILL'), KILL_AFTER);
  };
  const signals = ['SIGTERM', 'SIGINT'];
  signals.forEach((signal) => process.on(signal, pass));

  let partial = ''; // the start of a line of stdout
  let held = ''; // the RESULT line and all that came after it
  let tick = null;
  const line = (text) => {
    const seen = /^tick (\d+):/.exec(text);
    if (seen) tick = seen[1];
    if (held || text.startsWith('RESULT ')) held += text;
    else process.stdout.write(text);
  };
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop();
    lines.forEach((text) => line(`${text}\n`));
  });
  let tail = ''; // the end of stderr, where V8 prints its own stack
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    tail = (tail + chunk).slice(-4000);
    process.stderr.write(chunk);
  });

  child.on('error', (err) => {
    process.stderr.write(failure(args, `the simulator did not start: ${err.message}`));
  });
  child.on('close', (code, signal) => {
    clearTimeout(hard);
    signals.forEach((name) => process.off(name, pass));
    if (partial) line(partial);
    if (!signal) {
      process.stdout.write(held);
      process.exitCode = code < 0 ? 1 : code;
      return;
    }
    let crash = '';
    if (!told) {
      const result = held.split('\n')[0];
      const when = result ? `after the RESULT line, so in the shutdown: ${result}` : `before the RESULT line, ${tick ? `the last seen was tick ${tick}` : 'no tick line seen'}`;
      const end = tail.trim().split('\n').slice(-5).join('\n');
      crash = failure(args, `died from ${signal} ${when}${end ? `\n${end}` : ''}`);
    }
    // The same signal, so that the caller sees it. Not before the output is out. The exit code is for a signal that
    // Node ignores.
    process.exitCode = 128 + os.constants.signals[signal];
    process.stderr.write(crash, () => process.stdout.write('', () => process.kill(process.pid, signal)));
  });
}

module.exports = { failure, superviseChild, wantsParent };
