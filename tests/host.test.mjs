/**
 * Host-half contract test: runs the real `index.js` against a fake Cordis
 * context and a throwaway DSH home. No Harness process, no real session logs.
 *
 *   ELECTRON_RUN_AS_NODE=1 "<dsh executable>" tests/host.test.mjs
 */
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tempHome = await mkdtemp(path.join(os.tmpdir(), 'session-cleanup-test-'))
process.env.DSH_HOME = tempHome

const DAY = 24 * 60 * 60 * 1000
const now = Date.now()

const { apply } = await import(pathToFileURL(path.join(import.meta.dirname, '..', 'index.js')).href)

// --- fake host -------------------------------------------------------------

const emitted = []
const live = new Set()
const archived = []
const stats = new Map()
const logs = []

const snapshotFor = (id, logPath, createdAt) => ({
  header: { id, createdAt },
  revision: 1,
  location: { kind: 'jsonl', path: logPath },
})

async function materializeSession(id, mtime) {
  const dir = path.join(tempHome, 'sessions', 'project', `session-${id}`)
  await mkdir(dir, { recursive: true })
  const logPath = path.join(dir, 'session.v4.jsonl.zstd')
  await writeFile(logPath, 'x')
  if (mtime !== undefined) await utimes(logPath, new Date(mtime), new Date(mtime))
  return logPath
}

/** Start one plugin activation against the shared fake services. */
function createHost() {
  const state = { handler: undefined }
  apply({
    logger: { warn: (...args) => logs.push(args.join(' ')), info: (...args) => logs.push(args.join(' ')) },
    effect: (fn) => { const disposer = fn(); return typeof disposer === 'function' ? disposer : () => {} },
    emit: (name, id) => emitted.push([name, id]),
    get: () => undefined,
    inject: (deps, cb) => {
      cb({
        connection: { rpc: { handle: (channel, fn) => { state.handler = fn; return async () => {} } } },
        webServer: {},
        sessions: { get: (id) => live.has(id) ? { id } : undefined },
        sessionPersistence: { stat: async (id) => stats.get(id) },
        workspaceRegistry: { get archivedSessionIds() { return archived } },
      })
    },
  })
  return state
}

const host = createHost()
const owner = { principal: { kind: 'owner' } }
const stranger = { principal: { kind: 'user' } }
const invoke = (method, payload, peer = owner) => host.handler(method, payload, new AbortController().signal, peer)
const pendingFile = path.join(tempHome, 'state', 'session-cleanup', 'pending.json')

const readPending = async () => {
  try {
    return JSON.parse(await readFile(pendingFile, 'utf8')).sessionIds
  } catch {
    return []
  }
}

let failures = 0
function check(name, condition, extra) {
  if (condition) console.log(`PASS ${name}`)
  else { failures += 1; console.log(`FAIL ${name}`, extra === undefined ? '' : JSON.stringify(extra)) }
}

let settings = await invoke('settings')
check('settings default is 7', settings.ok && settings.value.olderThanDays === 7, settings)

let rejected = await invoke('setDays', { olderThanDays: 2 })
check('setDays rejects 2', rejected.ok === false && rejected.error.code === 'session-cleanup/invalid-days', rejected)
rejected = await invoke('setDays', { olderThanDays: 8 })
check('setDays rejects 8', rejected.ok === false, rejected)

const saved = await invoke('setDays', { olderThanDays: 5 })
const stored = JSON.parse(await readFile(path.join(tempHome, 'state', 'session-cleanup', 'settings.json'), 'utf8'))
check('setDays accepts 5 and persists', saved.ok && saved.value.olderThanDays === 5 && stored.olderThanDays === 5, { saved, stored })
settings = await invoke('settings')
check('settings reads back 5', settings.value.olderThanDays === 5, settings)

const denied = await invoke('settings', {}, stranger)
check('non-owner refused', denied.ok === false && denied.error.code === 'session-cleanup/forbidden', denied)

const currentId = 'session-11111111-1111-1111-1111-111111111111'
const currentLog = await materializeSession(currentId, now - 10 * DAY)
stats.set(currentId, snapshotFor(currentId, currentLog, now - 10 * DAY))
let result = await invoke('deleteOne', { sessionId: currentId, currentSessionId: currentId })
check('current refused', result.value.results[0].status === 'current', result)
check('current log survived', await stat(currentLog).then(() => true, () => false))

const activeId = 'session-22222222-2222-2222-2222-222222222222'
const activeLog = await materializeSession(activeId, now - 10 * DAY)
stats.set(activeId, snapshotFor(activeId, activeLog, now - 10 * DAY))
live.add(activeId)
result = await invoke('deleteOne', { sessionId: activeId, currentSessionId: undefined })
check('live approved deletion queued', result.value.results[0].status === 'queued', result)
check('queued id persisted', (await readPending()).includes(activeId))
check('live log survived', await stat(activeLog).then(() => true, () => false))

const recentId = 'session-33333333-3333-3333-3333-333333333333'
const recentLog = await materializeSession(recentId, now - 1 * DAY)
stats.set(recentId, snapshotFor(recentId, recentLog, now - 1 * DAY))
result = await invoke('deleteOne', { sessionId: recentId, currentSessionId: undefined })
check('recent refused', result.value.results[0].status === 'recent', result)
check('recent log survived', await stat(recentLog).then(() => true, () => false))

// Archived conversations bypass the inactivity window.
const archivedId = 'session-88888888-8888-8888-8888-888888888888'
const archivedLog = await materializeSession(archivedId, now - 1 * DAY)
stats.set(archivedId, snapshotFor(archivedId, archivedLog, now - 1 * DAY))
archived.push(archivedId)
result = await invoke('deleteOne', { sessionId: archivedId, currentSessionId: undefined })
check('archived recent deleted', result.value.results[0].status === 'deleted' && result.value.results[0].archived === true, result)
check('archived log removed', (await stat(path.dirname(archivedLog)).then(() => true, () => false)) === false)

// Archival never overrides on-screen or ownership safety.
const archivedActiveId = 'session-99999999-9999-9999-9999-999999999999'
const archivedActiveLog = await materializeSession(archivedActiveId, now - 1 * DAY)
stats.set(archivedActiveId, snapshotFor(archivedActiveId, archivedActiveLog, now - 1 * DAY))
archived.push(archivedActiveId)
live.add(archivedActiveId)
result = await invoke('deleteOne', { sessionId: archivedActiveId, currentSessionId: undefined })
check('archived live queued', result.value.results[0].status === 'queued', result)
check('archived live log survived', await stat(archivedActiveLog).then(() => true, () => false))
archived.push(currentId)
result = await invoke('deleteOne', { sessionId: currentId, currentSessionId: currentId })
check('archived current refused', result.value.results[0].status === 'current', result)

result = await invoke('deleteOne', { sessionId: 'session-44444444-4444-4444-4444-444444444444', currentSessionId: undefined })
check('missing reported', result.value.results[0].status === 'missing', result)

const oldId = 'session-55555555-5555-5555-5555-555555555555'
const oldLog = await materializeSession(oldId, now - 30 * DAY)
stats.set(oldId, snapshotFor(oldId, oldLog, now - 30 * DAY))
const cacheDir = path.join(tempHome, 'storages', 'session_projcache', 'sessions')
await mkdir(cacheDir, { recursive: true })
await writeFile(path.join(cacheDir, `session-${oldId}.json`), '{}')
await mkdir(path.join(tempHome, 'rewind-snapshots', `session-${oldId}`, 'checkpoints'), { recursive: true })
await writeFile(path.join(tempHome, 'rewind-snapshots', `session-${oldId}`, 'meta.json'), '{}')
result = await invoke('deleteOne', { sessionId: oldId, currentSessionId: undefined })
check('old deleted', result.value.results[0].status === 'deleted', result)
check('log directory removed', (await stat(path.dirname(oldLog)).then(() => true, () => false)) === false)
check('projection cache removed', (await stat(path.join(cacheDir, `session-${oldId}.json`)).then(() => true, () => false)) === false)
check('rewind snapshots removed', (await stat(path.join(tempHome, 'rewind-snapshots', `session-${oldId}`)).then(() => true, () => false)) === false)
check('removal event emitted', emitted.some(([name, id]) => name === 'api-session/removed' && id === oldId), emitted)

const batchOld = 'session-66666666-6666-6666-6666-666666666666'
const batchOldLog = await materializeSession(batchOld, now - 20 * DAY)
stats.set(batchOld, snapshotFor(batchOld, batchOldLog, now - 20 * DAY))
const batchRecent = 'session-77777777-7777-7777-7777-777777777777'
const batchRecentLog = await materializeSession(batchRecent, now - 1 * DAY)
stats.set(batchRecent, snapshotFor(batchRecent, batchRecentLog, now - 1 * DAY))
result = await invoke('deleteMany', { sessionIds: [batchOld, batchRecent, currentId], currentSessionId: currentId })
const statuses = result.value.results.map((entry) => entry.status)
check('batch results', statuses.join(',') === 'deleted,recent,current', statuses)

result = await invoke('deleteOne', { sessionId: '../../etc/passwd', currentSessionId: undefined })
check('path traversal id rejected', result.value.results[0].status === 'invalid', result)

// --- next start: the queued deletions run cold ------------------------------

live.clear()
const restarted = createHost()
const deadline = Date.now() + 5000
for (;;) {
  const left = await readPending()
  const activeGone = (await stat(path.dirname(activeLog)).then(() => true, () => false)) === false
  const archivedGone = (await stat(path.dirname(archivedActiveLog)).then(() => true, () => false)) === false
  if (left.length === 0 && activeGone && archivedGone) break
  if (Date.now() > deadline) break
  await new Promise((resolve) => setTimeout(resolve, 50))
}
check('queued deletions finished at next start', (await readPending()).length === 0
  && (await stat(path.dirname(activeLog)).then(() => true, () => false)) === false
  && (await stat(path.dirname(archivedActiveLog)).then(() => true, () => false)) === false,
{ pending: await readPending() })
check('restart host still serves requests', restarted.handler !== undefined)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
await rm(tempHome, { recursive: true, force: true })
process.exit(failures === 0 ? 0 : 1)
