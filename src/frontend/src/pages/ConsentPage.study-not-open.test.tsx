import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StudyLayout from '../layouts/StudyLayout';
import { useConfigStore } from '../store/useConfigStore';
import { useSessionStore } from '../store/useSessionStore';
import { server } from '../test-utils/server';
import { renderWithProviders } from '../test-utils/test-utils';
import ConsentPage from './ConsentPage';

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));

/** The page was opened while the study was active; `state` is what the server says since. */
const agree = async (state: string) => {
    let current = 'active';
    server.use(
        http.get('/api/study/demo', () =>
            HttpResponse.json({
                slug: 'demo',
                title: 'Demo',
                state: current,
                language: 'en',
                available_languages: ['en'],
                statements: [],
                grid_config: [],
                presort_config: {},
                postsort_config: {},
            })
        ),
        http.post('/api/study/demo/consent', () => {
            current = state;
            return HttpResponse.json({ code: 'validation_error', message: 'x' }, { status: 400 });
        }),
        http.post('/api/logs', () => HttpResponse.json({}))
    );
    window.history.replaceState({}, '', '/study/demo/consent');
    renderWithProviders(
        <Routes>
            <Route path="/study/:slug" element={<StudyLayout />}>
                <Route path="consent" element={<ConsentPage />} />
            </Route>
        </Routes>,
        { initialEntries: ['/study/demo/consent'] }
    );
    fireEvent.click(await screen.findByTestId('consent-checkbox'));
    const button = screen.getByTestId('consent-accept-btn');
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
};

describe('Consent refused by the server', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        useConfigStore.getState().resetConfig();
        useSessionStore.getState().resetSession();
    });

    it.each([
        ['paused', /paused/i],
        ['closed', /closed|ended/i],
    ])('says that the study is %s', async (state, title) => {
        await agree(state);

        expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
        expect(screen.queryByTestId('consent-accept-btn')).not.toBeInTheDocument();
        expect(toast.error).not.toHaveBeenCalled();
        expect(useSessionStore.getState().hasConsented).toBe(false);
    });

    it('says that it failed when the study is still open', async () => {
        await agree('active');

        await waitFor(() =>
            expect(toast.error).toHaveBeenCalledWith(
                'Your consent could not be saved. Please try again.'
            )
        );
        expect(screen.getByTestId('consent-accept-btn')).toBeInTheDocument();
    });
});
