/**
 * Session cleanup — browser half.
 *
 * Adds a destructive row to the Session menu, a confirmation dialog for the
 * deletion itself, and a Settings page that owns the 3–7 day inactivity gate
 * and the batch cleanup. All disk work happens in the Host half through the
 * package RPC channel; this file only decides what the user may attempt.
 */
window.__ModuleLoader__.load({
  id: '@local/session-cleanup',
  factory(require) {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    const { Button, IconTrashOutlineRegular, MenuItemButton, Modal, Toast } = primitives

    const NS = 'session-cleanup'
    const CHANNEL = '/session-cleanup'
    const DAY_MS = 24 * 60 * 60 * 1000
    /** Seconds the destructive button stays disabled after the dialog opens. */
    const CONFIRM_COUNTDOWN_SECONDS = 3

    const en = {
      'menu.delete': 'Delete conversation',
      'settings.label': 'Conversation cleanup',
      'settings.title': 'Conversation cleanup',
      'settings.intro': 'Delete idle conversations that have not changed for a chosen number of days. Deletion removes the conversation log from this device and cannot be undone.',
      'settings.days': 'Only allow deletion after',
      'settings.daysValue': '{days} days',
      'settings.daysHint': 'A conversation is deletable only when its last update is at least this old, it is not running, and it is not the conversation on screen.',
      'settings.status.ready': 'Settings are stored for this Harness home and survive restarts.',
      'settings.status.failed': 'Could not read this plugin’s settings: {message}',
      'settings.scan': '{days} days or older',
      'settings.count': '{count} deletable conversations',
      'settings.countZero': 'No conversations are old enough yet.',
      'settings.cleanup': 'Clean up {count} conversations',
      'settings.cleanupBusy': 'Cleaning up…',
      'settings.retry': 'Retry',
      'settings.note': 'A conversation opened in this DSH run stays held until DSH exits. Approving its deletion queues it, and the next start removes it automatically.',
      'settings.more': '+{count} more',
      'settings.updated': 'Updated {date}',
      'confirm.title': 'Delete conversation?',
      'confirm.body': '“{title}” will be permanently deleted from this device, including its log. This cannot be undone.',
      'confirm.batchTitle': 'Delete {count} conversations?',
      'confirm.batchBody': '{count} idle conversations will be permanently deleted from this device. This cannot be undone.',
      'confirm.archivedTitle': 'Confirm deletion?',
      'confirm.archivedNotice': 'This conversation is archived. Confirming will delete it permanently.',
      'confirm.cancel': 'Cancel',
      'confirm.delete': 'Delete',
      'confirm.deleting': 'Deleting…',
      'confirm.deleteCountdown': 'Delete ({seconds})',
      'confirm.countdownHint': 'The confirm button unlocks in {seconds} seconds.',
      'toast.current': 'You cannot delete the current conversation.',
      'toast.running': 'This conversation is still running and cannot be deleted.',
      'toast.recent': 'This conversation was updated within the last {days} days.',
      'toast.active': 'This conversation is still held by the running DSH process and cannot be deleted immediately.',
      'toast.missing': 'This conversation no longer exists.',
      'toast.invalid': 'This is not a valid conversation.',
      'toast.failed': 'The conversation could not be deleted. See the Host log for details.',
      'toast.deleted': 'Conversation deleted.',
      'toast.deletedCount': 'Deleted {count} conversations.',
      'toast.batch': 'Deleted {deleted}; skipped {skipped} (still running or open, or too recent).',
      'toast.queued': 'Queued: this conversation will be deleted the next time DSH starts.',
      'toast.batchQueued': 'Deleted {deleted}; {queued} queued for the next DSH start; skipped {skipped}.',
      'toast.offline': 'The Harness Host is not reachable.',
    }

    const zh = {
      'menu.delete': '删除对话',
      'settings.label': '会话清理',
      'settings.title': '会话清理',
      'settings.intro': '删除若干天没有更新的闲置对话。删除会从本机移除该对话的日志，且无法恢复。',
      'settings.days': '仅允许删除超过',
      'settings.daysValue': '{days} 天的对话',
      'settings.daysHint': '只有最近更新早于所选天数、不在运行、且不是当前正在显示的对话，才允许删除。',
      'settings.status.ready': '设置保存在本机 Harness 主目录中，重启后仍然有效。',
      'settings.status.failed': '无法读取插件设置：{message}',
      'settings.scan': '已超过 {days} 天',
      'settings.count': '{count} 个可清理对话',
      'settings.countZero': '暂时没有足够旧的对话。',
      'settings.cleanup': '清理 {count} 个对话',
      'settings.cleanupBusy': '正在清理…',
      'settings.retry': '重试',
      'settings.note': '本次 DSH 运行中打开过的对话会一直被持有，直到 DSH 退出。确认删除后会进入队列，下次启动时自动删除。',
      'settings.more': '另有 {count} 个',
      'settings.updated': '更新于 {date}',
      'confirm.title': '是否删除该对话？',
      'confirm.body': '“{title}”将从本机永久删除（含日志），无法恢复。',
      'confirm.batchTitle': '删除 {count} 个对话？',
      'confirm.batchBody': '将从本机永久删除 {count} 个闲置对话，无法恢复。',
      'confirm.archivedTitle': '是否确认？',
      'confirm.archivedNotice': '已归档对话，确认删除后将永久删除。',
      'confirm.cancel': '取消',
      'confirm.delete': '确认删除',
      'confirm.deleting': '正在删除…',
      'confirm.deleteCountdown': '确认删除（{seconds}）',
      'confirm.countdownHint': '确认按钮将在 {seconds} 秒后可用。',
      'toast.current': '不能删除当前对话。',
      'toast.running': '该对话仍在运行，无法删除。',
      'toast.recent': '该对话最近 {days} 天内有更新，不能删除。',
      'toast.active': '该对话仍由当前 DSH 进程持有，无法立即删除。',
      'toast.missing': '该对话已不存在。',
      'toast.invalid': '这不是有效的对话。',
      'toast.failed': '删除失败，请查看宿主日志。',
      'toast.deleted': '已删除对话。',
      'toast.deletedCount': '已删除 {count} 个对话。',
      'toast.batch': '已删除 {deleted} 个；跳过 {skipped} 个（仍在运行或已打开，或不够旧）。',
      'toast.queued': '已加入删除队列：DSH 重启后将自动删除。',
      'toast.batchQueued': '已删除 {deleted} 个；{queued} 个已排队（重启后自动删除）；跳过 {skipped} 个。',
      'toast.offline': '无法连接 Harness 宿主。',
    }

    /** Plain observable store; components read it through `useStore`. */
    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        get: () => value,
        set: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        },
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    /** Re-render a component whenever a store changes. */
    function useStore(store) {
      const [, force] = React.useReducer((count) => count + 1, 0)
      React.useEffect(() => store.subscribe(force), [store])
      return store.get()
    }

    /** Subscribe to any ObservableSnapshot (Session list). */
    function useSnapshot(source) {
      const [, force] = React.useReducer((count) => count + 1, 0)
      React.useEffect(() => {
        if (source === undefined || typeof source.subscribe !== 'function') return undefined
        return source.subscribe(force)
      }, [source])
      return source !== undefined && typeof source.getSnapshot === 'function' ? source.getSnapshot() : undefined
    }

    const CSS = `
.sc-page { display: flex; flex-direction: column; gap: 16px; padding: 4px 2px 24px; max-width: 720px; }
.sc-title { margin: 0; font-size: 18px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.sc-paragraph { margin: 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.sc-card { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.sc-label { font-size: 13px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.sc-days { display: flex; gap: 6px; flex-wrap: wrap; }
.sc-day { min-width: 44px; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; cursor: pointer; }
.sc-day[aria-pressed='true'] { border-color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); color: var(--dsw-alias-label-primary); }
.sc-day:disabled { opacity: .55; cursor: default; }
.sc-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
.sc-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.sc-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 7px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); }
.sc-rowTitle { font-size: 13px; color: var(--dsw-alias-label-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-rowTime { flex: none; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.sc-empty { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.sc-error { margin: 0; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.sc-dialogBody { display: flex; flex-direction: column; gap: 8px; }
.sc-dialogNotice { margin: 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-state-warn-primary); }
.sc-dialogText { margin: 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
`

    const DICT = { en, zh }

    return {
      inject: ['slots', 'locale', 'sessions', 'connection'],

      apply(ctx) {
        const { locale, sessions, connection } = ctx
        const ui = createStore({
          settings: { olderThanDays: 7, loaded: false, saving: false, error: undefined },
          confirm: null,
          toast: null,
        })
        let toastSequence = 0
        let toastTimer = undefined
        let settingsRequest = undefined

        const translate = locale.bind(NS)
        const t = (key, params) => translate(key, params)

        ctx.effect(() => locale.register(NS, DICT), 'session-cleanup: dictionaries')
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.sessionCleanup = ''
          tag.textContent = CSS
          document.head.append(tag)
          return () => { tag.remove() }
        }, 'session-cleanup: styles')

        /** Read the Session list snapshot; the service may be absent in exotic compositions. */
        function listSnapshot() {
          try {
            return sessions?.list?.getSnapshot?.() ?? { ids: [], byId: {} }
          } catch {
            return { ids: [], byId: {} }
          }
        }

        /** The conversation the main view is showing, if any. */
        function currentSessionId() {
          const rows = Object.values(listSnapshot().byId ?? {})
          const main = rows.find((row) => (row?.retainedBy?.mainView ?? 0) > 0)
          return main?.id
        }

        function isHeld(row) {
          const counts = row?.retainedBy ?? {}
          return Object.values(counts).some((count) => (count ?? 0) > 0)
        }

        /** Whether the Workspace registry currently lists this Session as archived. */
        function isArchived(sessionId) {
          try {
            const workspaces = ctx.get('workspaces')
            const snapshot = workspaces?.list?.getSnapshot?.() ?? workspaces?.getSnapshot?.()
            return Array.isArray(snapshot?.archivedSessionIds) && snapshot.archivedSessionIds.includes(sessionId)
          } catch {
            return false
          }
        }

        async function call(method, payload) {
          if (connection?.rpc === undefined) throw new Error(t('toast.offline'))
          const result = await connection.rpc.call(CHANNEL, method, payload)
          if (!result?.ok) throw new Error(result?.error?.message ?? t('toast.failed'))
          return result.value
        }

        function fail(error) {
          return error instanceof Error ? error.message : String(error)
        }

        function showToast(text, tone) {
          toastSequence += 1
          ui.set({ ...ui.get(), toast: { seq: toastSequence, text, tone } })
          if (toastTimer !== undefined) clearTimeout(toastTimer)
          toastTimer = setTimeout(() => {
            toastTimer = undefined
            ui.set({ ...ui.get(), toast: null })
          }, 4200)
        }

        function dismissToast() {
          if (toastTimer !== undefined) clearTimeout(toastTimer)
          toastTimer = undefined
          ui.set({ ...ui.get(), toast: null })
        }

        function loadSettings(force) {
          if (settingsRequest !== undefined && !force) return settingsRequest
          settingsRequest = (async () => {
            try {
              // The wire envelope requires a JSON payload; send the empty object
              // the Host ignores.
              const value = await call('settings', {})
              const days = Number(value?.olderThanDays)
              ui.set({
                ...ui.get(),
                settings: {
                  ...ui.get().settings,
                  olderThanDays: Number.isFinite(days) ? days : 7,
                  loaded: true,
                  error: undefined,
                },
              })
            } catch (error) {
              ui.set({
                ...ui.get(),
                settings: { ...ui.get().settings, loaded: true, error: fail(error) },
              })
            } finally {
              settingsRequest = undefined
            }
          })()
          return settingsRequest
        }

        async function setDays(days) {
          const current = ui.get().settings
          if (current.saving || current.olderThanDays === days) return
          ui.set({ ...ui.get(), settings: { ...current, saving: true } })
          try {
            const value = await call('setDays', { olderThanDays: days })
            const next = Number(value?.olderThanDays)
            ui.set({
              ...ui.get(),
              settings: {
                ...ui.get().settings,
                olderThanDays: Number.isFinite(next) ? next : days,
                saving: false,
                error: undefined,
              },
            })
          } catch (error) {
            ui.set({ ...ui.get(), settings: { ...ui.get().settings, saving: false } })
            showToast(fail(error))
          }
        }

        /** Close the row menu through the hook the owner passes to legacy menu rows. */
        function useMenuClose(useMenuOpenState) {
          const state = typeof useMenuOpenState === 'function' ? useMenuOpenState() : null
          return typeof state?.[1] === 'function' ? state[1] : null
        }

        function requestDelete(sessionId, displayTitle) {
          const snapshot = listSnapshot()
          const row = snapshot.byId?.[sessionId]
          if (row === undefined) {
            showToast(t('toast.missing'))
            return
          }
          if (sessionId === currentSessionId()) {
            showToast(t('toast.current'))
            return
          }
          if (row.running) {
            showToast(t('toast.running'))
            return
          }
          // Archived conversations skip the inactivity window: archival already
          // expressed the user's intent, and the dialog repeats the warning.
          const archived = isArchived(sessionId)
          const days = ui.get().settings.olderThanDays
          if (!archived && Number.isFinite(row.updatedAt) && Date.now() - row.updatedAt < days * DAY_MS) {
            showToast(t('toast.recent', { days }))
            return
          }
          ui.set({
            ...ui.get(),
            confirm: { kind: 'one', sessionId, archived, title: displayTitle || row.displayTitle || sessionId },
          })
        }

        function statusMessage(status) {
          switch (status) {
            case 'current': return t('toast.current')
            case 'active': return t('toast.active')
            case 'recent': return t('toast.recent', { days: ui.get().settings.olderThanDays })
            case 'queued': return t('toast.queued')
            case 'missing': return t('toast.missing')
            case 'invalid': return t('toast.invalid')
            default: return t('toast.failed')
          }
        }

        async function runDelete() {
          const request = ui.get().confirm
          if (request === null || request.busy === true) return
          ui.set({ ...ui.get(), confirm: { ...request, busy: true } })
          const current = currentSessionId()
          try {
            if (request.kind === 'one') {
              const value = await call('deleteOne', { sessionId: request.sessionId, currentSessionId: current })
              const result = value?.results?.[0]
              ui.set({ ...ui.get(), confirm: null })
              if (result?.status === 'deleted') showToast(t('toast.deleted'), 'success')
              else showToast(statusMessage(result?.status))
            } else {
              const value = await call('deleteMany', { sessionIds: request.sessionIds, currentSessionId: current })
              const results = Array.isArray(value?.results) ? value.results : []
              const deleted = results.filter((result) => result?.status === 'deleted').length
              const queued = results.filter((result) => result?.status === 'queued').length
              const skipped = results.length - deleted - queued
              ui.set({ ...ui.get(), confirm: null })
              if (queued > 0) showToast(t('toast.batchQueued', { deleted, queued, skipped }), deleted > 0 ? 'success' : undefined)
              else if (deleted === 0) showToast(skipped > 0 ? t('toast.batch', { deleted, skipped }) : t('toast.missing'))
              else if (skipped > 0) showToast(t('toast.batch', { deleted, skipped }), 'success')
              else showToast(t('toast.deletedCount', { count: deleted }), 'success')
            }
          } catch (error) {
            ui.set({ ...ui.get(), confirm: null })
            showToast(fail(error))
          }
        }

        function cancelDelete() {
          ui.set({ ...ui.get(), confirm: null })
        }

        // --- Session menu row -------------------------------------------------

        function DeleteMenuItem(props) {
          const closeMenu = useMenuClose(props.useMenuOpenState)
          return React.createElement(MenuItemButton, {
            danger: true,
            separatorBefore: true,
            icon: React.createElement(IconTrashOutlineRegular, { size: 14 }),
            onSelect: () => {
              if (typeof closeMenu === 'function') closeMenu(false)
              requestDelete(props.sessionId, props.displayTitle)
            },
          }, t('menu.delete'))
        }

        /** Glyph for the structured menu action; the shared menu resolves it by key. */
        function TrashIcon() {
          return React.createElement(IconTrashOutlineRegular, { size: 14 })
        }

        // --- Confirmation dialog and toast overlay ----------------------------

        /**
         * The destructive confirmation. Its primary button stays disabled for
         * a short countdown so a stray double click cannot delete anything.
         * @param {{ request: object }} props - the pending confirmation.
         */
        function ConfirmDialog({ request }) {
          const busy = request.busy === true
          const [remaining, setRemaining] = React.useState(CONFIRM_COUNTDOWN_SECONDS)
          React.useEffect(() => {
            if (busy || remaining <= 0) return undefined
            const timer = setTimeout(() => { setRemaining((value) => value - 1) }, 1000)
            return () => { clearTimeout(timer) }
          }, [busy, remaining])

          const batch = request.kind === 'batch'
          const title = batch
            ? t('confirm.batchTitle', { count: request.sessionIds.length })
            : request.archived === true ? t('confirm.archivedTitle') : t('confirm.title')
          const body = batch
            ? t('confirm.batchBody', { count: request.sessionIds.length })
            : t('confirm.body', { title: request.title })
          const paragraphs = []
          if (!batch && request.archived === true) {
            paragraphs.push(React.createElement('p', {
              key: 'archived',
              className: 'sc-dialogNotice',
            }, t('confirm.archivedNotice')))
          }
          paragraphs.push(React.createElement('p', { key: 'body', className: 'sc-dialogText' }, body))
          const armed = !busy && remaining <= 0
          if (!armed && !busy) {
            paragraphs.push(React.createElement('p', {
              key: 'countdown',
              className: 'sc-hint',
            }, t('confirm.countdownHint', { seconds: remaining })))
          }

          const label = busy
            ? t('confirm.deleting')
            : armed ? t('confirm.delete') : t('confirm.deleteCountdown', { seconds: remaining })

          return React.createElement(Modal, {
            open: true,
            onClose: cancelDelete,
            title,
            closeLabel: t('confirm.cancel'),
            tone: 'warning',
            footer: React.createElement(React.Fragment, null,
              React.createElement(Button, {
                variant: 'outline',
                disabled: busy,
                'data-modal-autofocus': '',
                onClick: cancelDelete,
              }, t('confirm.cancel')),
              React.createElement(Button, {
                variant: 'primary',
                disabled: !armed,
                onClick: armed ? runDelete : undefined,
              }, label)),
          }, React.createElement('div', { className: 'sc-dialogBody' }, paragraphs))
        }

        function Overlay() {
          const state = useStore(ui)
          const request = state.confirm
          const toast = state.toast

          let dialog = null
          if (request !== null) {
            const key = request.kind === 'batch'
              ? `batch:${request.sessionIds.join(',')}`
              : `one:${request.sessionId}`
            dialog = React.createElement(ConfirmDialog, { key, request })
          }

          const banner = toast === null ? null : React.createElement(Toast, {
            key: toast.seq,
            text: toast.text,
            tone: toast.tone === 'success' ? 'success' : undefined,
            onDone: () => {
              if (ui.get().toast?.seq === toast.seq) dismissToast()
            },
          })

          return React.createElement(React.Fragment, null, dialog, banner)
        }

        // --- Settings page ----------------------------------------------------

        function formatDate(value) {
          try {
            return new Date(value).toLocaleDateString()
          } catch {
            return ''
          }
        }

        function SettingsPage() {
          const state = useStore(ui)
          const listState = useSnapshot(sessions?.list)
          const settings = state.settings
          const days = settings.olderThanDays

          React.useEffect(() => {
            const current = ui.get().settings
            if (!current.loaded || current.error !== undefined) void loadSettings(true)
          }, [])

          const rows = React.useMemo(() => {
            const all = Object.values(listState?.byId ?? {})
            return all.sort((left, right) => (right?.updatedAt ?? 0) - (left?.updatedAt ?? 0))
          }, [listState])

          if (!settings.loaded) {
            return React.createElement('div', { className: 'sc-page' },
              React.createElement('h2', { className: 'sc-title' }, t('settings.title')),
              React.createElement('p', { className: 'sc-paragraph' }, t('settings.intro')))
          }

          if (settings.error !== undefined) {
            return React.createElement('div', { className: 'sc-page' },
              React.createElement('h2', { className: 'sc-title' }, t('settings.title')),
              React.createElement('p', { className: 'sc-error' }, t('settings.status.failed', { message: settings.error })),
              React.createElement(Button, {
                variant: 'outline',
                onClick: () => { void loadSettings(true) },
              }, t('settings.retry')))
          }

          const now = Date.now()
          const current = currentSessionId()
          const candidates = rows.filter((row) => row !== undefined
            && !row.blank
            && row.id !== current
            && !row.running
            && !isHeld(row)
            && Number.isFinite(row.updatedAt)
            && now - row.updatedAt >= days * DAY_MS)
          const shown = candidates.slice(0, 40)

          return React.createElement('div', { className: 'sc-page' },
            React.createElement('h2', { className: 'sc-title' }, t('settings.title')),
            React.createElement('p', { className: 'sc-paragraph' }, t('settings.intro')),

            React.createElement('div', { className: 'sc-card' },
              React.createElement('span', { className: 'sc-label' }, t('settings.days')),
              React.createElement('div', { className: 'sc-days' },
                [3, 4, 5, 6, 7].map((value) => React.createElement('button', {
                  key: value,
                  type: 'button',
                  className: 'sc-day',
                  'aria-pressed': value === days ? 'true' : 'false',
                  disabled: settings.saving,
                  onClick: () => { void setDays(value) },
                }, String(value)))),
              React.createElement('p', { className: 'sc-hint' },
                t('settings.daysValue', { days }),
                ' · ',
                t('settings.daysHint')),
              React.createElement('p', { className: 'sc-hint' }, t('settings.status.ready'))),

            React.createElement('div', { className: 'sc-card' },
              React.createElement('span', { className: 'sc-label' }, t('settings.scan', { days })),
              candidates.length === 0
                ? React.createElement('p', { className: 'sc-empty' }, t('settings.countZero'))
                : React.createElement(React.Fragment, null,
                  React.createElement('p', { className: 'sc-empty' }, t('settings.count', { count: candidates.length })),
                  React.createElement('ul', { className: 'sc-list' },
                    shown.map((row) => React.createElement('li', { key: row.id, className: 'sc-row' },
                      React.createElement('span', { className: 'sc-rowTitle' }, row.displayTitle ?? row.id),
                      React.createElement('span', { className: 'sc-rowTime' }, t('settings.updated', { date: formatDate(row.updatedAt) }))))),
                  candidates.length > shown.length
                    ? React.createElement('p', { className: 'sc-hint' }, t('settings.more', { count: candidates.length - shown.length }))
                    : null,
                  React.createElement(Button, {
                    variant: 'primary',
                    disabled: settings.saving,
                    onClick: () => {
                      ui.set({
                        ...ui.get(),
                        confirm: { kind: 'batch', sessionIds: candidates.map((row) => row.id) },
                      })
                    },
                  }, t('settings.cleanup', { count: candidates.length }))),
              React.createElement('p', { className: 'sc-hint' }, t('settings.note'))))
        }

        // --- Registrations ----------------------------------------------------

        const contextMenus = ctx.get('contextMenus')
        if (contextMenus !== undefined && typeof contextMenus.register === 'function') {
          // Structured contribution rendered with the shared menu's destructive
          // row styling; no legacy row registration is then needed.
          ctx.effect(() => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
            name: 'contextMenu.icon',
            key: 'session-cleanup.trash',
          }, TrashIcon)), 'session-cleanup: menu icon')
          ctx.effect(() => contextMenus.register({
            id: 'session-cleanup.delete-conversation',
            target: 'session',
            order: 700,
            resolve: (target) => [{
              id: 'delete-conversation',
              label: t('menu.delete'),
              danger: true,
              separatorBefore: true,
              icon: { key: 'session-cleanup.trash' },
              run: () => requestDelete(target?.sessionId, target?.displayTitle),
            }],
          }), 'session-cleanup: session menu action')
        } else {
          // Older compositions expose only the legacy React row.
          ctx.effect(() => ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
            name: 'sidebar.workspaces.session.menu.item',
            id: 'session-cleanup.delete-conversation',
            order: 700,
            label: () => t('menu.delete'),
          }, DeleteMenuItem)), 'session-cleanup: session menu row')
        }

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-cleanup.dialogs',
          order: 200,
        }, Overlay)), 'session-cleanup: dialog overlay')

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'session-cleanup',
          order: 65,
          label: () => t('settings.label'),
        }, SettingsPage)), 'session-cleanup: settings section')

        // Preload the gate so the first menu click already has the real value.
        void loadSettings(true)
      },
    }
  },
})
