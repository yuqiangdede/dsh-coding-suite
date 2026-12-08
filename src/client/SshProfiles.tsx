import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SshFields, SshOperation, SshView } from '../ssh-profiles.ts'

const SSH_UPDATED = 'coding-suite:ssh-updated'
const emptySshProfile: SshFields = {
  name: '', mode: 'host', address: '', user: '', port: 22, path: '', service: '', notes: '',
}

const SSH_FORM_STYLE = `
.dsh-ssh-manager {
  container: dsh-ssh / inline-size;
  display: grid;
  gap: 16px;
  max-inline-size: 42rem;
  padding-block: 8px;
  font-size: 14px;
}
.dsh-ssh-manager fieldset {
  display: grid;
  gap: 12px;
  min-inline-size: 0;
  margin: 0;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l3, GrayText);
  border-radius: 10px;
}
.dsh-ssh-manager legend { padding-inline: 6px; font-weight: 600; }
.dsh-ssh-field {
  display: grid;
  grid-template-columns: 8.5rem minmax(0, 1fr);
  align-items: center;
  gap: 6px 12px;
}
.dsh-ssh-field:has(textarea) > span { align-self: start; padding-block-start: 8px; }
.dsh-ssh-field > :is(input, select, textarea) {
  box-sizing: border-box;
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 34px;
  padding: 6px 10px;
  font: inherit;
  color: inherit;
  background: var(--dsw-alias-bg-l2, Canvas);
  border: 1px solid var(--dsw-alias-border-l3, GrayText);
  border-radius: 6px;
}
.dsh-ssh-field textarea { resize: vertical; }
.dsh-ssh-manager :is(button, input, select, textarea):focus-visible {
  outline: 2px solid var(--dsw-alias-border-selected, Highlight);
  outline-offset: 2px;
}
.dsh-ssh-manager button {
  justify-self: start;
  padding: 5px 10px;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid var(--dsw-alias-border-l3, GrayText);
  border-radius: 6px;
}
.dsh-ssh-manager button:enabled:hover {
  background: var(--dsw-alias-interactive-bg-hover, ButtonFace);
}
.dsh-ssh-manager button:disabled { opacity: 0.55; }
.dsh-ssh-manager button[type=submit], .dsh-ssh-manager .dsh-ssh-add {
  border-color: var(--dsw-alias-border-selected, Highlight);
  background: var(--dsw-alias-interactive-bg-hover-accent, ButtonFace);
}
.dsh-ssh-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-inline-start: calc(8.5rem + 12px);
}
.dsh-ssh-manager form { display: grid; gap: 12px; min-inline-size: 0; }
.dsh-ssh-summary { flex: 1 1 12rem; overflow-wrap: anywhere; }
@container dsh-ssh (max-width: 28rem) {
  .dsh-ssh-field { grid-template-columns: minmax(0, 1fr); }
  .dsh-ssh-field:has(textarea) > span { padding-block-start: 0; }
  .dsh-ssh-actions { margin-inline-start: 0; }
}
`

async function sshRequest<T>(operation: SshOperation): Promise<T> {
  const response = await fetch('/api/coding-suite/ssh-profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(operation),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const code = typeof body?.error === 'string' ? body.error
      : response.status === 401 ? 'session-unavailable'
      : response.status === 403 ? 'local-only'
      : response.status === 404 ? 'endpoint-unavailable'
      : 'storage-error'
    throw new Error(code)
  }
  return response.json()
}

type SshProps = PropsLocale<'mattSkillLauncher'> & { sessionId?: string }

function useSshProfiles(sessionId?: string) {
  const [view, setView] = useState<SshView>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const requestNumber = useRef(0)

  async function refresh() {
    const number = ++requestNumber.current
    try {
      const data = await sshRequest<SshView>({ action: 'list', sessionId })
      if (number === requestNumber.current) {
        setView(data)
        setError('')
      }
    } catch (err) {
      if (number === requestNumber.current) setError((err as Error).message)
    }
  }

  useEffect(() => {
    const reload = () => { void refresh() }
    reload()
    window.addEventListener(SSH_UPDATED, reload)
    window.addEventListener('focus', reload)
    return () => {
      requestNumber.current++
      window.removeEventListener(SSH_UPDATED, reload)
      window.removeEventListener('focus', reload)
    }
  }, [sessionId])

  async function run(task: () => Promise<void>, changed = true) {
    setBusy(true)
    setError('')
    try {
      await task()
      if (changed) {
        window.dispatchEvent(new Event(SSH_UPDATED))
        await refresh()
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { view, error, busy, run, refresh }
}

function SshError({ error, t }: PropsLocale<'mattSkillLauncher'> & { error: string }) {
  if (!error) return null
  const message = error === 'invalid-request' ? t('sshInvalid')
    : error === 'local-only' ? t('sshLocalOnly')
    : error === 'credentials-unavailable' ? t('sshVaultUnavailable')
    : error === 'missing-profile' ? t('sshMissing')
    : error === 'session-unavailable' ? t('sshSessionUnavailable')
    : error === 'endpoint-unavailable' ? t('sshEndpointUnavailable')
    : error === 'storage-error' ? t('sshStorageError')
    : t('sshError')
  return <p role="alert">{message}</p>
}

export function SshPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="7" rx="2" />
    <rect x="3" y="13" width="18" height="7" rx="2" />
    <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6m-6 9h6" />
  </svg>
}

export function SshPanel({ renderSlot }: PropsRenderSlots<'coding-suite.ssh-panel.content'>) {
  return renderSlot('coding-suite.ssh-panel.content', {})
}

export function SshPanelContent({ t, sessionId }: SshProps) {
  return <section style={{ height: '100%', overflow: 'auto', boxSizing: 'border-box', padding: '24px clamp(16px, 5vw, 48px)' }}>
    <h1 style={{ marginBlock: '0 12px', fontSize: 24 }}>{t('sshTitle')}</h1>
    <SshManager key={sessionId} t={t} sessionId={sessionId} />
  </section>
}

export function SshManager({ t, sessionId }: SshProps) {
  const { view, error, busy, run, refresh } = useSshProfiles(sessionId)
  const [edit, setEdit] = useState<{ id?: string; fields: SshFields }>()
  const [remove, setRemove] = useState<string>()
  const current = view?.profiles.find(item => item.id === edit?.id)
  const update = (field: Partial<SshFields>) => {
    setEdit(previous => previous && { ...previous, fields: { ...previous.fields, ...field } })
  }
  const fields = edit?.fields

  function save(event: FormEvent) {
    event.preventDefault()
    if (!edit || busy) return
    void run(async () => {
      const { id } = await sshRequest<{ id: string }>({ action: 'save', ...edit })
      setEdit({ ...edit, id })
    })
  }

  return <div className="dsh-ssh-manager">
    <style>{SSH_FORM_STYLE}</style>
    <SshError error={error} t={t} />
    {!view && error && <button type="button" onClick={() => void refresh()}>{t('sshRetry')}</button>}
    {view && <div>
      {sessionId && view.profiles.length > 0 && <p>{t('sshContextHelp')}</p>}
      <button className="dsh-ssh-add" type="button" disabled={busy} onClick={() => {
        setRemove(undefined)
        setEdit({ fields: emptySshProfile })
      }}>{t('sshAdd')}</button>
      {view.profiles.length === 0 && <p>{t('sshEmpty')}</p>}
      {view.profiles.map(({ id, hasPassword: _, ...item }) => <div key={id}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBlock: 6 }}>
        {sessionId ? <label className="dsh-ssh-summary">
          <input type="checkbox" checked={view.selected.includes(id)} disabled={busy}
            onChange={event => {
              const enabled = event.currentTarget.checked
              void run(async () => {
                await sshRequest({ action: 'select', sessionId, id, enabled })
              })
            }} />
          {item.name} · {item.address}
        </label> : <span className="dsh-ssh-summary">{item.name} · {item.address}</span>}
        <button type="button" disabled={busy} onClick={() => {
          setRemove(undefined)
          setEdit({ id, fields: item })
        }}>{t('sshEdit')}</button>
        {remove === id ? <>
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            await sshRequest({ action: 'delete', id })
            if (edit?.id === id) setEdit(undefined)
            setRemove(undefined)
          })}>{t('sshConfirmDelete')}</button>
          <button type="button" disabled={busy} onClick={() => setRemove(undefined)}>{t('sshCancel')}</button>
        </> : <button type="button" disabled={busy} onClick={() => setRemove(id)}>{t('sshDelete')}</button>}
      </div>)}
    </div>}
    {fields && <form onSubmit={save}>
      <fieldset disabled={busy}>
        <legend>{edit?.id ? t('sshEdit') : t('sshAdd')}</legend>
        <label className="dsh-ssh-field"><span>{t('sshName')}</span><input required maxLength={100} value={fields.name}
          onChange={e => update({ name: e.currentTarget.value })} /></label>
        <label className="dsh-ssh-field"><span>{t('sshMode')}</span><select value={fields.mode} onChange={e =>
          update({ mode: e.currentTarget.value === 'alias' ? 'alias' : 'host' })}>
          <option value="host">{t('sshHost')}</option>
          <option value="alias">{t('sshAlias')}</option>
        </select></label>
        <label className="dsh-ssh-field"><span>{t(fields.mode === 'host' ? 'sshHost' : 'sshAlias')}</span>
          <input required maxLength={253}
          value={fields.address} onChange={e => update({ address: e.currentTarget.value })} /></label>
        {fields.mode === 'host' && <>
          <label className="dsh-ssh-field"><span>{t('sshUser')}</span><input maxLength={100} value={fields.user}
            onChange={e => update({ user: e.currentTarget.value })} /></label>
          <label className="dsh-ssh-field"><span>{t('sshPort')}</span><input type="number" min={1} max={65535} value={fields.port || ''}
            onChange={e => update({ port: Number(e.currentTarget.value) })} onBlur={() => {
              if (!fields.port) update({ port: 22 })
            }} /></label>
        </>}
        <label className="dsh-ssh-field"><span>{t('sshPath')}</span><input maxLength={1000} value={fields.path}
          onChange={e => update({ path: e.currentTarget.value })} /></label>
        <label className="dsh-ssh-field"><span>{t('sshService')}</span><input maxLength={300} value={fields.service}
          onChange={e => update({ service: e.currentTarget.value })} /></label>
        <label className="dsh-ssh-field"><span>{t('sshNotes')}</span><textarea maxLength={4000} rows={3} value={fields.notes}
          onChange={e => update({ notes: e.currentTarget.value })} /></label>
        <div className="dsh-ssh-actions">
          <button type="submit">{t('sshSave')}</button>
          <button type="button" onClick={() => setEdit(undefined)}>{t('sshClose')}</button>
        </div>
      </fieldset>
    </form>}
    {current && view && <SshPassword key={current.id} id={current.id} configured={current.hasPassword}
      available={view.passwordsAvailable} t={t} run={run} busy={busy} />}
  </div>
}

function SshPassword({ id, t, configured, available, busy, run }: PropsLocale<'mattSkillLauncher'> & {
  id: string
  configured: boolean
  available: boolean
  busy: boolean
  run: (task: () => Promise<void>, changed?: boolean) => Promise<void>
}) {
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState<string>()
  if (!available) return <p>{t('sshVaultUnavailable')}</p>

  async function reveal(): Promise<string> {
    const { password } = await sshRequest<{ password: string | null }>({ action: 'reveal', id })
    if (password === null) throw new Error('missing-profile')
    return password
  }

  return <fieldset disabled={busy}>
    <legend>{t('sshPassword')}</legend>
    <form onSubmit={event => {
      event.preventDefault()
      if (password) void run(async () => {
        await sshRequest({ action: 'password', id, value: password })
        setPassword('')
        setVisible(undefined)
      })
    }}>
      <label className="dsh-ssh-field"><span>{t('sshPassword')}</span>
        <input type="password" autoComplete="new-password"
          maxLength={4096} value={password} onChange={event => setPassword(event.currentTarget.value)} />
      </label>
      <div className="dsh-ssh-actions">
        <button type="submit" disabled={!password}>{t('sshSavePassword')}</button>
      </div>
    </form>
    {configured && <>
      <div className="dsh-ssh-actions">
        <button type="button" onClick={() => {
          if (visible !== undefined) setVisible(undefined)
          else void run(async () => setVisible(await reveal()), false)
        }}>{t(visible === undefined ? 'sshShow' : 'sshHide')}</button>
        <button type="button" onClick={() => void run(async () => {
          await navigator.clipboard.writeText(await reveal())
        }, false)}>{t('sshCopy')}</button>
        <button type="button" onClick={() => void run(async () => {
          await sshRequest({ action: 'password', id, value: null })
          setVisible(undefined)
          setPassword('')
        })}>{t('sshClear')}</button>
      </div>
      {visible !== undefined && <p><code style={{ overflowWrap: 'anywhere' }}>{visible}</code></p>}
    </>}
  </fieldset>
}
