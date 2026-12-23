/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { useCallback, useEffect, useState } from 'react';
import { type Blocker, useBlocker } from 'react-router-dom';

/** The address without the pinned comparison, which leaves the open note in place. */
function withoutComparison({ pathname, search }: { pathname: string; search: string }): string {
    const params = new URLSearchParams(search);
    params.delete('compareTo');
    return `${pathname}?${params}`;
}

/**
 * Hold back navigation while a factor note is being written. The factor, the result, the
 * tab and the view are all in the address, so one blocker covers every way to leave.
 */
export function useUnsavedNotes(): {
    blocker: Blocker;
    onUnsavedChange: (factorIndex: number, isUnsaved: boolean) => void;
} {
    const [unsaved, setUnsaved] = useState<readonly number[]>([]);
    const hasUnsaved = unsaved.length > 0;

    const onUnsavedChange = useCallback((factorIndex: number, isUnsaved: boolean) => {
        setUnsaved((previous) => {
            const others = previous.filter((f) => f !== factorIndex);
            return isUnsaved ? [...others, factorIndex] : others;
        });
    }, []);

    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            hasUnsaved && withoutComparison(currentLocation) !== withoutComparison(nextLocation)
    );

    useEffect(() => {
        if (!hasUnsaved) return;
        const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener('beforeunload', askFirst);
        return () => window.removeEventListener('beforeunload', askFirst);
    }, [hasUnsaved]);

    return { blocker, onUnsavedChange };
}
