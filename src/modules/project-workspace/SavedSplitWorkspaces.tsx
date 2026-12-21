import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FolderOpen, Save, X } from 'lucide-react';

import { createLocalUiId } from '@/shared/utils';

import type { SplitWorkspacePane } from '@/shared/types';

type SavedWorkspace = { id: string; name: string; columns: string; panes: SplitWorkspacePane[] };

function readLibrary(key: string): { items: SavedWorkspace[]; error: boolean } {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('Invalid workspace library');
    const items = parsed.filter((item): item is SavedWorkspace => item && typeof item.id === 'string'
      && typeof item.name === 'string' && item.name.trim() && ['1', '2', '3'].includes(item.columns)
      && Array.isArray(item.panes) && item.panes.length > 0
      && item.panes.every((pane: unknown) => {
        if (!pane || typeof pane !== 'object') return false;
        const row = pane as Record<string, unknown>;
        return ['id', 'sessionId', 'projectId', 'title', 'path', 'projectName', 'provider', 'initialSessionId'].every((field) => typeof row[field] === 'string')
          && Boolean(row.sessionId) && (row.customName === undefined || typeof row.customName === 'string');
      }));
    return { items, error: items.length !== parsed.length };
  } catch { return { items: [], error: true }; }
}

/** Used by SplitAgentWorkspace to save and reopen named cross-server conversation groups. */
export default function SavedSplitWorkspaces({ storageKey, panes, columns, onOpen, onClose }: {
  storageKey: string;
  panes: SplitWorkspacePane[];
  columns: string;
  onOpen: (panes: SplitWorkspacePane[], columns: string, name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('common');
  const label = (key: string) => t(`savedWorkspaces.${key}`);
  // Persist only explicit saves, scoped to the signed-in account by the parent's storage key.
  const [library, setLibrary] = useState(() => readLibrary(storageKey));
  // Editing a preset's name is independent of live conversation titles and drafts.
  const [name, setName] = useState('');
  // Identifies the saved group being renamed; its conversation membership remains unchanged.
  const [editingId, setEditingId] = useState<string | null>(null);
  // Confirm destructive preset deletion without ever deleting its underlying conversations.
  const [deleteId, setDeleteId] = useState<string | null>(null);
  // Announce persistence failures and duplicate names rather than pretending a save succeeded.
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setLibrary(readLibrary(storageKey));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);

  const publish = (items: SavedWorkspace[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
      setLibrary({ items, error: false }); setNotice(label('saved'));
      return true;
    } catch { setNotice(label('storageError')); return false; }
  };
  const button = 'rounded-md border border-border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50';
  return <section aria-label={label('title')} className="max-h-[40vh] shrink-0 space-y-3 overflow-auto border-b border-border bg-card p-3">
    <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{label('title')}</h2><button type="button" className={button} onClick={onClose} aria-label={label('close')}><X size={14} /></button></div>
    <p className="text-xs text-muted-foreground">{label('help')}</p>
    <form className="flex flex-wrap gap-2" onSubmit={(event) => {
      event.preventDefault(); const trimmed = name.trim(); if (!trimmed || (!editingId && !panes.length)) return;
      if (library.items.some((item) => item.id !== editingId && item.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())) { setNotice(label('duplicate')); return; }
      const next = editingId ? library.items.map((item) => item.id === editingId ? { ...item, name: trimmed } : item)
        : [...library.items, { id: createLocalUiId(), name: trimmed, columns, panes: panes.map((pane) => ({ ...pane, initialSessionId: pane.sessionId })) }];
      if (publish(next)) { setName(''); setEditingId(null); }
    }}>
      <input aria-label={label('name')} placeholder={label('name')} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm" />
      <button type="submit" disabled={!name.trim() || (!editingId && !panes.length)} className={`${button} inline-flex items-center gap-1`}><Save size={13} />{label(editingId ? 'rename' : 'saveCurrent')}</button>
      {editingId && <button type="button" className={button} onClick={() => { setEditingId(null); setName(''); }}>{label('cancel')}</button>}
    </form>
    {library.error && <p role="alert" className="text-xs text-destructive">{label('readError')}</p>}
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {!library.items.length && <p className="py-2 text-xs text-muted-foreground">{label('empty')}</p>}
    <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {library.items.map((item) => <article key={item.id} aria-label={item.name} className="min-w-0 space-y-2 rounded-lg border border-border p-3">
        <h3 className="truncate text-sm font-medium" title={item.name}>{item.name}</h3>
        <p className="line-clamp-2 text-xs text-muted-foreground">{item.panes.length} {label('sessions')} · {item.panes.map((pane) => pane.customName || pane.title).join(' · ')}</p>
        <div className="flex flex-wrap gap-1.5">
          <button className={`${button} inline-flex items-center gap-1`} onClick={() => onOpen(item.panes, item.columns, item.name)}><FolderOpen size={13} />{label('open')}</button>
          <button className={button} onClick={() => { setEditingId(item.id); setName(item.name); setNotice(''); }}>{label('rename')}</button>
          <button className={button} disabled={!panes.length} onClick={() => publish(library.items.map((current) => current.id === item.id ? { ...current, columns, panes: panes.map((pane) => ({ ...pane, initialSessionId: pane.sessionId })) } : current))}>{label('update')}</button>
          <button className={button} onClick={() => setDeleteId(item.id)}>{label('delete')}</button>
        </div>
        {deleteId === item.id && <div className="space-y-2 border-t border-border pt-2"><p className="text-xs">{label('deleteHelp')}</p><div className="flex gap-2"><button className={button} onClick={() => { if (publish(library.items.filter((entry) => entry.id !== item.id))) { setDeleteId(null); if (editingId === item.id) { setEditingId(null); setName(''); } } }}>{label('confirmDelete')}</button><button className={button} onClick={() => setDeleteId(null)}>{label('cancel')}</button></div></div>}
      </article>)}
    </div>
  </section>;
}
