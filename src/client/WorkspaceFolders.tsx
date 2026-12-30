import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hiddenRows, updateVisibility, type VisibilityRow } from './workspace-folders.ts'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { canPlaceFolder, changeWorkspaceFolders, validFolderHierarchy, workspaceActivity, type FolderChange, type WorkspaceFolders } from './workspace-folders.ts'

const WORKSPACE_FOLDER_KEY = 'dsh-coding-suite.workspace-folders.v1'
const WORKSPACE_ROW = '[data-row-key^="workspace:"]'
const FOLDER_DROP_TARGET = '[data-dsh-csf-parent]'

interface FolderPreferences {
  hidden?: string[]
  tree?: WorkspaceFolders
  collapsed: string[]
}

function readFolderPreferences(): FolderPreferences {
  const raw = localStorage.getItem(WORKSPACE_FOLDER_KEY)
  if (raw === null) return { collapsed: [] }
  const value = JSON.parse(raw) as FolderPreferences
  const tree = value?.tree
  if (value?.hidden !== undefined && (!Array.isArray(value.hidden) || value.hidden.some(key => typeof key !== 'string'))) {
    throw new Error('Invalid hidden folders')
  }
  if (!Array.isArray(value?.collapsed) || value.collapsed.some(id => typeof id !== 'string')) {
    throw new Error('Invalid collapsed folders')
  }
  if (tree !== undefined) {
    if (!tree?.folders || !tree.workspaceParents || Array.isArray(tree.folders) ||
      Array.isArray(tree.workspaceParents) || typeof tree.folders !== 'object' || typeof tree.workspaceParents !== 'object' ||
      !validFolderHierarchy(tree.folders) ||
      Object.values(tree.workspaceParents).some(parent => typeof parent !== 'string' || !Object.hasOwn(tree.folders, parent))) {
      throw new Error('Invalid workspace folders')
    }
  }
  return value
}

type SidebarFoldersProps = PropsRuntime<'sidebar.footer.action'> & PropsLocale<'mattSkillLauncher'>

type FolderDrag = { kind: 'move-folder' | 'move-workspace'; id: string }
type FolderPanel = { kind: 'create'; parent: string | null } | { kind: 'actions' | 'delete' | 'rename'; id: string }

interface FolderTargets {
  rows: { element: HTMLElement; id: string }[]
  toolbar: HTMLElement
  controls: HTMLElement
  folders: HTMLElement
  tree: HTMLElement | null
}

function clearPlacement(element: HTMLElement) {
  element.removeAttribute('data-dsh-csf-placed')
  element.removeAttribute('data-dsh-csf-hidden')
  element.style.removeProperty('--dsh-csf-order')
  element.style.removeProperty('--dsh-csf-indent')
}

function attachFolderTargets(update: (targets: FolderTargets | null) => void): () => void {
  const toolbar = document.createElement('span')
  const controls = document.createElement('div')
  const folders = document.createElement('div')
  toolbar.className = 'dsh-csf-toolbar'
  controls.className = 'dsh-csf-controls'
  folders.className = 'dsh-csf-folder-seats'
  let frame = 0
  let current: FolderTargets | null = null
  const sync = () => {
    frame = 0
    const header = document.querySelector<HTMLElement>('[data-sidebar-workspace-header]')
    const area = header?.parentElement?.querySelector<HTMLElement>('[data-sidebar-list-area]')
    observer.disconnect()
    if (!header || !area) {
      observer.observe(document.body, { childList: true, subtree: true })
      if (current !== null) {
        current = null
        update(null)
      }
      return
    }
    // Watch descendants only inside the sidebar. Direct ancestor changes
    // catch a replaced sidebar even when the entire host shell remounts.
    const sidebar = header.parentElement!
    observer.observe(sidebar, { childList: true, subtree: true })
    for (let parent = sidebar.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true })
    }
    const found = area.querySelector<HTMLElement>('[role="tree"]')
    const sectionCount = found ? Array.from(found.children).filter(section =>
      section.querySelector('[data-row-key^="workspace:"]')).length : 0
    const rows = Array.from(found?.querySelectorAll<HTMLElement>(WORKSPACE_ROW) ?? [], element =>
      ({ element, id: element.dataset.rowKey!.slice('workspace:'.length) }))
    const workspaceCount = rows.length
    const tree = found && sectionCount > 0 && sectionCount === workspaceCount ? found : null
    if (toolbar.parentElement !== header) header.append(toolbar)
    if (controls.nextElementSibling !== area) area.before(controls)
    if (tree && folders.parentElement !== tree) tree.append(folders)
    if (!tree && folders.parentElement) folders.remove()
    if (!current || current.tree !== tree || current.rows.length !== rows.length ||
      rows.some(({ element, id }, i) => current?.rows[i]?.element !== element || current.rows[i]?.id !== id)) {
      current = { toolbar, controls, folders, tree, rows }
      update(current)
    }
  }
  const queue = () => { if (!frame) frame = requestAnimationFrame(sync) }
  const observer = new MutationObserver(records => {
    if (records.some(({ target }) => !toolbar.contains(target) && !controls.contains(target) && !folders.contains(target))) queue()
  })
  sync()
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    toolbar.remove()
    controls.remove()
    folders.remove()
  }
}

const WORKSPACE_FOLDER_STYLE = `
.dsh-csf-activity{display:inline-flex;flex:none;align-items:center;gap:3px;margin-inline:4px;vertical-align:middle}
.dsh-csf-activity i{width:6px;height:6px;border-radius:50%;background:#22c55e}
.dsh-csf-activity i[data-kind=running]{background:#409eff}
.dsh-csf-activity i[data-kind=failed]{background:#ef4444}
.dsh-csf-toolbar{flex:none;display:inline-flex;align-items:center;margin-inline-end:6px}
.dsh-csf-toolbar button,.dsh-csf-controls button,.dsh-csf-folder-row button,.dsh-csf-create input{font:inherit;color:inherit;background:var(--dsw-alias-interactive-bg-hover);border:1px solid var(--dsw-alias-border-l3);border-radius:5px;padding:4px 6px;min-width:0}
.dsh-csf-toolbar button{line-height:1;display:inline-flex;align-items:center;padding:4px;background:transparent;border-color:transparent}
.dsh-csf-toolbar button:hover,.dsh-csf-toolbar button[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-csf-controls:empty{display:none}
.dsh-csf-manager{display:grid;gap:6px;padding:6px 0}
.dsh-csf-manager input[type=search]{min-width:0;width:100%;padding:6px;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l3);border-radius:6px}
.dsh-csf-list{max-height:24vh;overflow:auto}
.dsh-csf-list label{display:flex;align-items:center;gap:5px;cursor:pointer;min-height:28px}
.dsh-csf-list label:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-csf-list label>span:first-of-type{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-csf-list small{opacity:.75}
.dsh-csf-manager button:disabled{opacity:.45}
.dsh-csf-controls{flex:none;max-height:42vh;overflow:auto;overscroll-behavior-y:contain;font-size:12px;padding:0 8px}
.dsh-csf-root-drop{order:2147483647;margin:4px 6px 8px;padding:6px 8px;font-size:12px;border:1px dashed var(--dsw-alias-border-l3);border-radius:5px}
.dsh-csf-root-drop[data-dsh-csf-drop]{background:var(--dsw-alias-interactive-bg-hover-accent);border-color:var(--dsw-alias-border-selected)}
[data-dsh-csf-root-header]{outline:1px dashed var(--dsw-alias-border-selected);outline-offset:-1px;border-radius:5px}
[data-dsh-csf-root-header][data-dsh-csf-drop]{background:var(--dsw-alias-interactive-bg-hover-accent)}
.dsh-csf-root-hint{font-size:11px;margin-inline-end:4px;white-space:nowrap}
.dsh-csf-create fieldset{border:1px solid var(--dsw-alias-border-l3);min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin:4px 0 8px;padding:8px;border-radius:7px}
.dsh-csf-create label{display:grid;gap:3px;min-width:0}
.dsh-csf-create button:disabled{opacity:.45}
.dsh-csf-actions,.dsh-csf-folder-row{display:flex;align-items:center;gap:4px;min-width:0}
.dsh-csf-actions{flex-wrap:wrap}
.dsh-csf-folder-seats{display:contents}
[data-dsh-csf-tree]{display:flex!important;flex-direction:column}
[data-dsh-csf-placed]{order:var(--dsh-csf-order);--dsh-workspace-indent:var(--dsh-csf-indent)!important}
[data-dsh-csf-hidden]{display:none!important}
.dsh-csf-folder-row{position:relative;order:var(--dsh-csf-order);padding-inline-start:var(--dsh-csf-indent);min-height:32px;margin:0 6px;font-size:13px;flex-wrap:wrap}
.dsh-csf-folder-panel{flex-basis:100%;min-width:0;font-size:12px;padding-block-end:4px}
.dsh-csf-folder-menu{position:absolute;z-index:2;inset-block-start:100%;inset-inline-end:0;display:grid;min-width:128px;max-width:100%;padding:4px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-l2,Canvas);box-shadow:0 4px 12px #0004}
.dsh-csf-folder-menu button{text-align:start}
.dsh-csf-folder-row .dsh-csf-folder-label{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:start}
.dsh-csf-folder-row button{background:transparent;border-color:transparent}
.dsh-csf-folder-row button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-csf-folder-menu button:last-child{border-block-start:1px solid var(--dsw-alias-border-l3)}
.dsh-csf-folder-row[data-dsh-csf-drop],[data-dsh-csf-workspace-drop]{background:var(--dsw-alias-interactive-bg-hover-accent);outline:1px solid var(--dsw-alias-border-selected);outline-offset:-1px;border-radius:5px}
.dsh-csf-folder-label[draggable=true]{cursor:grab}
`

export function WorkspaceFoldersSidebar({ t, wide, useWorkspaces, useSessions, useSessionStatus }: SidebarFoldersProps) {
  const workspaces = useWorkspaces(state => state.items)
  const archived = useWorkspaces(state => state.archivedSessionIds)
  const list = useSessions(state => state)
  const statuses = useSessionStatus(state => state)
  const [targets, setTargets] = useState<FolderTargets | null>(null)
  const dragged = useRef<FolderDrag | null>(null)
  const [showRootDrop, setShowRootDrop] = useState(false)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [panel, setPanel] = useState<FolderPanel | null>(null)
  const [settings, setSettings] = useState<FolderPreferences>(() => {
    try { return readFolderPreferences() } catch { return { collapsed: [] } }
  })
  const [name, setName] = useState('')
  const [managing, setManaging] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(new Set<string>())
  const [storageError, setStorageError] = useState(false)
  const activeFolder = panel?.kind === 'create' ? panel.parent : panel?.id
  const creatingRoot = panel?.kind === 'create' && panel.parent === null
  const save = useCallback((update: (previous: FolderPreferences) => FolderPreferences): boolean => {
    try {
      const next = update(readFolderPreferences())
      localStorage.setItem(WORKSPACE_FOLDER_KEY, JSON.stringify(next))
      setSettings(next)
      setStorageError(false)
      return true
    } catch {
      setStorageError(true)
      return false
    }
  }, [])
  const change = useCallback((request: FolderChange, expandParent = false) => save(previous => {
    const tree = changeWorkspaceFolders(previous.tree, request)
    if (!tree || tree === previous.tree) return previous
    return {
      ...previous,
      tree,
      collapsed: previous.collapsed.filter(id => id !== (request.kind === 'delete' ? request.id :
        expandParent && 'parent' in request ? request.parent : undefined)),
    }
  }), [save])
  const toggle = (id: string) => {
    setPanel(null)
    save(previous => ({
      ...previous, collapsed: previous.collapsed.includes(id)
        ? previous.collapsed.filter(key => key !== id)
        : [...previous.collapsed, id],
    }))
  }
  const openCreate = (parent: string | null) => {
    setManaging(false)
    setName('')
    setPanel({ kind: 'create', parent })
  }

  const { folderOptions, workspacePlacement, order, rows, hidden } = useMemo(() => {
    const rows: (VisibilityRow & { title: string; path: string })[] = []
    const titles = new Map(workspaces.map(item => [item.workspaceId, item.title || item.path]))
    const children = new Map<string | null, string[]>()
    const workspacesByParent = new Map<string | null, string[]>()
    for (const [id, entry] of Object.entries(settings.tree?.folders ?? {})) {
      const siblings = children.get(entry.parent)
      if (siblings) siblings.push(id)
      else children.set(entry.parent, [id])
    }
    for (const item of workspaces) {
      const parentId = settings.tree?.workspaceParents[item.workspaceId] ?? null
      const siblings = workspacesByParent.get(parentId)
      if (siblings) siblings.push(item.workspaceId)
      else workspacesByParent.set(parentId, [item.workspaceId])
    }
    const collapsed = new Set(settings.collapsed)
    const folderOptions: { id: string; depth: number; order: number; hidden: boolean; expanded: boolean }[] = []
    const workspacePlacement = new Map<string, { depth: number; order: number; hidden: boolean }>()
    let order = 0
    const visit = (owner: string | null, parents: string[], folded: boolean, prefix: string) => {
      const depth = parents.length
      for (const id of children.get(owner) ?? []) {
        const title = settings.tree!.folders[id]!.name
        const path = prefix + title
        rows.push({ key: id, parents, title, path })
        const expanded = !collapsed.has(id)
        folderOptions.push({ id, depth, order: order++, hidden: folded, expanded })
        visit(id, [...parents, id], folded || !expanded, path + ' / ')
      }
      for (const id of workspacesByParent.get(owner) ?? []) {
        const title = titles.get(id) || id
        rows.push({ key: 'workspace:' + id, parents, title, path: prefix + title })
        workspacePlacement.set(id, { depth, order: order++, hidden: folded })
      }
    }
    visit(null, [], false, '')
    const hidden = hiddenRows(rows, settings.hidden)
    for (const option of folderOptions) option.hidden ||= hidden.has(option.id)
    for (const [id, placement] of workspacePlacement) placement.hidden ||= hidden.has('workspace:' + id)
    return { folderOptions, workspacePlacement, order, rows, hidden }
  }, [settings, workspaces])
  const applyVisibility = useCallback((action: 'hide' | 'show' | 'only' | 'all', keys: Set<string>) => {
    if (action !== 'all' && !rows.some(row => keys.has(row.key))) return
    if (save(previous => ({ ...previous, ...updateVisibility(rows, previous, keys, action) }))) {
      setPanel(null)
      setSelected(new Set())
      setManaging(false)
    }
  }, [rows, save])
  useEffect(() => {
    const hide = (event: Event) => applyVisibility('hide', new Set(['workspace:' + (event as CustomEvent<string>).detail]))
    window.addEventListener('dsh-csf-hide', hide)
    return () => window.removeEventListener('dsh-csf-hide', hide)
  }, [applyVisibility])
  const tree = targets?.tree
  const activity = useMemo(() => workspaceActivity(settings.tree, workspaces, archived, list, statuses, hidden),
    [settings.tree, workspaces, hidden, archived, list, statuses])
  const header = targets?.toolbar.parentElement
  useEffect(() => wide ? attachFolderTargets(setTargets) : undefined, [wide])
  useEffect(() => {
    if (!wide || !tree) return
    const onStart = (event: DragEvent) => {
      if (!(event.target instanceof Element)) return
      const label = event.target.closest<HTMLElement>('.dsh-csf-folder-label[draggable="true"]')
      const folderRow = label?.closest<HTMLElement>(FOLDER_DROP_TARGET)
      const folderId = folderRow?.dataset.dshCsfParent
      if (folderRow && folderId && event.dataTransfer) {
        dragged.current = { kind: 'move-folder', id: folderId }
        setShowRootDrop(Number(folderRow.getAttribute('aria-level')) > 1)
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-dsh-coding-suite-folder', folderId)
        return
      }
      const source = event.target.closest('[draggable="true"]')
      const row = source?.closest(WORKSPACE_ROW) ?? source?.querySelector(WORKSPACE_ROW)
      const id = row?.getAttribute('data-row-key')?.slice(10)
      if (row && id) {
        dragged.current = { kind: 'move-workspace', id }
        setShowRootDrop(Number.parseInt(row.closest<HTMLElement>('[data-dsh-csf-placed]')
          ?.style.getPropertyValue('--dsh-csf-indent') ?? '', 10) > 0)
      }
    }
    const onEnd = () => {
      dragged.current = null
      setDropTarget(null)
      setShowRootDrop(false)
    }
    tree.addEventListener('dragstart', onStart, true)
    window.addEventListener('dragend', onEnd, true)
    return () => {
      tree.removeEventListener('dragstart', onStart, true)
      window.removeEventListener('dragend', onEnd, true)
      onEnd()
    }
  }, [wide, tree])
  useLayoutEffect(() => {
    if (!wide || !tree || !showRootDrop || !header) return
    header.setAttribute('data-dsh-csf-root-header', '')
    return () => header.removeAttribute('data-dsh-csf-root-header')
  }, [wide, tree, header, showRootDrop])
  useLayoutEffect(() => {
    if (!wide || !tree || dropTarget === null) return
    if (showRootDrop && dropTarget === '') header?.setAttribute('data-dsh-csf-drop', '')
    const highlightedWorkspace = dropTarget?.startsWith('workspace:')
      ? tree.querySelector(`[data-row-key="${CSS.escape(dropTarget)}"]`) : null
    highlightedWorkspace?.setAttribute('data-dsh-csf-workspace-drop', '')
    return () => {
      header?.removeAttribute('data-dsh-csf-drop')
      highlightedWorkspace?.removeAttribute('data-dsh-csf-workspace-drop')
    }
  }, [wide, tree, header, showRootDrop, dropTarget])
  useLayoutEffect(() => {
    if (!wide || !tree) return
    const dropAllowed = (parentId: string | null) => {
      const item = dragged.current
      if (!item || (item.kind === 'move-workspace' && !workspacePlacement.has(item.id))) return false
      const previous = item.kind === 'move-folder'
        ? settings.tree?.folders[item.id]?.parent : settings.tree?.workspaceParents[item.id]
      return (previous ?? null) !== parentId && canPlaceFolder(settings.tree, parentId, item.kind === 'move-folder' ? item.id : undefined)
    }
    const findTarget = (event: DragEvent) => {
      if (!(event.target instanceof Element)) return null
      const folder = event.target.closest<HTMLElement>(FOLDER_DROP_TARGET + ',[data-dsh-csf-root-header]')
      if (folder) {
        const key = folder.dataset.dshCsfParent ?? ''
        return { element: folder, parent: key || null, key }
      }
      const row = event.target.closest(WORKSPACE_ROW)
      const key = row?.getAttribute('data-row-key')
      const parent = key && settings.tree?.workspaceParents[key.slice(10)]
      return row && key && parent ? { element: row, parent, key } : null
    }
    const onOver = (event: DragEvent) => {
      const target = findTarget(event)
      if (!target || !dropAllowed(target.parent)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDropTarget(target.key)
    }
    const onLeave = (event: DragEvent) => {
      const target = findTarget(event)
      if (!target || (event.relatedTarget instanceof Node && target.element.contains(event.relatedTarget))) return
      setDropTarget(current => current === target.key ? null : current)
    }
    const onDrop = (event: DragEvent) => {
      const target = findTarget(event)
      const item = dragged.current
      if (!target || !item || !dropAllowed(target.parent)) return
      event.preventDefault()
      event.stopPropagation()
      dragged.current = null
      setDropTarget(null)
      setShowRootDrop(false)
      change({ ...item, parent: target.parent }, true)
    }
    const containers = header ? [tree, header] : [tree]
    for (const container of containers) {
      container.addEventListener('dragover', onOver, true)
      container.addEventListener('dragleave', onLeave, true)
      container.addEventListener('drop', onDrop, true)
    }
    return () => {
      for (const container of containers) {
        container.removeEventListener('dragover', onOver, true)
        container.removeEventListener('dragleave', onLeave, true)
        container.removeEventListener('drop', onDrop, true)
      }
    }
  }, [wide, tree, header, settings.tree, workspacePlacement, change])
  const layoutTree = wide && (folderOptions.length || hidden.size) ? tree : null
  const placed = useRef(new Set<HTMLElement>())
  useLayoutEffect(() => {
    if (!layoutTree) return
    layoutTree.setAttribute('data-dsh-csf-tree', '')
    const elements = placed.current
    return () => {
      layoutTree.removeAttribute('data-dsh-csf-tree')
      for (const element of elements) clearPlacement(element)
      elements.clear()
    }
  }, [layoutTree])
  useLayoutEffect(() => {
    if (!layoutTree) return
    const elements = placed.current
    const place = (element: Element) => {
      if (!(element instanceof HTMLElement) || element === targets?.folders) return
      const key = element.querySelector('[data-row-key^="workspace:"]')?.getAttribute('data-row-key')?.slice(10)
      const placement = key === undefined ? undefined : workspacePlacement.get(key)
      const position = String(placement?.order ?? order)
      const indent = (Math.min(placement?.depth ?? 0, 7) * 12) + 'px'
      if (element.style.getPropertyValue('--dsh-csf-order') !== position) element.style.setProperty('--dsh-csf-order', position)
      if (element.style.getPropertyValue('--dsh-csf-indent') !== indent) element.style.setProperty('--dsh-csf-indent', indent)
      if (!element.hasAttribute('data-dsh-csf-placed')) element.setAttribute('data-dsh-csf-placed', '')
      const hidden = placement?.hidden === true
      if (element.hasAttribute('data-dsh-csf-hidden') !== hidden) element.toggleAttribute('data-dsh-csf-hidden', hidden)
      elements.add(element)
    }
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of Array.from(record.removedNodes)) {
          if (node instanceof HTMLElement && node.parentElement !== layoutTree && elements.delete(node)) clearPlacement(node)
        }
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof HTMLElement && node.parentElement === layoutTree) place(node)
        }
      }
    })
    observer.observe(layoutTree, { childList: true })
    for (const element of elements) {
      if (element.parentElement !== layoutTree) {
        clearPlacement(element)
        elements.delete(element)
      }
    }
    for (const element of Array.from(layoutTree.children)) place(element)
    return () => observer.disconnect()
  }, [layoutTree, targets?.folders, targets?.rows, workspacePlacement, order])
  if (!wide || !targets) return null
  const search = query.trim().toLocaleLowerCase()
  const matches = managing ? rows.filter(row => row.path.toLocaleLowerCase().includes(search)) : []
  const dots = (states: ReadonlySet<string> | undefined) => {
    if (!states?.size) return null
    const kinds = ['running', 'done', 'failed'].filter(kind => states.has(kind))
    const label = kinds.map(kind => t(kind === 'running' ? 'folderRunning' : kind === 'done' ? 'folderDone' : 'folderFailed')).join(' · ')
    return <span className="dsh-csf-activity" role="img" aria-label={label} title={label}>
      {kinds.map(kind => <i key={kind} data-kind={kind} />)}
    </span>
  }
  const renderNameForm = (edit: { kind: 'create'; parent: string | null } | { kind: 'rename'; id: string; original: string },
    close: (element: HTMLElement) => void) => {
    const renaming = edit.kind === 'rename'
    const canSave = name.trim() !== '' && (!renaming || name.trim() !== edit.original)
    return <form className="dsh-csf-create" onSubmit={event => {
      event.preventDefault()
      if (!canSave) return
      const request: FolderChange = renaming ? { kind: 'rename', id: edit.id, name } : {
        kind: 'create', id: 'folder:' + crypto.getRandomValues(new Uint32Array(4)).join('-'), parent: edit.parent, name,
      }
      if (change(request, !renaming)) close(event.currentTarget)
    }}>
      <fieldset>
        <legend>{t(renaming ? 'folderRename' : edit.parent === null ? 'folderAddRoot' : 'folderAddChild')}</legend>
        <label>{t('folderName')}<input autoFocus value={name} maxLength={120}
          onFocus={renaming ? event => event.currentTarget.select() : undefined}
          onChange={event => setName(event.target.value)} /></label>
        <div className="dsh-csf-actions">
          <button type="submit" disabled={!canSave}>{t(renaming ? 'folderSave' : 'folderCreate')}</button>
          <button type="button" onClick={event => close(event.currentTarget)}>{t('folderCancel')}</button>
        </div>
      </fieldset>
    </form>
  }
  return <>
    {tree && targets.rows.map(({ element, id }) => createPortal(dots(activity.workspaces.get(id)), element, id))}
    {createPortal(<>
      <style>{WORKSPACE_FOLDER_STYLE}</style>
      <button type="button" title={t('folderManage')} aria-label={t('folderManage')} aria-expanded={managing}
        onClick={() => { setPanel(null); setQuery(''); setSelected(new Set()); setManaging(!managing) }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M2 12Q12 -4 22 12Q12 28 2 12Z" /><circle cx="12" cy="12" r="3" />
        </svg>
        {dots(activity.reminders)}
      </button>
      {showRootDrop && <span className="dsh-csf-root-hint">{t('folderDropToRoot')}</span>}
      <button type="button" aria-label={t('folderAddRoot')} title={t('folderAddRoot')} aria-expanded={creatingRoot}
        onClick={() => { if (creatingRoot) setPanel(null); else openCreate(null) }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 11v6m0-3h8m-8 3h8" />
        </svg>
      </button>
    </>, targets.toolbar)}
    {tree && showRootDrop && createPortal(
      <div className="dsh-csf-root-drop" data-dsh-csf-parent="" data-dsh-csf-drop={dropTarget === '' ? '' : undefined}>
        {t('folderDropToRoot')}</div>,
      targets.folders)}
    {createPortal(<>
      {creatingRoot && renderNameForm({ kind: 'create', parent: null }, () => setPanel(null))}
      {/* Keep native scrolling inside the panel before the host routes wheel events to conversations. */}
      {managing && <div className="dsh-csf-manager" onWheel={event => {
        if (!event.ctrlKey) event.stopPropagation()
      }} onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); setManaging(false) }
      }}>
        <div className="dsh-csf-actions">
          <strong style={{ flex: 1 }}>{t('folderManage')}</strong>
          <button type="button" onClick={() => applyVisibility('all', selected)}>{t('folderAll')}</button>
          <button type="button" aria-label={t('folderCancel')} onClick={() => setManaging(false)}>×</button>
        </div>
        <input autoFocus type="search" placeholder={t('folderSearch')} aria-label={t('folderSearch')}
          value={query} onChange={event => setQuery(event.target.value)} />
        <div className="dsh-csf-list">
          {!matches.length && <p>{t('folderNone')}</p>}
          {matches.map(row => <label key={row.key} title={row.path}
            style={{ paddingInlineStart: search ? 0 : Math.min(row.parents.length, 7) * 12 }}>
            <input type="checkbox" checked={selected.has(row.key)} onChange={() => {
              const next = new Set(selected)
              if (!next.delete(row.key)) next.add(row.key)
              setSelected(next)
            }} />
            <span>{search ? row.path : row.title}</span>
            {hidden.has(row.key) && <small>{t('folderHidden')}</small>}
            {dots(activity.concealed.get(row.key))}
          </label>)}
        </div>
        <div className="dsh-csf-actions">
          <button type="button" disabled={!selected.size} onClick={() => applyVisibility('only', selected)}>
            {t('folderOnly')} ({selected.size})
          </button>
          <button type="button" disabled={!selected.size} onClick={() => applyVisibility('hide', selected)}>{t('folderHide')}</button>
          <button type="button" disabled={!selected.size} onClick={() => applyVisibility('show', selected)}>{t('folderShow')}</button>
        </div>
      </div>}
      {storageError && <p role="alert">{t('folderSaveError')}</p>}
    </>, targets.controls)}
    {tree && createPortal(folderOptions.map(option => {
      const { expanded } = option
      const title = settings.tree?.folders[option.id]?.name
      const active = activeFolder === option.id
      const close = (row: HTMLElement | null) => {
        setPanel(null)
        row?.querySelector<HTMLElement>('.dsh-csf-folder-more')?.focus()
      }
      return <div key={option.id} className="dsh-csf-folder-row" role="treeitem" aria-label={title}
        aria-expanded={expanded} aria-level={option.depth + 1} data-dsh-csf-hidden={option.hidden ? '' : undefined}
        onKeyDown={event => {
          if (!active || event.key !== 'Escape') return
          event.stopPropagation()
          close(event.currentTarget)
        }}
        data-dsh-csf-parent={option.id} data-dsh-csf-drop={dropTarget === option.id ? '' : undefined}
        style={{ '--dsh-csf-order': option.order, '--dsh-csf-indent': (Math.min(option.depth, 7) * 12) + 'px' } as import('react').CSSProperties}>
        <button type="button" className="dsh-csf-folder-label" title={title} draggable
          onClick={() => toggle(option.id)}>
          <span aria-hidden="true">{expanded ? '▾ ▱ ' : '▸ ▱ '}</span>{title}
        </button>
        {dots(activity.folders.get(option.id))}
        <button type="button" className="dsh-csf-folder-more"
          aria-label={t('folderActions') + ' ' + title} title={t('folderActions')} aria-expanded={active}
          onClick={() => setPanel(active ? null : { kind: 'actions', id: option.id })}>…</button>
        {active && panel?.kind === 'actions' && <div className="dsh-csf-folder-menu">
          <button type="button" autoFocus onClick={() => {
            setName(title ?? '')
            setPanel({ kind: 'rename', id: option.id })
          }}>{t('folderRename')}</button>
          <button type="button" onClick={() => openCreate(option.id)}>{t('folderAddChild')}</button>
          <button type="button" onClick={() => applyVisibility('hide', new Set([option.id]))}>{t('folderHide')}</button>
          <button type="button" onClick={() => setPanel({ kind: 'delete', id: option.id })}>{t('folderDelete')}</button>
        </div>}
        {active && panel?.kind !== 'actions' && <div className="dsh-csf-folder-panel">
          {panel?.kind === 'create' && renderNameForm({ kind: 'create', parent: option.id }, () => setPanel(null))}
          {panel?.kind === 'rename' && renderNameForm({ kind: 'rename', id: option.id, original: title ?? '' },
            element => close(element.closest<HTMLElement>('.dsh-csf-folder-row')))}
          {panel?.kind === 'delete' && <>
            <p>{t('folderDeleteHelp')}</p>
            <div className="dsh-csf-actions">
              <button type="button" onClick={() => {
                if (change({ kind: 'delete', id: option.id })) setPanel(null)
              }}>{t('folderConfirmDelete')}</button>
              <button type="button" onClick={() => setPanel(null)}>{t('folderCancel')}</button>
            </div>
          </>}
        </div>}
      </div>
    }), targets.folders)}
  </>
}
