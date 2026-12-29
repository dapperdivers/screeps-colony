// Says how a duel or score process ended that a signal stopped.
const fs = require('fs');

/**
 * A process writes its result and then shuts the engine down, so a complete result file tells that it died after that.
 * @param {string} signal
 * @param {string} file where the process writes its result as JSON
 */
function diedFrom(signal, file) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return `died from ${signal} before the result was written`;
  }
  return `died from ${signal} after the result was written, so in the shutdown`;
}

module.exports = { diedFrom };
