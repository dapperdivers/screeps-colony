// Says how a duel or score process ended that a signal stopped.
const fs = require('fs');

const FROM_OUTSIDE = ['SIGTERM', 'SIGINT', 'SIGKILL']; // somebody ended the run: that is no crash

/**
 * A process writes its result and then shuts the engine down, so a complete result file tells that it got that far.
 * @param {string} file where the process writes its result as JSON
 */
function wroteResult(file) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
    return true;
  } catch {
    return false;
  }
}

/** @param {string} signal @param {string} file as for wroteResult */
function diedFrom(signal, file) {
  return wroteResult(file) ? `died from ${signal} after the result was written, so in the shutdown` : `died from ${signal} before the result was written`;
}

/**
 * How a run without a result ended, for programs: { kind, tick }, `tick` being the last one it printed. Only the error of
 * the AbortController means that the clock stopped it: a run ended by SIGTERM can even exit 0.
 * @param {{ status: any, signal?: string | null, stdout?: string }} run
 */
function endedBy({ status, signal, stdout }) {
  const ticks = [...(stdout || '').matchAll(/^(?:tick |PROGRESS \{"tick":)(\d+)/gm)];
  const tick = ticks.length ? Number(ticks.at(-1)[1]) : 0;
  if (status === 'ABORT_ERR') return { kind: 'time', tick };
  return signal ? { kind: 'crash', signal, tick } : { kind: 'exit', code: status, tick };
}

/** The same in the words of the lab's table. Notices from before #358 say nothing. @param {any} [ended] */
function endedText(ended) {
  if (ended?.kind === 'time') return 'stopped: time';
  if (ended?.kind === 'crash') return `crashed: ${ended.signal}`;
  if (ended?.kind === 'exit') return `failed: exit ${ended.code}`;
  return ended?.why || 'did not finish (no reason recorded)';
}

/** What a run told on its way, every 1,000 ticks: [{ tick, energy, built }]. @param {string} [stdout] */
function progressOf(stdout) {
  return (stdout || '').split('\n').flatMap((line) => {
    try {
      return line.startsWith('PROGRESS ') ? [JSON.parse(line.slice('PROGRESS '.length))] : [];
    } catch {
      return []; // cut off in the middle
    }
  });
}

module.exports = { FROM_OUTSIDE, endedBy, endedText, progressOf, diedFrom, wroteResult };
