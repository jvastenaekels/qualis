/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight } from 'lucide-react';
import type React from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { z } from 'zod';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, reportBug } from '../api/client';
import {
    getGetStudyApiStudySlugGetQueryKey,
    useRecordConsentApiStudySlugConsentPost,
} from '../api/generated';
import type { StudyConfig } from '../schemas/study';
import { useConfigStore } from '../store/useConfigStore';
import { useResponseStore } from '../store/useResponseStore';
import { useSessionStore } from '../store/useSessionStore';
import { isPilotSession } from '../utils/pilotMode';
import { isPresortEnabled } from '../utils/studyConfig';
import { createSessionToken, hashConsent } from '../utils/browserCrypto';

const consentSchema = z.object({
    consent: z.boolean().refine((val) => val === true, {
        message: 'You must consent to participate.',
    }),
});

type ConsentForm = z.infer<typeof consentSchema>;

const ConsentPage: React.FC = () => {
    const { slug } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const { t, i18n } = useTranslation();

    const config = useConfigStore((state) => state.config);
    const token = useSessionStore((s) => s.token);
    const hasConsented = useSessionStore((s) => s.hasConsented);
    const isPilotMode = useSessionStore((s) => s.isPilotMode);
    const setConsent = useSessionStore((state) => state.setConsent);
    const setToken = useSessionStore((state) => state.setToken);
    const setStep = useSessionStore((state) => state.setStep);

    const {
        register,
        handleSubmit,
        formState: { errors, isValid, isSubmitting },
    } = useForm<ConsentForm>({
        resolver: zodResolver(consentSchema),
        defaultValues: { consent: hasConsented },
    });

    const { mutateAsync: recordConsentMutation } = useRecordConsentApiStudySlugConsentPost();

    const queryClient = useQueryClient();
    /** Reads the study again after a refusal: if it is no longer open, the layout says so. */
    const closedMeanwhile = async (err: unknown): Promise<boolean> => {
        if (!(err instanceof ApiError) || err.status !== 400) return false;
        const queryKey = getGetStudyApiStudySlugGetQueryKey(slug ?? '');
        await queryClient.invalidateQueries({ queryKey });
        return queryClient
            .getQueriesData<StudyConfig>({ queryKey, type: 'active' })
            .some(([, study]) => study?.state && study.state !== 'active');
    };

    // If no config, redirect home or show loading
    if (!config) return null;

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: P5 — consent recording flow; branching IS the contract: pilot-mode skip → session-token init → consent hash construction → record-consent fetch → block navigation on failure (load-bearing GDPR guarantee — see CLAUDE.md security invariants)
    const onSubmit = async (data: ConsentForm) => {
        if (data.consent) {
            const sessionToken = token || createSessionToken();
            if (!token) {
                // New session — clear any stale response data (e.g. audio recordings from a prior session)
                useResponseStore.getState().resetResponses();
                setToken(sessionToken);
            }
            // Track which study this session belongs to (for cross-study isolation)
            useSessionStore.getState().setStudySlug(slug || '');

            // Record proof of consent in DB (skip in pilot mode — no backend persistence)
            if (!isPilotSession(isPilotMode)) {
                try {
                    const consentText = config.consent?.description || t('consent.default_text');
                    const consentHash = await hashConsent(consentText);

                    const result = await recordConsentMutation({
                        slug: slug || '',
                        data: {
                            study_slug: slug || '',
                            session_token: sessionToken,
                            language_code: i18n.language,
                            consent_hash: consentHash,
                            link_token:
                                new URLSearchParams(window.location.search).get('token') ??
                                undefined,
                            password: useSessionStore.getState().studyPassword ?? undefined,
                        },
                    });

                    // Store the memorable resume code for "Continue Later" feature
                    if (result.resume_code) {
                        useSessionStore.getState().setResumeCode(result.resume_code);
                    }
                } catch (err) {
                    if (await closedMeanwhile(err)) return;
                    console.error('Failed to record consent proof:', err);
                    reportBug(err instanceof Error ? err : new Error(String(err)), {
                        context: 'ConsentPage',
                    });
                    toast.error(
                        t(
                            'consent.record_error',
                            'Your consent could not be saved. Please try again.'
                        )
                    );
                    return; // Block navigation — consent must be recorded
                }
            }

            // Consent recorded successfully — persist local state
            setConsent(true);

            // Determine next step
            let nextStep = 2; // Default to Pre-Sort
            let nextPath = 'presort';

            if (!isPresortEnabled(config)) {
                nextStep = 3;
                nextPath = 'rough-sort';
            }

            setStep(nextStep);
            // The link token has been counted; past consent an expired link would 403 a reload.
            const params = new URLSearchParams(location.search);
            params.delete('token');
            const search = params.toString();
            navigate(`/study/${slug}/${nextPath}${search ? `?${search}` : ''}`);
        }
    };

    return (
        <div className="w-full max-w-2xl min-w-0 mx-auto py-6 sm:py-12 px-4 animate-in fade-in duration-500">
            <div className="mb-8 text-center">
                {/*
                 * `hyphens-auto` plus an anywhere-break: German has no
                 * space to wrap at inside a compound, and this heading is
                 * "Informierte Einwilligung und
                 * Datenverarbeitungsvereinbarung" — measured at 390 px it
                 * ran off the right edge and lost the last two letters
                 * outright, with no ellipsis to admit it. Hyphenation
                 * needs `<html lang>`, which `useStudyLocaleSync` sets;
                 * the break is the fallback for a locale Chromium has no
                 * dictionary for.
                 */}
                <h1 className="text-2xl font-bold text-gray-900 mb-2 hyphens-auto [overflow-wrap:anywhere]">
                    {t('consent.title', 'Informed consent and data processing agreement')}
                </h1>
                <p className="text-gray-600">
                    {t('consent.subtitle', 'Please read the following information carefully.')}
                </p>
            </div>

            <form
                id="consent-form"
                onSubmit={handleSubmit(onSubmit)}
                className="w-full min-w-0 bg-white p-5 sm:p-8 rounded-xl border border-gray-200 shadow-sm space-y-8"
            >
                {/* Consent Description/Legal Text */}
                <div className="prose prose-slate prose-base max-w-none text-slate-800 leading-relaxed">
                    {config.consent?.description ? (
                        <SafeMarkdown>{config.consent.description}</SafeMarkdown>
                    ) : (
                        <SafeMarkdown>{t('consent.default_text')}</SafeMarkdown>
                    )}
                </div>

                <div className="border-t border-gray-100 pt-6">
                    <div
                        className="flex items-start gap-4 p-4 rounded-lg border"
                        style={{
                            backgroundColor:
                                'color-mix(in srgb, var(--brand-accent), transparent 95%)',
                            borderColor: 'color-mix(in srgb, var(--brand-accent), transparent 90%)',
                        }}
                    >
                        <div className="flex h-6 items-center">
                            <input
                                id="consent"
                                type="checkbox"
                                data-testid="consent-checkbox"
                                {...register('consent')}
                                style={
                                    { accentColor: 'var(--brand-accent)' } as React.CSSProperties
                                }
                                className="h-6 w-6 rounded border-gray-300 cursor-pointer"
                            />
                        </div>
                        <div className="text-base">
                            <label
                                htmlFor="consent"
                                className="font-medium text-slate-900 cursor-pointer block"
                            >
                                {t('welcome.consent.label')}
                            </label>
                            {errors.consent && (
                                <p className="text-red-600 mt-2 text-sm">
                                    {t(
                                        'welcome.consent.error',
                                        'Please accept the terms to continue.'
                                    )}
                                </p>
                            )}
                        </div>
                    </div>
                </div>

                <div className="pt-4 flex flex-col sm:flex-row items-center gap-4 justify-center">
                    <button
                        type="submit"
                        data-testid="consent-accept-btn"
                        disabled={!isValid || isSubmitting}
                        style={{ backgroundColor: 'var(--brand-accent)' }}
                        className="w-full sm:w-auto min-w-0 h-auto min-h-12 px-6 sm:px-8 py-3 text-white rounded-md font-bold text-base leading-tight hover:brightness-110 shadow-md flex items-center justify-center gap-2 whitespace-normal text-center disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                    >
                        <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                            {/*
                             * Not `welcome.start` — that is the previous
                             * screen's CTA, and reusing it put "Get started"
                             * on two consecutive screens. This button is an
                             * act of consent and the form under it is a
                             * consent form; the label has to say what the
                             * click means.
                             */}
                            {config.ui_labels?.['welcome.consent.submit'] ||
                                t('welcome.consent.submit', 'I agree — start the study')}
                        </span>
                        <ArrowRight size={18} className="shrink-0" />
                    </button>
                </div>
            </form>
        </div>
    );
};

export default ConsentPage;
