/**
 * Session cleanup — Host half.
 *
 * DSH has no Session deletion API (the persistence seam and the workspace UI
 * both state that pruning stored sessions is out-of-band maintenance), so this
 * plugin owns it: it removes the per-Session log directory, the projection
 * cache entry and the rewind snapshots, then tells every connected client that
 * the Session is gone. The browser half asks through a package-private RPC
 * channel with the same owner-only policy the shipped clients use.
 */
import { mkdir, readFile, readdir, rm, stat as fsStat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** RPC channel owned by this plugin (a prefix web route, owner-authenticated). */
const CHANNEL = '/session-cleanup'
const DAY_MS = 24 * 60 * 60 * 1000
const MIN_DAYS = 3
const MAX_DAYS = 7
const DEFAULT_DAYS = 7

/** Resolve the Harness home without importing another package's helper. */
function harnessHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return path.join(os.homedir(), '.dsh')
}

/** Clamp tolerant input to the supported 3–7 day window, else the default. */
function normalizeDays(value) {
  const days = Math.trunc(Number(value))
  if (!Number.isFinite(days) || days < MIN_DAYS || days > MAX_DAYS) return undefined
  return days
}

/** One business failure carried through the RPC result rather than a transport throw. */
function failure(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

/** Successful RPC envelope. */
function success(value) {
  return { ok: true, value }
}

/**
 * Host plugin entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  const home = harnessHome()
  const stateDir = path.join(home, 'state', 'session-cleanup')
  const stateFile = path.join(stateDir, 'settings.json')
  const pendingFile = path.join(stateDir, 'pending.json')

  /** Live settings, loaded lazily once and updated by `setDays`. */
  const settings = { olderThanDays: DEFAULT_DAYS }
  const ready = readSettings()
  /** Approved deletions waiting for their Session to be released (Host restart). */
  const pending = new Set()
  let pendingReady = readPending()

  async function readSettings() {
    try {
      const parsed = JSON.parse(await readFile(stateFile, 'utf8'))
      const days = normalizeDays(parsed?.olderThanDays)
      if (days !== undefined) settings.olderThanDays = days
    } catch (error) {
      if (error?.code !== 'ENOENT') ctx.logger?.warn?.('session-cleanup: settings unreadable', error)
    }
  }

  async function writeSettings(days) {
    await mkdir(stateDir, { recursive: true })
    await writeFile(stateFile, `${JSON.stringify({ olderThanDays: days }, null, 2)}\n`, 'utf8')
  }

  async function readPending() {
    try {
      const parsed = JSON.parse(await readFile(pendingFile, 'utf8'))
      if (Array.isArray(parsed?.sessionIds)) {
        for (const id of parsed.sessionIds) {
          if (typeof id === 'string' && /^session-[A-Za-z0-9._-]+$/.test(id)) pending.add(id)
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') ctx.logger?.warn?.('session-cleanup: pending queue unreadable', error)
    }
  }

  async function writePending() {
    await mkdir(stateDir, { recursive: true })
    await writeFile(pendingFile, `${JSON.stringify({ sessionIds: [...pending] }, null, 2)}\n`, 'utf8')
  }

  /** Queue an approved deletion that cannot run while the Host still owns the Session. */
  async function enqueue(sessionId) {
    pending.add(sessionId)
    await writePending()
  }

  /**
   * Archived Sessions bypass the inactivity window: archival is already an
   * explicit user decision, and the confirmation dialog says so. The archive
   * set lives in the Workspace registry, so the Host owns this check.
   * @param {{ workspaceRegistry?: { archivedSessionIds: readonly string[] } }} scope - injected services.
   * @returns {readonly string[]} the current archived Session ids (empty when unavailable).
   */
  function archivedSessionIds(scope) {
    try {
      const ids = scope.workspaceRegistry?.archivedSessionIds
      return Array.isArray(ids) ? ids : []
    } catch {
      // The registry throws before its persisted state loads; treat as none.
      return []
    }
  }

  /**
   * Remove one stored Session after every safety check passed.
   * @param {string} sessionId - target Session id.
   * @param {string | undefined} currentSessionId - Session the calling page is showing.
   * @param {{ sessions: { get(id: string): unknown }, sessionPersistence: { stat(id: string): Promise<unknown> }, workspaceRegistry?: { archivedSessionIds: readonly string[] } }} scope - injected services.
   * @param {{ approved?: boolean }} [options] - `approved` marks a dequeued deletion that already passed the gate.
   * @returns {Promise<{ sessionId: string, status: string, message?: string }>} per-target outcome.
   */
  async function removeSession(sessionId, currentSessionId, scope, options = {}) {
    if (typeof sessionId !== 'string' || !/^session-[A-Za-z0-9._-]+$/.test(sessionId)) {
      return { sessionId: String(sessionId), status: 'invalid' }
    }
    if (sessionId === currentSessionId) return { sessionId, status: 'current' }
    const archived = archivedSessionIds(scope).includes(sessionId)

    let snapshot
    try {
      snapshot = await scope.sessionPersistence.stat(sessionId)
    } catch (error) {
      return { sessionId, status: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    if (snapshot === undefined) return { sessionId, status: 'missing' }

    const locationPath = snapshot?.location?.path
    if (typeof locationPath !== 'string') return { sessionId, status: 'missing' }

    let updatedAt = snapshot?.header?.createdAt ?? 0
    try {
      updatedAt = (await fsStat(locationPath)).mtimeMs
    } catch {
      return { sessionId, status: 'missing' }
    }
    if (options.approved !== true && !archived && Date.now() - updatedAt < settings.olderThanDays * DAY_MS) {
      return { sessionId, status: 'recent' }
    }

    // DSH keeps an Agent (and its per-Session write lease) alive for every
    // conversation opened in this Host run; no Host API can unload one, so an
    // approved deletion waits for the next start instead of forcing it.
    if (scope.sessions.get(sessionId) !== undefined) {
      await enqueue(sessionId)
      return { sessionId, status: 'queued', archived }
    }

    try {
      await rm(locationPath, { force: true })
      const directory = path.dirname(locationPath)
      if (path.basename(directory) === `session-${sessionId}`) {
        await rm(directory, { recursive: true, force: true })
      }
    } catch (error) {
      return { sessionId, status: 'failed', message: error instanceof Error ? error.message : String(error) }
    }

    await removeProjectionCache(sessionId)
    await rm(path.join(home, 'rewind-snapshots', `session-${sessionId}`), { recursive: true, force: true }).catch(() => {})

    // The session controller turns a disposal into this same event; emitting it
    // here makes every connected client drop the row immediately.
    ctx.emit('api-session/removed', sessionId)
    return { sessionId, status: 'deleted', archived }
  }

  /** Drop the projection cache row so a stale entry cannot outlive the log. */
  async function removeProjectionCache(sessionId) {
    const directory = path.join(home, 'storages', 'session_projcache', 'sessions')
    let names
    try {
      names = await readdir(directory)
    } catch {
      return
    }
    const exact = `session-${sessionId}.json`
    for (const name of names) {
      if (name === exact || name.startsWith(`${exact}.`)) {
        await rm(path.join(directory, name), { force: true }).catch(() => {})
      }
    }
  }

  ctx.inject(['connection', 'webServer', 'sessions', 'sessionPersistence', 'workspaceRegistry'], (scope) => {
    scope.connection.rpc.handle(CHANNEL, async (method, payload, signal, peer) => {
      if (peer?.principal?.kind !== 'owner') return failure('session-cleanup/forbidden', 'Only the local owner may manage conversations.')
      if (signal.aborted) return failure('session-cleanup/cancelled', 'The request was cancelled.')
      await ready
      try {
        if (method === 'settings') return success({ olderThanDays: settings.olderThanDays, minDays: MIN_DAYS, maxDays: MAX_DAYS })
        if (method === 'setDays') {
          const days = normalizeDays(payload?.olderThanDays)
          if (days === undefined) return failure('session-cleanup/invalid-days', `Choose a whole number of days between ${MIN_DAYS} and ${MAX_DAYS}.`)
          await writeSettings(days)
          settings.olderThanDays = days
          return success({ olderThanDays: settings.olderThanDays })
        }
        if (method === 'deleteOne') {
          const result = await removeSession(payload?.sessionId, payload?.currentSessionId, scope)
          return success({ results: [result] })
        }
        if (method === 'deleteMany') {
          const ids = Array.isArray(payload?.sessionIds) ? payload.sessionIds.slice(0, 500) : []
          const results = []
          for (const id of ids) {
            if (signal.aborted) break
            results.push(await removeSession(id, payload?.currentSessionId, scope))
          }
          return success({ results })
        }
        return failure('session-cleanup/unknown-method', `Unknown method ${JSON.stringify(String(method))}.`)
      } catch (error) {
        ctx.logger?.warn?.('session-cleanup: request failed', error)
        return failure('session-cleanup/failed', error instanceof Error ? error.message : String(error))
      }
    })

    // Deletions approved while the previous run still owned the Session are
    // cold now: finish them before the page reopens anything.
    void (async () => {
      await ready
      await pendingReady
      const ids = [...pending]
      for (const id of ids) {
        const result = await removeSession(id, undefined, scope, { approved: true })
        if (result.status === 'deleted' || result.status === 'missing' || result.status === 'invalid') {
          pending.delete(id)
          ctx.logger?.info?.('session-cleanup: queued deletion finished', { sessionId: id, status: result.status })
        }
      }
      await writePending()
    })().catch((error) => { ctx.logger?.warn?.('session-cleanup: pending queue failed', error) })
  })
}
