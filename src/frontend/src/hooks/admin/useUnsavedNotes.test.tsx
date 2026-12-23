import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { useUnsavedNotes } from './useUnsavedNotes';

// The shared setup replaces useBlocker; these tests need the real one.
vi.unmock('react-router-dom');

let notes: ReturnType<typeof useUnsavedNotes>;

function Harness() {
    notes = useUnsavedNotes();
    return <p>{notes.blocker.state}</p>;
}

function renderAt(search: string) {
    const router = createMemoryRouter([{ path: '*', element: <Harness /> }], {
        initialEntries: [`/analysis${search}`],
    });
    render(<RouterProvider router={router} />);
    return router;
}

describe('useUnsavedNotes', () => {
    it('holds back a change of factor until the researcher chooses', async () => {
        const router = renderAt('?runId=1&focus=f1');
        act(() => notes.onUnsavedChange(0, true));

        await act(() => router.navigate('/analysis?runId=1&focus=f2'));
        expect(screen.getByText('blocked')).toBeInTheDocument();
        expect(router.state.location.search).toContain('focus=f1');

        act(() => notes.blocker.reset?.());
        expect(screen.getByText('unblocked')).toBeInTheDocument();
        expect(router.state.location.search).toContain('focus=f1');

        await act(() => router.navigate('/analysis?runId=1&focus=f2'));
        act(() => notes.blocker.proceed?.());
        await waitFor(() => expect(router.state.location.search).toContain('focus=f2'));
    });

    it.each([
        ['another result', '/analysis?runId=2&focus=f1', 'blocked'],
        ['another page', '/data', 'blocked'],
        [
            'a comparison, which keeps the note open',
            '/analysis?runId=1&focus=f1&compareTo=2',
            'unblocked',
        ],
    ])('going to %s', async (_name, target, state) => {
        const router = renderAt('?runId=1&focus=f1');
        act(() => notes.onUnsavedChange(0, true));

        await act(() => router.navigate(target));

        expect(screen.getByText(state)).toBeInTheDocument();
    });

    it('lets go once every note is saved', async () => {
        const router = renderAt('?focus=f1');
        act(() => notes.onUnsavedChange(0, true));
        act(() => notes.onUnsavedChange(1, true));
        act(() => notes.onUnsavedChange(0, false));

        await act(() => router.navigate('/analysis?focus=f2'));
        expect(screen.getByText('blocked')).toBeInTheDocument();
        act(() => notes.blocker.reset?.());

        act(() => notes.onUnsavedChange(1, false));
        await act(() => router.navigate('/analysis?focus=f2'));
        expect(router.state.location.search).toBe('?focus=f2');
    });

    it('makes the browser ask before the tab closes, only with an unsaved note', () => {
        renderAt('');
        const closing = () => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };

        expect(closing()).toBe(false);
        act(() => notes.onUnsavedChange(0, true));
        expect(closing()).toBe(true);
    });
});
