import type { QueryClient } from '@tanstack/react-query';

/**
 * Mark everything read from a study's participants as stale: dump, lists, counts,
 * inventory, analysis previews, and each participant's own page (whose key does not
 * name the study). The study itself is left alone, the designer edits a copy of it.
 */
export function invalidateStudyData(queryClient: QueryClient, slug: string): Promise<void> {
    const prefixes = [`/api/admin/studies/${slug}/`, '/api/admin/studies/participants/'];
    return queryClient.invalidateQueries({
        predicate: ({ queryKey: [key] }) =>
            typeof key === 'string' && prefixes.some((prefix) => key.startsWith(prefix)),
    });
}
