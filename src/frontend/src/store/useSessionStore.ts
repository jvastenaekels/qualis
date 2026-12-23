/**
 * Session Store
 *
 * Manages the participant's session state including authentication tokens, current step, and consent status.
 * Persists data to localStorage to allow page reloads.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { resetBaseLocales } from '../utils/i18nOverrides';
import { createSessionToken } from '../utils/browserCrypto';
import { isPilot, isPilotSession } from '../utils/pilotMode';
import { studyScopedLocalStorage } from './safeStorage';

interface SessionState {
    token: string | null;
    studySlug: string | null;
    hasConsented: boolean;
    currentStep: number;
    maxReachedStep: number;
    language: string | null;
    isCompleted: boolean;
    confirmationCode: string | null;
    resumeCode: string | null;
    isSaving: boolean;
    isSubmitting: boolean;
    isPilotMode: boolean;
    // In memory only: the accepted study access password, sent with the consent.
    studyPassword: string | null;
    draftRevision: number;
    // Names this browser in the drafts it saves, for this session only.
    draftDevice: string | null;
    // The server's draft this browser last loaded, by its revision.
    draftBase: number | null;
    // Answers changed here that the server has not confirmed.
    draftOwed: boolean;

    setToken: (token: string | null) => void;
    setStudySlug: (slug: string) => void;
    setConsent: (hasConsented: boolean) => void;
    setStep: (step: number) => void;
    setLanguage: (lang: string) => void;
    completeSession: (code: string) => void;
    setResumeCode: (code: string | null) => void;
    setSaving: (isSaving: boolean) => void;
    setSubmitting: (isSubmitting: boolean) => void;
    setPilotMode: (isPilot: boolean) => void;
    setStudyPassword: (password: string | null) => void;
    resetSession: () => void;
    nextDraftRevision: () => number;
}

export const useSessionStore = create<SessionState>()(
    persist(
        (set) => ({
            token: null,
            studySlug: null,
            hasConsented: false,
            currentStep: 1,
            maxReachedStep: 1,
            language: null,
            isCompleted: false,
            confirmationCode: null,
            resumeCode: null,
            isSaving: false,
            isSubmitting: false,
            isPilotMode: isPilot(),
            studyPassword: null,
            draftRevision: 0,
            draftDevice: null,
            draftBase: null,
            draftOwed: false,

            nextDraftRevision: () => {
                let revision = 0;
                set((state) => {
                    revision = state.draftRevision + 1;
                    if (!Number.isSafeInteger(revision) || revision < 1) {
                        throw new Error('Draft revision exhausted');
                    }
                    return {
                        draftRevision: revision,
                        draftDevice: state.draftDevice ?? createSessionToken(),
                    };
                });
                return revision;
            },
            setToken: (token) => set({ token }),
            setStudySlug: (studySlug) => set({ studySlug }),
            setConsent: (hasConsented) => set({ hasConsented }),
            setStep: (step) =>
                set((state) => ({
                    currentStep: step,
                    maxReachedStep: Math.max(state.maxReachedStep, step),
                })),
            setLanguage: (language) =>
                set((state) => {
                    if (state.language === language) return state;
                    return { language };
                }),
            completeSession: (confirmationCode) => set({ isCompleted: true, confirmationCode }),
            setResumeCode: (resumeCode) => set({ resumeCode }),
            setSaving: (isSaving) => set({ isSaving }),
            setSubmitting: (isSubmitting) => set({ isSubmitting }),
            setPilotMode: (isPilotMode) => set({ isPilotMode }),
            setStudyPassword: (studyPassword) => set({ studyPassword }),
            resetSession: () => {
                resetBaseLocales();
                set({
                    token: null,
                    studySlug: null,
                    hasConsented: false,
                    currentStep: 1,
                    maxReachedStep: 1,
                    language: null,
                    isCompleted: false,
                    confirmationCode: null,
                    resumeCode: null,
                    isSaving: false,
                    isSubmitting: false,
                    // A reset starts the session over; only leavePilot() ends a test.
                    // Read-only: a reset during the leave must not re-arm the tab.
                    isPilotMode: isPilotSession(false),
                    studyPassword: null,
                    draftRevision: 0,
                    draftDevice: null,
                    draftBase: null,
                    draftOwed: false,
                });
            },
        }),
        {
            name: isPilot() ? 'qualis-pilot-session' : 'qualis-session',
            version: 2,
            storage: studyScopedLocalStorage,
            partialize: (state) => {
                // A finished session keeps only what the one-time-submission guard and the
                // confirmation screen need (hasConsented too: without it the consent guard and the
                // one-time-submission guard redirect to each other forever): on a shared device the next participant must not
                // inherit the previous one's token or resume code.
                if (state.isCompleted) {
                    const { studySlug, isCompleted, confirmationCode, language, hasConsented } =
                        state;
                    return { studySlug, isCompleted, confirmationCode, language, hasConsented };
                }
                // Exclude transient flags and the study password from persistence
                const {
                    isSubmitting: _isSubmitting,
                    isSaving: _isSaving,
                    studyPassword: _studyPassword,
                    ...rest
                } = state;
                return rest;
            },
            migrate: (persisted: unknown, version: number) => {
                let state = persisted as Record<string, unknown>;
                if (version < 1) {
                    // v0 → v1: added resumeCode field
                    state = { ...state, resumeCode: null, studySlug: null };
                }
                if (version < 2) {
                    // v1 → v2: added studySlug for per-study session isolation
                    state = { ...state, studySlug: state.studySlug ?? null };
                }
                return state as unknown as SessionState;
            },
        }
    )
);
