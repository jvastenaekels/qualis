import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor } from '@/test-utils/test-utils';
import ParticipantDetailsPage from './ParticipantDetailsPage';

const { mockNavigate, mockInvalidate, mockDiscard, mockRefetch } = vi.hoisted(() => ({
    mockRefetch: vi.fn(),
    mockNavigate: vi.fn(),
    mockInvalidate: vi.fn(),
    mockDiscard: vi.fn(),
}));

vi.mock('react-router-dom', async () => ({
    ...(await vi.importActual<typeof import('react-router-dom')>('react-router-dom')),
    useParams: () => ({ studySlug: 'demo', participantId: '55' }),
    useNavigate: () => mockNavigate,
}));
vi.mock('@/hooks/useAdminContext', () => ({
    useAdminContext: () => ({ project: { slug: 'lab' } }),
}));
vi.mock('@/utils/invalidateStudyData', () => ({ invalidateStudyData: mockInvalidate }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/admin/dashboard/ParticipantDetailContent', () => ({
    ParticipantDetailContent: ({ onToggleDiscard }: { onToggleDiscard: (d: boolean) => void }) => (
        <button type="button" onClick={() => onToggleDiscard(true)}>
            Discard
        </button>
    ),
}));
vi.mock('@/api/generated', () => ({
    useGetStudyApiAdminStudiesSlugGet: () => ({
        data: { slug: 'demo', statements: [], translations: [] },
    }),
    useGetParticipantApiAdminStudiesParticipantsParticipantIdGet: () => ({
        data: { id: 55, code: 'ABCD1234', qsort_entries: [], audio_recordings: [] },
        refetch: mockRefetch,
    }),
    useDiscardParticipantApiAdminStudiesParticipantsParticipantIdDiscardPatch: () => ({
        mutateAsync: mockDiscard,
    }),
    // Sixty participants, oldest first: more than one page of the paginated list.
    useGetStudyDumpApiAdminStudiesSlugDumpGet: () => ({
        data: { participants: Array.from({ length: 60 }, (_, i) => ({ db_id: i + 1 })) },
    }),
}));

describe('ParticipantDetailsPage', () => {
    beforeEach(() => vi.clearAllMocks());

    // The server allows ten dumps a minute: a quick series of discards must not ask
    // for one each time. The other views refresh when they are opened.
    it('marks the other views stale after a discard, and reloads only this person', async () => {
        renderWithProviders(<ParticipantDetailsPage />);

        await userEvent.click(screen.getByRole('button', { name: 'Discard' }));

        await waitFor(() => expect(mockRefetch).toHaveBeenCalledOnce());
        expect(mockInvalidate).toHaveBeenCalledWith(expect.anything(), 'demo', 'none');
        expect(mockDiscard).toHaveBeenCalled();
    });

    it('walks through every participant, not only the first page of fifty', async () => {
        renderWithProviders(<ParticipantDetailsPage />);

        expect(screen.getByText('6 / 60')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: /previous/i }));
        await userEvent.click(screen.getByRole('button', { name: /next/i }));

        expect(mockNavigate.mock.calls).toEqual([
            ['/app/lab/studies/demo/participants/56'],
            ['/app/lab/studies/demo/participants/54'],
        ]);
    });
});
