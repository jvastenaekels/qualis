import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router-dom';
import { toast } from 'sonner';

/**
 * Keeps the participant on the page while it records or uploads. Leaving loses a running
 * recording; leaving an upload lets the answers be submitted before it arrives.
 */
export function useAudioInProgress(isUploading: boolean) {
    const { t } = useTranslation();
    const recording = useRef(new Set<string>());
    const isBusy = () => recording.current.size > 0 || isUploading;

    const onRecordingChange = useCallback((questionKey: string, isRecording: boolean) => {
        if (isRecording) recording.current.add(questionKey);
        else recording.current.delete(questionKey);
    }, []);

    const explain = useCallback(() => {
        toast.info(
            recording.current.size > 0
                ? t('audio.error.recording_in_progress', 'Stop the recording before you continue.')
                : t('audio.error.upload_in_progress', 'Please wait for audio upload to finish.')
        );
    }, [t]);

    // The steps in the header and the Back button of the browser. The language is in the
    // address too, but changing it stays on the page.
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            isBusy() && currentLocation.pathname !== nextLocation.pathname
    );
    useEffect(() => {
        if (blocker.state !== 'blocked') return;
        explain();
        blocker.reset();
    }, [blocker, explain]);

    /** `leave` as a click handler that waits for the audio: the wizard's steps share one address. */
    const unlessBusy = (leave: () => void) => () => (isBusy() ? explain() : leave());

    return { onRecordingChange, unlessBusy };
}
