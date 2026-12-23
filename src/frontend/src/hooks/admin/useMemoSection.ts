/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * useMemoSection hook
 *
 * Encapsulates data fetch, derived state, and optimistic mutations for the
 * MemoSection component. The component receives this hook's return value and
 * renders JSX from it.
 *
 * Note on orval wrapper shape: customInstance<T> returns Promise<T> directly
 * (no { data } envelope). All API calls are awaited to their value type.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { AdminService } from '@/api/admin';
import { ApiError } from '@/api/client';
import {
    createConcourseEntryApiAdminConcoursesCidMemoEntriesPost,
    createStudyEntryApiAdminStudiesSidMemoEntriesPost,
    deleteCommentApiAdminMemoCommentsCidDelete,
    deleteEntryApiAdminMemoEntriesEidDelete,
    getConcourseMemoApiAdminConcoursesCidMemoGet,
    getStudyMemoApiAdminStudiesSidMemoGet,
    getTemplatesApiAdminMemoTemplatesGet,
    postCommentApiAdminMemoEntriesEidCommentsPost,
    resolveCommentApiAdminMemoCommentsCidResolvePost,
    unresolveCommentApiAdminMemoCommentsCidUnresolvePost,
    updateCommentApiAdminMemoCommentsCidPatch,
    updateEntryApiAdminMemoEntriesEidPatch,
} from '@/api/generated';
import type {
    MemoCommentRead,
    MemoEntryCreate,
    MemoEntryRead,
    MemoEntryUpdate,
    MemoRead,
    MemoTemplate,
} from '@/api/model';
import { bumpLastSeen, getLastSeen } from '@/components/admin/memo/memoLastSeen';
import { downloadBlob } from '@/utils/downloadBlob';

export interface ProjectMemberLite {
    user_id: number;
    display_name: string;
}

export type MemoParentType = 'concourse' | 'study';

/** The entry as someone else saved it, when that is why ours was refused. */
export function savedMeanwhile(error: unknown): MemoEntryRead | null {
    if (!(error instanceof ApiError) || error.status !== 409) return null;
    return (error.details as { server_state?: MemoEntryRead } | undefined)?.server_state ?? null;
}

interface UseMemoSectionArgs {
    parentType: MemoParentType;
    parentId: number;
    currentUserId: number;
    projectMembers: ProjectMemberLite[];
}

export function useMemoSection({
    parentType,
    parentId,
    currentUserId,
    projectMembers,
}: UseMemoSectionArgs) {
    const { t } = useTranslation();
    const [memo, setMemo] = useState<MemoRead | null>(null);
    const [templates, setTemplates] = useState<MemoTemplate[]>([]);
    const [showResolved, setShowResolved] = useState(false);
    const [lastSeenAt, setLastSeenAt] = useState(() =>
        getLastSeen(currentUserId, parentType, parentId)
    );
    // Showing the memo marks it as seen; the mentions it opened with stay on screen.
    const [seenBeforeOpening] = useState(lastSeenAt);

    const fetchMemo = useCallback(async (): Promise<MemoRead> => {
        const result =
            parentType === 'concourse'
                ? await getConcourseMemoApiAdminConcoursesCidMemoGet(parentId)
                : await getStudyMemoApiAdminStudiesSidMemoGet(parentId);
        return result;
    }, [parentType, parentId]);

    useEffect(() => {
        let cancelled = false;
        fetchMemo()
            .then((m) => {
                if (!cancelled) setMemo(m);
            })
            .catch(() => {
                if (!cancelled) {
                    toast.error(
                        t(
                            'admin.memo.load_error',
                            'Could not load memo. Refresh the page to retry.'
                        )
                    );
                }
            });
        getTemplatesApiAdminMemoTemplatesGet({ parent_type: parentType })
            .then((res) => {
                if (!cancelled) setTemplates(res);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [fetchMemo, parentType, t]);

    const entries: MemoEntryRead[] = useMemo(() => memo?.entries ?? [], [memo]);

    const allComments: MemoCommentRead[] = useMemo(
        () => entries.flatMap((e) => e.comments),
        [entries]
    );

    const unreadCount = useMemo(
        () =>
            allComments.filter(
                (c) => !c.deleted && c.created_at > lastSeenAt && c.user_id !== currentUserId
            ).length,
        [allComments, lastSeenAt, currentUserId]
    );

    const mentionsForYou = useMemo(
        () =>
            allComments.filter(
                (c) =>
                    !c.deleted &&
                    !c.resolved &&
                    c.mentions.includes(currentUserId) &&
                    c.created_at > seenBeforeOpening
            ),
        [allComments, currentUserId, seenBeforeOpening]
    );

    const markSeen = useCallback(() => {
        bumpLastSeen(currentUserId, parentType, parentId);
        setLastSeenAt(new Date().toISOString());
    }, [currentUserId, parentType, parentId]);

    const refetch = useCallback(async () => {
        const m = await fetchMemo();
        setMemo(m);
    }, [fetchMemo]);

    const exportMemo = useCallback(async (): Promise<void> => {
        try {
            const blob =
                parentType === 'concourse'
                    ? await AdminService.exportConcourseMemo(parentId)
                    : await AdminService.exportStudyMemo(parentId);
            downloadBlob(blob, `memo_${parentType}_${parentId}.md`);
            toast.success(t('admin.export.success', 'Export successful'));
        } catch {
            toast.error(t('admin.export.error', 'Export failed. Try again.'));
        }
    }, [parentType, parentId, t]);

    const addEntry = useCallback(
        async (payload: MemoEntryCreate): Promise<MemoEntryRead> => {
            const created =
                parentType === 'concourse'
                    ? await createConcourseEntryApiAdminConcoursesCidMemoEntriesPost(
                          parentId,
                          payload
                      )
                    : await createStudyEntryApiAdminStudiesSidMemoEntriesPost(parentId, payload);
            setMemo((m) =>
                m
                    ? {
                          ...m,
                          entries: [...m.entries, created].sort((a, b) => a.position - b.position),
                      }
                    : m
            );
            return created;
        },
        [parentType, parentId]
    );

    const editEntry = useCallback(
        async (entryId: number, patch: MemoEntryUpdate): Promise<MemoEntryRead> => {
            const show = (entry: MemoEntryRead) =>
                setMemo((m) =>
                    m ? { ...m, entries: m.entries.map((e) => (e.id === entryId ? entry : e)) } : m
                );
            try {
                const updated = await updateEntryApiAdminMemoEntriesEidPatch(entryId, patch);
                show(updated);
                return updated;
            } catch (error) {
                const saved = savedMeanwhile(error);
                if (saved) show(saved);
                throw error;
            }
        },
        []
    );

    const removeEntry = useCallback(async (entryId: number): Promise<void> => {
        await deleteEntryApiAdminMemoEntriesEidDelete(entryId);
        setMemo((m) => (m ? { ...m, entries: m.entries.filter((e) => e.id !== entryId) } : m));
    }, []);

    const addComment = useCallback(
        async (entryId: number, body: string, mentions: number[]): Promise<MemoCommentRead> => {
            const created = await postCommentApiAdminMemoEntriesEidCommentsPost(entryId, {
                body,
                mentions,
            });
            setMemo((m) =>
                m
                    ? {
                          ...m,
                          entries: m.entries.map((e) =>
                              e.id === entryId ? { ...e, comments: [...e.comments, created] } : e
                          ),
                      }
                    : m
            );
            return created;
        },
        []
    );

    const editComment = useCallback(
        async (commentId: number, body: string): Promise<MemoCommentRead> => {
            const updated = await updateCommentApiAdminMemoCommentsCidPatch(commentId, { body });
            setMemo((m) =>
                m
                    ? {
                          ...m,
                          entries: m.entries.map((e) => ({
                              ...e,
                              comments: e.comments.map((c) => (c.id === commentId ? updated : c)),
                          })),
                      }
                    : m
            );
            return updated;
        },
        []
    );

    const removeComment = useCallback(async (commentId: number): Promise<void> => {
        const soft = await deleteCommentApiAdminMemoCommentsCidDelete(commentId);
        setMemo((m) =>
            m
                ? {
                      ...m,
                      entries: m.entries.map((e) => ({
                          ...e,
                          comments: e.comments.map((c) => (c.id === commentId ? soft : c)),
                      })),
                  }
                : m
        );
    }, []);

    const toggleResolve = useCallback(async (comment: MemoCommentRead): Promise<void> => {
        const updated = comment.resolved
            ? await unresolveCommentApiAdminMemoCommentsCidUnresolvePost(comment.id)
            : await resolveCommentApiAdminMemoCommentsCidResolvePost(comment.id);
        setMemo((m) =>
            m
                ? {
                      ...m,
                      entries: m.entries.map((e) => ({
                          ...e,
                          comments: e.comments.map((c) => (c.id === comment.id ? updated : c)),
                      })),
                  }
                : m
        );
    }, []);

    return {
        entries,
        templates,
        unreadCount,
        mentionsForYou,
        showResolved,
        setShowResolved,
        markSeen,
        refetch,
        exportMemo,
        addEntry,
        editEntry,
        removeEntry,
        addComment,
        editComment,
        removeComment,
        toggleResolve,
        projectMembers,
    };
}
