import { act, renderHook, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisRunRead } from '@/api/model';
import { AllTheProviders } from '@/test-utils/test-utils';
import { useManualFlags } from './useManualFlags';

const { mockMutate, mockListRuns } = vi.hoisted(() => ({
    mockMutate: vi.fn(),
    mockListRuns: vi.fn(),
}));

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/api/generated', () => ({
    useRunFactorAnalysisApiAdminStudiesSlugAnalysisRunPost: () => ({
        mutate: mockMutate,
        isPending: false,
    }),
    listAnalysisRunsApiAdminStudiesSlugAnalysisRunsGet: mockListRuns,
    getListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGetQueryKey: () => ['runs'],
}));

const participants = [
    { db_id: 1, label: 'P1', loadings: [0.7, 0.1], flagged_factors: [1] },
    { db_id: 2, label: 'P2', loadings: [0.2, 0.8], flagged_factors: [2] },
    { db_id: 3, label: 'P3', loadings: [0.5, 0.5], flagged_factors: [] },
];

function makeRun(overrides: Partial<AnalysisRunRead> = {}): AnalysisRunRead {
    return {
        id: 42,
        ran_at: '2026-12-01T10:00:00Z',
        extraction_method: 'centroid',
        n_factors: 2,
        rotation_method: 'judgmental',
        flagging_mode: 'auto',
        manual_rotations: [{ factor_a: 1, factor_b: 2, angle_deg: -15 }],
        bootstrap_iterations: 500,
        result: { n_factors: 2, participants },
        ...overrides,
    };
}

function renderFlags(run: AnalysisRunRead | null = makeRun(), onCommit = vi.fn()) {
    return {
        onCommit,
        ...renderHook(
            (props: { run: AnalysisRunRead | null }) => useManualFlags('demo', props.run, onCommit),
            {
                wrapper: AllTheProviders,
                initialProps: { run },
            }
        ),
    };
}

describe('useManualFlags', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockListRuns.mockResolvedValue([{ id: 43 }, { id: 42 }]);
    });

    it('starts from the flags of the result on screen', () => {
        const { result } = renderFlags();
        expect(result.current.isEditingFlags).toBe(false);

        act(() => result.current.startEditingFlags());

        expect(result.current.isEditingFlags).toBe(true);
        expect(result.current.manualFlags).toEqual({ 1: [1], 2: [2] });
    });

    it('adds, moves and removes a flag, one factor per participant', () => {
        const { result } = renderFlags();
        act(() => result.current.startEditingFlags());

        act(() => result.current.toggleFlag(3, 1));
        act(() => result.current.toggleFlag(2, 1));
        act(() => result.current.toggleFlag(1, 1));

        expect(result.current.manualFlags).toEqual({ 1: [], 2: [1], 3: [1] });
    });

    it('runs again with the settings of the result, then opens the new one', async () => {
        mockMutate.mockImplementation((_vars, options) =>
            options.onSuccess({ n_factors: 2, participants })
        );
        const { result, onCommit } = renderFlags();
        act(() => result.current.startEditingFlags());
        act(() => result.current.toggleFlag(1, 1));
        act(() => result.current.toggleFlag(3, 1));

        act(() => result.current.rerunWithFlags());

        expect(mockMutate.mock.calls[0][0]).toEqual({
            slug: 'demo',
            data: {
                extraction: 'centroid',
                n_factors: 2,
                rotation: 'judgmental',
                manual_rotations: [{ factor_a: 1, factor_b: 2, angle_deg: -15 }],
                bootstrap_iterations: 500,
                flagging: 'manual',
                manual_flags: { 2: 2, 3: 1 },
            },
        });
        await waitFor(() => expect(onCommit).toHaveBeenCalledWith(43));
        expect(toast.warning).not.toHaveBeenCalled();
    });

    it('sends no rotation list when the result has none', () => {
        const { result } = renderFlags(
            makeRun({
                rotation_method: 'varimax',
                manual_rotations: [],
                bootstrap_iterations: null,
            })
        );
        act(() => result.current.startEditingFlags());
        act(() => result.current.rerunWithFlags());

        expect(mockMutate.mock.calls[0][0].data).toMatchObject({
            rotation: 'varimax',
            manual_rotations: null,
            bootstrap_iterations: null,
        });
    });

    it('brings an old bootstrap count down to what the server accepts today', () => {
        const { result } = renderFlags(makeRun({ bootstrap_iterations: 5000 }));
        act(() => result.current.startEditingFlags());
        act(() => result.current.rerunWithFlags());

        expect(mockMutate.mock.calls[0][0].data.bootstrap_iterations).toBe(2000);
    });

    it.each([
        [
            'a response was added',
            [...participants, { db_id: 4, label: 'P4', loadings: [0.1, 0.1] }],
        ],
        [
            'the factors swapped',
            participants.map((p) => ({ ...p, loadings: [...p.loadings].reverse() })),
        ],
    ])('warns that the flags may point at another factor when %s', (_name, after) => {
        mockMutate.mockImplementation((_vars, options) =>
            options.onSuccess({ n_factors: 2, participants: after })
        );
        const { result } = renderFlags();
        act(() => result.current.startEditingFlags());
        act(() => result.current.rerunWithFlags());

        expect(toast.warning).toHaveBeenCalled();
    });

    it('keeps the flags when the analysis is refused', () => {
        mockMutate.mockImplementation((_vars, options) => options.onError(new Error('P2 left')));
        const { result } = renderFlags();
        act(() => result.current.startEditingFlags());
        act(() => result.current.toggleFlag(3, 1));
        act(() => result.current.rerunWithFlags());

        expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('P2 left'));
        expect(result.current.manualFlags[3]).toEqual([1]);
    });

    it('cannot run without a single flag', () => {
        const { result } = renderFlags();
        act(() => result.current.startEditingFlags());
        expect(result.current.canRerun).toBe(true);
        act(() => result.current.toggleFlag(1, 1));
        act(() => result.current.toggleFlag(2, 2));
        expect(result.current.canRerun).toBe(false);
    });

    it('drops the edit when it is cancelled or another result opens', () => {
        const { result, rerender } = renderFlags();
        act(() => result.current.startEditingFlags());
        act(() => result.current.cancelEditingFlags());
        expect(result.current.isEditingFlags).toBe(false);

        act(() => result.current.startEditingFlags());
        rerender({ run: makeRun({ id: 7 }) });
        expect(result.current.isEditingFlags).toBe(false);
    });
});
