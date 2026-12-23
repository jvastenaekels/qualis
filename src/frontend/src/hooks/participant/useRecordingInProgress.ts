import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

/** Keeps the participant on the page while one of its recorders is running: leaving loses it. */
export function useRecordingInProgress() {
    const { t } = useTranslation();
    const running = useRef(new Set<string>());

    const onRecordingChange = useCallback((questionKey: string, recording: boolean) => {
        if (recording) running.current.add(questionKey);
        else running.current.delete(questionKey);
    }, []);

    /** `leave` as a click handler that first asks to stop the recording. */
    const unlessRecording = (leave: () => void) => () => {
        if (running.current.size === 0) return leave();
        toast.info(
            t('audio.error.recording_in_progress', 'Stop the recording before you continue.')
        );
    };

    return { onRecordingChange, unlessRecording };
}
