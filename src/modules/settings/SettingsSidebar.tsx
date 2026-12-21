import { useState } from 'react';
import { Search, X, Bell, Bot, GitBranch, Info, Key, ListChecks, Mic, MonitorPlay, Palette, Puzzle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { Input } from '@/shared/ui';
import type { SettingsMainTab } from '@/shared/types';

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
};

type NavItem = {
  id: SettingsMainTab;
  labelKey: string;
  icon: typeof Bot;
};

const NAV_ITEMS: NavItem[] = [
  { id: 'agents', labelKey: 'mainTabs.agents', icon: Bot },
  { id: 'appearance', labelKey: 'mainTabs.appearance', icon: Palette },
  { id: 'git', labelKey: 'mainTabs.git', icon: GitBranch },
  { id: 'api', labelKey: 'mainTabs.apiTokens', icon: Key },
  { id: 'voice', labelKey: 'mainTabs.voice', icon: Mic },
  { id: 'tasks', labelKey: 'mainTabs.tasks', icon: ListChecks },
  { id: 'browser', labelKey: 'mainTabs.browser', icon: MonitorPlay },
  { id: 'plugins', labelKey: 'mainTabs.plugins', icon: Puzzle },
  { id: 'notifications', labelKey: 'mainTabs.notifications', icon: Bell },
  { id: 'about', labelKey: 'mainTabs.about', icon: Info },
];

/** Rendered by Settings to switch between the settings dialog's main sections. */
export default function SettingsSidebar({ activeTab, onChange }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');

  // Search filters navigation only; the open settings form stays mounted with its values intact.
  const [query, setQuery] = useState('');
  const filtered = NAV_ITEMS.filter((item) => `${t(item.labelKey)} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const search = <div className="relative">
    <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
    <Input value={query} onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); } }}
      aria-label={t('navigation.search')} placeholder={t('navigation.search')} className="h-9 pl-8 pr-8 text-sm" />
    {query && <button type="button" onClick={() => setQuery('')} aria-label={t('navigation.clear')} className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded hover:bg-muted"><X size={14} /></button>}
  </div>;
  const empty = <p role="status" className="px-2 py-3 text-xs leading-relaxed text-muted-foreground">{t('navigation.empty')}</p>;

  return <>
    <aside className="hidden w-56 shrink-0 flex-col overflow-y-auto border-r border-border bg-muted/20 md:flex">
      <div className="p-3 pb-1">{search}</div>
      <nav aria-label={t('navigation.sections')} className="flex flex-col gap-1 p-3">
        {filtered.map((item) => <button key={item.id} type="button" onClick={() => onChange(item.id)}
          aria-current={activeTab === item.id ? 'page' : undefined}
          className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors',
            activeTab === item.id ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
          <item.icon className="h-4 w-4 shrink-0" />{t(item.labelKey)}
        </button>)}
        {!filtered.length && empty}
      </nav>
    </aside>
    <div className="shrink-0 space-y-2 border-b border-border p-3 md:hidden">
      {search}
      <select className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm" aria-label={t('navigation.sections')}
        value={filtered.some((item) => item.id === activeTab) ? activeTab : ''} disabled={!filtered.length}
        onChange={(event) => onChange(event.target.value as SettingsMainTab)}>
        <option value="" disabled>{t('navigation.choose')}</option>
        {filtered.map((item) => <option key={item.id} value={item.id}>{t(item.labelKey)}</option>)}
      </select>
      {!filtered.length && empty}
    </div>
  </>;
}
