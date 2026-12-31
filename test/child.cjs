// Runs Node in a child process with a limit that is for a hang, not to measure speed.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diedFrom, wroteResult } = require('../sim/ending.cjs');

const LIMIT = 300000;
const SIMULATOR = path.join(__dirname, '..', 'sim', 'run.cjs');

function once(args, { result, ...options }) {
  const timeout = options.timeout || LIMIT;
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { ...options, timeout }, (err, stdout, stderr) => {
      if (err && (err.killed || err.signal)) {
        const why = err.killed ? `killed after ${timeout / 1000} seconds` : result ? diedFrom(err.signal, result) : `died from ${err.signal}`;
        const tail = String(stderr).trim().split('\n').slice(-5).join('\n');
        const error = new Error(`${why}${tail ? `\n${tail}` : ''}`);
        // The crash of the engine's shutdown (#147), and nothing else: the run had its result.
        const again = !err.killed && err.signal === 'SIGSEGV' && Boolean(result) && wroteResult(result);
        return reject(Object.assign(error, { again, why }));
      }
      resolve({ err, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Resolves with what execFile gives, also for a run that fails: `err` is null when it exits 0. A child that ran into the
 * limit or dies from a signal rejects and says which, with the end of its stderr. With `result`, the file the child writes
 * its result to, it also says whether the signal came before or after that, and a child that dies from SIGSEGV after it
 * is played once more. The simulator is given such a file if it has none.
 * @param {string[]} args
 * @param {import('child_process').ExecFileOptions & { result?: string }} [options]
 */
async function run(args, { result, ...options } = {}) {
  let dir = null;
  if (!result && args[0] && path.resolve(String(options.cwd || '.'), args[0]) === SIMULATOR) {
    const own = args.indexOf('--json');
    if (own >= 0) result = path.resolve(String(options.cwd || '.'), args[own + 1]);
    else {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-'));
      result = path.join(dir, 'result.json');
      // After the ticks, not at the end, where it could become the value of an option that lacks one.
      const at = /^\d+$/.test(args[1] || '') ? 2 : 1;
      args = [...args.slice(0, at), '--json', result, ...args.slice(at)];
    }
  }
  try {
    try {
      return await once(args, { ...options, result });
    } catch (err) {
      if (!err.again) throw err;
      console.log(`${path.basename(String(args[0]))} ${err.why}: played once more`);
      // Or a crash before the result would look like one after it.
      fs.rmSync(result, { force: true });
      return await once(args, { ...options, result });
    }
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * run() for a script of a test that starts a simulator. The script gets a file of its own in `SIM_RESULT` and writes its
 * result there as complete JSON, with writeFileSync, after its last tick and before stopColony(): so a crash in the
 * shutdown is told apart and played once more. Written earlier, a crash in a tick would be played again too.
 * @param {string[]} args
 * @param {import('child_process').ExecFileOptions} [options]
 */
async function runScript(args, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-'));
  const result = path.join(dir, 'result.json');
  try {
    return await run(args, { ...options, env: { ...(options.env || process.env), SIM_RESULT: result }, result });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { run, runScript };
