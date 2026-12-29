// Runs Node in a child process with a limit that is for a hang, not to measure speed.
const { execFile } = require('child_process');
const { diedFrom } = require('../sim/ending.cjs');

const LIMIT = 300000;

/**
 * Resolves with what execFile gives, also for a run that fails: `err` is null when it exits 0. A child that ran into the
 * limit or dies from a signal rejects and says which, with the end of its stderr. With `result`, the file the child writes
 * its result to, it also says whether the signal came before or after that.
 * @param {string[]} args
 * @param {import('child_process').ExecFileOptions & { result?: string }} [options]
 */
const run = (args, { result, ...options } = {}) => new Promise((resolve, reject) => {
  const timeout = options.timeout || LIMIT;
  execFile(process.execPath, args, { ...options, timeout }, (err, stdout, stderr) => {
    if (err && (err.killed || err.signal)) {
      const why = err.killed ? `killed after ${timeout / 1000} seconds` : result ? diedFrom(err.signal, result) : `died from ${err.signal}`;
      const tail = String(stderr).trim().split('\n').slice(-5).join('\n');
      return reject(new Error(`${why}${tail ? `\n${tail}` : ''}`));
    }
    resolve({ err, stdout: String(stdout), stderr: String(stderr) });
  });
});

module.exports = { run };
