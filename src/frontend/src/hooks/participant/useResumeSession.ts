/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * Resume session hook + pure helpers.
 *
 * Restores a participant session from a resume token: API call → store
 * hydration → navigation. The pure helpers (parseResumeError,
 * validateDraftResponses) are unit-tested without rendering; the hook
 * orchestrates side effects.
 */

import { useEffect, useState } from 'react';
import type { i18n as I18nType } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import { toast } from 'sonner';
import type { ResumeResponse } from '../../api/model';
import { customInstance } from '../../api/mutator';
import { STEP_ROUTES } from '../../constants/stepRoutes';
import { safeBrowserSessionStorage } from '../../store/safeStorage';
import { initialResponses, useResponseStore } from '../../store/useResponseStore';
import { useSessionStore } from '../../store/useSessionStore';
import { isPilot } from '../../utils/pilotMode';
import { resetAllStores } from '../../utils/sessionReset';

export type ResumeError = 'not_found' | 'study_closed' | 'rate_limited' | 'expired' | 'error';

/**
 * Outcome of inspecting a thrown API error. `error` maps to a user-facing
 * screen; `redirect-completed` is the special case where the backend says the
 * session was already submitted (HTTP 410) and we route to the confirmation
 * screen instead of showing an error. An expired session is a 410 too, told
 * apart by its message.
 */
export type ParsedResumeError =
    | { kind: 'error'; code: ResumeError }
    | { kind: 'redirect-completed' };

export function parseResumeError(err: unknown): ParsedResumeError {
    const status =
        err && typeof err === 'object' && 'status' in err ? (err as { status: number }).status : 0;

    if (status === 404) return { kind: 'error', code: 'not_found' };
    if (status === 410) {
        const message = (err as { message?: unknown }).message;
        return message === 'Session has expired'
            ? { kind: 'error', code: 'expired' }
            : { kind: 'redirect-completed' };
    }
    if (status === 403) return { kind: 'error', code: 'study_closed' };
    if (status === 429) return { kind: 'error', code: 'rate_limited' };
    return { kind: 'error', code: 'error' };
}

type DraftLike = Record<string, unknown>;

interface ValidatedDraft {
    presort: typeof initialResponses.presort;
    rough: typeof initialResponses.rough;
    qsort: typeof initialResponses.qsort;
    postsort: typeof initialResponses.postsort;
}

/**
 * Validates a single `qsort` placement element. A well-formed element is a
 * non-null object whose `statementId`, `col` and `row` are all finite numbers
 * with `statementId > 0`, `col >= 0` and `row >= 0`. The per-mode upper-bound
 * (`row < capacity`) is intentionally NOT checked here: it depends on
 * `gridColumns` (absent at this pure boundary) and `row` may legitimately
 * exceed capacity in free/flexible distribution modes. Overflow is caught later
 * by `useGridSanity`, which has the grid context.
 */
function isQsortElementShape(el: unknown): boolean {
    if (!el || typeof el !== 'object' || Array.isArray(el)) return false;
    const { statementId, col, row } = el as Record<string, unknown>;
    return (
        typeof statementId === 'number' &&
        Number.isFinite(statementId) &&
        statementId > 0 &&
        typeof col === 'number' &&
        Number.isFinite(col) &&
        col >= 0 &&
        typeof row === 'number' &&
        Number.isFinite(row) &&
        row >= 0
    );
}

/**
 * Per-key shape validation of a `draft_responses` payload. Each key falls
 * back to `initialResponses.<key>` independently when its shape is wrong, so
 * a corrupted slice cannot poison neighbouring slices.
 *
 * Returns `null` when the draft is empty / missing — caller skips hydration.
 */
export function validateDraftResponses(draft: unknown): ValidatedDraft | null {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
    const d = draft as DraftLike;
    if (Object.keys(d).length === 0) return null;

    const isPresortShape = d.presort && typeof d.presort === 'object' && !Array.isArray(d.presort);

    const roughObj = d.rough as Record<string, unknown> | undefined;
    const isRoughShape =
        roughObj &&
        typeof roughObj === 'object' &&
        Array.isArray(roughObj.agree) &&
        Array.isArray(roughObj.disagree) &&
        Array.isArray(roughObj.neutral) &&
        Array.isArray(roughObj.history);

    const isQsortShape = Array.isArray(d.qsort) && d.qsort.every(isQsortElementShape);

    const isPostsortShape =
        d.postsort && typeof d.postsort === 'object' && !Array.isArray(d.postsort);

    return {
        presort: isPresortShape
            ? (d.presort as typeof initialResponses.presort)
            : initialResponses.presort,
        rough: isRoughShape ? (d.rough as typeof initialResponses.rough) : initialResponses.rough,
        qsort: isQsortShape ? (d.qsort as typeof initialResponses.qsort) : initialResponses.qsort,
        postsort: isPostsortShape
            ? (d.postsort as typeof initialResponses.postsort)
            : initialResponses.postsort,
    };
}

type ResumeData = ResumeResponse & { draft_responses: Record<string, unknown> };

/**
 * Whether this browser's answers are the ones to keep. The revision alone does not tell: it also
 * counts saves that failed. They are when the server has no draft, or when this browser wrote that
 * draft itself or started from it. Drafts saved by an older version are not signed.
 */
function isLocalAhead(
    local: ReturnType<typeof useSessionStore.getState>,
    { session_token, draft_responses, draft_revision }: ResumeData
): boolean {
    if (local.token !== session_token) return false;
    if (Object.keys(draft_responses).length === 0) return true;
    const { device } = draft_responses;
    const isKnown =
        device === undefined || device === local.draftDevice || draft_revision === local.draftBase;
    return isKnown && local.draftRevision >= (draft_revision ?? 0);
}

async function applyResumeSuccess(
    data: ResumeData,
    slug: string,
    navigate: NavigateFunction,
    i18n: I18nType
): Promise<void> {
    const local = useSessionStore.getState();
    const localResponses = useResponseStore.getState();
    const keepLocal = isLocalAhead(local, data);
    const step = keepLocal
        ? Math.max(local.currentStep, data.last_step_reached)
        : data.last_step_reached;

    // Reset all stores — including configStore — so the slug guard in
    // useStudyConfig does not wipe our hydrated session when StudyLayout mounts.
    resetAllStores();

    // Before the language loads: the reset also emptied this device's copy.
    const validatedDraft = keepLocal
        ? localResponses
        : validateDraftResponses(data.draft_responses);
    if (validatedDraft !== null) {
        useResponseStore.setState(validatedDraft);
    }

    const session = useSessionStore.getState();
    session.setToken(data.session_token);
    useSessionStore.setState({
        draftRevision: Math.max(keepLocal ? local.draftRevision : 0, data.draft_revision ?? 0),
        ...(keepLocal
            ? {
                  draftDevice: local.draftDevice,
                  draftBase: local.draftBase,
                  draftOwed: local.draftOwed,
              }
            : { draftBase: data.draft_revision ?? null }),
    });
    session.setStudySlug(slug);
    session.setConsent(true);
    session.setStep(step);
    session.setLanguage(data.language);
    if (data.language) {
        await i18n.changeLanguage(data.language);
    }
    if (data.resume_code) {
        session.setResumeCode(data.resume_code);
    }

    safeBrowserSessionStorage.setItem('qualis-resumed-via-link', '1');

    const route = STEP_ROUTES[step] || 'welcome';
    navigate(`/study/${slug}/${route}`, { replace: true });

    if (STEP_ROUTES[step]) {
        toast.success(i18n.t('resume.restored', 'Welcome back! Your progress has been restored.'));
    }
}

function handleAlreadyCompleted(slug: string, navigate: NavigateFunction): void {
    const state = useSessionStore.getState();
    state.setStudySlug(slug);
    state.setConsent(true);
    // Never hand a previous participant's token to the confirmation screen's erase button.
    state.setToken(null);
    state.setResumeCode(null);
    // Drop answers left on this device by an earlier session of the same browser.
    useResponseStore.getState().resetResponses();
    state.completeSession('');
    navigate(`/study/${slug}/post-sort`, { replace: true });
}

export interface UseResumeSessionResult {
    error: ResumeError | null;
}

export function useResumeSession(
    slug: string | undefined,
    token: string | undefined
): UseResumeSessionResult {
    const { i18n } = useTranslation();
    const navigate = useNavigate();
    const [error, setError] = useState<ResumeError | null>(null);

    useEffect(() => {
        if (!slug || !token) {
            setError('not_found');
            return;
        }

        // The stores of a test tab are already named for the test: a resumed session would
        // land in them. The banner's button leaves; the link then works in the clean tab.
        if (isPilot()) {
            navigate(`/study/${slug}?mode=test`, { replace: true });
            return;
        }

        let cancelled = false;

        const run = async () => {
            try {
                const data = await customInstance<ResumeData>({
                    url: `/api/study/${slug}/resume/${token}`,
                    method: 'GET',
                });
                if (cancelled) return;
                await applyResumeSuccess(data, slug, navigate, i18n);
            } catch (err: unknown) {
                if (cancelled) return;
                const parsed = parseResumeError(err);
                if (parsed.kind === 'redirect-completed') {
                    handleAlreadyCompleted(slug, navigate);
                    return;
                }
                setError(parsed.code);
            }
        };

        run();
        return () => {
            cancelled = true;
        };
    }, [slug, token, navigate, i18n]);

    return { error };
}
