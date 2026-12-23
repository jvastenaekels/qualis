import { renderWithProviders, screen, waitFor } from '@/test-utils/test-utils';
import i18n from '@/test-utils/i18n-test';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FactorVoicesPanel } from './FactorVoicesPanel';
import type { ParticipantLoading } from '@/api/model/participantLoading';
import type { ParticipantAudioRecording } from '@/api/model/participantAudioRecording';
import type { ParticipantCardComment } from '@/api/model/participantCardComment';
import type { ProjectWithRole } from '@/api/model';
import { ApiError } from '@/api/client';
import { useAuthStore } from '@/store/useAuthStore';

// Hoisted mocks for the three API hooks the panel calls
const { mockAudiosHook, mockCommentsHook, mockStudyHook } = vi.hoisted(() => ({
    mockAudiosHook: vi.fn(),
    mockCommentsHook: vi.fn(),
    mockStudyHook: vi.fn(),
}));

vi.mock('@/api/generated', () => ({
    useListAudiosForParticipantsApiAdminStudiesSlugAnalysisAudiosGet: mockAudiosHook,
    useListCommentsForParticipantsApiAdminStudiesSlugAnalysisCommentsGet: mockCommentsHook,
    useGetStudyApiAdminStudiesSlugGet: mockStudyHook,
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeParticipant(
    dbId: number,
    label: string,
    flaggedFactors: number[]
): ParticipantLoading {
    return {
        db_id: dbId,
        label,
        loadings: [0.8, 0.1, 0.05],
        flagged_factors: flaggedFactors,
    };
}

function makeRecording(
    id: number,
    participantDbId: number,
    questionKey: string,
    presignedUrl: string
): ParticipantAudioRecording {
    return {
        id,
        participant_db_id: participantDbId,
        question_key: questionKey,
        mime_type: 'audio/webm',
        file_size_bytes: 12345,
        s3_key: `recordings/${id}.webm`,
        created_at: '2025-04-01T10:00:00Z',
        presigned_url: presignedUrl,
    };
}

function makeComment(
    participantDbId: number,
    statementId: number,
    statementCode: string,
    statementText: string,
    gridScore: number,
    comment: string
): ParticipantCardComment {
    return {
        participant_db_id: participantDbId,
        statement_id: statementId,
        statement_code: statementCode,
        statement_text: statementText,
        grid_score: gridScore,
        comment,
    };
}

function emptyOk<T>(): {
    data: T[];
    isLoading: boolean;
    isSuccess: boolean;
    isError: boolean;
} {
    return { data: [], isLoading: false, isSuccess: true, isError: false };
}

function dataOk<T>(data: T[]): {
    data: T[];
    isLoading: boolean;
    isSuccess: boolean;
    isError: boolean;
} {
    return { data, isLoading: false, isSuccess: true, isError: false };
}

/** The study query resolved with a postsort_config carrying `questions`. */
function studyWithPostsortQuestions(questions: Record<string, unknown>) {
    return {
        data: { slug: 'demo-study', postsort_config: { questions } },
        isLoading: false,
        isSuccess: true,
        isError: false,
    };
}

/** The study query still in flight / unavailable. */
function noStudy() {
    return { data: undefined, isLoading: false, isSuccess: false, isError: false };
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('FactorVoicesPanel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Default: no study config available, so recordings fall back to the
        // generic label. Tests that care override this.
        mockStudyHook.mockReturnValue(noStudy());
    });

    describe('for someone with read-only access', () => {
        afterEach(() => useAuthStore.setState({ currentProject: null }));
        const participants = [makeParticipant(1, 'Alice', [1])];
        const memberOnly = /only project members can see individual responses/i;
        const nothing = { data: undefined, isLoading: false, isError: false, error: null };

        it('says who can read the comments and recordings, without asking the server', () => {
            useAuthStore.setState({ currentProject: { user_role: 'viewer' } as ProjectWithRole });
            mockAudiosHook.mockReturnValue(nothing);
            mockCommentsHook.mockReturnValue(nothing);

            renderWithProviders(
                <FactorVoicesPanel slug="demo" factorIndex={0} participants={participants} />
            );

            expect(screen.getByText(memberOnly)).toBeInTheDocument();
            expect(screen.queryByText(/No post-sort audio recordings/i)).not.toBeInTheDocument();
            for (const hook of [mockAudiosHook, mockCommentsHook]) {
                expect(hook).toHaveBeenCalledWith(
                    'demo',
                    { participant_ids: '1' },
                    { query: { enabled: false } }
                );
            }
        });

        it('says the same when the server refuses', () => {
            const refused = { ...nothing, isError: true, error: new ApiError(403, 'no') };
            mockAudiosHook.mockReturnValue(refused);
            mockCommentsHook.mockReturnValue(refused);

            renderWithProviders(
                <FactorVoicesPanel slug="demo" factorIndex={0} participants={participants} />
            );

            expect(screen.getByText(memberOnly)).toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
    });

    // ── Test 1: empty state when neither audio nor comments are present ───────
    it('renders empty state when no flagged participant has audio or comments', () => {
        const participants = [makeParticipant(1, 'Alice', [1]), makeParticipant(2, 'Bob', [2])];

        mockAudiosHook.mockReturnValue(emptyOk<ParticipantAudioRecording>());
        mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
        );

        expect(
            screen.getByText(
                /No post-sort audio recordings or written comments from participants flagged on this factor/i
            )
        ).toBeInTheDocument();
    });

    // ── Test 2: renders <audio> per recording ─────────────────────────────────
    it('renders an audio element per recording when the API returns recordings', async () => {
        const participants = [makeParticipant(10, 'Carol', [1]), makeParticipant(11, 'Dave', [1])];

        const recordings = [
            makeRecording(100, 10, 'post_sort_q1', 'https://cdn.example.com/rec100.webm'),
            makeRecording(101, 11, 'post_sort_q1', 'https://cdn.example.com/rec101.webm'),
            makeRecording(102, 11, 'post_sort_q2', 'https://cdn.example.com/rec102.webm'),
        ];

        mockAudiosHook.mockReturnValue(dataOk(recordings));
        mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
        );

        await waitFor(() => {
            const audioEls = document.querySelectorAll('audio');
            expect(audioEls).toHaveLength(3);
        });

        const audioEls = document.querySelectorAll('audio');
        const srcs = Array.from(audioEls).map((el) => el.getAttribute('src'));
        expect(srcs).toContain('https://cdn.example.com/rec100.webm');
        expect(srcs).toContain('https://cdn.example.com/rec101.webm');
        expect(srcs).toContain('https://cdn.example.com/rec102.webm');

        expect(screen.getByText('Carol')).toBeInTheDocument();
        expect(screen.getByText('Dave')).toBeInTheDocument();

        // 'post_sort_q1'/'post_sort_q2' are unmapped researcher-configured
        // keys (Task 2.2): every recording shows the generic fallback label,
        // never the raw key.
        expect(screen.queryByText('post_sort_q1')).not.toBeInTheDocument();
        expect(screen.queryByText('post_sort_q2')).not.toBeInTheDocument();
        expect(screen.getAllByText('Spoken comment')).toHaveLength(3);
    });

    // ── Test 3: factor filtering — factor-1 participant NOT in factor-2 panel ─
    it('does NOT show a factor-1 participant in the factor-2 panel', async () => {
        const participants = [makeParticipant(20, 'Eve', [1]), makeParticipant(21, 'Frank', [2])];

        const recordingsForFactor2 = [
            makeRecording(200, 21, 'post_sort_q1', 'https://cdn.example.com/rec200.webm'),
        ];

        mockAudiosHook.mockReturnValue(dataOk(recordingsForFactor2));
        mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={1} participants={participants} />
        );

        await waitFor(() => {
            expect(screen.getByText('Frank')).toBeInTheDocument();
        });

        expect(screen.queryByText('Eve')).not.toBeInTheDocument();

        const audioEls = document.querySelectorAll('audio');
        expect(audioEls).toHaveLength(1);
    });

    // ── Test 4: loading state ─────────────────────────────────────────────────
    it('renders a loading indicator while either query is in flight', () => {
        mockAudiosHook.mockReturnValue({
            data: undefined,
            isLoading: true,
            isSuccess: false,
            isError: false,
        });
        mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

        renderWithProviders(
            <FactorVoicesPanel
                slug="demo-study"
                factorIndex={0}
                participants={[makeParticipant(1, 'Alice', [1])]}
            />
        );

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.getByText(/Loading recordings/i)).toBeInTheDocument();
    });

    // ── Test 5: error state (audio query fails) ───────────────────────────────
    it('renders an error message when the audio query fails', () => {
        mockAudiosHook.mockReturnValue({
            data: undefined,
            isLoading: false,
            isSuccess: false,
            isError: true,
        });
        mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

        renderWithProviders(
            <FactorVoicesPanel
                slug="demo-study"
                factorIndex={0}
                participants={[makeParticipant(1, 'Alice', [1])]}
            />
        );

        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByText(/Could not load audio recordings/i)).toBeInTheDocument();
    });

    // ── Test 6: card comments rendered with code, score badge, text, comment ──
    it('renders card comments per participant with code, score badge, statement text, and comment', async () => {
        const participants = [makeParticipant(30, 'Gina', [1])];

        const comments = [
            makeComment(30, 7, 'S7', 'Statement seven prose', 4, 'Strongly agree because X'),
            makeComment(30, 3, 'S3', 'Statement three prose', -3, 'Disagree because Y'),
        ];

        mockAudiosHook.mockReturnValue(emptyOk<ParticipantAudioRecording>());
        mockCommentsHook.mockReturnValue(dataOk(comments));

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
        );

        await waitFor(() => {
            expect(screen.getByText('Gina')).toBeInTheDocument();
        });

        // Statement codes shown
        expect(screen.getByText('S7')).toBeInTheDocument();
        expect(screen.getByText('S3')).toBeInTheDocument();

        // Score badges shown with sign
        expect(screen.getByText('+4')).toBeInTheDocument();
        expect(screen.getByText('-3')).toBeInTheDocument();

        // Statement texts shown
        expect(screen.getByText('Statement seven prose')).toBeInTheDocument();
        expect(screen.getByText('Statement three prose')).toBeInTheDocument();

        // Comments rendered as quoted prose
        expect(screen.getByText(/Strongly agree because X/)).toBeInTheDocument();
        expect(screen.getByText(/Disagree because Y/)).toBeInTheDocument();

        // Section header for comments
        expect(screen.getByText('Card comments')).toBeInTheDocument();
    });

    // ── Test 7: audio + comments together for the same participant ────────────
    it('renders audio AND comments together when both are present', async () => {
        const participants = [makeParticipant(40, 'Henri', [1])];

        const recordings = [
            makeRecording(400, 40, 'post_sort_overall', 'https://cdn.example.com/rec400.webm'),
        ];
        const comments = [makeComment(40, 5, 'S5', 'A statement', 4, 'My rationale')];

        mockAudiosHook.mockReturnValue(dataOk(recordings));
        mockCommentsHook.mockReturnValue(dataOk(comments));

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
        );

        await waitFor(() => {
            expect(screen.getByText('Henri')).toBeInTheDocument();
        });

        // One audio element
        expect(document.querySelectorAll('audio')).toHaveLength(1);

        // Comment block also rendered
        expect(screen.getByText('Card comments')).toBeInTheDocument();
        expect(screen.getByText(/My rationale/)).toBeInTheDocument();
    });

    // ── Δloading display (Phase 5) ────────────────────────────────────────────
    describe('Δloading display (Phase 5)', () => {
        it('renders Δloading chip when deltaByParticipant is provided', async () => {
            const participants = [makeParticipant(60, 'Kira', [1])];
            const comments = [makeComment(60, 1, 'S1', 'Statement one prose', 3, 'Kira rationale')];

            mockAudiosHook.mockReturnValue(emptyOk<ParticipantAudioRecording>());
            mockCommentsHook.mockReturnValue(dataOk(comments));

            renderWithProviders(
                <FactorVoicesPanel
                    slug="demo-study"
                    factorIndex={0}
                    participants={participants}
                    deltaByParticipant={new Map([[60, 0.3]])}
                />
            );

            await waitFor(() => {
                expect(screen.getByText('Kira')).toBeInTheDocument();
            });

            // The chip exposes its value through aria-label so screen readers
            // hear "Δloading 0.30 vs compare run".
            const chip = screen.getByLabelText(/Δloading 0\.30/i);
            expect(chip).toBeInTheDocument();
            // Visible glyph includes the sign for non-negative values.
            expect(chip.textContent).toMatch(/Δ\+0\.30/);
        });

        it('highlights large |Δloading| (>= 0.20) with amber styling', async () => {
            const participants = [
                makeParticipant(70, 'Liam', [1]),
                makeParticipant(71, 'Mona', [1]),
            ];
            const comments = [
                makeComment(70, 1, 'S1', 'Statement one prose', 3, 'Liam rationale'),
                makeComment(71, 2, 'S2', 'Statement two prose', -2, 'Mona rationale'),
            ];

            mockAudiosHook.mockReturnValue(emptyOk<ParticipantAudioRecording>());
            mockCommentsHook.mockReturnValue(dataOk(comments));

            renderWithProviders(
                <FactorVoicesPanel
                    slug="demo-study"
                    factorIndex={0}
                    participants={participants}
                    deltaByParticipant={
                        new Map([
                            [70, 0.25], // above threshold → amber
                            [71, 0.1], // below threshold → muted slate
                        ])
                    }
                />
            );

            await waitFor(() => {
                expect(screen.getByText('Liam')).toBeInTheDocument();
            });

            const highChip = screen.getByLabelText(/Δloading 0\.25/i);
            const lowChip = screen.getByLabelText(/Δloading 0\.10/i);

            // High-delta chip has amber background; low-delta chip does not.
            expect(highChip.className).toMatch(/bg-amber-50/);
            expect(highChip.className).toMatch(/text-amber-700/);
            expect(lowChip.className).not.toMatch(/bg-amber-50/);
            expect(lowChip.className).toMatch(/text-slate-500/);
        });

        it('does NOT render Δloading chip when deltaByParticipant is undefined', async () => {
            const participants = [makeParticipant(80, 'Nina', [1])];
            const comments = [makeComment(80, 1, 'S1', 'Statement one prose', 3, 'Nina rationale')];

            mockAudiosHook.mockReturnValue(emptyOk<ParticipantAudioRecording>());
            mockCommentsHook.mockReturnValue(dataOk(comments));

            renderWithProviders(
                <FactorVoicesPanel
                    slug="demo-study"
                    factorIndex={0}
                    participants={participants}
                    // deltaByParticipant intentionally omitted (Phase 4 callsite).
                />
            );

            await waitFor(() => {
                expect(screen.getByText('Nina')).toBeInTheDocument();
            });

            expect(screen.queryByLabelText(/Δloading/i)).toBeNull();
        });
    });

    // ── Question key → human label ─────────────────────────────────────────
    describe('question label lookup', () => {
        it("labels the recording with the researcher's own configured question label", async () => {
            // Exactly the demo study's post-sort audio question
            // (backend/data/example-study.json), uploaded under the
            // "question_"-prefixed key (backend/seed_demo.py).
            const configuredLabel = 'Optionally, record a short spoken comment about your sort.';
            mockStudyHook.mockReturnValue(
                studyWithPostsortQuestions({
                    q_voice: { type: 'text_audio', label: { en: configuredLabel } },
                })
            );

            const participants = [makeParticipant(91, 'Priya', [1])];
            const recordings = [
                makeRecording(901, 91, 'question_q_voice', 'https://cdn.example.com/rec901.webm'),
            ];

            mockAudiosHook.mockReturnValue(dataOk(recordings));
            mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

            renderWithProviders(
                <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
            );

            await waitFor(() => {
                expect(screen.getByText('Priya')).toBeInTheDocument();
            });

            // Positive: the label the researcher wrote — the same one the
            // participant saw, and the same one the Post-Sort tab shows for
            // this very recording.
            expect(screen.getByText(configuredLabel)).toBeInTheDocument();
            // Negative: neither the raw key nor the generic stand-in.
            expect(screen.queryByText('question_q_voice')).not.toBeInTheDocument();
            expect(screen.queryByText('Spoken comment')).not.toBeInTheDocument();

            // The audio element's accessible name is built from the same
            // resolved label, so a screen-reader user hears it too.
            const audioEl = screen.getByLabelText(new RegExp(`${configuredLabel} by Priya`));
            expect(audioEl.tagName.toLowerCase()).toBe('audio');
        });

        it('gives two audio questions two different labels', async () => {
            // A study with more than one audio question is the case the
            // lookup has to get right: both players must be distinguishable.
            mockStudyHook.mockReturnValue(
                studyWithPostsortQuestions({
                    q_1737849283000: {
                        type: 'text_audio',
                        label: { en: 'Why did you place the top card there?' },
                    },
                    q_1737849299000: {
                        type: 'text_audio',
                        label: { en: 'What would you change about this study?' },
                    },
                })
            );

            const participants = [makeParticipant(93, 'Rita', [1])];
            const recordings = [
                makeRecording(
                    903,
                    93,
                    'question_q_1737849283000',
                    'https://cdn.example.com/rec903.webm'
                ),
                makeRecording(
                    904,
                    93,
                    'question_q_1737849299000',
                    'https://cdn.example.com/rec904.webm'
                ),
            ];

            mockAudiosHook.mockReturnValue(dataOk(recordings));
            mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

            renderWithProviders(
                <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
            );

            await waitFor(() => {
                expect(screen.getByText('Rita')).toBeInTheDocument();
            });

            expect(screen.getByText('Why did you place the top card there?')).toBeInTheDocument();
            expect(screen.getByText('What would you change about this study?')).toBeInTheDocument();
            // Not two identical generic labels, and never the raw keys.
            expect(screen.queryByText('Spoken comment')).not.toBeInTheDocument();
            expect(screen.queryByText('question_q_1737849283000')).not.toBeInTheDocument();
            expect(screen.queryByText('question_q_1737849299000')).not.toBeInTheDocument();
        });

        it("resolves the label in the admin's active language", async () => {
            // The researcher browsing the analysis in French must read the
            // French wording of the question, not the English one.
            await i18n.changeLanguage('fr');
            try {
                mockStudyHook.mockReturnValue(
                    studyWithPostsortQuestions({
                        q_voice: {
                            type: 'text_audio',
                            label: {
                                en: 'Optionally, record a short spoken comment about your sort.',
                                fr: 'Optionnel : enregistrez un bref commentaire audio sur votre tri.',
                            },
                        },
                    })
                );

                const participants = [makeParticipant(94, 'Sami', [1])];
                const recordings = [
                    makeRecording(
                        905,
                        94,
                        'question_q_voice',
                        'https://cdn.example.com/rec905.webm'
                    ),
                ];

                mockAudiosHook.mockReturnValue(dataOk(recordings));
                mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

                renderWithProviders(
                    <FactorVoicesPanel
                        slug="demo-study"
                        factorIndex={0}
                        participants={participants}
                    />
                );

                await waitFor(() => {
                    expect(screen.getByText('Sami')).toBeInTheDocument();
                });

                expect(
                    screen.getByText(
                        'Optionnel : enregistrez un bref commentaire audio sur votre tri.'
                    )
                ).toBeInTheDocument();
                expect(
                    screen.queryByText('Optionally, record a short spoken comment about your sort.')
                ).not.toBeInTheDocument();
            } finally {
                await i18n.changeLanguage('en');
            }
        });

        it('falls back to the generic label when the question is gone from the config, never the raw key', async () => {
            // A different question exists in the config, but not the one this
            // recording references (the researcher deleted it after the
            // participant answered) — this proves a real lookup that missed,
            // not an empty-config short-circuit that would pass vacuously.
            mockStudyHook.mockReturnValue(
                studyWithPostsortQuestions({
                    q_other: { type: 'text_audio', label: { en: 'A different question' } },
                })
            );

            const participants = [makeParticipant(92, 'Quinn', [1])];
            // gitleaks:allow — a question key minted by QuestionBuilder as
            // `q_${Date.now()}`, not a credential. Kept realistic on purpose: the
            // whole point of this case is a key shaped like the ones real studies
            // produce.
            const unmappedKey = 'question_q_1737849283000';
            const recordings = [
                makeRecording(902, 92, unmappedKey, 'https://cdn.example.com/rec902.webm'),
            ];

            mockAudiosHook.mockReturnValue(dataOk(recordings));
            mockCommentsHook.mockReturnValue(emptyOk<ParticipantCardComment>());

            renderWithProviders(
                <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
            );

            await waitFor(() => {
                expect(screen.getByText('Quinn')).toBeInTheDocument();
            });

            expect(screen.queryByText(unmappedKey)).not.toBeInTheDocument();
            expect(screen.queryByText('q_1737849283000')).not.toBeInTheDocument();
            expect(screen.queryByText('A different question')).not.toBeInTheDocument();
            expect(screen.getByText('Spoken comment')).toBeInTheDocument();
        });
    });

    // ── Test 8: participant with comments but no audio is still listed ────────
    it('lists a participant who has comments but no audio', async () => {
        const participants = [makeParticipant(50, 'Iris', [1]), makeParticipant(51, 'Jamal', [1])];

        // Iris has audio only, Jamal has comments only.
        const recordings = [
            makeRecording(500, 50, 'post_sort_q1', 'https://cdn.example.com/rec500.webm'),
        ];
        const comments = [makeComment(51, 9, 'S9', 'Some text', 2, 'Jamal comment')];

        mockAudiosHook.mockReturnValue(dataOk(recordings));
        mockCommentsHook.mockReturnValue(dataOk(comments));

        renderWithProviders(
            <FactorVoicesPanel slug="demo-study" factorIndex={0} participants={participants} />
        );

        await waitFor(() => {
            expect(screen.getByText('Iris')).toBeInTheDocument();
        });

        expect(screen.getByText('Jamal')).toBeInTheDocument();
        expect(screen.getByText(/Jamal comment/)).toBeInTheDocument();
    });
});
