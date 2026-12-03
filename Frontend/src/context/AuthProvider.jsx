import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthContext } from './AuthContext.js'
import {
  loginAdmin,
  logoutAdmin,
  restoreAdminSession,
  refreshAdminSession,
} from '../services/auth.js'
import {
  ADMIN_SESSION_KEY,
  readSession,
  writeSession,
} from '../utils/admin-session.js'

function clearStoredSession() {
  try {
    window.sessionStorage.removeItem(ADMIN_SESSION_KEY)
  } catch {
    /* Local logout remains available. */
  }
}
export default function AuthProvider({ children }) {
  const [state, setState] = useState({
    session: null,
    initializing: true,
    logoutReason: '',
  })
  const generation = useRef(0)
  const endSession = useCallback((reason, token) => {
    generation.current += 1
    clearStoredSession()
    setState({ session: null, initializing: false, logoutReason: reason })
    if (token) void logoutAdmin(token).catch(() => {})
  }, [])
  useEffect(() => {
    let active = true
    const expected = ++generation.current
    void Promise.resolve().then(async () => {
      if (!active) return
      try {
        const cached = readSession(window.sessionStorage)
        if (!cached.session) {
          if (active) endSession(cached.reason)
          return
        }
        const session = await restoreAdminSession(cached.session)
        if (!active || generation.current !== expected) return
        writeSession(window.sessionStorage, session)
        setState({ session, initializing: false, logoutReason: '' })
      } catch {
        if (active && generation.current === expected) endSession('restore')
      }
    })
    return () => {
      active = false
    }
  }, [endSession])
  useEffect(() => {
    const session = state.session
    if (!session) return
    let active = true,
      refreshing = false,
      timer
    const expected = generation.current
    const current = () => active && generation.current === expected
    async function refresh() {
      if (!current() || refreshing) return
      clearTimeout(timer)
      if (!navigator.onLine) {
        timer = setTimeout(refresh, 15000)
        return
      }
      refreshing = true
      try {
        const renewed = await refreshAdminSession(session)
        if (!current()) {
          void logoutAdmin(renewed.accessToken).catch(() => {})
          return
        }
        try {
          writeSession(window.sessionStorage, renewed)
        } catch {
          void logoutAdmin(renewed.accessToken).catch(() => {})
          endSession('storage')
          return
        }
        generation.current += 1
        setState({ session: renewed, initializing: false, logoutReason: '' })
      } catch (error) {
        if (!current()) return
        if (!error.status || error.status === 429 || error.status >= 500)
          timer = setTimeout(refresh, 15000)
        else endSession('expired', session.accessToken)
      } finally {
        refreshing = false
      }
    }
    function check() {
      if (current() && session.expiresAt <= Date.now() + 30000) void refresh()
    }
    timer = setTimeout(
      refresh,
      Math.max(1000, session.expiresAt - Date.now() - 30000),
    )
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [state.session, endSession])
  async function login(credentials) {
    const expected = ++generation.current
    const session = await loginAdmin(credentials.email, credentials.password)
    if (generation.current !== expected) {
      void logoutAdmin(session.accessToken).catch(() => {})
      throw new Error('Sign in was cancelled. Please try again.')
    }
    try {
      writeSession(window.sessionStorage, session)
    } catch {
      void logoutAdmin(session.accessToken).catch(() => {})
      throw new Error(
        'Browser session storage is unavailable. Enable it and sign in again.',
      )
    }
    setState({ session, initializing: false, logoutReason: '' })
  }
  function logout() {
    endSession('', state.session?.accessToken)
  }
  return (
    <AuthContext.Provider value={{ ...state, login, logout }}>
      {children}
    </AuthContext.Provider>
  )
}
