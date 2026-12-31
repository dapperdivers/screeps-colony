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

module.exports = { FROM_OUTSIDE, diedFrom, wroteResult };
