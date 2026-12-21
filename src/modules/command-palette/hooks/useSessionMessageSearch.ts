import { useEffect, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { ConversationProjectResult, SessionTitleSearchResult } from '@/shared/types';

type SessionMessageMatch = {
  sessionId: string;
  label: string;
  snippet: string;
  provider?: string;
  projectLabel: string;
};

/** Used by CommandPalette to search conversation titles and messages across projects or within the selected project. */
export function useSessionMessageSearch(projectId: string | undefined, query: string, enabled: boolean, allProjects = false) {
  // Results and feedback belong to one query generation, never to a closed or superseded search.
  const [items, setItems] = useState<SessionMessageMatch[]>([]);
  // Includes the debounce interval so an empty result list never implies completion too early.
  const [loading, setLoading] = useState(false);
  // Distinguishes interrupted searches from a valid empty result.
  const [error, setError] = useState(false);
  const sequence = useRef(0);

  useEffect(() => {
    const seq = ++sequence.current;
    const trimmed = query.trim();
    let source: EventSource | undefined;
    let closed = false;
    setItems([]); setError(false);
    if (!enabled || (!allProjects && !projectId) || trimmed.length < 2) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const accumulated = new Map<string, SessionMessageMatch>();
    const current = () => !closed && seq === sequence.current;
    const finish = (failed: boolean) => {
      if (!current()) return;
      closed = true; source?.close(); setLoading(false); setError(failed);
    };
    const timer = setTimeout(() => {
      try {
        source = new EventSource(api.searchConversationsUrl(trimmed));
        source.addEventListener('title-results', (event) => {
          if (!current()) return;
          try {
            const data = JSON.parse((event as MessageEvent).data) as { titleResults: SessionTitleSearchResult[] };
            for (const result of data.titleResults ?? []) {
              if ((!allProjects && result.projectId !== projectId) || !result.sessionId) continue;
              const previous = accumulated.get(result.sessionId);
              accumulated.set(result.sessionId, { sessionId: result.sessionId, label: result.sessionTitle || result.sessionId, snippet: previous?.snippet ?? '', provider: result.provider, projectLabel: result.projectDisplayName });
            }
            setItems([...accumulated.values()]);
          } catch { /* Ignore malformed events without dropping already received results. */ }
        });
        source.addEventListener('result', (event) => {
          if (!current()) return;
          try {
            const data = JSON.parse((event as MessageEvent).data) as { projectResult: ConversationProjectResult };
            const project = data.projectResult;
            if (!project || (!allProjects && project.projectId !== projectId)) return;
            for (const session of project.sessions ?? []) {
              if (!session.sessionId) continue;
              accumulated.set(session.sessionId, { sessionId: session.sessionId, label: session.sessionSummary || session.sessionId, snippet: session.matches?.[0]?.snippet ?? '', provider: session.provider, projectLabel: project.projectDisplayName || project.projectName });
            }
            setItems([...accumulated.values()]);
          } catch { /* Ignore malformed events without dropping already received results. */ }
        });
        source.addEventListener('done', () => finish(false));
        source.addEventListener('error', () => finish(true));
      } catch { finish(true); }
    }, 250);
    return () => {
      closed = true; ++sequence.current; clearTimeout(timer); source?.close();
    };
  }, [projectId, query, enabled, allProjects]);
  return { items, loading, error };
}
