import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { SshFields, SshOperation, SshView } from '../ssh-profiles.ts'

const SSH_UPDATED = 'coding-suite:ssh-updated'
const emptySshProfile: SshFields = {
  name: '', mode: 'host', address: '', user: '', port: 22, path: '', service: '', notes: '',
}

async function sshRequest<T>(operation: SshOperation): Promise<T> {
  const response = await fetch('/api/coding-suite/ssh-profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(operation),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body?.error ?? 'storage-error')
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
    : t('sshError')
  return <p role="alert">{message}</p>
}

export function SshPicker({ t, sessionId }: SshProps) {
  return <SshSessionPicker key={sessionId} t={t} sessionId={sessionId} />
}

function SshSessionPicker({ t, sessionId }: SshProps) {
  const { view, error, busy, run, refresh } = useSshProfiles(sessionId)
  const [manage, setManage] = useState(false)
  return <details onToggle={event => {
    if (event.currentTarget.open) void refresh()
    else setManage(false)
  }}>
    <summary>{t('sshTitle')}{view ? ' (' + view.selected.length + ')' : ''}</summary>
    <SshError error={error} t={t} />
    <p>{t('sshContextHelp')}</p>
    {view?.profiles.length === 0 && <p>{t('sshEmpty')}</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
      {view?.profiles.map(item => <label key={item.id} title={item.address}>
        <input type="checkbox" checked={view.selected.includes(item.id)} disabled={busy || !sessionId}
          onChange={event => {
            const enabled = event.currentTarget.checked
            if (sessionId) void run(async () => {
              await sshRequest({ action: 'select', sessionId, id: item.id, enabled })
            })
          }} />
        {item.name}
      </label>)}
    </div>
    {view && <button type="button" aria-expanded={manage} onClick={() => setManage(!manage)}>{t('sshManage')}</button>}
    {manage && <SshManager t={t} />}
  </details>
}

export function SshManager({ t }: PropsLocale<'mattSkillLauncher'>) {
  const { view, error, busy, run, refresh } = useSshProfiles()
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

  return <div style={{ display: 'grid', gap: 8, paddingBlock: 8 }}>
    <SshError error={error} t={t} />
    {!view && error && <button type="button" onClick={() => void refresh()}>{t('sshRetry')}</button>}
    {view && <div>
      <button type="button" disabled={busy} onClick={() => {
        setRemove(undefined)
        setEdit({ fields: emptySshProfile })
      }}>{t('sshAdd')}</button>
      {view.profiles.length === 0 && <p>{t('sshEmpty')}</p>}
      {view.profiles.map(({ id, hasPassword: _, ...item }) => <div key={id}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBlock: 6 }}>
        <span>{item.name} · {item.address}</span>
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
      <fieldset disabled={busy} style={{ display: 'grid', gap: 6 }}>
        <legend>{edit?.id ? t('sshEdit') : t('sshAdd')}</legend>
        <label>{t('sshName')} <input required maxLength={100} value={fields.name}
          onChange={e => update({ name: e.currentTarget.value })} /></label>
        <label>{t('sshMode')} <select value={fields.mode} onChange={e =>
          update({ mode: e.currentTarget.value === 'alias' ? 'alias' : 'host' })}>
          <option value="host">{t('sshHost')}</option>
          <option value="alias">{t('sshAlias')}</option>
        </select></label>
        <label>{t(fields.mode === 'host' ? 'sshHost' : 'sshAlias')} <input required maxLength={253}
          value={fields.address} onChange={e => update({ address: e.currentTarget.value })} /></label>
        {fields.mode === 'host' && <>
          <label>{t('sshUser')} <input maxLength={100} value={fields.user}
            onChange={e => update({ user: e.currentTarget.value })} /></label>
          <label>{t('sshPort')} <input type="number" min={1} max={65535} value={fields.port || ''}
            onChange={e => update({ port: Number(e.currentTarget.value) })} onBlur={() => {
              if (!fields.port) update({ port: 22 })
            }} /></label>
        </>}
        <label>{t('sshPath')} <input maxLength={1000} value={fields.path}
          onChange={e => update({ path: e.currentTarget.value })} /></label>
        <label>{t('sshService')} <input maxLength={300} value={fields.service}
          onChange={e => update({ service: e.currentTarget.value })} /></label>
        <label>{t('sshNotes')} <textarea maxLength={4000} rows={3} value={fields.notes}
          onChange={e => update({ notes: e.currentTarget.value })} /></label>
        <div>
          <button type="submit">{t('sshSave')}</button>{' '}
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
      <input type="password" autoComplete="new-password" aria-label={t('sshPassword')}
        maxLength={4096} value={password} onChange={event => setPassword(event.currentTarget.value)} />
      <button type="submit" disabled={!password}>{t('sshSavePassword')}</button>
    </form>
    {configured && <>
      <button type="button" onClick={() => {
        if (visible !== undefined) setVisible(undefined)
        else void run(async () => setVisible(await reveal()), false)
      }}>{t(visible === undefined ? 'sshShow' : 'sshHide')}</button>{' '}
      <button type="button" onClick={() => void run(async () => {
        await navigator.clipboard.writeText(await reveal())
      }, false)}>{t('sshCopy')}</button>{' '}
      <button type="button" onClick={() => void run(async () => {
        await sshRequest({ action: 'password', id, value: null })
        setVisible(undefined)
        setPassword('')
      })}>{t('sshClear')}</button>
      {visible !== undefined && <p><code style={{ overflowWrap: 'anywhere' }}>{visible}</code></p>}
    </>}
  </fieldset>
}
