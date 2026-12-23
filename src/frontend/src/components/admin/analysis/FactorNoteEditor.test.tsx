import { renderWithProviders, screen, fireEvent, waitFor, act } from '@/test-utils/test-utils';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { createRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FactorNoteEditor, type FactorNoteEditorHandle } from './FactorNoteEditor';

const { mockMutate, mockUpdateHook } = vi.hoisted(() => ({
    mockMutate: vi.fn(),
    mockUpdateHook: vi.fn(),
}));

vi.mock('@/api/generated', () => ({
    useUpdateAnalysisRunApiAdminStudiesSlugAnalysisRunsRunIdPatch: mockUpdateHook,
    getListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGetQueryKey: vi.fn(() => [
        '/api/admin/studies/demo/analysis/runs',
    ]),
    getGetAnalysisRunApiAdminStudiesSlugAnalysisRunsRunIdGetQueryKey: (
        slug: string,
        id: number
    ) => [`/api/admin/studies/${slug}/analysis/runs/${id}`],
}));

describe('FactorNoteEditor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockUpdateHook.mockReturnValue({
            mutate: mockMutate,
            isPending: false,
        });
    });

    it('shows the empty hint when no narrative exists', () => {
        renderWithProviders(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="" />
        );
        expect(
            screen.getByText(/Add an interpretive narrative for this factor/i)
        ).toBeInTheDocument();
    });

    it('renders the existing narrative as a clickable preview', () => {
        renderWithProviders(
            <FactorNoteEditor
                slug="demo"
                runId={42}
                factorIndex={1}
                currentNote="Technocratic-ecological discourse"
            />
        );
        expect(screen.getByText(/Technocratic-ecological discourse/i)).toBeInTheDocument();
    });

    it('switches to edit mode when the preview is clicked, and PATCHes on save with the right key', async () => {
        renderWithProviders(
            <FactorNoteEditor slug="demo" runId={42} factorIndex={2} currentNote="initial" />
        );

        const preview = screen.getByLabelText(/Edit factor 3 narrative/i);
        fireEvent.click(preview);

        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: 'updated narrative' } });

        const save = screen.getByLabelText(/Save factor narrative/i);
        fireEvent.click(save);

        await waitFor(() => {
            expect(mockMutate).toHaveBeenCalledTimes(1);
        });
        const [args] = mockMutate.mock.calls[0];
        expect(args).toEqual({
            slug: 'demo',
            runId: 42,
            data: { factor_notes: { '3': 'updated narrative' } },
        });
    });

    it('disables save when the draft exceeds 4000 characters', () => {
        renderWithProviders(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="x" />
        );

        fireEvent.click(screen.getByLabelText(/Edit factor 1 narrative/i));

        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: 'x'.repeat(4001) } });

        const save = screen.getByLabelText(/Save factor narrative/i);
        expect(save).toBeDisabled();
    });

    it('cancels editing without firing the mutation', () => {
        renderWithProviders(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="initial" />
        );

        fireEvent.click(screen.getByLabelText(/Edit factor 1 narrative/i));
        const textarea = screen.getByRole('textbox');
        fireEvent.change(textarea, { target: { value: 'changed' } });

        fireEvent.click(screen.getByLabelText(/Cancel editing/i));
        expect(mockMutate).not.toHaveBeenCalled();
    });

    it('resets the draft when currentNote changes (e.g. after switching runs)', () => {
        const { rerender } = renderWithProviders(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="A" />
        );
        expect(screen.getByText('A')).toBeInTheDocument();

        rerender(<FactorNoteEditor slug="demo" runId={2} factorIndex={0} currentNote="B" />);
        expect(screen.getByText('B')).toBeInTheDocument();
        expect(screen.queryByText('A')).not.toBeInTheDocument();
    });

    it('writes a saved note into the result on screen, which the page and the export read', () => {
        const queryClient = new QueryClient();
        const runKey = ['/api/admin/studies/demo/analysis/runs/42'];
        queryClient.setQueryData(runKey, { id: 42, result: 'big', factor_notes: { '1': 'one' } });
        const saved = { '1': 'one', '2': 'two' };
        mockMutate.mockImplementation((_vars, options) =>
            options.onSuccess({ id: 42, factor_notes: saved })
        );
        renderWithProviders(
            <QueryClientProvider client={queryClient}>
                <FactorNoteEditor slug="demo" runId={42} factorIndex={1} currentNote="" />
            </QueryClientProvider>
        );

        fireEvent.click(screen.getByRole('button'));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'two' } });
        fireEvent.click(screen.getByLabelText(/Save factor narrative/i));

        expect(queryClient.getQueryData(runKey)).toEqual({
            id: 42,
            result: 'big',
            factor_notes: saved,
        });
    });

    it('keeps the text being typed when the saved note changes underneath', () => {
        const { rerender } = renderWithProviders(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="A" />
        );
        fireEvent.click(screen.getByLabelText(/Edit factor 1 narrative/i));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'my text' } });

        rerender(
            <FactorNoteEditor slug="demo" runId={1} factorIndex={0} currentNote="a colleague's" />
        );

        expect(screen.getByRole('textbox')).toHaveValue('my text');
    });

    it('reports unsaved text, until it is cancelled', () => {
        const onUnsavedChange = vi.fn();
        renderWithProviders(
            <FactorNoteEditor
                slug="demo"
                runId={1}
                factorIndex={2}
                currentNote="A"
                onUnsavedChange={onUnsavedChange}
            />
        );
        fireEvent.click(screen.getByLabelText(/Edit factor 3 narrative/i));
        expect(onUnsavedChange).toHaveBeenLastCalledWith(2, false);

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'B' } });
        expect(onUnsavedChange).toHaveBeenLastCalledWith(2, true);

        fireEvent.click(screen.getByLabelText(/Cancel editing/i));
        expect(onUnsavedChange).toHaveBeenLastCalledWith(2, false);
    });
});

describe('FactorNoteEditor: appendQuote handle (Phase 4)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockUpdateHook.mockReturnValue({
            mutate: mockMutate,
            isPending: false,
        });
    });

    it('appendQuote forces edit mode and appends with double-newline separator', async () => {
        const ref = createRef<FactorNoteEditorHandle>();
        renderWithProviders(
            <FactorNoteEditor
                ref={ref}
                slug="test-slug"
                runId={1}
                factorIndex={0}
                currentNote="Existing narrative."
            />
        );
        // Editor starts in display mode (paragraph visible, no textarea).
        expect(screen.queryByRole('textbox')).toBeNull();
        // Trigger appendQuote.
        act(() => ref.current?.appendQuote('> Inserted quote'));
        // Now the textarea is visible AND contains the appended quote.
        const textarea = await screen.findByRole('textbox');
        expect(textarea).toHaveValue('Existing narrative.\n\n> Inserted quote');
    });

    it('appendQuote on empty draft sets the snippet without leading newlines', () => {
        const ref = createRef<FactorNoteEditorHandle>();
        renderWithProviders(
            <FactorNoteEditor ref={ref} slug="test-slug" runId={1} factorIndex={0} currentNote="" />
        );
        act(() => ref.current?.appendQuote('> First quote'));
        const textarea = screen.getByRole('textbox');
        expect(textarea).toHaveValue('> First quote');
    });

    it('appendQuote called twice appends both snippets with separator', () => {
        const ref = createRef<FactorNoteEditorHandle>();
        renderWithProviders(
            <FactorNoteEditor ref={ref} slug="test-slug" runId={1} factorIndex={0} currentNote="" />
        );
        act(() => ref.current?.appendQuote('> Quote A'));
        act(() => ref.current?.appendQuote('> Quote B'));
        const textarea = screen.getByRole('textbox');
        expect(textarea).toHaveValue('> Quote A\n\n> Quote B');
    });

    it('FactorNoteEditor still works WITHOUT a ref (backward compat)', () => {
        renderWithProviders(
            <FactorNoteEditor slug="test-slug" runId={1} factorIndex={0} currentNote="Existing." />
        );
        // Display mode renders without crash.
        expect(screen.getByText(/Existing\./)).toBeInTheDocument();
    });
});
