import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import type { AudioRecorderProps } from '@/hooks/participant/useAudioRecorder';
import type { StudyConfig } from '@/schemas/study';
import { useConfigStore } from '@/store/useConfigStore';
import { usePlatformConfigStore } from '@/store/usePlatformConfigStore';
import { useResponseStore } from '@/store/useResponseStore';
import { useSessionStore } from '@/store/useSessionStore';
import { renderWithProviders } from '@/test-utils/test-utils';
import { Step1_Feedback } from './Step1_Feedback';
import { Step2_Questionnaire } from './Step2_Questionnaire';

const api = vi.hoisted(() => ({ remove: vi.fn(), upload: vi.fn() }));
const leave = vi.hoisted(() => vi.fn());
let recorder: AudioRecorderProps;

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => leave,
    // Covered in useAudioInProgress.test.tsx, with a real router.
    useBlocker: () => ({ state: 'unblocked' }),
}));
vi.mock('@/api/generated', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/api/generated')>()),
    deleteAudioRecordingApiAudioRecordingIdDelete: api.remove,
    uploadAudioApiAudioUploadPost: api.upload,
}));
// Only the recorder's screen is replaced: the pages' own handlers run.
vi.mock('@/components/audio/AudioRecorder', () => ({
    AudioRecorder: (props: AudioRecorderProps) => {
        recorder = props;
        return null;
    },
}));

const STEPS = [
    ['the comments', 'card_1', <Step1_Feedback key="1" onNext={leave} />],
    [
        'the questionnaire',
        'question_q1',
        <Step2_Questionnaire key="2" onBack={leave} onSubmit={leave} isLoading={false} />,
    ],
] as const;

describe.each(STEPS)('Recording on the page of %s', (_name, key, step) => {
    beforeEach(() => {
        vi.clearAllMocks();
        usePlatformConfigStore.setState({ audioStorage: 'available' });
        useConfigStore.setState({
            config: {
                grid_config: [
                    { score: -4, capacity: 1 },
                    { score: 4, capacity: 1 },
                ],
                statements: [{ id: 1, text: 'S1' }],
                postsort_config: {
                    extreme_columns: [-4, 4],
                    allow_random_comments: false,
                    missing_statements_enabled: false,
                    audio: { enabled: true },
                    questions: { q1: { type: 'text_audio', label: 'Why?', required: false } },
                },
            } as unknown as StudyConfig,
        });
        useSessionStore.setState({ token: 'T', isPilotMode: false });
        useResponseStore.setState({ qsort: [{ statementId: 1, col: 0, row: 0 }] });
        useResponseStore.getState().setPostSortResponse('card_comments', { 1: 'Because.' });
        useResponseStore.getState().setAudioRecording(key, {
            id: 5,
            question_key: key,
            file_size_bytes: 1,
            duration_seconds: 1,
            presigned_url: 'https://audio.test/5',
            created_at: new Date().toISOString(),
        });
    });

    const stored = () => useResponseStore.getState().getAudioRecording(key);

    it('no button leaves the page until the recording stops', async () => {
        renderWithProviders(step);
        const buttons = [
            screen.getByRole('button', { name: /back/i }),
            screen.getByTestId(/postsort-(step1-next|submit)-btn/),
        ];

        act(() => recorder.onRecordingChange?.(key, true));
        for (const button of buttons) fireEvent.click(button);
        // The questionnaire checks its answers first, which takes a moment.
        await act(async () => {});
        expect(leave).not.toHaveBeenCalled();
        expect(toast.info).toHaveBeenCalledTimes(2);
        expect(toast.info).toHaveBeenCalledWith('Stop the recording before you continue.');

        act(() => recorder.onRecordingChange?.(key, false));
        for (const button of buttons) fireEvent.click(button);
        await waitFor(() => expect(leave).toHaveBeenCalledTimes(2));
    });

    it('Back waits for the end of the upload, or the answers could leave without it', async () => {
        let finish: (response: object) => void = () => {};
        api.upload.mockReturnValue(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        renderWithProviders(step);
        const back = screen.getByRole('button', { name: /back/i });

        let sent: Promise<void> = Promise.resolve();
        act(() => {
            sent = recorder.onRecordingComplete(new Blob(['a']), 1);
        });
        fireEvent.click(back);
        expect(leave).not.toHaveBeenCalled();
        expect(toast.info).toHaveBeenCalledWith('Please wait for audio upload to finish.');

        await act(async () => {
            finish({ recording_id: 6, presigned_url: 'https://audio.test/6' });
            await sent;
        });
        fireEvent.click(back);
        expect(leave).toHaveBeenCalledTimes(1);
    });

    it('a failed deletion is an error, and the recording stays', async () => {
        api.remove.mockRejectedValue(new ApiError(500, 'boom'));
        renderWithProviders(step);

        await expect(recorder.onRecordingDeleted()).rejects.toThrow('boom');
        expect(stored()?.id).toBe(5);
    });

    it('a recording the server no longer has counts as deleted', async () => {
        api.remove.mockRejectedValue(new ApiError(404, 'gone'));
        renderWithProviders(step);

        await act(async () => recorder.onRecordingDeleted());
        expect(stored()).toBeNull();
    });
});
