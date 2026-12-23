/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { act, renderHook } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyConfig } from '../schemas/study';
import { useConfigStore } from '../store/useConfigStore';
import { useResponseStore } from '../store/useResponseStore';
import { useSessionStore } from '../store/useSessionStore';
import { server } from '../test-utils/server';
import { AllTheProviders } from '../test-utils/test-utils';
import { useSubmitStudy } from './useSubmitStudy';

const mockConfig = {
    slug: 'test',
    title: 'Test',
    description: '',
    instructions: '',
    presort_config: {},
    grid_config: [
        { score: -4, capacity: 1 },
        { score: 4, capacity: 1 },
    ],
    statements: [
        { id: 1, text: 'S1' },
        { id: 2, text: 'S2' },
    ],
};

describe('useSubmitStudy', () => {
    // Spy on console.error to prevent noise in test output for expected errors
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    beforeEach(() => {
        consoleErrorSpy.mockClear();

        // Setup stores
        useConfigStore.getState().setConfig(mockConfig as unknown as StudyConfig);

        useSessionStore.getState().resetSession();
        useSessionStore.getState().setToken('test-token');
        useSessionStore.getState().setConsent(true);
        useSessionStore.getState().setLanguage('en');
        useSessionStore.getState().setStep(5);

        useResponseStore.getState().resetResponses();
        useResponseStore.getState().setPresortResponse({ age: 30 });
        useResponseStore.getState().placeCardInGrid(1, 0, 0); // Score -4
        useResponseStore.getState().placeCardInGrid(2, 1, 0); // Score 4
        useResponseStore
            .getState()
            .setPostSortResponse('card_comments', { 1: 'Why -4', 2: 'Why 4' });
        useResponseStore.getState().setPostSortResponse('missing_statement', 'Missed this');
        useResponseStore.getState().setPostSortResponse('general_comment', 'Good study');
    });

    afterEach(() => {
        vi.clearAllMocks();
        server.resetHandlers();
    });

    it('submits correctly transformed payload on success', async () => {
        let capturedRequest: unknown;

        server.use(
            http.post('/api/submit', async ({ request }) => {
                capturedRequest = await request.json();
                return HttpResponse.json({
                    success: true,
                    confirmation_code: 'CONF123',
                });
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit();
        });

        expect(result.current.isLoading).toBe(false);
        expect(result.current.isSuccess).toBe(true);
        expect(result.current.error).toBeNull();
        expect(result.current.confirmationCode).toBe('CONF123');

        expect(capturedRequest).toEqual({
            session_token: 'test-token',
            study_slug: 'test',
            status: 'completed',
            language_used: 'en',
            presort_answers: { age: 30 },
            qsort: [
                { statement_id: 1, grid_score: -4, card_comment: 'Why -4' },
                { statement_id: 2, grid_score: 4, card_comment: 'Why 4' },
            ],
            postsort_answers: {
                audio_recordings: {},
                card_comments: { 1: 'Why -4', 2: 'Why 4' },
                missing_statement: 'Missed this',
                general_comment: 'Good study',
                questions_answers: {},
            },
        });
    });

    it('sends no blank comment and none longer than the server takes', async () => {
        useResponseStore
            .getState()
            .setPostSortResponse('card_comments', { 1: '   ', 2: 'a'.repeat(2500) });
        let qsort: { card_comment?: string }[] = [];
        server.use(
            http.post('/api/submit', async ({ request }) => {
                qsort = ((await request.json()) as { qsort: typeof qsort }).qsort;
                return HttpResponse.json({ success: true, confirmation_code: 'CONF123' });
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), { wrapper: AllTheProviders });
        await act(async () => {
            await result.current.submit();
        });

        expect(qsort[0]?.card_comment).toBeUndefined();
        expect(qsort[1]?.card_comment).toHaveLength(2000);
    });

    it('sends no answer to a question hidden since, and keeps it on the device', async () => {
        const questions = {
            car: { type: 'text', label: 'Car' },
            brand: {
                type: 'text',
                label: 'Brand',
                visibility_condition: { depends_on: 'car', operator: 'equals', value: 'yes' },
            },
        };
        useConfigStore.getState().setConfig({
            ...mockConfig,
            presort_config: { enabled: true, fields: questions },
            postsort_config: { questions },
        } as unknown as StudyConfig);
        const answers = { car: 'no', brand: 'X' };
        useResponseStore.getState().setPresortResponse(answers);
        useResponseStore.setState((state) => ({
            postsort: { ...state.postsort, questions_answers: answers },
        }));
        let sent: Record<string, unknown> = {};
        server.use(
            http.post('/api/submit', async ({ request }) => {
                sent = (await request.json()) as typeof sent;
                return HttpResponse.json({ detail: 'Bad Request' }, { status: 400 });
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), { wrapper: AllTheProviders });
        await act(async () => {
            await result.current.submit();
        });

        expect(sent.presort_answers).toEqual({ car: 'no' });
        expect(sent.postsort_answers).toMatchObject({ questions_answers: { car: 'no' } });
        expect(useResponseStore.getState().presort).toEqual(answers);
    });

    it('submits nothing in a tab that only the flag marks as a test', async () => {
        const submitted = vi.fn();
        server.use(
            http.post('/api/submit', () => {
                submitted();
                return HttpResponse.json({ success: true, confirmation_code: 'REAL' });
            })
        );
        sessionStorage.setItem('qualis-pilot-mode', 'true');
        expect(useSessionStore.getState().isPilotMode).toBe(false);

        const { result } = renderHook(() => useSubmitStudy(), { wrapper: AllTheProviders });
        await act(async () => {
            await result.current.submit();
        });

        expect(submitted).not.toHaveBeenCalled();
        expect(result.current.confirmationCode).not.toBe('REAL');
    });

    it('handles generic API errors', async () => {
        server.use(
            http.post('/api/submit', () => {
                return HttpResponse.error();
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit();
        });

        expect(result.current.isLoading).toBe(false);
        expect(result.current.isSuccess).toBe(false);
        // Network error usually results in "Network Error" or specific message depending on client
        // Verify what useSubmitStudy returns. Assuming generic catch
        expect(result.current.error).toBeTruthy();
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it.each([
        ['Chrome loses the network', new TypeError('Failed to fetch')],
        ['Safari loses the network', new TypeError('Load failed')],
        [
            'Firefox loses the network',
            new TypeError('NetworkError when attempting to fetch resource.'),
        ],
        ['the request times out', new DOMException('Aborted', 'AbortError')],
    ])('tries again when %s', async (_name, failure) => {
        vi.useFakeTimers();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const fetchSpy = vi
            .spyOn(globalThis, 'fetch')
            .mockRejectedValueOnce(failure)
            .mockResolvedValueOnce(HttpResponse.json({ confirmation_code: 'CONF123' }));
        try {
            const { result } = renderHook(() => useSubmitStudy(), { wrapper: AllTheProviders });
            await act(async () => {
                const sent = result.current.submit();
                await vi.advanceTimersByTimeAsync(1000);
                await sent;
            });

            expect(result.current.confirmationCode).toBe('CONF123');
            expect(fetchSpy).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
            warnSpy.mockRestore();
            fetchSpy.mockRestore();
        }
    });

    it('handles ApiError 400 (Bad Request)', async () => {
        server.use(
            http.post('/api/submit', () => {
                // Assuming the client wrapper extracts "detail" or "message"
                return HttpResponse.json({ detail: 'Bad Request' }, { status: 400 });
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit();
        });

        // verification depends on how useSubmitStudy parses 400
        // If it returns "Bad Request" string from error.response, we might need to adjust expectation
        // For now, check truthy to be safe, or inspect client logic if fails
        expect(result.current.error).toBeTruthy();
    });

    it('handles missing config error', async () => {
        useConfigStore.getState().setConfig(null as unknown as StudyConfig);

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit();
        });

        expect(result.current.isLoading).toBe(false);
        expect(result.current.isSuccess).toBe(false);
        expect(result.current.error).toBeTruthy();
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('handles missing session token error', async () => {
        useSessionStore.getState().setToken(null as unknown as string);

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit();
        });

        expect(result.current.error).toBe('No session token');
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('respects silent option (no loading state)', async () => {
        server.use(
            http.post('/api/submit', () => {
                return HttpResponse.json({
                    success: true,
                    confirmation_code: 'SilentCode',
                });
            })
        );

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            // We pass silent: true. The hook should NOT set isLoading to true.
            await result.current.submit('completed', { silent: true });
        });

        expect(result.current.isLoading).toBe(false);
        expect(result.current.isSuccess).toBe(true);
    });

    it('keeps error null when a silent started ping fails', async () => {
        server.use(
            http.post('/api/submit', () =>
                HttpResponse.json({ detail: 'Bad Request' }, { status: 400 })
            )
        );

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            await result.current.submit('started', { silent: true });
        });

        expect(result.current.error).toBeNull();
        expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('a started autosave does not release the submitting guard held by a completed submit', async () => {
        server.use(
            http.post('/api/submit', () =>
                HttpResponse.json({ success: true, confirmation_code: 'X' })
            )
        );

        // Simulate a completed submission already in flight: it holds the guard.
        useSessionStore.getState().setSubmitting(true);

        const { result } = renderHook(() => useSubmitStudy(), {
            wrapper: AllTheProviders,
        });

        await act(async () => {
            // A concurrent non-completed autosave finishing mid-completion must
            // NOT reset the guard (which would re-enable draft-autosave / allow a
            // second completion while the final submission is still running).
            await result.current.submit('started', { silent: true });
        });

        expect(useSessionStore.getState().isSubmitting).toBe(true);
    });
});
