import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, Loader2, AlertTriangle, Mic, MessageSquareText } from 'lucide-react';
import type { ParticipantLoading } from '@/api/model/participantLoading';
import type { ParticipantCardComment } from '@/api/model/participantCardComment';
import type { ParticipantAudioRecording } from '@/api/model/participantAudioRecording';
import {
    useGetStudyApiAdminStudiesSlugGet,
    useListAudiosForParticipantsApiAdminStudiesSlugAnalysisAudiosGet,
    useListCommentsForParticipantsApiAdminStudiesSlugAnalysisCommentsGet,
} from '@/api/generated';
import type { ApiError } from '@/api/client';
import { usePermission } from '@/hooks/usePermission';
import {
    buildQuestionsMap,
    resolveAudioQuestionLabel,
    type QuestionMapEntry,
} from '@/components/admin/dashboard/SurveyResponseTable.helpers';

/** |Δloading| threshold above which the chip is visually emphasised. Mirrors spec §5.5. */
const DELTA_LOADING_HIGHLIGHT = 0.2;

interface FactorVoicesPanelProps {
    slug: string;
    factorIndex: number;
    participants: ParticipantLoading[];
    /**
     * Optional callback fired when the analyst clicks the ▸+ button on a
     * card comment. The callback receives the full comment + a participant
     * label so the consumer (FactorCanvas) can format and insert a quote
     * snippet into the active factor narrative. When undefined, no insert
     * button is rendered (legacy read-only mode).
     */
    onInsertCommentQuote?: (comment: ParticipantCardComment, participantLabel: string) => void;
    /**
     * Optional Δloading on the active factor per participant_db_id, sign-flip
     * aware (provided by useInterpretPhase compare flow). When defined and a
     * participant is in the map, render a Δ chip next to the participant
     * label. Undefined when no compare run is pinned.
     */
    deltaByParticipant?: Map<number, number>;
}

function scoreBadgeClass(score: number): string {
    if (score > 0) return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
    if (score < 0) return 'bg-rose-50 text-rose-700 border border-rose-200';
    return 'bg-slate-50 text-slate-500 border border-slate-200';
}

function formatScore(score: number): string {
    return score > 0 ? `+${score}` : `${score}`;
}

function groupByParticipant<T extends { participant_db_id: number }>(
    items: T[] | undefined
): Map<number, T[]> {
    const map = new Map<number, T[]>();
    if (!items) return map;
    for (const item of items) {
        const existing = map.get(item.participant_db_id);
        if (existing) existing.push(item);
        else map.set(item.participant_db_id, [item]);
    }
    return map;
}

interface ParticipantMaterialCardProps {
    label: string;
    deltaLoading?: number;
    recordings: ParticipantAudioRecording[];
    comments: ParticipantCardComment[];
    /** Researcher-authored post-sort questions, keyed by their config id. */
    questionsMap: Record<string, QuestionMapEntry>;
    /** Active admin language, used to pick a translation of the question label. */
    language: string;
    onInsertCommentQuote?: (comment: ParticipantCardComment, participantLabel: string) => void;
}

function ParticipantMaterialCard({
    label,
    deltaLoading,
    recordings,
    comments,
    questionsMap,
    language,
    onInsertCommentQuote,
}: ParticipantMaterialCardProps) {
    const { t } = useTranslation();
    return (
        <div className="bg-white rounded-lg border border-slate-200 p-3 space-y-3">
            <div className="flex items-center gap-2">
                <p className="text-xs font-semibold text-slate-700">{label}</p>
                {deltaLoading !== undefined && (
                    <span
                        className={
                            Math.abs(deltaLoading) >= DELTA_LOADING_HIGHLIGHT
                                ? 'text-2xs px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 font-mono'
                                : 'text-2xs text-slate-500 font-mono'
                        }
                        role="img"
                        aria-label={t(
                            'admin.analysis.compare.delta_loading_aria',
                            'Δloading {{delta}} vs compare run',
                            { delta: deltaLoading.toFixed(2) }
                        )}
                    >
                        Δ{deltaLoading >= 0 ? '+' : ''}
                        {deltaLoading.toFixed(2)}
                    </span>
                )}
            </div>

            {recordings.length > 0 && (
                <div className="space-y-2">
                    {recordings.map((rec) => {
                        // rec.question_key is an internal, researcher-configured
                        // identifier (e.g. "question_q_1737849283000") — never
                        // fit for display. Resolve the researcher's own label
                        // from the study's postsort_config, exactly as the
                        // participant Post-Sort tab does, so one recording is
                        // named the same way on both screens. The generic
                        // fallback applies only when the question config is
                        // genuinely gone.
                        const questionLabel = resolveAudioQuestionLabel(
                            questionsMap,
                            rec.question_key,
                            language,
                            t('admin.analysis.factor_voices.question_default', 'Spoken comment')
                        );
                        return (
                            <div key={rec.id} className="space-y-1">
                                <p className="text-2xs text-slate-500 font-medium">
                                    {questionLabel}
                                </p>
                                {rec.presigned_url ? (
                                    // biome-ignore lint/a11y/useMediaCaption: research tool — transcripts are not available server-side
                                    <audio
                                        controls
                                        src={rec.presigned_url}
                                        className="w-full h-8"
                                        aria-label={t(
                                            'admin.analysis.factor_voices.audio_label',
                                            'Recording: {{key}} by {{participant}}',
                                            { key: questionLabel, participant: label }
                                        )}
                                    />
                                ) : (
                                    <p className="text-2xs text-slate-500 italic">
                                        {t(
                                            'admin.analysis.factor_voices.url_unavailable',
                                            'Audio URL not available.'
                                        )}
                                    </p>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {comments.length > 0 && (
                <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-2xs text-slate-500 font-medium">
                        <MessageSquareText className="size-3" aria-hidden="true" />
                        {t('admin.analysis.factor_voices.comments_label', 'Card comments')}
                    </div>
                    <ul className="space-y-2 list-none">
                        {comments.map((c) => (
                            <li
                                key={`${c.statement_id}-${c.participant_db_id}`}
                                className="text-xs"
                            >
                                <div className="flex items-center gap-1.5 mb-0.5">
                                    <span className="font-mono text-slate-500">
                                        {c.statement_code}
                                    </span>
                                    <span
                                        className={`px-1.5 py-0.5 rounded text-2xs font-semibold ${scoreBadgeClass(
                                            c.grid_score
                                        )}`}
                                    >
                                        {formatScore(c.grid_score)}
                                    </span>
                                    {onInsertCommentQuote !== undefined && (
                                        <button
                                            type="button"
                                            onClick={() => onInsertCommentQuote(c, label)}
                                            aria-label={t(
                                                'admin.analysis.interpret.insert_comment_quote',
                                                'Insert comment as quote'
                                            )}
                                            className="ml-auto text-slate-500 hover:text-emerald-700 text-xs"
                                        >
                                            ▸+
                                        </button>
                                    )}
                                </div>
                                <p className="text-slate-700 leading-snug">{c.statement_text}</p>
                                <p className="mt-1 text-slate-600 italic leading-snug">
                                    “{c.comment}”
                                </p>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}

export function FactorVoicesPanel({
    slug,
    factorIndex,
    participants,
    onInsertCommentQuote,
    deltaByParticipant,
}: FactorVoicesPanelProps) {
    const { t, i18n } = useTranslation();
    const [tooltipOpen, setTooltipOpen] = useState(false);

    const factorNumber = factorIndex + 1;
    const flaggedParticipants = participants.filter((p) =>
        (p.flagged_factors ?? []).includes(factorNumber)
    );

    const participantIds = flaggedParticipants.map((p) => p.db_id).join(',');
    const { isViewer } = usePermission();
    const queryEnabled = !isViewer && !!slug && flaggedParticipants.length > 0;

    const audiosQuery = useListAudiosForParticipantsApiAdminStudiesSlugAnalysisAudiosGet(
        slug,
        { participant_ids: participantIds },
        { query: { enabled: queryEnabled } }
    );

    const commentsQuery = useListCommentsForParticipantsApiAdminStudiesSlugAnalysisCommentsGet(
        slug,
        { participant_ids: participantIds },
        { query: { enabled: queryEnabled } }
    );

    // The researcher's own post-sort question labels live on the study, so
    // the analysis screen can name a recording the way its author wrote it
    // (and the way the participant read it) instead of showing a raw id.
    const studyQuery = useGetStudyApiAdminStudiesSlugGet(slug);
    const postsortQuestionsMap = useMemo(
        () => buildQuestionsMap(studyQuery.data?.postsort_config ?? {}),
        [studyQuery.data]
    );

    const recordingsByParticipant = groupByParticipant(audiosQuery.data);
    const commentsByParticipant = groupByParticipant(commentsQuery.data);

    const participantsWithMaterial = flaggedParticipants.filter(
        (p) =>
            (recordingsByParticipant.get(p.db_id) ?? []).length > 0 ||
            (commentsByParticipant.get(p.db_id) ?? []).length > 0
    );

    const isLoading = audiosQuery.isLoading || commentsQuery.isLoading;
    // Comments and recordings are individual responses: for project members only.
    // The orval error type is the validation one; the client throws ApiError.
    const memberOnly =
        isViewer ||
        [audiosQuery.error, commentsQuery.error].some(
            (e) => (e as unknown as ApiError | null)?.status === 403
        );
    const isError = !memberOnly && (audiosQuery.isError || commentsQuery.isError);
    const hasNoMaterial =
        !memberOnly && !isLoading && !isError && participantsWithMaterial.length === 0;

    return (
        <div className="mt-5 border border-slate-100 rounded-xl bg-slate-50/60 p-4 space-y-3">
            <div className="flex items-center gap-2">
                <Mic className="size-4 text-slate-500" aria-hidden="true" />
                <h3 className="text-sm font-black text-slate-700">
                    {t('admin.analysis.factor_voices.title', 'Voices on Factor {{n}}', {
                        n: factorNumber,
                    })}
                </h3>

                <div className="relative">
                    <button
                        type="button"
                        onClick={() => setTooltipOpen((o) => !o)}
                        onBlur={() => setTooltipOpen(false)}
                        className="text-slate-500 hover:text-slate-600 transition-colors"
                        aria-label={t(
                            'admin.analysis.factor_voices.context_aria',
                            'About this panel'
                        )}
                    >
                        <Info className="size-3.5" aria-hidden="true" />
                    </button>
                    {tooltipOpen && (
                        <div className="absolute left-0 top-6 z-20 w-72 rounded-lg bg-white border border-slate-200 shadow-lg p-3 text-xs text-slate-600 leading-relaxed">
                            {t(
                                'admin.analysis.factor_voices.context',
                                "Ground factor interpretation in participants' own words: their audio rationales and their written card comments."
                            )}
                        </div>
                    )}
                </div>
            </div>

            {isLoading && (
                <div
                    className="flex items-center gap-2 text-sm text-slate-500 py-2"
                    role="status"
                    aria-live="polite"
                >
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    {t('admin.analysis.factor_voices.loading', 'Loading recordings…')}
                </div>
            )}

            {memberOnly && (
                <p className="text-xs text-slate-600 py-1">
                    {t(
                        'admin.data.errors.member_only',
                        'Only project members can see individual responses. Ask the project owner for the Member role.'
                    )}
                </p>
            )}

            {isError && (
                <div
                    className="flex items-center gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700"
                    role="alert"
                >
                    <AlertTriangle className="size-4 flex-shrink-0" aria-hidden="true" />
                    {t(
                        'admin.analysis.factor_voices.error',
                        'Could not load audio recordings. Please try again.'
                    )}
                </div>
            )}

            {hasNoMaterial && (
                <p className="text-xs text-slate-500 italic py-1">
                    {t(
                        'admin.analysis.factor_voices.no_material',
                        'No post-sort audio recordings or written comments from participants flagged on this factor.'
                    )}
                </p>
            )}

            {!isLoading && !isError && participantsWithMaterial.length > 0 && (
                <div className="space-y-3">
                    {participantsWithMaterial.map((p) => (
                        <ParticipantMaterialCard
                            key={p.db_id}
                            label={p.label}
                            deltaLoading={deltaByParticipant?.get(p.db_id)}
                            recordings={recordingsByParticipant.get(p.db_id) ?? []}
                            comments={commentsByParticipant.get(p.db_id) ?? []}
                            questionsMap={postsortQuestionsMap}
                            language={i18n.language}
                            onInsertCommentQuote={onInsertCommentQuote}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
