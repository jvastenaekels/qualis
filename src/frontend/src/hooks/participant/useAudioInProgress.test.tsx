import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAudioInProgress } from './useAudioInProgress';

vi.mock('sonner', () => ({ toast: { info: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, d: string) => d }) }));
// The shared test setup replaces useBlocker: this file needs the real one.
vi.mock('react-router-dom', async (importOriginal) => importOriginal());

let audio: ReturnType<typeof useAudioInProgress>;
const LastStep = ({ isUploading }: { isUploading: boolean }) => {
    audio = useAudioInProgress(isUploading);
    return (
        <>
            <p>Last step</p>
            <Link to="/fine-sort">Header step</Link>
            <Link to="?lang=fr">Language</Link>
        </>
    );
};

const open = (isUploading = false) => {
    const router = createMemoryRouter(
        [
            { path: '/fine-sort', element: <p>Sort</p> },
            { path: '/post-sort', element: <LastStep isUploading={isUploading} /> },
        ],
        { initialEntries: ['/fine-sort', '/post-sort'], initialIndex: 1 }
    );
    render(<RouterProvider router={router} />);
    return router;
};

describe('Leaving the page by another way than its buttons', () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([
        ['a step in the header', () => fireEvent.click(screen.getByText('Header step'))],
        [
            'the Back button of the browser',
            (router: ReturnType<typeof open>) => void router.navigate(-1),
        ],
    ])('%s waits until the recording stops', async (_name, leave) => {
        const router = open();
        act(() => audio.onRecordingChange('q1', true));

        await act(async () => leave(router));
        expect(screen.getByText('Last step')).toBeInTheDocument();
        expect(toast.info).toHaveBeenCalledExactlyOnceWith(
            'Stop the recording before you continue.'
        );

        act(() => audio.onRecordingChange('q1', false));
        await act(async () => leave(router));
        expect(screen.getByText('Sort')).toBeInTheDocument();
    });

    it('a step in the header waits for the end of an upload', async () => {
        open(true);
        await act(async () => fireEvent.click(screen.getByText('Header step')));
        expect(screen.getByText('Last step')).toBeInTheDocument();
        expect(toast.info).toHaveBeenCalledWith('Please wait for audio upload to finish.');
    });

    it('changing the language keeps the recorder on the page: it is allowed', async () => {
        const router = open();
        act(() => audio.onRecordingChange('q1', true));
        await act(async () => fireEvent.click(screen.getByText('Language')));
        expect(router.state.location.search).toBe('?lang=fr');
        expect(toast.info).not.toHaveBeenCalled();
    });
});
