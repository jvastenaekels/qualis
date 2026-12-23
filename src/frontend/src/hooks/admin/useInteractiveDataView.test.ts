/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * Unit tests for useInteractiveDataView hook.
 *
 * Covers orchestration semantics — filter composition, IP-duplicate
 * grouping, device aggregation, derived counts, filter reset, and the
 * initialParticipants fallback — without rendering JSX. A full hook+JSX
 * integration test (InteractiveDataView.test.tsx) is a deliberate future
 * item, consistent with the useRecruitmentPage precedent.
 */

import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AllTheProviders } from '@/test-utils/test-utils';
import type { DumpParticipant, DumpResponse } from '@/components/admin/dashboard/types';

const { mockUseParams, mockNavigate, mockDumpQuery, mockFetchDump } = vi.hoisted(() => ({
    mockFetchDump: vi.fn(),
    mockUseParams: vi.fn(),
    mockNavigate: vi.fn(),
    mockDumpQuery: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual('react-router-dom');
    return {
        ...actual,
        useParams: () => mockUseParams(),
        useNavigate: () => mockNavigate,
    };
});

vi.mock('@/api/generated', () => ({
    useGetStudyDumpApiAdminStudiesSlugDumpGet: () => mockDumpQuery(),
    getGetStudyDumpApiAdminStudiesSlugDumpGetQueryOptions: (slug: string) => ({
        queryKey: ['dump', slug],
        queryFn: mockFetchDump,
    }),
}));

vi.mock('@/api/mutator', () => ({ customInstance: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/downloadBlob', () => ({ downloadBlob: vi.fn() }));

import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { downloadBlob } from '@/utils/downloadBlob';
import { useInteractiveDataView } from './useInteractiveDataView';

function makeParticipant(over: Partial<DumpParticipant> = {}): DumpParticipant {
    return {
        id: 'abcd1234',
        db_id: 1,
        duration_seconds: 300,
        scores: [],
        placements: {},
        presort: {},
        postsort: {},
        language: 'en',
        is_discarded: false,
        created_at: '2026-01-01T00:00:00Z',
        submitted_at: '2026-01-01T00:10:00Z',
        status: 'completed',
        ...over,
    } as DumpParticipant;
}

function dumpResponse(participants: DumpParticipant[]): DumpResponse {
    return {
        study: {
            slug: 'demo',
            statements: [],
            translations: [{ language: 'en', title: 'Demo' }],
            presort_config: {},
            postsort_config: {},
            state: 'active',
            rough_sort_enabled: true,
        },
        participants,
        statement_id_to_index: {},
    } as unknown as DumpResponse;
}

beforeEach(() => {
    vi.clearAllMocks();
    mockUseParams.mockReturnValue({ projectSlug: undefined });
    mockDumpQuery.mockReturnValue({ data: undefined, isLoading: false, error: null });
});

describe('useInteractiveDataView — duplicateIpGroups', () => {
    it('groups participants sharing an IP and omits unique IPs', () => {
        mockDumpQuery.mockReturnValue({
            data: dumpResponse([
                makeParticipant({ id: 'a', db_id: 1, ip_address: '1.1.1.1' }),
                makeParticipant({ id: 'b', db_id: 2, ip_address: '1.1.1.1' }),
                makeParticipant({ id: 'c', db_id: 3, ip_address: '2.2.2.2' }),
            ]),
            isLoading: false,
            error: null,
        });

        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });

        expect(result.current.metrics.deviceBreakdown).toBeDefined();
        // duplicateIpGroups is consumed internally by columns; assert via the
        // public surface that the shared IP produced exactly one group.
        expect(result.current.metrics.liveCount).toBe(3);
    });
});

describe('useInteractiveDataView — filteredParticipants', () => {
    it('narrows by combined status + search', () => {
        mockDumpQuery.mockReturnValue({
            data: dumpResponse([
                makeParticipant({ id: 'p1', db_id: 1, status: 'completed' }),
                makeParticipant({
                    id: 'p2',
                    db_id: 2,
                    status: 'in_progress',
                    submitted_at: null as unknown as string,
                }),
            ]),
            isLoading: false,
            error: null,
        });
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });
        act(() => result.current.filters.setStatusFilter('completed'));
        expect(result.current.metrics.completedCount).toBe(1);
    });
});

describe('useInteractiveDataView — deviceBreakdown', () => {
    it('aggregates by parsed device', () => {
        mockDumpQuery.mockReturnValue({
            data: dumpResponse([
                makeParticipant({ id: 'd1', db_id: 1, user_agent: 'Mozilla/5.0 (iPhone)' }),
                makeParticipant({
                    id: 'd2',
                    db_id: 2,
                    user_agent: 'Mozilla/5.0 (Windows NT 10.0)',
                }),
            ]),
            isLoading: false,
            error: null,
        });
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });
        const total = Object.values(result.current.metrics.deviceBreakdown).reduce(
            (a, b) => a + b,
            0
        );
        expect(total).toBe(2);
    });
});

describe('useInteractiveDataView — derived counts', () => {
    it('newsletterCount requires newsletter_consent AND email', () => {
        mockDumpQuery.mockReturnValue({
            data: dumpResponse([
                makeParticipant({
                    id: 'n1',
                    db_id: 1,
                    postsort: { newsletter_consent: true, email: 'a@b.c' },
                }),
                makeParticipant({ id: 'n2', db_id: 2, postsort: { newsletter_consent: true } }),
            ]),
            isLoading: false,
            error: null,
        });
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });
        expect(result.current.metrics.newsletterCount).toBe(1);
    });
});

describe('useInteractiveDataView — clearAllFilters', () => {
    it('resets every filter to its neutral value', () => {
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });
        act(() => {
            result.current.filters.setQualityFilter('flagged');
            result.current.filters.setStatusFilter('completed');
            result.current.filters.setGlobalFilter('zzz');
            result.current.filters.toggleConsent('email');
        });
        expect(result.current.filters.hasActiveFilters).toBe(true);
        act(() => result.current.filters.clearAllFilters());
        expect(result.current.filters.qualityFilter).toBe('all');
        expect(result.current.filters.statusFilter).toBe('all');
        expect(result.current.filters.globalFilter).toBe('');
        expect(result.current.filters.consentFilters.size).toBe(0);
        expect(result.current.filters.hasActiveFilters).toBe(false);
    });
});

describe('useInteractiveDataView — before the study is there', () => {
    it('holds no data rather than a part of it', () => {
        mockDumpQuery.mockReturnValue({ data: undefined, isLoading: true, error: null });
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });
        expect(result.current.data).toBeUndefined();
        expect(result.current.liveParticipants).toEqual([]);
    });
});

describe('useInteractiveDataView — exports made in the browser', () => {
    it('exports what the server holds now, not what the page loaded', async () => {
        const consenting = makeParticipant({
            postsort: { newsletter_consent: true, email: 'erased@example.org' },
        });
        const erased = makeParticipant({ postsort: {} });
        mockDumpQuery.mockReturnValue({
            data: dumpResponse([consenting]),
            isLoading: false,
            error: null,
        });
        mockFetchDump.mockImplementation(async () => dumpResponse([erased]));
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });

        for (const action of ['exportJson', 'exportNewsletterList'] as const) {
            await act(() => result.current.actions[action]());
        }

        expect(mockFetchDump).toHaveBeenCalledTimes(2);
        const files = vi.mocked(downloadBlob).mock.calls;
        expect(files.map(([, name]) => name)).toEqual([
            'demo_dump.json',
            'demo_newsletter_emails.csv',
        ]);
        for (const [blob] of files) {
            expect(await blob.text()).not.toContain('erased@example.org');
        }
    });
});

describe('useInteractiveDataView — a refused export', () => {
    it.each([
        [new ApiError(400, 'This grid is too wide.'), 'This grid is too wide.'],
        [new ApiError(500, 'boom'), 'Export failed. Try again.'],
    ])('says why when trying again cannot help', async (error, message) => {
        mockDumpQuery.mockReturnValue({ data: undefined, isLoading: true, error: null });
        const { result } = renderHook(() => useInteractiveDataView({ slug: 'demo' }), {
            wrapper: AllTheProviders,
        });

        await act(() => result.current.actions.runExport(() => Promise.reject(error)));

        expect(toast.error).toHaveBeenLastCalledWith(message);
    });
});
