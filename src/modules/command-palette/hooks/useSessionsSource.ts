import { api } from '@/shared/api';
import type { LLMProvider, ProjectSession, RecentConversationListItem } from '@/shared/types';
import { useApiSource } from '@/modules/command-palette/hooks/useApiSource';

export type SessionResult = {
  id: string;
  label: string;
  provider?: LLMProvider;
  projectLabel?: string;
};

const SESSION_RESULT_LIMIT = 50;

type SessionsResponse = {
  sessions?: ProjectSession[];
  conversations?: RecentConversationListItem[];
  data?: { conversations?: RecentConversationListItem[] };
};

export function useSessionsSource(projectId: string | undefined, enabled: boolean, allProjects = false) {
  return useApiSource<SessionResult, SessionsResponse>({
    enabled: enabled && (allProjects || !!projectId),
    deps: [allProjects ? undefined : projectId, allProjects],
    fetcher: (signal) =>
      allProjects ? api.recentConversations({ limit: SESSION_RESULT_LIMIT }, { signal })
        : api.projectSessions(projectId!, { limit: SESSION_RESULT_LIMIT, offset: 0 }, { signal }),
    parse: (data) => {
      if (allProjects) return (data.data?.conversations ?? data.conversations ?? []).map((session) => ({
        id: session.sessionId, label: session.sessionTitle || session.sessionId, provider: session.provider, projectLabel: session.projectDisplayName,
      }));
      return (data.sessions ?? []).map<SessionResult>((s) => ({
        id: s.id,
        label: (s.title || s.summary || s.name || s.id) as string,
        provider: (s.__provider || s.provider) as LLMProvider | undefined,
      }));
    },
  });
}
