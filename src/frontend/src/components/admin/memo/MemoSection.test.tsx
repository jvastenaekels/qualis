/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test-utils/test-utils';
import { MemoSection } from './MemoSection';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';

vi.mock('@/api/generated', () => ({
    getConcourseMemoApiAdminConcoursesCidMemoGet: vi.fn().mockResolvedValue({
        parent_type: 'concourse',
        parent_id: 42,
        entries: [],
    }),
    getStudyMemoApiAdminStudiesSidMemoGet: vi.fn(),
    getTemplatesApiAdminMemoTemplatesGet: vi
        .fn()
        .mockResolvedValue([
            { title: 'Sources canvassed', description: 'Where did the items come from?' },
        ]),
    createConcourseEntryApiAdminConcoursesCidMemoEntriesPost: vi.fn().mockResolvedValue({
        id: 1,
        parent_type: 'concourse',
        parent_id: 42,
        title: 'Sources canvassed',
        body: '',
        position: 10,
        created_at: '2026-04-30T12:00:00Z',
        updated_at: '2026-04-30T12:00:00Z',
        created_by: 1,
        last_edited_by: 1,
        comments: [],
    }),
    createStudyEntryApiAdminStudiesSidMemoEntriesPost: vi.fn(),
    updateEntryApiAdminMemoEntriesEidPatch: vi.fn(),
    deleteEntryApiAdminMemoEntriesEidDelete: vi.fn(),
    postCommentApiAdminMemoEntriesEidCommentsPost: vi.fn().mockResolvedValue({
        id: 99,
        entry_id: 1,
        user_id: 1,
        body: 'first thought',
        mentions: [],
        resolved: false,
        resolved_at: null,
        resolved_by: null,
        deleted: false,
        created_at: '2026-04-30T13:00:00Z',
        updated_at: '2026-04-30T13:00:00Z',
    }),
    updateCommentApiAdminMemoCommentsCidPatch: vi.fn(),
    deleteCommentApiAdminMemoCommentsCidDelete: vi.fn(),
    resolveCommentApiAdminMemoCommentsCidResolvePost: vi.fn(),
    unresolveCommentApiAdminMemoCommentsCidUnresolvePost: vi.fn(),
}));

vi.mock('sonner', () => ({
    toast: { error: vi.fn() },
}));

beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
});

describe('MemoSection', () => {
    it('adds an entry from a template', async () => {
        const user = userEvent.setup();
        // Re-apply default mocks after clearAllMocks
        const api = await import('@/api/generated');
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getConcourseMemoApiAdminConcoursesCidMemoGet as any).mockResolvedValue({
            parent_type: 'concourse',
            parent_id: 42,
            entries: [],
        });
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getTemplatesApiAdminMemoTemplatesGet as any).mockResolvedValue([
            { title: 'Sources canvassed', description: 'Where did the items come from?' },
        ]);
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.createConcourseEntryApiAdminConcoursesCidMemoEntriesPost as any).mockResolvedValue({
            id: 1,
            parent_type: 'concourse',
            parent_id: 42,
            title: 'Sources canvassed',
            body: '',
            position: 10,
            created_at: '2026-04-30T12:00:00Z',
            updated_at: '2026-04-30T12:00:00Z',
            created_by: 1,
            last_edited_by: 1,
            comments: [],
        });

        renderWithProviders(
            <MemoSection
                parentType="concourse"
                parentId={42}
                currentUserId={1}
                isOwner
                canEdit
                members={[{ user_id: 1, display_name: 'me' }]}
            />
        );
        await waitFor(() => expect(screen.getByText(/Insert from template/i)).toBeInTheDocument());
        await user.click(screen.getByText(/Insert from template/i));
        // Click the menu item — it appears in the Radix portal
        await user.click(await screen.findByRole('menuitem', { name: 'Sources canvassed' }));
        // After insertion the entry heading is rendered
        await waitFor(() =>
            expect(screen.getByRole('heading', { name: 'Sources canvassed' })).toBeInTheDocument()
        );
    });

    it('posts a comment after expanding the thread', async () => {
        const user = userEvent.setup();
        const api = await import('@/api/generated');
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getConcourseMemoApiAdminConcoursesCidMemoGet as any).mockResolvedValue({
            parent_type: 'concourse',
            parent_id: 42,
            entries: [
                {
                    id: 1,
                    parent_type: 'concourse',
                    parent_id: 42,
                    title: 'Sources canvassed',
                    body: '',
                    position: 10,
                    created_at: '2026-04-30T12:00:00Z',
                    updated_at: '2026-04-30T12:00:00Z',
                    created_by: 1,
                    last_edited_by: 1,
                    comments: [],
                },
            ],
        });
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getTemplatesApiAdminMemoTemplatesGet as any).mockResolvedValue([]);
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.postCommentApiAdminMemoEntriesEidCommentsPost as any).mockResolvedValue({
            id: 99,
            entry_id: 1,
            user_id: 1,
            body: 'first thought',
            mentions: [],
            resolved: false,
            resolved_at: null,
            resolved_by: null,
            deleted: false,
            created_at: '2026-04-30T13:00:00Z',
            updated_at: '2026-04-30T13:00:00Z',
        });

        renderWithProviders(
            <MemoSection
                parentType="concourse"
                parentId={42}
                currentUserId={1}
                isOwner
                canEdit
                members={[{ user_id: 1, display_name: 'me' }]}
            />
        );
        await waitFor(() => expect(screen.getByText('Sources canvassed')).toBeInTheDocument());

        // Expand the thread
        await user.click(screen.getByText(/0 comments/i));
        const textarea = screen.getByPlaceholderText(/Write a comment/i);
        await user.type(textarea, 'first thought');
        await user.click(screen.getByRole('button', { name: /Post/i }));

        await waitFor(() => expect(screen.getByText('first thought')).toBeInTheDocument());
    });

    it('names the new-entry title field — gate-invisible until Task 6.7h added <input> to NAME_BEARING', async () => {
        const user = userEvent.setup();
        const api = await import('@/api/generated');
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getConcourseMemoApiAdminConcoursesCidMemoGet as any).mockResolvedValue({
            parent_type: 'concourse',
            parent_id: 42,
            entries: [],
        });

        renderWithProviders(
            <MemoSection
                parentType="concourse"
                parentId={42}
                currentUserId={1}
                isOwner
                canEdit
                members={[{ user_id: 1, display_name: 'me' }]}
            />
        );
        await waitFor(() => expect(screen.getByText('Add entry')).toBeInTheDocument());
        await user.click(screen.getByText('Add entry'));

        expect(screen.getByRole('textbox', { name: 'Section title' })).toBeInTheDocument();
    });

    it("names the existing entry's title field while editing it (Task 6.7h)", async () => {
        const user = userEvent.setup();
        const api = await import('@/api/generated');
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getConcourseMemoApiAdminConcoursesCidMemoGet as any).mockResolvedValue({
            parent_type: 'concourse',
            parent_id: 42,
            entries: [
                {
                    id: 1,
                    parent_type: 'concourse',
                    parent_id: 42,
                    title: 'Sources canvassed',
                    body: '',
                    position: 10,
                    created_at: '2026-04-30T12:00:00Z',
                    updated_at: '2026-04-30T12:00:00Z',
                    created_by: 1,
                    last_edited_by: 1,
                    comments: [],
                },
            ],
        });
        // biome-ignore lint/suspicious/noExplicitAny: test mock
        (api.getTemplatesApiAdminMemoTemplatesGet as any).mockResolvedValue([]);

        renderWithProviders(
            <MemoSection
                parentType="concourse"
                parentId={42}
                currentUserId={1}
                isOwner
                canEdit
                members={[{ user_id: 1, display_name: 'me' }]}
            />
        );
        await waitFor(() => expect(screen.getByText('Sources canvassed')).toBeInTheDocument());
        await user.click(screen.getByText('Edit'));

        expect(screen.getByRole('textbox', { name: 'Section title' })).toBeInTheDocument();
    });

    const ENTRY = {
        id: 1,
        parent_type: 'concourse' as const,
        parent_id: 42,
        title: 'Sources',
        body: 'first',
        position: 10,
        created_at: '2026-04-30T12:00:00Z',
        updated_at: '2026-04-30T12:00:00Z',
        created_by: 1,
        last_edited_by: 1,
        comments: [],
    };
    const show = async (entry: Omit<typeof ENTRY, 'comments'> & { comments: unknown[] }) => {
        const api = await import('@/api/generated');
        vi.mocked(api.getTemplatesApiAdminMemoTemplatesGet).mockResolvedValue([]);
        vi.mocked(api.getConcourseMemoApiAdminConcoursesCidMemoGet).mockResolvedValue({
            parent_type: 'concourse',
            parent_id: 42,
            entries: [entry as typeof ENTRY],
        });
        renderWithProviders(
            <MemoSection
                parentType="concourse"
                parentId={42}
                currentUserId={1}
                isOwner
                canEdit
                members={[{ user_id: 1, display_name: 'me' }]}
            />
        );
        await screen.findByRole('heading', { name: entry.title });
        return vi.mocked(api.updateEntryApiAdminMemoEntriesEidPatch);
    };

    it('keeps the typed text and shows the saved version when someone else saved first', async () => {
        const user = userEvent.setup();
        const patch = await show(ENTRY);
        const theirs = { ...ENTRY, body: 'theirs', updated_at: '2026-04-30T12:05:00Z' };
        patch.mockRejectedValueOnce(
            new ApiError(409, 'memo_entry_changed', 'conflict', { server_state: theirs })
        );
        await user.click(screen.getByText('Edit'));
        const body = screen.getByRole('textbox', { name: 'Entry body' });
        await user.clear(body);
        await user.type(body, 'mine');
        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('theirs');
        expect(body).toHaveValue('mine');
        expect(patch).toHaveBeenLastCalledWith(1, {
            title: 'Sources',
            body: 'mine',
            expected_updated_at: ENTRY.updated_at,
        });

        // Having read it, one may keep one's own text.
        patch.mockResolvedValueOnce({ ...theirs, body: 'mine' });
        await user.click(screen.getByRole('button', { name: 'Save' }));
        expect(patch).toHaveBeenLastCalledWith(
            1,
            expect.objectContaining({ body: 'mine', expected_updated_at: theirs.updated_at })
        );
        await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
        expect(screen.getByText('mine')).toBeInTheDocument();
    });

    it('takes the other version on Cancel, and starts from it next time', async () => {
        const user = userEvent.setup();
        const patch = await show(ENTRY);
        patch.mockRejectedValueOnce(
            new ApiError(409, 'memo_entry_changed', 'conflict', {
                server_state: { ...ENTRY, body: 'theirs' },
            })
        );
        await user.click(screen.getByText('Edit'));
        await user.type(screen.getByRole('textbox', { name: 'Entry body' }), ' and mine');
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await screen.findByRole('alert');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));

        expect(screen.getByText('theirs')).toBeInTheDocument();
        await user.click(screen.getByText('Edit'));
        expect(screen.getByRole('textbox', { name: 'Entry body' })).toHaveValue('theirs');
    });

    it('says so when a save fails, and keeps the text', async () => {
        const user = userEvent.setup();
        const patch = await show(ENTRY);
        patch.mockRejectedValueOnce(new Error('network down'));
        await user.click(screen.getByText('Edit'));
        await user.type(screen.getByRole('textbox', { name: 'Entry body' }), ' and more');
        await user.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not save memo/i))
        );
        expect(screen.getByRole('textbox', { name: 'Entry body' })).toHaveValue('first and more');
    });

    it('marks the memo as seen once the entries are there, and keeps the mentions on screen', async () => {
        await show({
            ...ENTRY,
            comments: [
                {
                    id: 10,
                    entry_id: 1,
                    user_id: 2,
                    body: 'what do you think?',
                    mentions: [1],
                    resolved: false,
                    resolved_at: null,
                    resolved_by: null,
                    deleted: false,
                    created_at: '2026-04-30T12:00:00Z',
                    updated_at: '2026-04-30T12:00:00Z',
                },
            ],
        });
        await waitFor(() =>
            expect(localStorage.getItem('memo-last-seen:1:concourse:42')).not.toBeNull()
        );
        expect(screen.getByText('what do you think?')).toBeInTheDocument();
    });
});
