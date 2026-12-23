import { useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { areStudiesEqual, useStudyDesigner, projectStudyToUpdate } from '@/store/useStudyDesigner';
import {
    applyTranslationDefaults,
    clearDraftBackup,
    hasUnsavedWork,
    resolveServerConflict,
    writeDraftBackup,
} from './useStudyPersistence.helpers';
import {
    getGetStudyApiAdminStudiesSlugGetQueryKey,
    useUpdateStudyApiAdminStudiesSlugPatch,
} from '@/api/generated';
import type { StudyUpdate, StudyRead } from '@/api/model';
import { useBlocker, useParams } from 'react-router-dom';
import type { ApiError } from '@/api/client';
import { toast } from 'sonner';
import { safeBrowserLocalStorage } from '@/store/safeStorage';

/**
 * Custom hook that monitors the study designer draft and provides
 * manual persistence to the backend.
 *
 * `isOnHold`: an earlier backup is being offered. Until the person answers, nothing is saved
 * and the backup is left alone.
 */
export function useStudyPersistence({ isOnHold = false } = {}) {
    const { t } = useTranslation();
    const { projectSlug, studySlug } = useParams<{ projectSlug: string; studySlug: string }>();
    const effectiveSlug = studySlug || projectSlug;
    const {
        draft,
        original,
        syncStatus,
        setSyncStatus,
        setLastSavedAt,
        updateDraft,
        lastSavedAt,
        setStudy,
        updateOriginal,
    } = useStudyDesigner();

    const updateMutation = useUpdateStudyApiAdminStudiesSlugPatch();
    const queryClient = useQueryClient();

    const activeSlugRef = useRef(effectiveSlug);

    useEffect(() => {
        activeSlugRef.current = effectiveSlug;
    }, [effectiveSlug]);

    // 2. BeforeUnload Guard
    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            if (hasUnsavedWork(syncStatus)) {
                e.preventDefault();
                e.returnValue = 'You have unsaved changes. Are you sure you want to leave?';
            }
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [syncStatus]);

    // 3. React Router Navigation Guard (Internal Link Blocking)
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            hasUnsavedWork(syncStatus) && currentLocation.pathname !== nextLocation.pathname
    );

    // Exposed blocker for UI handling
    // We intentionally removed the window.confirm logic here to let the UI handle it via the blocker object

    // Route changes render once before the selected study initializes.
    const isCurrentStudy = !!effectiveSlug && (!original || original.slug === effectiveSlug);
    useEffect(() => {
        if (!draft || !isCurrentStudy || isOnHold) return;

        if (areStudiesEqual(draft, original && projectStudyToUpdate(original))) {
            if (syncStatus !== 'synced' && syncStatus !== 'saving') {
                setSyncStatus('synced');
                clearDraftBackup(effectiveSlug);
            }
            return;
        }

        if (syncStatus !== 'modified' && syncStatus !== 'saving' && syncStatus !== 'error') {
            setSyncStatus('modified');
        }

        // 5. Local Backup Logic — keeps a localStorage snapshot keyed by slug
        // as a safety net against crashes/refreshes. Debounced 1s so we don't
        // hammer storage on every keystroke.
        const backupTimer = setTimeout(() => {
            if (hasUnsavedWork(syncStatus)) {
                writeDraftBackup(effectiveSlug, draft, original);
                // Also update the test-draft key so open test tabs react via 'storage' event.
                safeBrowserLocalStorage.setItem(
                    `qualis-test-draft-${effectiveSlug}`,
                    JSON.stringify(draft)
                );
            }
        }, 1000);

        return () => clearTimeout(backupTimer);
    }, [draft, effectiveSlug, original, setSyncStatus, syncStatus, isCurrentStudy, isOnHold]);

    // Applies a resolved 409 conflict to local state.
    const applyConflict = useCallback(
        (apiError: ApiError & { details: { server_state: StudyRead } }) => {
            const serverRead = applyTranslationDefaults(apiError.details.server_state);
            const serverUpdate = projectStudyToUpdate(serverRead);
            const originalUpdate = original ? projectStudyToUpdate(original) : null;
            const resolution = resolveServerConflict(
                useStudyDesigner.getState().draft ?? (draft as StudyUpdate),
                serverUpdate,
                originalUpdate
            );

            if (resolution.kind === 'merged') {
                if (resolution.warnings.length > 0) {
                    toast.info(
                        t('admin.study.save.synced_warnings', {
                            fields: resolution.warnings.join(', '),
                        })
                    );
                } else {
                    toast.info(t('admin.study.save.synced_concurrent'));
                }
                updateOriginal(serverRead);
                updateDraft((d) => {
                    Object.keys(d).forEach((k) => {
                        // @ts-expect-error
                        if (resolution.merged[k] === undefined) delete d[k];
                    });
                    Object.assign(d, resolution.merged);
                });
                setSyncStatus('modified');
                return true;
            }

            toast.error(
                t(
                    'admin.study.save.conflict',
                    'Conflict detected. Some changes could not be merged.'
                )
            );
            setSyncStatus('error');
            return false;
        },
        [draft, original, updateOriginal, updateDraft, setSyncStatus, t]
    );

    // Handles errors from the save mutation.
    const handleSaveError = useCallback(
        (error: unknown) => {
            const apiError = error as ApiError & { details: { server_state: StudyRead } };

            if (apiError?.status === 409 && apiError.details?.server_state) {
                try {
                    applyConflict(apiError);
                } catch (mergeError) {
                    console.error('Merge failed', mergeError);
                    setSyncStatus('error');
                    // Both sibling failure paths (the hard-conflict branch in
                    // applyConflict and the generic branch below) raise a toast;
                    // this one did not. The Save button's accessible name is
                    // "Save" in both 'modified' and 'error', so without this a
                    // screen-reader user got no signal at all that the save had
                    // failed — only a colour change they could not perceive.
                    toast.error(
                        t(
                            'admin.study.save.conflict',
                            'Conflict detected. Some changes could not be merged.'
                        )
                    );
                }
            } else {
                console.error('Save failed:', error);
                setSyncStatus('error');
                toast.error(t('admin.study.save.error', 'Failed to save changes'), {
                    // Only the server's own words say what to correct.
                    description: apiError?.status ? apiError.message : undefined,
                });
            }
        },
        [applyConflict, setSyncStatus, t]
    );

    // Ctrl+S reaches this even when the button is disabled. The server refuses a study that
    // is no longer a draft.
    const canSave = isCurrentStudy && !isOnHold && (draft?.state ?? 'draft') === 'draft';

    // 5. Manual Save Function
    const save = useCallback(async () => {
        if (!draft || !canSave || syncStatus === 'saving') return;

        const draftJson = JSON.stringify(draft);

        setSyncStatus('saving');
        // An expired session leaves the page at once, before the timer above.
        writeDraftBackup(effectiveSlug, draft, original);

        try {
            const result = await updateMutation.mutateAsync({
                slug: effectiveSlug as string,
                data: draft as StudyUpdate,
            });

            clearDraftBackup(effectiveSlug);
            // Coming back to the page must not start from the version before this save.
            queryClient.setQueryData(
                getGetStudyApiAdminStudiesSlugGetQueryKey(effectiveSlug as string),
                result
            );

            const current = useStudyDesigner.getState();
            if (activeSlugRef.current !== effectiveSlug || current.original?.id !== original?.id)
                return;

            setLastSavedAt(new Date());
            if (current.draft && JSON.stringify(current.draft) !== draftJson) {
                // Rebase edits made during the request on the acknowledged snapshot.
                const resolution = resolveServerConflict(
                    current.draft,
                    projectStudyToUpdate(result),
                    draft
                );
                updateOriginal(result);
                updateDraft((d) => {
                    if (resolution.kind === 'merged') Object.assign(d, resolution.merged);
                    // Even an unmergeable response must not discard newer edits.
                    d.last_updated_at = result.updated_at;
                });
                setSyncStatus('modified');
            } else {
                setStudy(result);
                setSyncStatus('synced');
            }
            safeBrowserLocalStorage.setItem(
                `qualis-test-draft-${effectiveSlug}`,
                JSON.stringify(useStudyDesigner.getState().draft)
            );
            toast.success(t('admin.study.save.success'));
        } catch (error) {
            if (
                activeSlugRef.current !== effectiveSlug ||
                useStudyDesigner.getState().original?.id !== original?.id
            )
                return;
            handleSaveError(error);
        }
    }, [
        draft,
        original,
        effectiveSlug,
        canSave,
        syncStatus,
        setSyncStatus,
        updateMutation,
        queryClient,
        setLastSavedAt,
        setStudy,
        updateOriginal,
        updateDraft,
        handleSaveError,
        t,
    ]);

    return {
        save,
        syncStatus,
        lastSavedAt,
        blocker,
    };
}
