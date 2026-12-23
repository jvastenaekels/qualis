/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigStore } from '../store/useConfigStore';
import { useSessionStore } from '../store/useSessionStore';
import { renderWithProviders } from '../test-utils/test-utils';
import ConsentPage from './ConsentPage';

const { recordConsent } = vi.hoisted(() => ({ recordConsent: vi.fn() }));

vi.mock('../api/generated', () => ({
    getGetStudyApiStudySlugGetQueryKey: (slug: string) => [slug],
    useRecordConsentApiStudySlugConsentPost: () => ({
        mutateAsync: recordConsent,
    }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: {
            language: 'en',
            changeLanguage: vi.fn(),
        },
    }),
    I18nextProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Mocks
const mockConfig = {
    title: 'Test Study',
    slug: 'test-study',
    description: 'Test Description',
    instructions: 'Test Instructions',
    statements: [],
    consent: {
        title: 'Consent Title',
        description: 'Consent Description',
    },
    ui_labels: {
        'welcome.start': 'Start Study',
        'welcome.consent.submit': 'Start Study',
    },
};

// Mock useStudyConfig logic if strictly needed, but we mock the store directly
vi.mock('../hooks/useStudyConfig', () => ({
    useStudyConfig: () => ({ isLoading: false, error: null }),
}));

describe('ConsentPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        recordConsent.mockResolvedValue({});
        // Setup initial state
        useConfigStore
            .getState()
            .setConfig(mockConfig as unknown as import('../schemas/study').StudyConfig);
        useSessionStore.getState().resetSession();
    });

    it('renders consent title and description from config', () => {
        renderWithProviders(<ConsentPage />);
        expect(screen.getByText('consent.title')).toBeInTheDocument();
        // The mock config.consent.description is 'Consent Description'
        // But ReactMarkdown might render it.
        // Wait, does t() apply to config content? No.
        // But config.consent.description IS 'Consent Description'.
        expect(screen.getByText('Consent Description')).toBeInTheDocument();
        // The title "Consent Title" from config.consent.title is no longer used for the checkbox label
        // It might be used elsewhere if we change the H1, but currently H1 is hardcoded/localized.
        // So we expect the generic localized label instead:
        expect(screen.getByText('welcome.consent.label')).toBeInTheDocument();
    });

    it('does not label the consent action with the welcome screen CTA', () => {
        // The two screens are consecutive, so sharing `welcome.start` put the
        // same words on both — and made a researcher's welcome-CTA override
        // silently rename the consent button too.
        useConfigStore.getState().setConfig({
            ...mockConfig,
            ui_labels: { 'welcome.start': 'Start Study' },
        } as unknown as import('../schemas/study').StudyConfig);

        renderWithProviders(<ConsentPage />);

        expect(screen.getByTestId('consent-accept-btn')).toHaveTextContent(
            'welcome.consent.submit'
        );
    });

    it('lets a long compound heading break instead of running off the screen', () => {
        // German: "Informierte Einwilligung und Datenverarbeitungsvereinbarung"
        // has no space to wrap at inside the compound. Measured at 390 px it
        // ran past the right edge and lost its last two letters, with no
        // ellipsis to admit it. jsdom has no layout, so this asserts the rule
        // that prevents it rather than the geometry.
        renderWithProviders(<ConsentPage />);
        const heading = screen.getByRole('heading', { level: 1 });
        expect(heading.className).toContain('hyphens-auto');
        expect(heading.className).toContain('[overflow-wrap:anywhere]');
    });

    it('validates consent checkbox', async () => {
        renderWithProviders(<ConsentPage />);

        const button = screen.getByRole('button', { name: /Start Study/i });

        // Button might be disabled or enabled depending on form state,
        // but let's try to submit without checking
        fireEvent.click(button);

        // Ideally checking the box enables the flow
        const checkbox = screen.getByRole('checkbox');
        expect(checkbox).not.toBeChecked();

        // If the button is disabled initially (isValid is false)
        expect(button).toBeDisabled();

        fireEvent.click(checkbox);

        await waitFor(() => {
            expect(button).not.toBeDisabled();
        });
    });

    it('submits consent and navigates to presort', async () => {
        // We can't easily mock useNavigate inside MemoryRouter without a wrapper or library approach,
        // but we can check if the route changed by rendering the target route.

        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
                <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent'] }
        );

        const checkbox = screen.getByRole('checkbox');
        fireEvent.click(checkbox);

        const button = screen.getByRole('button', { name: /Start Study/i });

        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(button);

        await waitFor(() => {
            expect(useSessionStore.getState().hasConsented).toBe(true);
            expect(screen.getByText('Presort Page')).toBeInTheDocument();
        });
    });

    it('sends one request on a double click', async () => {
        // The second one would find the place of a one-place link already taken.
        recordConsent.mockReturnValue(new Promise(() => {}));
        renderWithProviders(<ConsentPage />);
        fireEvent.click(screen.getByRole('checkbox'));
        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).toBeEnabled());

        fireEvent.click(button);
        await waitFor(() => expect(recordConsent).toHaveBeenCalled());
        fireEvent.click(button);

        await waitFor(() => expect(button).toBeDisabled());
        expect(recordConsent).toHaveBeenCalledTimes(1);
    });

    it('records no consent in a tab that only the flag marks as a test', async () => {
        sessionStorage.setItem('qualis-pilot-mode', 'true');
        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
                <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent'] }
        );

        fireEvent.click(screen.getByRole('checkbox'));
        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        expect(await screen.findByText('Presort Page')).toBeInTheDocument();
        expect(recordConsent).not.toHaveBeenCalled();
        sessionStorage.removeItem('qualis-pilot-mode');
    });

    it('sends the recruitment token from the URL with the consent', async () => {
        window.history.pushState({}, '', '/study/test-study/consent?token=abc');
        try {
            renderWithProviders(
                <Routes>
                    <Route path="/study/:slug/consent" element={<ConsentPage />} />
                    <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
                </Routes>,
                { initialEntries: ['/study/test-study/consent?token=abc'] }
            );
            fireEvent.click(screen.getByRole('checkbox'));
            const button = screen.getByRole('button', { name: /Start Study/i });
            await waitFor(() => expect(button).not.toBeDisabled());
            fireEvent.click(button);

            await waitFor(() => expect(recordConsent).toHaveBeenCalled());
            expect(recordConsent.mock.calls[0][0].data.link_token).toBe('abc');
        } finally {
            window.history.pushState({}, '', '/');
        }
    });

    it('drops the link token from the URL after consent, keeping the other params', async () => {
        // An expired link would otherwise lock out a consented participant who reloads later.
        const SearchProbe = () => <div data-testid="next-search">{useLocation().search}</div>;
        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
                <Route path="/study/:slug/presort" element={<SearchProbe />} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent?token=abc&lang=fr'] }
        );
        fireEvent.click(screen.getByRole('checkbox'));
        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        const search = new URLSearchParams(
            (await screen.findByTestId('next-search')).textContent ?? ''
        );
        expect(search.get('lang')).toBe('fr');
        expect(search.has('token')).toBe(false);
    });

    it('sends the unlocked study password with the consent', async () => {
        useSessionStore.getState().setStudyPassword('hunter2');
        renderWithProviders(<ConsentPage />);
        fireEvent.click(screen.getByRole('checkbox'));
        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        await waitFor(() => expect(recordConsent).toHaveBeenCalled());
        expect(recordConsent.mock.calls[0][0].data.password).toBe('hunter2');
    });

    it('never persists the study password and clears it on reset', () => {
        useSessionStore.getState().setStudyPassword('hunter2');
        expect(localStorage.getItem('qualis-session') ?? '').not.toContain('hunter2');
        useSessionStore.getState().resetSession();
        expect(useSessionStore.getState().studyPassword).toBeNull();
    });

    it('starts a study when randomUUID is unavailable on an insecure HTTP origin', async () => {
        const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
        Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });

        try {
            renderWithProviders(
                <Routes>
                    <Route path="/study/:slug/consent" element={<ConsentPage />} />
                    <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
                </Routes>,
                { initialEntries: ['/study/test-study/consent'] }
            );

            fireEvent.click(screen.getByRole('checkbox'));
            const button = screen.getByRole('button', { name: /Start Study/i });
            await waitFor(() => expect(button).toBeEnabled());
            fireEvent.click(button);

            await waitFor(() => expect(screen.getByText('Presort Page')).toBeInTheDocument());
            expect(useSessionStore.getState().token).toMatch(
                /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
            );
        } finally {
            if (descriptor) Object.defineProperty(crypto, 'randomUUID', descriptor);
        }
    });

    it('starts a study when subtle crypto is unavailable on an insecure HTTP origin', async () => {
        const descriptor = Object.getOwnPropertyDescriptor(crypto, 'subtle');
        Object.defineProperty(crypto, 'subtle', { configurable: true, value: undefined });

        try {
            renderWithProviders(
                <Routes>
                    <Route path="/study/:slug/consent" element={<ConsentPage />} />
                    <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
                </Routes>,
                { initialEntries: ['/study/test-study/consent'] }
            );

            fireEvent.click(screen.getByRole('checkbox'));
            const button = screen.getByRole('button', { name: /Start Study/i });
            await waitFor(() => expect(button).toBeEnabled());
            fireEvent.click(button);

            await waitFor(() => expect(screen.getByText('Presort Page')).toBeInTheDocument());
        } finally {
            if (descriptor) Object.defineProperty(crypto, 'subtle', descriptor);
        }
    });

    it('persists consent state after form submission', async () => {
        const { unmount } = renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
                <Route path="/study/:slug/presort" element={<div>Presort Page</div>} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent'] }
        );

        const checkbox = screen.getByRole('checkbox');
        fireEvent.click(checkbox);

        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        await waitFor(() => expect(useSessionStore.getState().hasConsented).toBe(true));

        unmount();

        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent'] }
        );

        const newCheckbox = screen.getByRole('checkbox');
        expect(newCheckbox).toBeChecked();
    });

    it('falls back to UI defaults when config consent is missing', () => {
        // Clear config consent
        const configWithoutConsent = { ...mockConfig, consent: null };
        act(() => {
            useConfigStore
                .getState()
                .setConfig(
                    configWithoutConsent as unknown as import('../schemas/study').StudyConfig
                );
        });

        renderWithProviders(<ConsentPage />);

        // Should use defaults from i18n
        // Note: our mock i18n returns the default value if provided, or the key
        expect(screen.getByText('welcome.consent.label')).toBeInTheDocument();
        expect(screen.getByText('consent.default_text')).toBeInTheDocument(); // Key fallback from mock
    });

    it('navigates to rough-sort if presort is disabled', async () => {
        // Mock config with disabled presort
        const configDisabledPresort = {
            ...mockConfig,
            presort_config: { enabled: false, fields: {} },
        };

        act(() => {
            useConfigStore
                .getState()
                .setConfig(
                    configDisabledPresort as unknown as import('../schemas/study').StudyConfig
                );
            useSessionStore.getState().resetSession();
        });

        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/consent" element={<ConsentPage />} />
                <Route path="/study/:slug/rough-sort" element={<div>Rough Sort Page</div>} />
            </Routes>,
            { initialEntries: ['/study/test-study/consent'] }
        );

        const checkbox = screen.getByRole('checkbox');
        fireEvent.click(checkbox);

        const button = screen.getByRole('button', { name: /Start Study/i });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        await waitFor(() => {
            expect(useSessionStore.getState().hasConsented).toBe(true);
            expect(screen.getByText('Rough Sort Page')).toBeInTheDocument();
        });
    });
});
