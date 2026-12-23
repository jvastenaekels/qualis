/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * Debounced participant draft auto-save.
 *
 * Subscribes to the response store, debounces save requests by 5s, and
 * persists the latest snapshot to `/api/study/{slug}/save-draft`.
 * Flushes the queued save on `beforeunload` / `pagehide` (via `keepalive` fetch) and
 * on unmount (via the regular `customInstance`). A failed save is resent
 * when the browser fires `online`. Without a change to save nothing is sent:
 * old answers would replace what another device saved meanwhile.
 *
 * The hook returns `draftSaveStatus` so the layout chrome can render a
 * subtle 'saving' / 'saved' / 'error' indicator next to the resume code.
 *
 * Save is skipped when:
 * - the session has no token,
 * - pilot mode is on,
 * - the participant is in completed or submitting state,
 * - or `slug` is undefined (route mismatch).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { BASE_URL, customInstance } from '../../api/mutator';
import { useResponseStore } from '../../store/useResponseStore';
import { useSessionStore } from '../../store/useSessionStore';
import { withStudyStorageScope } from '../../store/safeStorage';
import { isPilotSession } from '../../utils/pilotMode';

export type DraftSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Written at once: a reload must not forget that a save is owed. */
const setOwed = (slug: string, draftOwed: boolean) => {
    if (useSessionStore.getState().draftOwed === draftOwed) return;
    withStudyStorageScope(slug, () => useSessionStore.setState({ draftOwed }));
};

/** The answers as they are now, under a new revision and the name of this browser. */
const nextDraft = (slug: string, sessionToken: string) => {
    const answers = useResponseStore.getState();
    const { presort, rough, qsort, postsort } = answers;
    const draft_revision = withStudyStorageScope(slug, () =>
        useSessionStore.getState().nextDraftRevision()
    );
    const device = useSessionStore.getState().draftDevice;
    /** No later draft has left since, and the session is the same. */
    const isLatest = () => {
        const session = useSessionStore.getState();
        return session.token === sessionToken && session.draftRevision === draft_revision;
    };
    return {
        data: {
            session_token: sessionToken,
            draft_revision,
            draft_responses: { presort, rough, qsort, postsort, device },
        },
        isLatest,
        /** The server has it. An answer given meanwhile is still owed. */
        confirm: () => {
            if (isLatest() && useResponseStore.getState() === answers) setOwed(slug, false);
        },
    };
};

export function useDraftAutoSave(slug: string | undefined): {
    draftSaveStatus: DraftSaveStatus;
} {
    const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [draftSaveStatus, setDraftSaveStatus] = useState<DraftSaveStatus>('idle');
    const saveStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    /** Returns the session token when draft-saving is allowed, or null to skip. */
    const getDraftSaveToken = useCallback(() => {
        const session = useSessionStore.getState();
        if (
            !session.token ||
            (session.studySlug !== null && session.studySlug !== slug) ||
            isPilotSession(session.isPilotMode) ||
            session.isCompleted ||
            session.isSubmitting ||
            !slug
        )
            return null;
        return session.token;
    }, [slug]);

    useEffect(() => {
        const cancelTimer = () => {
            if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
            draftSaveTimerRef.current = null;
        };

        const sendDraft = () => {
            const freshToken = getDraftSaveToken();
            if (!freshToken || !slug) return;
            setDraftSaveStatus('saving');
            const draft = nextDraft(slug, freshToken);
            customInstance({
                url: `/api/study/${slug}/save-draft`,
                method: 'PUT',
                data: draft.data,
            })
                .then(() => {
                    if (!draft.isLatest()) return;
                    draft.confirm();
                    setDraftSaveStatus('saved');
                    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
                    saveStatusTimerRef.current = setTimeout(() => setDraftSaveStatus('idle'), 3000);
                })
                .catch(() => {
                    if (!draft.isLatest()) return;
                    // The indicator returns to idle after 5s; draftOwed remembers the save.
                    setDraftSaveStatus('error');
                    if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
                    saveStatusTimerRef.current = setTimeout(() => setDraftSaveStatus('idle'), 5000);
                });
        };

        const unsub = useResponseStore.subscribe(() => {
            const token = getDraftSaveToken();
            if (!token || !slug) return;

            setOwed(slug, true);
            cancelTimer();
            draftSaveTimerRef.current = setTimeout(() => {
                draftSaveTimerRef.current = null;
                sendDraft();
            }, 5000);
        });

        /** The draft to send on the way out, if one is owed. */
        const owedDraft = () => {
            cancelTimer();
            const token = getDraftSaveToken();
            if (!token || !slug || !useSessionStore.getState().draftOwed) return null;
            return nextDraft(slug, token);
        };

        const handleBeforeUnload = () => {
            const draft = owedDraft();
            if (!draft) return;
            fetch(`${BASE_URL}/api/study/${slug}/save-draft`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(draft.data),
                keepalive: true,
            })
                .then((response) => response.ok && draft.confirm())
                .catch(() => {});
        };
        const handleOnline = () => {
            if (!useSessionStore.getState().draftOwed) return;
            cancelTimer();
            sendDraft();
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        // Safari mobile often skips beforeunload; pagehide is the reliable signal.
        window.addEventListener('pagehide', handleBeforeUnload);
        window.addEventListener('online', handleOnline);

        return () => {
            unsub();
            window.removeEventListener('beforeunload', handleBeforeUnload);
            window.removeEventListener('pagehide', handleBeforeUnload);
            window.removeEventListener('online', handleOnline);
            if (saveStatusTimerRef.current) clearTimeout(saveStatusTimerRef.current);
            // Flush (not discard) any pending draft save on unmount.
            const draft = owedDraft();
            if (!draft) return;
            customInstance({
                url: `/api/study/${slug}/save-draft`,
                method: 'PUT',
                data: draft.data,
            })
                .then(draft.confirm)
                .catch(() => {});
        };
    }, [slug, getDraftSaveToken]);

    return { draftSaveStatus };
}
