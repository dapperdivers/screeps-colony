const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BOTS, verify } = require('../sim/versus.cjs');

test('every bot is pinned: a full commit hash, or an npm version with its sha512', () => {
  for (const [name, bot] of Object.entries(BOTS)) {
    if (bot.npm) {
      assert.match(bot.npm, /^[\w-]+@\d[\w.-]*$/, name);
      assert.match(bot.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
    } else {
      assert.match(bot.commit, /^[0-9a-f]{40}$/, name);
    }
  }
});

test('a package with another hash is refused', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rivals-')), 'bot.tgz');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  fs.writeFileSync(file, 'bot');
  assert.doesNotThrow(() => verify(file, `sha512-${crypto.createHash('sha512').update('bot').digest('base64')}`));
  assert.throws(() => verify(file, 'sha512-other'), /not the pinned version/);
});
