/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { fireEvent, renderWithProviders, screen, waitFor, within } from '@/test-utils/test-utils';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import DataPrivacyPage from './DataPrivacyPage';
import type { DataInventory } from '@/api/model';

// Mock sonner
vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn() },
}));

// Hoisted mocks
const { mockInventoryHook, mockAnonymiseMutation, mockPreviewHook, mockInvalidate } = vi.hoisted(
    () => ({
        mockInvalidate: vi.fn(),
        mockInventoryHook: vi.fn(),
        mockAnonymiseMutation: vi.fn(),
        mockPreviewHook: vi.fn(),
    })
);

vi.mock('@/api/generated', () => ({
    useGetDataInventoryApiAdminStudiesSlugDataInventoryGet: mockInventoryHook,
    useBulkAnonymiseOldParticipantsApiAdminStudiesSlugAnonymiseBulkPost: mockAnonymiseMutation,
    usePreviewAnonymiseCandidatesApiAdminStudiesSlugAnonymisePreviewGet: mockPreviewHook,
}));
vi.mock('@/utils/invalidateStudyData', () => ({ invalidateStudyData: mockInvalidate }));

// Mock react-router-dom to provide params
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useParams: () => ({ studySlug: 'test-study', projectSlug: 'test-project' }),
    };
});

// Mock useAdminContext: provides the study (with translations) consumed by
// ConsentSummaryCard. Default returns a study with no consent text — tests
// that need consent content can override via the imported mock.
vi.mock('@/hooks/useAdminContext', () => ({
    useAdminContext: () => ({
        project: undefined,
        study: { translations: [] },
    }),
}));

const mockInventory: DataInventory = {
    study_slug: 'test-study',
    generated_at: new Date().toISOString(),
    participants: {
        total: 50,
        started: 10,
        completed: 30,
        discarded: 8,
        anonymised: 5,
    },
    audio: {
        count: 12,
        total_bytes: 25_165_824,
        total_mb: 24.0,
    },
    timeline: {
        first_submission_at: '2023-01-15T10:00:00Z',
        last_submission_at: '2024-06-20T14:30:00Z',
        last_anonymisation_at: '2024-03-01T08:00:00Z',
        completed_older_than_1y: 18,
        completed_older_than_2y: 7,
    },
    locales: { en: 25, fr: 15, fi: 10 },
};

describe('DataPrivacyPage', () => {
    beforeEach(() => {
        mockInventoryHook.mockReset();
        mockAnonymiseMutation.mockReset();
        mockPreviewHook.mockReset();
        // Default: preview returns 0 candidates and is not fetching.
        // Individual tests override when they need a specific count.
        mockPreviewHook.mockReturnValue({
            data: { candidates: 0, cutoff: new Date().toISOString() },
            isFetching: false,
        });
    });

    it('renders inventory data when API resolves', () => {
        mockInventoryHook.mockReturnValue({
            data: mockInventory,
            isLoading: false,
            error: null,
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });

        renderWithProviders(<DataPrivacyPage />);

        // Page header
        expect(screen.getByText('Data privacy')).toBeInTheDocument();

        // Consent summary card is always present at the top
        expect(screen.getByText('Consent form')).toBeInTheDocument();

        // Participant stats (Total stat removed in text-trim wave; Started/Completed/Discarded/Anonymised remain)
        expect(screen.getByText('30')).toBeInTheDocument(); // completed
        expect(screen.getByText('5')).toBeInTheDocument(); // anonymised

        // Older-than hints (18 also appears in the preview section, use getAllByText)
        expect(screen.getAllByText('18').length).toBeGreaterThanOrEqual(1); // completed_older_than_1y
        expect(screen.getByText('7')).toBeInTheDocument(); // completed_older_than_2y

        // Audio storage
        expect(screen.getByText('12')).toBeInTheDocument(); // recording count
        expect(screen.getByText('24.00 MB')).toBeInTheDocument();

        // Locale breakdown (DOM text is lowercase; CSS uppercase is visual only)
        expect(screen.getByText('en')).toBeInTheDocument();
        expect(screen.getByText('fr')).toBeInTheDocument();
        expect(screen.getByText('fi')).toBeInTheDocument();

        // Timeline dates — format varies by locale but must include the year
        expect(screen.getByText(/2023/)).toBeInTheDocument();
    });

    it('shows loading skeleton while data is loading', () => {
        mockInventoryHook.mockReturnValue({
            data: undefined,
            isLoading: true,
            error: null,
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });

        renderWithProviders(<DataPrivacyPage />);

        // Header is still shown
        expect(screen.getByText('Data privacy')).toBeInTheDocument();
        // Stats table should not be there
        expect(screen.queryByText('Participants snapshot')).not.toBeInTheDocument();
    });

    it('shows error state when API fails', () => {
        mockInventoryHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            error: new Error('Network error'),
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });

        renderWithProviders(<DataPrivacyPage />);

        expect(screen.getByText(/failed to load data inventory/i)).toBeInTheDocument();
    });

    it('bulk anonymise opens confirmation dialog and calls API on confirm', async () => {
        const mutateMock = vi.fn();

        mockInventoryHook.mockReturnValue({
            data: mockInventory,
            isLoading: false,
            error: null,
        });
        // Server-side preview returns 18 — exact count, not the year-bucketed
        // estimate the old UI computed locally from inventory.timeline.
        mockPreviewHook.mockReturnValue({
            data: { candidates: 18, cutoff: new Date().toISOString() },
            isFetching: false,
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: mutateMock,
            isPending: false,
        });

        const user = userEvent.setup();
        renderWithProviders(<DataPrivacyPage />);

        // The anonymise button should be enabled (18 candidates for 1-year cutoff default)
        const anonymiseBtn = screen.getByRole('button', {
            name: /^anonymise$/i,
        });
        expect(anonymiseBtn).not.toBeDisabled();

        // Click it → confirmation dialog opens
        await user.click(anonymiseBtn);

        const dialog = await screen.findByRole('alertdialog');
        expect(dialog).toBeInTheDocument();
        expect(screen.getByText(/anonymise participant data/i)).toBeInTheDocument();
        expect(screen.getByText(/18 completed participant/i)).toBeInTheDocument();
        expect(screen.getByText(/q-sort rankings are kept/i)).toBeInTheDocument();
        expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();

        // Confirm
        const confirmBtn = screen.getByRole('button', { name: /yes, anonymise/i });
        await user.click(confirmBtn);

        await waitFor(() => {
            expect(mutateMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    slug: 'test-study',
                    data: expect.objectContaining({
                        submitted_before: expect.any(String),
                    }),
                })
            );
        });
    });

    describe('cutoff date', () => {
        const mutate = vi.fn();
        const lastPreview = () =>
            mockPreviewHook.mock.lastCall as [
                string,
                { cutoff: string },
                { query: { enabled: boolean } },
            ];

        beforeEach(() => {
            mutate.mockReset();
            mockInventoryHook.mockReturnValue({
                data: mockInventory,
                isLoading: false,
                error: null,
            });
            mockAnonymiseMutation.mockReturnValue({ mutate, isPending: false });
            mockPreviewHook.mockReturnValue({ data: { candidates: 3 }, isFetching: false });
            renderWithProviders(<DataPrivacyPage />);
        });

        it('sends the start of the chosen day, so that day itself is kept', async () => {
            const startOfDay = new Date('2026-06-01T00:00:00').toISOString();
            fireEvent.change(screen.getByLabelText(/cutoff date/i), {
                target: { value: '2026-06-01' },
            });
            expect(lastPreview()[1]).toEqual({ cutoff: startOfDay });

            const user = userEvent.setup();
            await user.click(screen.getByRole('button', { name: /^anonymise$/i }));
            const dialog = await screen.findByRole('alertdialog');
            await user.click(within(dialog).getByRole('button', { name: /anonymise/i }));

            expect(mutate).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({ submitted_before: startOfDay }),
                })
            );
        });

        it('survives an emptied field', () => {
            fireEvent.change(screen.getByLabelText(/cutoff date/i), { target: { value: '' } });

            expect(lastPreview()[2].query.enabled).toBe(false);
            expect(screen.getByRole('button', { name: /^anonymise$/i })).toBeDisabled();
        });
    });

    it('renders empty-state contract instead of inventory cards when no participants', () => {
        const emptyInventory: DataInventory = {
            ...mockInventory,
            participants: {
                total: 0,
                started: 0,
                completed: 0,
                discarded: 0,
                anonymised: 0,
            },
            audio: { count: 0, total_bytes: 0, total_mb: 0 },
            timeline: {
                first_submission_at: null,
                last_submission_at: null,
                last_anonymisation_at: null,
                completed_older_than_1y: 0,
                completed_older_than_2y: 0,
            },
            locales: {},
        };
        mockInventoryHook.mockReturnValue({
            data: emptyInventory,
            isLoading: false,
            error: null,
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });

        renderWithProviders(<DataPrivacyPage />);

        // Empty-state contract is shown
        expect(screen.getByText(/No participant data yet/i)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /open study overview/i })).toBeInTheDocument();

        // Consent summary card is still shown — it's design-time content,
        // visible even before the first participant submits.
        expect(screen.getByText('Consent form')).toBeInTheDocument();

        // Inventory chrome is NOT shown
        expect(screen.queryByText('Participants snapshot')).not.toBeInTheDocument();
        expect(screen.queryByText('Bulk anonymisation')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^anonymise$/i })).not.toBeInTheDocument();
    });
});

describe('DataPrivacyPage — stat tiles (Task 6.3)', () => {
    beforeEach(() => {
        mockInventoryHook.mockReset();
        mockAnonymiseMutation.mockReset();
        mockPreviewHook.mockReset();
        mockPreviewHook.mockReturnValue({
            data: { candidates: 0, cutoff: new Date().toISOString() },
            isFetching: false,
        });
        mockInventoryHook.mockReturnValue({
            data: mockInventory,
            isLoading: false,
            error: null,
        });
        mockAnonymiseMutation.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });
    });

    it('lays the four participant tiles on one row at desktop width', () => {
        renderWithProviders(<DataPrivacyPage />);
        // lg (1024px), not sm (640px): verified live that sm:grid-cols-4
        // squeezes each tile to ~100px once the admin sidebar's fixed width
        // is subtracted from a 640-900px viewport, which is too narrow for
        // an icon + label to render legibly — the same "one row on desktop"
        // pattern StudyOverviewPage/InteractiveDataView already use lg: for.
        // Below lg, grid-cols-2 still avoids the orphan bug (a full 2x2
        // grid has no leftover cell, unlike the old sm:grid-cols-3).
        expect(screen.getByTestId('participants-snapshot')).toHaveClass('lg:grid-cols-4');
    });

    it('does not colour a zero differently from its neighbours', () => {
        renderWithProviders(<DataPrivacyPage />);
        const values = screen.getAllByTestId('stat-value');
        // Started/Completed/Discarded/Anonymised + Recordings/Total size —
        // all six tiles on this page render through the same Stat component.
        expect(values.length).toBeGreaterThanOrEqual(4);
        const colours = values.map((v) => v.className.match(/text-\w+-\d+/)?.[0]);
        // Asserting the actual colour, not just Set-size uniqueness: a Set
        // of extracted colours is satisfiable by *removing* the colour
        // class from every tile too (every entry becomes `undefined`, still
        // one distinct value) — that would pass without a single tile
        // actually being coloured text-slate-900.
        for (const colour of colours) {
            expect(colour).toBe('text-slate-900');
        }
    });

    it('gives the audio-storage tiles the same grid treatment as the participants snapshot', () => {
        renderWithProviders(<DataPrivacyPage />);
        const snapshot = screen.getByTestId('participants-snapshot');
        const audio = screen.getByTestId('audio-storage-snapshot');
        // Same column classes at both breakpoints -> tiles render at the
        // same width in both cards, instead of two tiles stretching across
        // a 2-column row while four tiles above share a 4-column row.
        expect(audio.className).toBe(snapshot.className);
    });

    it('refreshes every view of the study once participants are anonymised', () => {
        mockInventoryHook.mockReturnValue({ data: mockInventory, isLoading: false, error: null });
        mockAnonymiseMutation.mockReturnValue({ mutate: vi.fn(), isPending: false });
        renderWithProviders(<DataPrivacyPage />);

        mockAnonymiseMutation.mock.lastCall?.[0].mutation.onSuccess({
            anonymised: 2,
            skipped_already_anonymous: 0,
        });

        expect(mockInvalidate).toHaveBeenCalledWith(expect.anything(), 'test-study');
    });
});
