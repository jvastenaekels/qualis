import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getStudyMemoUnreadApiAdminStudiesSidMemoUnreadGet } from '@/api/generated';
import { bumpLastSeen } from '@/components/admin/memo/memoLastSeen';
import { useMemoUnreadBadge } from './useMemoUnreadBadge';

vi.mock('@/api/generated', () => ({
    getConcourseMemoUnreadApiAdminConcoursesCidMemoUnreadGet: vi.fn(),
    getStudyMemoUnreadApiAdminStudiesSidMemoUnreadGet: vi.fn(),
}));
const unread = vi.mocked(getStudyMemoUnreadApiAdminStudiesSidMemoUnreadGet);

describe('useMemoUnreadBadge', () => {
    beforeEach(() => localStorage.clear());

    it('clears when the memo is shown', async () => {
        unread.mockResolvedValue(3);
        const { result } = renderHook(() => useMemoUnreadBadge('study', 7, 1));
        await waitFor(() => expect(result.current).toBe(3));
        act(() => bumpLastSeen(1, 'study', 7));
        expect(result.current).toBe(0);
    });

    it('stays clear when the count arrives after the memo was shown', async () => {
        let answer: (n: number) => void = () => undefined;
        unread.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        const { result } = renderHook(() => useMemoUnreadBadge('study', 7, 1));
        act(() => bumpLastSeen(1, 'study', 7));
        await act(async () => answer(3));
        expect(result.current).toBe(0);
    });
});
