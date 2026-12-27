const test = require('node:test');
const assert = require('node:assert/strict');
const { notice } = require('../tools/notice.cjs');

test('score lines go into one notice, other output does not', () => {
  const text = 'tick 250: {}\nbase RESULT {"rcl":2}\ntotal controller energy  1  2  1\nOK: no regression';
  assert.equal(notice('Scores', text), '::notice title=Scores::base RESULT {"rcl":2}%0Atotal controller energy  1  2  1%0AOK: no regression');
});

test('a run without scores says so', () => {
  assert.match(notice('Scores', 'npm error'), /No scores/);
});
