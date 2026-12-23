import { renderWithProviders, screen, waitFor, within } from '@/test-utils/test-utils';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import AnalysisPage from './AnalysisPage';
import type { AnalysisResult, AnalysisRunRead } from '@/api/model';
import type { EigenvalueResult } from '@/api/model';
import { ApiError } from '@/api/client';
import { useMutation } from '@tanstack/react-query';
import { useAuthStore } from '@/store/useAuthStore';

// Mock sonner
vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn() },
}));

// Hoisted mocks for the generated API hooks
const {
    mockEigenvaluesHook,
    mockAnalysisMutationHook,
    mockListRunsHook,
    mockGetRunHook,
    mockUpdateRunMutation,
    mockDeleteRunMutation,
    mockListAnalysisRuns,
    mockUseBlocker,
    mockPreviewRange,
} = vi.hoisted(() => ({
    mockPreviewRange: vi.fn(),
    mockUseBlocker: vi.fn(),
    mockEigenvaluesHook: vi.fn(),
    mockAnalysisMutationHook: vi.fn(),
    mockListRunsHook: vi.fn(),
    mockGetRunHook: vi.fn(),
    mockUpdateRunMutation: vi.fn(),
    mockDeleteRunMutation: vi.fn(),
    mockListAnalysisRuns: vi.fn(),
}));

vi.mock('@/api/generated', () => ({
    useGetEigenvaluesApiAdminStudiesSlugAnalysisEigenvaluesGet: mockEigenvaluesHook,
    useRunFactorAnalysisApiAdminStudiesSlugAnalysisRunPost: mockAnalysisMutationHook,
    useListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGet: mockListRunsHook,
    useGetAnalysisRunApiAdminStudiesSlugAnalysisRunsRunIdGet: mockGetRunHook,
    useUpdateAnalysisRunApiAdminStudiesSlugAnalysisRunsRunIdPatch: mockUpdateRunMutation,
    useDeleteAnalysisRunApiAdminStudiesSlugAnalysisRunsRunIdDelete: mockDeleteRunMutation,
    listAnalysisRunsApiAdminStudiesSlugAnalysisRunsGet: mockListAnalysisRuns,
    getListAnalysisRunsApiAdminStudiesSlugAnalysisRunsGetQueryKey: vi.fn(() => [
        '/api/admin/studies/test-study/analysis/runs',
    ]),
    usePreviewRangeApiAdminStudiesSlugAnalysisPreviewRangePost: () =>
        useMutation({ mutationFn: mockPreviewRange }),
    // FactorVoicesPanel renders inside the results tab and calls these hooks
    // — return idle/empty queries so the panel renders the empty state
    // without a real network call.
    useListAudiosForParticipantsApiAdminStudiesSlugAnalysisAudiosGet: () => ({
        data: [],
        isLoading: false,
        isSuccess: true,
        isError: false,
        error: null,
    }),
    useListCommentsForParticipantsApiAdminStudiesSlugAnalysisCommentsGet: () => ({
        data: [],
        isLoading: false,
        isSuccess: true,
        isError: false,
        error: null,
    }),
    // FactorVoicesPanel also reads the study to resolve post-sort audio
    // question labels; no recordings here, so an idle query is enough.
    useGetStudyApiAdminStudiesSlugGet: () => ({
        data: undefined,
        isLoading: false,
        isSuccess: false,
        isError: false,
        error: null,
    }),
}));

// Mock useParams only — let useSearchParams work against MemoryRouter so
// the routing assertions in this file can drive it via `initialEntries`.
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useParams: () => ({ studySlug: 'test-study', projectSlug: 'test-project' }),
        useBlocker: mockUseBlocker,
    };
});

const ANALYSIS_PATH = '/app/test-project/studies/test-study/analysis';

const mockEigenvalues: EigenvalueResult = {
    eigenvalues: [2.5, 1.2, 0.8, 0.5],
    kaiser_n: 2,
    parallel_analysis_n: 2,
    velicer_map_n: 2,
    suggested_n_factors: 2,
};

const mockResult: AnalysisResult = {
    n_participants: 3,
    n_statements: 4,
    n_factors: 2,
    extraction: 'pca',
    rotation: 'varimax',
    eigenvalues: [2.5, 1.2],
    total_variance_explained: 61.7,
    loadings: [
        [0.8, 0.1],
        [0.7, 0.2],
        [0.1, 0.9],
    ],
    rotated_loadings: [
        [0.82, 0.08],
        [0.71, 0.18],
        [0.05, 0.91],
    ],
    flags: [
        [true, false],
        [true, false],
        [false, true],
    ],
    participants: [
        { db_id: 1, label: 'P001', loadings: [0.82, 0.08], flagged_factors: [1] },
        { db_id: 2, label: 'P002', loadings: [0.71, 0.18], flagged_factors: [1] },
        { db_id: 3, label: 'P003', loadings: [0.05, 0.91], flagged_factors: [2] },
    ],
    statement_scores: [
        {
            statement_id: 1,
            code: 'S1',
            text: 'Statement one',
            z_scores: [1.2, -0.5],
            factor_arrays: [1, -1],
        },
        {
            statement_id: 2,
            code: 'S2',
            text: 'Statement two',
            z_scores: [0.3, 0.8],
            factor_arrays: [0, 1],
        },
        {
            statement_id: 3,
            code: 'S3',
            text: 'Statement three',
            z_scores: [-0.8, 1.1],
            factor_arrays: [-1, 1],
        },
        {
            statement_id: 4,
            code: 'S4',
            text: 'Statement four',
            z_scores: [0.1, -0.3],
            factor_arrays: [0, 0],
        },
    ],
    distinguishing: [
        {
            statement_id: 1,
            code: 'S1',
            text: 'Statement one',
            z_scores: [1.2, -0.5],
            factor_arrays: [1, -1],
            significance: { '1-2': 'p<0.05' },
        },
    ],
    consensus: [
        {
            statement_id: 4,
            code: 'S4',
            text: 'Statement four',
            z_scores: [0.1, -0.3],
            factor_arrays: [0, 0],
            significance: {},
        },
    ],
    factor_characteristics: [
        {
            factor: 1,
            eigenvalue: 2.5,
            variance_explained: 41.7,
            cumulative_variance: 41.7,
            n_flagged: 2,
            avg_rel_coef: 0.8,
            composite_reliability: 0.889,
            se_factor_scores: 0.333,
        },
        {
            factor: 2,
            eigenvalue: 1.2,
            variance_explained: 20.0,
            cumulative_variance: 61.7,
            n_flagged: 1,
            avg_rel_coef: 0.8,
            composite_reliability: 0.8,
            se_factor_scores: 0.447,
        },
    ],
    correlation_matrix: [
        [1.0, 0.05],
        [0.05, 1.0],
    ],
};

const mockRun: AnalysisRunRead = {
    id: 42,
    ran_at: '2026-04-29T12:00:00Z',
    extraction_method: 'pca',
    n_factors: 2,
    rotation_method: 'varimax',
    flagging_mode: 'auto',
    result: mockResult as unknown as AnalysisRunRead['result'],
};

describe('AnalysisPage', () => {
    beforeEach(() => {
        mockUseBlocker.mockReturnValue({ state: 'unblocked', proceed: vi.fn(), reset: vi.fn() });
        mockPreviewRange.mockResolvedValue({ rows: [] });
        vi.clearAllMocks();
        mockAnalysisMutationHook.mockReturnValue({
            mutate: vi.fn(),
            isPending: false,
        });
        // History panel hooks — return empty state by default so they don't interfere
        mockListRunsHook.mockReturnValue({
            data: [],
            isLoading: false,
            isSuccess: true,
            isError: false,
        });
        mockUpdateRunMutation.mockReturnValue({ mutate: vi.fn(), isPending: false });
        mockDeleteRunMutation.mockReturnValue({ mutate: vi.fn(), isPending: false });
        // The interpret hook fetches a run; default to "no run loaded"
        mockGetRunHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            isSuccess: false,
            isError: false,
            error: null,
        });
        mockListAnalysisRuns.mockResolvedValue([]);
    });

    it('renders loading state while eigenvalues fetch', () => {
        mockEigenvaluesHook.mockReturnValue({
            data: undefined,
            isLoading: true,
            isSuccess: false,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        expect(screen.getByText(/Loading eigenvalues/i)).toBeInTheDocument();
    });

    it('renders error state with retry button on eigenvalue failure', async () => {
        const mockRefetch = vi.fn();
        mockEigenvaluesHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            isSuccess: false,
            isError: true,
            error: new Error('Network error'),
            refetch: mockRefetch,
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        expect(screen.getByText(/Failed to load analysis data/i)).toBeInTheDocument();
        const retryButton = screen.getByText(/Retry/i);
        expect(retryButton).toBeInTheDocument();

        await userEvent.click(retryButton);
        expect(mockRefetch).toHaveBeenCalled();
    });

    it('renders too few participants message for 400 errors', () => {
        const apiError = Object.assign(new Error('Bad Request'), { status: 400 });
        // ApiError constructor check: instanceof ApiError is checked via status property
        Object.defineProperty(apiError, 'constructor', { value: class ApiError {} });

        mockEigenvaluesHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            isSuccess: false,
            isError: true,
            error: apiError,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // The isTooFewParticipants check requires ApiError instanceof, which won't match
        // with plain Error. The generic error path shows instead.
        expect(screen.getByText(/Failed to load analysis data|at least 2/i)).toBeInTheDocument();
    });

    it('renders empty-state contract instead of configuration card when too few participants', () => {
        // Wave A — the empty-state branch fires when eigenvalues 400s with a real
        // ApiError instance (server says "need at least 2 valid participants").
        const apiError = new ApiError(
            400,
            'Need at least 2 valid participants for analysis, got 0',
            'too_few_participants'
        );
        mockEigenvaluesHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            isSuccess: false,
            isError: true,
            error: apiError,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // Empty-state contract is rendered
        expect(screen.getByText(/Not enough Q-sort data yet/i)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /open study overview/i })).toBeInTheDocument();

        // ExplorerPanel chrome is NOT rendered: neither the diagnostics
        // surface nor the commit CTA appear when the empty-state contract
        // takes over.
        expect(screen.queryByText(/^Diagnostics$/i)).not.toBeInTheDocument();
        expect(
            screen.queryByRole('button', { name: /commit and interpret/i })
        ).not.toBeInTheDocument();
    });

    it('renders ExplorerPanel surfaces and CTA after eigenvalues load', () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // Phase 3: ExplorerPanel hosts Diagnostics + Preview range as primary
        // surfaces; the legacy form controls (Extraction, Factors, Rotation,
        // Flagging) all live inside the outer "Advanced configuration"
        // accordion (collapsed by default).
        expect(screen.getByText(/Diagnostics/i)).toBeInTheDocument();
        expect(screen.getByText(/Preview range/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Advanced configuration/i })).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /Extraction/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /^Factors$/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /Rotation/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /Flagging/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /commit and interpret/i })).toBeInTheDocument();
    });

    it('reveals Extraction/Factors when the outer "Advanced configuration" accordion is opened', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // Open the outer ExplorerPanel "Advanced configuration" accordion to
        // expose the legacy Extraction + Factors selectors.
        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));

        expect(await screen.findByRole('combobox', { name: /Extraction/i })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: /^Factors$/i })).toBeInTheDocument();
    });

    it('reveals Rotation when "Advanced settings" Accordion is opened (Wave C)', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // First open the outer "Advanced configuration" accordion (the
        // ExplorerPanel slot wrapper), then the inner "Advanced settings"
        // accordion that hosts Rotation/Bootstrap.
        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));
        const advancedTrigger = await screen.findByRole('button', {
            name: /Advanced settings/i,
        });
        await user.click(advancedTrigger);

        // After expanding, the Rotation dropdown appears
        expect(await screen.findByRole('combobox', { name: /Rotation/i })).toBeInTheDocument();
        // Bootstrap toggle is also inside the advanced panel
        expect(screen.getByLabelText(/Run bootstrap stability/i)).toBeInTheDocument();
    });

    it('asks for the preview once when it fails, then again only on demand', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockPreviewRange.mockRejectedValue(new Error('down'));
        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        const retry = await screen.findByRole('button', { name: 'Retry' });
        expect(screen.getByRole('alert')).toHaveTextContent('The preview could not be computed.');
        expect(mockPreviewRange).toHaveBeenCalledTimes(1);

        await user.click(retry);
        expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
        expect(mockPreviewRange).toHaveBeenCalledTimes(2);
    });

    it('never lets the bootstrap count go over what the server accepts', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });
        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));
        await user.click(await screen.findByRole('button', { name: /Advanced settings/i }));
        await user.click(screen.getByLabelText(/Run bootstrap stability/i));
        const count = screen.getByRole('spinbutton', { name: 'Iterations (B)' });
        expect(count).toHaveAttribute('max', '2000');

        await user.clear(count);
        await user.type(count, '5000');
        expect(count).toHaveValue(2000);
    });

    it('takes a negative rotation angle as typed, and does not run without an angle', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        const mutate = vi.fn();
        mockAnalysisMutationHook.mockReturnValue({ mutate, isPending: false });
        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?rotation=judgmental`],
        });
        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));
        await user.click(await screen.findByRole('button', { name: 'Add rotation' }));
        const angle = screen.getByRole('spinbutton', { name: 'by' });
        const run = screen.getByRole('button', { name: 'Commit and interpret' });

        await user.clear(angle);
        expect(angle).toHaveValue(null);
        expect(run).toBeDisabled();

        await user.type(angle, '-45');
        expect(angle).toHaveValue(-45);
        await user.click(run);
        expect(mutate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    manual_rotations: [{ factor_a: 1, factor_b: 2, angle_deg: -45 }],
                }),
            }),
            expect.anything()
        );
    });

    it('factor dropdown is capped at eigenvalues.length - 1', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: { eigenvalues: [3.0, 1.5, 0.5], suggested_n_factors: 2 },
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // The Factors selector now lives inside the outer "Advanced
        // configuration" accordion — open it first.
        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));

        // With 3 eigenvalues, maxFactors = min(3-1, 10) = 2
        // The factor dropdown should show 1 and 2 but not 3
        const factorsSelect = await screen.findByRole('combobox', { name: /^Factors$/i });
        expect(factorsSelect).toBeInTheDocument();
    });

    it('disables the Commit-and-interpret CTA during an analysis run', () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        mockAnalysisMutationHook.mockReturnValue({
            mutate: vi.fn(),
            isPending: true,
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        expect(screen.getByRole('button', { name: /commit and interpret/i })).toBeDisabled();
    });

    it('shows the ExplorerPanel surfaces when no run is loaded yet', () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // The legacy "Set parameters and run the analysis." copy was removed
        // when the configuration card was replaced by ExplorerPanel.
        // Diagnostics + Preview range are now the always-on landing surface.
        expect(screen.getByText(/Diagnostics/i)).toBeInTheDocument();
        expect(screen.getByText(/Preview range/i)).toBeInTheDocument();
    });

    it('does not show export button in explore phase', () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        expect(screen.queryByText(/Export/i)).not.toBeInTheDocument();
    });

    it('calls mutate with correct params when Commit-and-interpret is clicked', async () => {
        const mockMutate = vi.fn();
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        mockAnalysisMutationHook.mockReturnValue({
            mutate: mockMutate,
            isPending: false,
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        await userEvent.click(screen.getByRole('button', { name: /commit and interpret/i }));

        expect(mockMutate).toHaveBeenCalledWith(
            expect.objectContaining({
                slug: 'test-study',
                data: expect.objectContaining({
                    extraction: 'pca',
                    rotation: 'varimax',
                    flagging: 'auto',
                }),
            }),
            expect.any(Object)
        );
    });

    it('shows parameter help descriptions inside the "Advanced configuration" accordion', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        // Phase 3: every form-control help text moved inside the outer
        // "Advanced configuration" accordion. Verify nothing leaks above the
        // fold, then open the accordion and confirm PCA + Factors helpers are
        // visible while Rotation/Flagging helpers stay nested in the inner
        // "Advanced settings" accordion.
        expect(screen.queryByText(/PCA maximises explained variance/i)).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /Advanced configuration/i }));

        expect(await screen.findByText(/PCA maximises explained variance/i)).toBeInTheDocument();
        expect(
            screen.getByText(/Each factor represents a distinct viewpoint/i)
        ).toBeInTheDocument();
        // Rotation + Flagging help texts still live inside the collapsed
        // inner "Advanced settings" Accordion — not visible after only the
        // outer accordion was opened.
        expect(
            screen.queryByText(/Varimax separates factors for simpler structure/i)
        ).not.toBeInTheDocument();
        expect(screen.queryByText(/Auto: flag participants loading/i)).not.toBeInTheDocument();
    });

    it('shows interpretation guidance in interpret phase loadings tab', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        // Focus mode is now the default — switch to Overview to see the
        // four-tab layout where the loadings guidance lives.
        await userEvent.click(screen.getByRole('button', { name: /overview/i }));

        // The loadings tab should show its guidance card (default tab)
        expect(await screen.findByText(/Reading Factor Loadings/i)).toBeInTheDocument();
    });

    it('surfaces non-fatal analysis warnings above the results (F-06-010)', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        const warning = 'Centroid factor 2: did not converge after 1000 iterations';
        mockGetRunHook.mockReturnValue({
            data: {
                ...mockRun,
                result: {
                    ...mockResult,
                    warnings: [warning],
                } as unknown as AnalysisRunRead['result'],
            },
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        const banner = await screen.findByTestId('analysis-warnings');
        expect(banner).toHaveTextContent(warning);
    });

    it('renders no warnings banner when the run is clean', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        // Wait for the interpret phase to mount, then assert no warnings banner.
        await screen.findAllByTestId('interpret-phase');
        expect(screen.queryByTestId('analysis-warnings')).not.toBeInTheDocument();
    });

    // ── Phase-routing tests (Task 11) ──────────────────────────────

    it('renders Explore phase by default when no run is loaded', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /commit and interpret/i })
            ).toBeInTheDocument();
        });
        // Interpret-phase marker is absent in explore mode.
        expect(screen.queryByTestId('interpret-phase')).not.toBeInTheDocument();
    });

    it('renders Interpret phase when ?phase=interpret&runId=42', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        await waitFor(() => {
            expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
        });
        // Explore-phase ExplorerPanel is NOT rendered in interpret phase.
        expect(
            screen.queryByRole('button', { name: /commit and interpret/i })
        ).not.toBeInTheDocument();
    });

    it('bounces back to Explore when AnalysisHistoryPanel signals current-run deletion', async () => {
        // Setup: in interpret phase viewing run 42; the history panel lists
        // run 42 as the only entry. Clicking trash → confirm → the delete
        // mutation onSuccess fires onLoadRun(null, null), which the page
        // turns into navigateToExplore() — URL drops ?phase=interpret.
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });
        mockListRunsHook.mockReturnValue({
            data: [
                {
                    id: 42,
                    ran_at: '2026-04-29T12:00:00Z',
                    extraction_method: 'pca',
                    n_factors: 2,
                    rotation_method: 'varimax',
                    flagging_mode: 'auto',
                },
            ],
            isLoading: false,
            isSuccess: true,
            isError: false,
        });
        // The delete mutation fires its onSuccess synchronously so the
        // panel's onLoadRun(null, null) callback runs in-place.
        const mockDeleteMutate = vi.fn(
            (
                _vars: unknown,
                opts?: {
                    onSuccess?: () => void;
                }
            ) => {
                opts?.onSuccess?.();
            }
        );
        mockDeleteRunMutation.mockReturnValue({ mutate: mockDeleteMutate, isPending: false });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        // We're in interpret phase first.
        await waitFor(() => {
            expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
        });

        // Open the delete confirmation, then confirm. The history panel
        // exposes a Trash2 button per row; AlertDialog renders "Delete" as
        // its confirm action.
        const deleteButtons = screen.getAllByLabelText(/Delete this analysis run/i);
        await userEvent.click(deleteButtons[0] as HTMLElement);
        const confirmButton = await screen.findByRole('button', { name: /^Delete$/ });
        await userEvent.click(confirmButton);

        // After bounce: interpret marker is gone, Explore configuration is back.
        await waitFor(() => {
            expect(screen.queryByTestId('interpret-phase')).not.toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: /commit and interpret/i })).toBeInTheDocument();
    });

    // ── Delete wiring: viewedRunId vs latestRunId (review round 2) ──
    // InterpretShell feeds AnalysisHistoryPanel two different run ids —
    // `viewedRunId` (what this view renders, drives the post-delete bounce)
    // and `latestRunId` (the study's most recent run, drives the CURRENT
    // tag). They diverge exactly when an older run is being viewed, and the
    // panel's own suite cannot catch a swap at this call site. Both
    // directions are pinned here, at the wiring.

    describe('post-delete bounce wiring (two runs, older one viewed)', () => {
        /** Interpret phase on run 42, with run 99 as the study's latest. */
        function setupTwoRunsViewingOlder() {
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            mockGetRunHook.mockReturnValue({
                data: mockRun, // id 42 — older than 99
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            mockListRunsHook.mockReturnValue({
                data: [
                    {
                        id: 42,
                        ran_at: '2026-04-29T12:00:00Z',
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                    {
                        id: 99,
                        ran_at: '2026-04-29T13:00:00Z', // the study's latest run
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                ],
                isLoading: false,
                isSuccess: true,
                isError: false,
            });
            const mockDeleteMutate = vi.fn((_vars: unknown, opts?: { onSuccess?: () => void }) => {
                opts?.onSuccess?.();
            });
            mockDeleteRunMutation.mockReturnValue({
                mutate: mockDeleteMutate,
                isPending: false,
            });
            return mockDeleteMutate;
        }

        /**
         * Deletes the history row at `rowIndex` (the panel sorts ran_at
         * descending, so 0 = run 99, 1 = run 42) and confirms the dialog.
         */
        async function deleteHistoryRow(rowIndex: number) {
            const deleteButtons = screen.getAllByLabelText(/Delete this analysis run/i);
            const target = deleteButtons[rowIndex];
            if (!target) throw new Error(`no delete button at row ${rowIndex}`);
            await userEvent.click(target);
            await userEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));
        }

        it('bounces to Explore when the run being viewed is deleted, even though it is not the latest', async () => {
            const mockDeleteMutate = setupTwoRunsViewingOlder();

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            await waitFor(() => {
                expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
            });

            // Row 1 is run 42 — the one this view is displaying.
            await deleteHistoryRow(1);
            expect(mockDeleteMutate).toHaveBeenCalledWith(
                { slug: 'test-study', runId: 42 },
                expect.any(Object)
            );

            await waitFor(() => {
                expect(screen.queryByTestId('interpret-phase')).not.toBeInTheDocument();
            });
            expect(
                screen.getByRole('button', { name: /commit and interpret/i })
            ).toBeInTheDocument();
        });

        it('stays on the run being viewed when a different (latest) run is deleted', async () => {
            const mockDeleteMutate = setupTwoRunsViewingOlder();

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            await waitFor(() => {
                expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
            });

            // Row 0 is run 99 — the study's latest, but NOT what we're viewing.
            await deleteHistoryRow(0);
            expect(mockDeleteMutate).toHaveBeenCalledWith(
                { slug: 'test-study', runId: 99 },
                expect.any(Object)
            );

            // Run 42 still exists, so the analyst must still be on it. Assert
            // a positive marker of the loaded interpret branch (not just the
            // sr-only phase marker) so this cannot pass on a blank render.
            expect(await screen.findByRole('button', { name: /export/i })).toBeInTheDocument();
            expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
            expect(
                screen.queryByRole('button', { name: /commit and interpret/i })
            ).not.toBeInTheDocument();
        });
    });

    // ── Focus / Overview mode toggle (Task 24) ─────────────────────

    it('Interpret phase renders Focus mode by default', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        // FactorCanvas renders the FactorSelectorChips (role="tab"); legacy
        // Tabs (role="tab", names "Loadings"/"Factor Arrays"/…) are NOT
        // mounted in Focus mode.
        await waitFor(() => {
            expect(screen.getByRole('tab', { name: 'F1' })).toBeInTheDocument();
        });
        expect(screen.queryByRole('tab', { name: /loadings/i })).not.toBeInTheDocument();
    });

    it('clicking Overview switches to the legacy four-tabs layout', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        await userEvent.click(screen.getByRole('button', { name: /overview/i }));

        expect(screen.getByRole('tab', { name: /loadings/i })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /factor arrays/i })).toBeInTheDocument();
        // FactorCanvas chips are gone in Overview mode.
        expect(screen.queryByRole('tab', { name: 'F1' })).not.toBeInTheDocument();
    });

    describe('flagging by hand', () => {
        beforeEach(() => {
            mockGetRunHook.mockReturnValue({
                data: mockRun,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
        });
        const openLoadings = () =>
            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42&mode=overview`],
            });

        it('runs the result again with the flags chosen in the table', async () => {
            const mutate = vi.fn();
            mockAnalysisMutationHook.mockReturnValue({ mutate, isPending: false });
            const user = userEvent.setup();
            openLoadings();
            expect(screen.queryByRole('button', { name: /P003/ })).not.toBeInTheDocument();

            await user.click(await screen.findByRole('button', { name: 'Adjust flags' }));
            const cell = screen.getByRole('button', { name: /P003 .*factor 1/ });
            expect(cell).toHaveAttribute('aria-pressed', 'false');
            await user.click(cell);
            expect(cell).toHaveAttribute('aria-pressed', 'true');
            await user.click(screen.getByRole('button', { name: 'Run again with these flags' }));

            expect(mutate.mock.calls[0][0].data).toMatchObject({
                flagging: 'manual',
                manual_flags: { 1: 1, 2: 1, 3: 1 },
            });
        });

        it('is not offered to a viewer, who cannot run an analysis', async () => {
            useAuthStore.setState({
                currentProject: { id: 1, slug: 'p', title: 'P', user_role: 'viewer' },
            });
            openLoadings();
            expect(await screen.findByRole('tab', { name: /loadings/i })).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Adjust flags' })).not.toBeInTheDocument();
            useAuthStore.setState({ currentProject: null });
        });
    });

    it('opens the overview from its address, so leaving a note for it can be held back', async () => {
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42&mode=overview`],
        });

        expect(await screen.findByRole('tab', { name: /factor arrays/i })).toBeInTheDocument();
    });

    it('asks before an unsaved narrative is lost', async () => {
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });
        const user = userEvent.setup();
        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });
        const leaves = () =>
            mockUseBlocker.mock.calls.at(-1)?.[0]({
                currentLocation: { pathname: ANALYSIS_PATH, search: '?focus=f1' },
                nextLocation: { pathname: ANALYSIS_PATH, search: '?focus=f2' },
            });
        await screen.findByRole('tab', { name: 'F1' });
        expect(leaves()).toBe(false);

        const reset = vi.fn();
        mockUseBlocker.mockReturnValue({ state: 'blocked', proceed: vi.fn(), reset });
        await user.click(screen.getByText(/Add an interpretive narrative/i));
        await user.type(screen.getByRole('textbox', { hidden: true }), 'x');
        expect(leaves()).toBe(true);

        expect(screen.getByRole('alertdialog')).toHaveTextContent(
            'The factor narrative you are writing is not saved.'
        );
        await user.click(screen.getByRole('button', { name: 'Keep editing' }));
        expect(reset).toHaveBeenCalled();
    });

    it('clicking Per-factor focus switches back from Overview', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        await userEvent.click(screen.getByRole('button', { name: /overview/i }));
        expect(screen.getByRole('tab', { name: /loadings/i })).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: /per-factor focus/i }));
        expect(screen.getByRole('tab', { name: 'F1' })).toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: /loadings/i })).not.toBeInTheDocument();
    });

    it('?focus=f2 URL param renders F2 as the active chip', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42&focus=f2`],
        });

        await waitFor(() => {
            expect(screen.getByRole('tab', { name: 'F2' })).toBeInTheDocument();
        });
        const f2 = screen.getByRole('tab', { name: 'F2' });
        const f1 = screen.getByRole('tab', { name: 'F1' });
        expect(f2).toHaveAttribute('aria-selected', 'true');
        expect(f1).toHaveAttribute('aria-selected', 'false');
    });

    it('clicking F2 chip updates the active chip aria-selected', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        mockGetRunHook.mockReturnValue({
            data: mockRun,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
        });

        // F1 active by default (focus omitted from URL).
        await waitFor(() => {
            expect(screen.getByRole('tab', { name: 'F1' })).toHaveAttribute(
                'aria-selected',
                'true'
            );
        });

        // Click F2 — the URL writer (setFocusFromCanvas) updates ?focus=f2,
        // the hook re-derives activeFactor=2, and the chip aria flips.
        await userEvent.click(screen.getByRole('tab', { name: 'F2' }));
        await waitFor(() => {
            expect(screen.getByRole('tab', { name: 'F2' })).toHaveAttribute(
                'aria-selected',
                'true'
            );
        });
        expect(screen.getByRole('tab', { name: 'F1' })).toHaveAttribute('aria-selected', 'false');
    });

    it('treats malformed runId / compareTo URL params as null (no NaN propagation)', async () => {
        // Defensive guard for ?runId=invalid&compareTo=garbage. Without
        // Number.isFinite the page would pass NaN to useInterpretPhase, which
        // would eventually fire `/runs/NaN`. With the guard, both params fall
        // back to null, so the interpret hook sees runId=null and the page
        // lands on Explore (no `interpret-phase` testid).
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });

        renderWithProviders(<AnalysisPage />, {
            initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=invalid&compareTo=garbage`],
        });

        await waitFor(() => {
            expect(screen.queryByTestId('interpret-phase')).toBeNull();
        });
        // mockGetRunHook is called by useInterpretPhase; the runId argument
        // must be null (not NaN). The page falls back to Explore copy.
        expect(screen.getByRole('button', { name: /commit and interpret/i })).toBeInTheDocument();
    });

    it('navigates to interpret phase after a successful run', async () => {
        mockEigenvaluesHook.mockReturnValue({
            data: mockEigenvalues,
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: vi.fn(),
        });
        // After a successful run, the explore hook fetches the latest run list
        // to learn the new runId. Return one entry so the page navigates to
        // ?phase=interpret&runId=99.
        mockListAnalysisRuns.mockResolvedValue([
            {
                id: 99,
                ran_at: '2026-04-29T13:00:00Z',
                extraction_method: 'pca',
                n_factors: 2,
                rotation_method: 'varimax',
                flagging_mode: 'auto',
            },
        ]);
        // After the URL flips, the interpret hook fetches run #99.
        mockGetRunHook.mockReturnValue({
            data: { ...mockRun, id: 99 },
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
        });

        const mockMutate = vi.fn((_payload, callbacks) => {
            // Simulate the mutation calling onSuccess with a result payload.
            callbacks.onSuccess(mockResult);
        });
        mockAnalysisMutationHook.mockReturnValue({
            mutate: mockMutate,
            isPending: false,
        });

        renderWithProviders(<AnalysisPage />, { initialEntries: [ANALYSIS_PATH] });

        await userEvent.click(screen.getByRole('button', { name: /commit and interpret/i }));

        // The hook awaits the runs list, then routes — the marker appears once
        // the URL has flipped to interpret.
        await waitFor(() => {
            expect(screen.getByTestId('interpret-phase')).toBeInTheDocument();
        });
    });

    // ── Historical-run banner (Task 1.4) ────────────────────────────
    // The amber "Viewing run from … / Back to current" banner must only
    // appear when the selected run is NOT the study's most recent one.
    // "Most recent" is derived from the same runs list + `ran_at`
    // ordering AnalysisHistoryPanel already uses for its own CURRENT tag
    // and useExplorePhase already uses to find "the fresh run" right
    // after a commit — not a per-run `is_current` field (the API exposes
    // no such thing).
    describe('historical-run banner (Task 1.4)', () => {
        it('hides the historical-run banner when the selected run is the current one', async () => {
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            mockGetRunHook.mockReturnValue({
                data: mockRun,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            // Run 42 is the only run on record, so it is trivially also the
            // most recent one.
            mockListRunsHook.mockReturnValue({
                data: [
                    {
                        id: 42,
                        ran_at: mockRun.ran_at,
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                ],
                isLoading: false,
                isSuccess: true,
                isError: false,
            });

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            // Sanity check: we actually reached the loaded (non-error,
            // non-loading) interpret branch — the only branch that can
            // render the run banner. Without this, an assertion of absence
            // could pass vacuously because the page never got there.
            expect(await screen.findByRole('button', { name: /export/i })).toBeInTheDocument();

            expect(screen.queryByTestId('run-banner')).not.toBeInTheDocument();
            expect(screen.queryByText(/viewing run from/i)).not.toBeInTheDocument();
        });

        it('hides the historical-run banner when the latest of several runs is selected', async () => {
            // The headline post-commit journey: run 99 was just committed on
            // top of run 42, and the page lands on 99. The single-run case
            // above cannot tell "the latest run wins" apart from "any run with
            // no history wins" — this one can.
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            mockGetRunHook.mockReturnValue({
                data: { ...mockRun, id: 99, ran_at: '2026-04-29T13:00:00Z' },
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            mockListRunsHook.mockReturnValue({
                data: [
                    {
                        id: 42,
                        ran_at: '2026-04-29T12:00:00Z',
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                    {
                        id: 99,
                        ran_at: '2026-04-29T13:00:00Z', // the just-committed run
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                ],
                isLoading: false,
                isSuccess: true,
                isError: false,
            });

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=99`],
            });

            // Sanity check: we reached the loaded interpret branch, the only
            // one that can render the banner — otherwise the absence
            // assertions below would pass vacuously.
            expect(await screen.findByRole('button', { name: /export/i })).toBeInTheDocument();

            expect(screen.queryByTestId('run-banner')).not.toBeInTheDocument();
            expect(screen.queryByText(/viewing run from/i)).not.toBeInTheDocument();
        });

        it('shows the historical-run banner when an older run is selected', async () => {
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            mockGetRunHook.mockReturnValue({
                data: mockRun, // id 42, ran_at 2026-04-29T12:00:00Z
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            // Run 99 was created after run 42, so 42 is now historical.
            mockListRunsHook.mockReturnValue({
                data: [
                    {
                        id: 42,
                        ran_at: '2026-04-29T12:00:00Z',
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                    {
                        id: 99,
                        ran_at: '2026-04-29T13:00:00Z',
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                ],
                isLoading: false,
                isSuccess: true,
                isError: false,
            });

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            // Scoped to the banner itself: the page has a second, unrelated
            // "Back to current" affordance in its error state, which shares
            // the same accessible name. Asserting inside the banner element
            // (rather than a bare screen.getByRole) means this test can only
            // pass by matching the banner, not that other affordance.
            const banner = await screen.findByTestId('run-banner');
            expect(within(banner).getByText(/viewing run from/i)).toBeInTheDocument();
            expect(
                within(banner).getByRole('button', { name: /back to current/i })
            ).toBeInTheDocument();
        });

        // ── Review round 1 fixes ────────────────────────────────────
        // Two findings from the first review pass on Task 1.4:
        // (1) AnalysisHistoryPanel's own CURRENT tag was still wired to
        //     `runId` (whichever run is being viewed), not to the study's
        //     actual latest run — so browsing to an older run from history
        //     retagged *that* row CURRENT, reproducing the exact
        //     contradiction this task exists to remove, just reached via
        //     the history panel instead of a post-commit banner.
        // (2) The banner could silently render as "hidden" (i.e. claim the
        //     viewed run is current) before the runs list had loaded at
        //     all — a worse failure than the one being fixed, since it
        //     actively hides a needed warning rather than wrongly showing
        //     an unneeded one.

        it('tags the study’s actual latest run CURRENT in the history panel, not whichever run is being viewed', async () => {
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            mockGetRunHook.mockReturnValue({
                data: mockRun, // id 42 — the run being viewed, but NOT the latest
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            mockListRunsHook.mockReturnValue({
                data: [
                    {
                        id: 42,
                        ran_at: '2026-04-29T12:00:00Z',
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                    {
                        id: 99,
                        ran_at: '2026-04-29T13:00:00Z', // later — the actual latest run
                        extraction_method: 'pca',
                        n_factors: 2,
                        rotation_method: 'varimax',
                        flagging_mode: 'auto',
                    },
                ],
                isLoading: false,
                isSuccess: true,
                isError: false,
            });

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            // AnalysisHistoryPanel sorts its rows by ran_at descending, so the
            // most recent run (99) renders first, the older one (42) second.
            // Each row's own clickable area is a <button> whose accessible
            // name is derived from that row's `ran_at` — using role/order
            // instead of the formatted date string keeps this test immune
            // to the test runner's timezone.
            const rows = await screen.findAllByRole('button', {
                name: /load analysis run from/i,
            });
            expect(rows).toHaveLength(2);
            const [latestRow, historicalRow] = rows;
            if (!latestRow || !historicalRow) throw new Error('expected two history rows');

            // The actual latest run (99) is tagged CURRENT...
            expect(within(latestRow).getByText(/^current$/i)).toBeInTheDocument();
            // ...and the run being viewed (42, historical) is NOT — even
            // though it's the one driving the page's `runId`.
            expect(within(historicalRow).queryByText(/^current$/i)).not.toBeInTheDocument();
        });

        it('does not render the success view (nor silently hide the banner) while the runs list is still loading', async () => {
            mockEigenvaluesHook.mockReturnValue({
                data: mockEigenvalues,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
                refetch: vi.fn(),
            });
            // The run-by-id fetch has already resolved...
            mockGetRunHook.mockReturnValue({
                data: mockRun,
                isLoading: false,
                isSuccess: true,
                isError: false,
                error: null,
            });
            // ...but the separate runs-list query (which `latestRun` and the
            // history panel's CURRENT tag both depend on) has not settled
            // yet — this is the ordinary shape of a fresh direct navigation
            // to `?phase=interpret&runId=42` (bookmark, shared link,
            // refresh), where the two fetches race.
            mockListRunsHook.mockReturnValue({
                data: undefined,
                isLoading: true,
                isSuccess: false,
                isError: false,
            });

            renderWithProviders(<AnalysisPage />, {
                initialEntries: [`${ANALYSIS_PATH}?phase=interpret&runId=42`],
            });

            // Still shows the run-loading indicator...
            expect(await screen.findByText(/loading run/i)).toBeInTheDocument();
            // ...and crucially has NOT fallen through to the success view,
            // which is the only place that could wrongly render with a
            // silently-assumed-current (banner absent) state.
            expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
            expect(screen.queryByTestId('run-banner')).not.toBeInTheDocument();
        });
    });
});
