/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
    getListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGetQueryKey,
    listAnalysisRunsApiAdminStudiesSlugAnalysisRunsGet,
    useRunFactorAnalysisApiAdminStudiesSlugAnalysisRunPost,
} from '@/api/generated';
import type { AnalysisRequest, AnalysisResult } from '@/api/model';

/** The server refuses more: a longer bootstrap would outlast the host's time limit. */
export const MAX_BOOTSTRAP_ITERATIONS = 2000;

/** Run an analysis, say how it went, then hand the id of the new result to `onCommit`. */
export function useRunAnalysis(slug: string, onCommit: (runId: number) => void) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const { mutate, isPending } = useRunFactorAnalysisApiAdminStudiesSlugAnalysisRunPost({
        mutation: { retry: false },
    });

    const runAnalysis = useCallback(
        (data: AnalysisRequest, onResult?: (result: AnalysisResult) => void) => {
            mutate(
                { slug, data },
                {
                    onSuccess: async (result) => {
                        toast.success(
                            t(
                                'admin.analysis.success',
                                'Analysis complete. {{n}} factors extracted.',
                                {
                                    n: result.n_factors,
                                }
                            )
                        );
                        onResult?.(result);
                        // Fetch the fresh runs list, then seed the query cache with it
                        // directly (setQueryData) rather than merely invalidating and
                        // relying on a separate background refetch. AnalysisPage's own
                        // `runsQuery` reads this exact cache entry to decide which run
                        // is "current" for the interpret-phase banner and the history
                        // panel's CURRENT tag; a plain invalidate races an unrelated
                        // refetch against the navigation below, so InterpretShell could
                        // render the just-committed run before that refetch lands and
                        // wrongly flag it as historical — the very contradiction this
                        // banner exists to avoid. Writing the data we already fetched
                        // straight into the cache makes it available the instant we
                        // navigate, with no second round-trip.
                        const runsQueryKey =
                            getListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGetQueryKey(slug);
                        try {
                            const runs =
                                await listAnalysisRunsApiAdminStudiesSlugAnalysisRunsGet(slug);
                            queryClient.setQueryData(runsQueryKey, runs);
                            const fresh = runs.length > 0 ? (runs[0] ?? null) : null;
                            if (fresh) onCommit(fresh.id);
                        } catch {
                            // The seeding fetch failed (it is a raw call, with none
                            // of the query client's retry budget). Nothing has
                            // written the new run into the cache, so fall back to
                            // invalidating: without it the list stays "fresh" for
                            // staleTime (5 min, no refetch-on-focus) and the
                            // history panel below the success toast keeps showing
                            // the pre-commit list — reading, to the analyst, as
                            // "it did not save", with a duplicate run as the
                            // natural next move.
                            queryClient.invalidateQueries({ queryKey: runsQueryKey });
                        }
                    },
                    onError: (error) => {
                        const message = error instanceof Error ? error.message : String(error);
                        toast.error(
                            t('admin.analysis.error', 'Analysis failed: {{message}}', { message })
                        );
                    },
                }
            );
        },
        [slug, mutate, t, queryClient, onCommit]
    );

    return { runAnalysis, isRunning: isPending };
}
