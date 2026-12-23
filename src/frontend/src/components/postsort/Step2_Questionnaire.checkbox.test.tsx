import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyConfig } from '@/schemas/study';
import { useConfigStore } from '@/store/useConfigStore';
import { useResponseStore } from '@/store/useResponseStore';
import { renderWithProviders } from '@/test-utils/test-utils';
import { Step2_Questionnaire } from './Step2_Questionnaire';

describe('Step2_Questionnaire checkbox questions', () => {
    const onSubmit = vi.fn();

    beforeEach(() => {
        onSubmit.mockReset();
        useResponseStore.getState().resetResponses();
    });

    const renderWith = (options: string[], required: boolean) => {
        useConfigStore.setState({
            config: {
                statements: [],
                postsort_config: {
                    questions: { topics: { type: 'checkbox', label: 'Topics', required, options } },
                },
            } as unknown as StudyConfig,
        });
        renderWithProviders(
            <Step2_Questionnaire onBack={vi.fn()} onSubmit={onSubmit} isLoading={false} />
        );
    };
    const submit = () =>
        fireEvent.click(screen.getByRole('button', { name: /share my perspective/i }));

    it('submits a single ticked option as a list', async () => {
        renderWith(['a'], true);
        fireEvent.click(screen.getByLabelText('a'));
        submit();

        await waitFor(() => expect(onSubmit).toHaveBeenCalled());
        expect(useResponseStore.getState().postsort.questions_answers).toEqual({ topics: ['a'] });
    });

    it('submits an optional question left empty', async () => {
        renderWith(['a', 'b'], false);
        submit();

        await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    });

    it('opens for a stored session that holds no questionnaire answers', () => {
        useResponseStore.setState({
            postsort: { card_comments: {} } as unknown as ReturnType<
                typeof useResponseStore.getState
            >['postsort'],
        });
        renderWith(['a', 'b'], true);

        expect(screen.getByLabelText('a')).not.toBeChecked();
    });
});
