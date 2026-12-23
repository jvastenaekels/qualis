import type { QueryClient } from '@tanstack/react-query';

/**
 * Mark everything that depends on a study's participants as stale: dump, lists, counts,
 * inventory, analysis previews, each participant's own page (whose key does not name the
 * study), and the study itself, whose participant count locks the designer.
 *
 * `refetchType: 'none'` leaves the open page alone; the others refresh when opened.
 */
export function invalidateStudyData(
    queryClient: QueryClient,
    slug: string,
    refetchType: 'active' | 'none' = 'active'
): Promise<void> {
    const studies = '/api/admin/studies';
    const keys = [studies, `${studies}/across-projects`, `${studies}/${slug}`];
    const prefixes = [`${studies}/${slug}/`, `${studies}/participants/`];
    return queryClient.invalidateQueries({
        refetchType,
        predicate: ({ queryKey: [key] }) =>
            typeof key === 'string' &&
            (keys.includes(key) || prefixes.some((prefix) => key.startsWith(prefix))),
    });
}
