import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMIN_SESSION_KEY,
  readSession,
  writeSession,
} from '../../src/utils/admin-session.js'

const now = 1_000_000
const session = {
  accessToken: 'test-access',
  refreshToken: 'test-refresh',
  expiresAt: now + 900000,
  lastActivityAt: now,
  user: { role: 'A' },
  password: 'must-not-persist',
}
function storage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
}
test('session storage retains refresh metadata without storing passwords or trusting a cached role', () => {
  const store = storage()
  writeSession(store, session)
  const raw = store.getItem(ADMIN_SESSION_KEY)
  assert.ok(!raw.includes('password'))
  assert.ok(!raw.includes('role'))
  const restored = readSession(store, now + 1000).session
  assert.equal(restored.lastActivityAt, undefined)
  assert.equal(restored.user, undefined)
})
test('inactive sessions can be restored without a client idle deadline', () => {
  const store = storage()
  writeSession(store, session)
  assert.equal(
    readSession(store, now + 3600000).session.refreshToken,
    'test-refresh',
  )
  assert.ok(!store.getItem(ADMIN_SESSION_KEY).includes('lastActivityAt'))
})

test('recently active expired access tokens can be restored through backend refresh', () => {
  const store = storage()
  writeSession(store, { ...session, expiresAt: now - 1 })
  assert.equal(
    readSession(store, now + 1000).session.refreshToken,
    'test-refresh',
  )
})
test('corrupt and incomplete cached credentials fail closed', () => {
  const store = storage()
  for (const raw of ['broken', '{}', JSON.stringify({ user: { role: 'A' } })]) {
    store.setItem(ADMIN_SESSION_KEY, raw)
    assert.equal(readSession(store, now).session, null)
    assert.equal(store.getItem(ADMIN_SESSION_KEY), null)
  }
})
