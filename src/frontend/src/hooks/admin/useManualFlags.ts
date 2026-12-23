/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { AnalysisResult, AnalysisRunRead, ParticipantLoading } from '@/api/model';
import { MAX_BOOTSTRAP_ITERATIONS, useRunAnalysis } from './useRunAnalysis';

export type ManualFlags = Record<number, number[]>;

export interface ManualFlagsApi {
    isEditingFlags: boolean;
    startEditingFlags: () => void;
    cancelEditingFlags: () => void;
    /** Participant id → the factor (from 1) it defines; an empty list means no flag. */
    manualFlags: ManualFlags;
    toggleFlag: (participantDbId: number, factorNumber: number) => void;
    /** False without a single flag: there would be no factor to compute. */
    canRerun: boolean;
    isRerunning: boolean;
    rerunWithFlags: () => void;
}

/** Flags were chosen on `before`: do its rows and columns still mean the same in `after`? */
function sameLoadings(before: ParticipantLoading[], after: ParticipantLoading[]): boolean {
    return (
        before.length === after.length &&
        before.every((p, i) => {
            const now = after[i];
            return (
                p.db_id === now?.db_id &&
                p.loadings.every((l, f) => Math.abs(l - (now.loadings[f] ?? Number.NaN)) < 0.01)
            );
        })
    );
}

/** Flag sorts by hand on an existing result, then run it again with those flags. */
export function useManualFlags(
    slug: string,
    run: AnalysisRunRead | null,
    onCommit: (runId: number) => void
): ManualFlagsApi {
    const { t } = useTranslation();
    const { runAnalysis, isRunning } = useRunAnalysis(slug, onCommit);
    // Tied to its result, so that opening another one ends the edit.
    const [edit, setEdit] = useState<{ runId: number; flags: ManualFlags } | null>(null);
    const isEditingFlags = run !== null && edit?.runId === run.id;
    const manualFlags = isEditingFlags && edit ? edit.flags : {};
    const participants = (run?.result as unknown as AnalysisResult | undefined)?.participants ?? [];

    const startEditingFlags = () => {
        if (!run) return;
        const flags: ManualFlags = {};
        for (const p of participants) {
            if (p.flagged_factors?.length) flags[p.db_id] = [...p.flagged_factors];
        }
        setEdit({ runId: run.id, flags });
    };

    const toggleFlag = useCallback((participantDbId: number, factorNumber: number) => {
        setEdit((prev) => {
            if (!prev) return prev;
            const isFlagged = prev.flags[participantDbId]?.includes(factorNumber);
            return {
                ...prev,
                flags: { ...prev.flags, [participantDbId]: isFlagged ? [] : [factorNumber] },
            };
        });
    }, []);

    const manualFlagsPayload = Object.fromEntries(
        Object.entries(manualFlags).flatMap(([dbId, factors]) => factors.map((f) => [dbId, f]))
    );

    const rerunWithFlags = () => {
        if (!run) return;
        runAnalysis(
            {
                extraction: run.extraction_method,
                n_factors: run.n_factors,
                rotation: run.rotation_method,
                manual_rotations:
                    run.rotation_method === 'judgmental' ? (run.manual_rotations ?? null) : null,
                // An older result may hold more than the server accepts today.
                bootstrap_iterations: run.bootstrap_iterations
                    ? Math.min(run.bootstrap_iterations, MAX_BOOTSTRAP_ITERATIONS)
                    : null,
                flagging: 'manual',
                manual_flags: manualFlagsPayload,
            },
            (result) => {
                if (sameLoadings(participants, result.participants)) return;
                toast.warning(
                    t(
                        'admin.analysis.flags.loadings_changed',
                        'The loadings are no longer the ones you flagged on. Check that each participant is still flagged on the right factor.'
                    ),
                    { duration: 15000 }
                );
            }
        );
    };

    return {
        isEditingFlags,
        startEditingFlags,
        cancelEditingFlags: () => setEdit(null),
        manualFlags,
        toggleFlag,
        canRerun: Object.keys(manualFlagsPayload).length > 0,
        isRerunning: isRunning,
        rerunWithFlags,
    };
}
