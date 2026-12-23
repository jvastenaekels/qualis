/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigStore } from '../store/useConfigStore';
import { useResponseStore } from '../store/useResponseStore';
import { useSessionStore } from '../store/useSessionStore';
import { renderWithProviders } from '../test-utils/test-utils';
import PreSortPage from './PreSortPage';

// Mocks
const mockConfig = {
    presort_config: {
        age: { type: 'number', label: 'Age', required: true, min: 18, max: 99 },
        gender: {
            type: 'select',
            label: 'Gender',
            required: true,
            options: ['Male', 'Female'],
        },
        job: { type: 'text', label: 'Job Title', required: false },
        familiarity: {
            type: 'rating',
            label: 'How familiar are you with debates about the bioeconomy?',
            required: false,
            scale_points: 5,
        },
    },
    statements: [],
    title: 'Test Study',
    description: 'Test',
    instructions: 'Test',
};

describe('PreSortPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Setup stores
        useConfigStore
            .getState()
            .setConfig(mockConfig as unknown as import('../schemas/study').StudyConfig);
        useSessionStore.getState().resetSession();
        useSessionStore.getState().setConsent(true);
        useResponseStore.getState().resetResponses();
    });

    /**
     * The defect this guards: `SurveyField` sets `aria-labelledby={`${id}-label`}` on
     * the rating field's radiogroup, and nothing in the tree ever carried that id —
     * `PreSortPage` rendered `<label htmlFor={key}>` with no `id` at all. Verified
     * live before the fix: `document.getElementById('familiarity-label')` → null. A
     * screen-reader user heard "radio group" followed by five unlabelled radios, and
     * never heard the question.
     *
     * It has to be guarded here rather than in the E2E axe pass, and that is a fact
     * about axe's rule set, not an oversight: `aria-input-field-name` covers combobox,
     * listbox, searchbox, slider, spinbutton and textbox, while
     * `aria-toggle-field-name` covers the individual radios — which are named by their
     * wrapping `<label>` and pass. No smoke rule names a `radiogroup`. The E2E spec
     * asserts the field renders, precisely so that clean scan is not mistaken for
     * coverage.
     */
    it('names the rating scale with its question', () => {
        renderWithProviders(<PreSortPage />);

        expect(
            screen.getByRole('radiogroup', {
                name: /how familiar are you with debates about the bioeconomy\?$/i,
            })
        ).toBeInTheDocument();
    });

    it('renders form fields based on config', () => {
        renderWithProviders(<PreSortPage />);

        expect(screen.getByLabelText(/Age/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Gender/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Job Title/)).toBeInTheDocument();
    });

    it('validates required fields', async () => {
        renderWithProviders(<PreSortPage />);

        const button = screen.getByRole('button');
        expect(button).toBeDisabled();

        // Fill only age (valid)
        fireEvent.input(screen.getByLabelText(/Age/), { target: { value: '25' } });
        // Gender is required but empty
        await waitFor(() => expect(button).toBeDisabled());
    });

    it('submits valid form data', async () => {
        renderWithProviders(
            <Routes>
                <Route path="/study/:slug/presort" element={<PreSortPage />} />
                <Route path="/study/:slug/rough-sort" element={<div>Rough Sort Page</div>} />
            </Routes>,
            { initialEntries: ['/study/test/presort'] }
        );

        fireEvent.input(screen.getByLabelText(/Age/), { target: { value: '30' } });
        fireEvent.change(screen.getByLabelText(/Gender/), {
            target: { value: 'Female' },
        });

        const button = screen.getByRole('button');
        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(button);

        // Verify step was set to 3
        await waitFor(() => expect(useSessionStore.getState().currentStep).toBe(3));
    });

    describe('checkbox questions', () => {
        const renderCheckbox = (
            field: { required: boolean; options: string[] },
            stored?: Record<string, unknown>
        ) => {
            useConfigStore.getState().setConfig({
                ...mockConfig,
                presort_config: { topics: { type: 'checkbox', label: 'Topics', ...field } },
            } as unknown as import('../schemas/study').StudyConfig);
            if (stored) {
                useResponseStore.setState({ presort: stored as Record<string, string> });
            }
            renderWithProviders(<PreSortPage />);
        };

        const next = async () => {
            const button = screen.getByRole('button');
            await waitFor(() => expect(button).not.toBeDisabled());
            fireEvent.click(button);
            await waitFor(() => expect(useSessionStore.getState().currentStep).toBe(3));
        };

        it('submits with no box ticked on an optional question', async () => {
            renderCheckbox({ required: false, options: ['a', 'b'] });
            await next();
            expect(useResponseStore.getState().presort).toEqual({ topics: [] });
        });

        it('submits with one box ticked out of two', async () => {
            renderCheckbox({ required: true, options: ['a', 'b'] });
            fireEvent.click(screen.getByLabelText('a'));
            await next();
            expect(useResponseStore.getState().presort).toEqual({ topics: ['a'] });
        });

        it('submits when the question has a single option', async () => {
            renderCheckbox({ required: true, options: ['a'] });
            fireEvent.click(screen.getByLabelText('a'));
            await next();
            expect(useResponseStore.getState().presort).toEqual({ topics: ['a'] });
        });

        it('recovers from a stored false', async () => {
            renderCheckbox({ required: false, options: ['a', 'b'] }, { topics: false });
            await next();
            expect(useResponseStore.getState().presort).toEqual({ topics: [] });
        });
    });

    it('a condition written with the label of an option applies to its answer', async () => {
        const options = [
            { value: 'opt_1', label: { en: 'Yes' } },
            { value: 'opt_2', label: { en: 'No' } },
        ];
        useConfigStore.getState().setConfig({
            ...mockConfig,
            presort_config: {
                car: { type: 'select', label: 'Car', required: true, options },
                brand: {
                    type: 'text',
                    label: 'Brand',
                    required: true,
                    visibility_condition: { depends_on: 'car', operator: 'equals', value: 'Yes' },
                },
            },
        } as unknown as import('../schemas/study').StudyConfig);
        renderWithProviders(<PreSortPage />);
        const next = screen.getByRole('button');

        fireEvent.change(screen.getByLabelText(/Car/), { target: { value: 'opt_1' } });
        // Required and on screen: the participant can see what is missing.
        expect(await screen.findByLabelText(/Brand/)).toBeInTheDocument();
        expect(next).toBeDisabled();

        fireEvent.change(screen.getByLabelText(/Car/), { target: { value: 'opt_2' } });
        await waitFor(() => expect(next).toBeEnabled());
        expect(screen.queryByLabelText(/Brand/)).not.toBeInTheDocument();
    });

    it('persists data when re-navigating', async () => {
        const { unmount } = renderWithProviders(<PreSortPage />);

        fireEvent.input(screen.getByLabelText(/Age/), { target: { value: '45' } });

        // Wait for auto-save to trigger
        await waitFor(() =>
            expect(useResponseStore.getState().presort).toEqual(
                expect.objectContaining({ age: '45' })
            )
        );

        unmount();

        renderWithProviders(<PreSortPage />);

        expect(screen.getByLabelText(/Age/)).toHaveValue(45);
    });
});
