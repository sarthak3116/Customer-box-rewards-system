const test = require('node:test');
const assert = require('node:assert/strict');
const { generateCode, normalizeCode, hashCode } = require('../src/codes');

test('codes look like XXXX-XXXX-XXXX from the unambiguous alphabet and do not repeat', () => {
  const seen = new Set();
  for (let i = 0; i < 20_000; i++) {
    const c = generateCode();
    assert.match(c, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    seen.add(c);
  }
  assert.equal(seen.size, 20_000);
});

test('typed codes are normalized', () => {
  assert.equal(normalizeCode('7kqx-2m9p-h4tr'), '7KQX-2M9P-H4TR');
  assert.equal(normalizeCode(' 7KQX 2M9P H4TR '), '7KQX-2M9P-H4TR');
  assert.equal(normalizeCode('7KQX2M9PH4TR'), '7KQX-2M9P-H4TR');
  assert.equal(normalizeCode('OOOO-IIII-LLLL'), '0000-1111-1111');
});

test('malformed codes are rejected', () => {
  for (const bad of ['', '7KQX-2M9P', '7KQX-2M9P-H4TRX', 'UUUU-UUUU-UUUU', '7KQX-2M9P-H4T!', null, 123, {}]) {
    assert.equal(normalizeCode(bad), null, String(bad));
  }
});

test('hashes are stable SHA-256 hex', () => {
  assert.equal(hashCode('7KQX-2M9P-H4TR'), hashCode('7KQX-2M9P-H4TR'));
  assert.match(hashCode('7KQX-2M9P-H4TR'), /^[0-9a-f]{64}$/);
});
