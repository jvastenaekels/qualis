import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { MemoCommentRead, MemoEntryRead, MemoEntryUpdate } from '@/api/model';
import { savedMeanwhile } from '@/hooks/admin/useMemoSection';
import { CommentThread } from './CommentThread';

interface ProjectMemberLite {
    user_id: number;
    display_name: string;
}

interface Props {
    entry: MemoEntryRead;
    canEdit: boolean;
    isOwner: boolean;
    currentUserId: number;
    members: ProjectMemberLite[];
    showResolved: boolean;
    onEditEntry: (id: number, patch: MemoEntryUpdate) => Promise<unknown>;
    onDeleteEntry: (id: number) => Promise<void>;
    onPostComment: (entryId: number, body: string, mentions: number[]) => Promise<unknown>;
    onEditComment: (commentId: number, body: string) => Promise<unknown>;
    onDeleteComment: (commentId: number) => Promise<void>;
    onToggleResolve: (comment: MemoCommentRead) => Promise<void>;
}

interface EditorProps {
    entry: MemoEntryRead;
    onSave: Props['onEditEntry'];
    onClose: () => void;
}

function EntryEditor({ entry, onSave, onClose }: EditorProps) {
    const { t } = useTranslation();
    const [title, setTitle] = useState(entry.title);
    const [body, setBody] = useState(entry.body);
    // The last version this person has seen: saving replaces that one, never another.
    const [seen, setSeen] = useState(entry);
    const [overtaken, setOvertaken] = useState(false);
    const [saving, setSaving] = useState(false);

    const save = async () => {
        setSaving(true);
        try {
            await onSave(entry.id, { title, body, expected_updated_at: seen.updated_at });
            onClose();
        } catch (error) {
            const theirs = savedMeanwhile(error);
            if (theirs) {
                setSeen(theirs);
                setOvertaken(true);
            } else {
                toast.error(t('admin.memo.save_error', 'Could not save memo. Try again.'));
            }
            setSaving(false);
        }
    };

    return (
        <div className="space-y-2">
            <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                aria-label={t('admin.memo.entry_title_aria', 'Section title')}
                className="w-full text-sm font-bold rounded-md border px-2 py-1"
            />
            <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={4}
                aria-label={t('admin.memo.entry_body_aria', 'Entry body')}
                className="w-full text-sm rounded-md border px-2 py-1"
            />
            {overtaken && (
                <div
                    role="alert"
                    className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900 space-y-1"
                >
                    <p>
                        {t(
                            'admin.memo.changed_elsewhere',
                            'Someone else saved this entry while you were writing. Your text is still above. Save replaces the version below, Cancel keeps it.'
                        )}
                    </p>
                    <p className="font-bold">{seen.title}</p>
                    <p className="whitespace-pre-wrap">{seen.body}</p>
                </div>
            )}
            <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={onClose}>
                    {t('admin.memo.cancel', 'Cancel')}
                </Button>
                <Button size="sm" onClick={save} disabled={saving}>
                    {t('admin.memo.save', 'Save')}
                </Button>
            </div>
        </div>
    );
}

export function MemoEntry({
    entry,
    canEdit,
    isOwner,
    currentUserId,
    members,
    showResolved,
    onEditEntry,
    onDeleteEntry,
    onPostComment,
    onEditComment,
    onDeleteComment,
    onToggleResolve,
}: Props) {
    const { t } = useTranslation();
    const [editing, setEditing] = useState(false);
    const [showThread, setShowThread] = useState(false);

    const visibleCommentCount = entry.comments.filter(
        (c) => !c.deleted && (showResolved || !c.resolved)
    ).length;

    return (
        <div className="border rounded-xl bg-white">
            <div className="p-3 border-b">
                {editing ? (
                    <EntryEditor
                        entry={entry}
                        onSave={onEditEntry}
                        onClose={() => setEditing(false)}
                    />
                ) : (
                    <div>
                        <div className="flex items-baseline justify-between">
                            <h4 className="text-sm font-bold text-slate-900">{entry.title}</h4>
                            {canEdit && (
                                <div className="flex gap-2 text-xs">
                                    <button
                                        type="button"
                                        className="text-indigo-600 hover:underline"
                                        onClick={() => setEditing(true)}
                                    >
                                        {t('admin.memo.edit', 'Edit')}
                                    </button>
                                    <button
                                        type="button"
                                        className="text-rose-600 hover:underline"
                                        onClick={() => {
                                            if (
                                                window.confirm(
                                                    t(
                                                        'admin.memo.delete_entry_confirm',
                                                        'Delete this entry and all its comments?'
                                                    )
                                                )
                                            ) {
                                                onDeleteEntry(entry.id);
                                            }
                                        }}
                                    >
                                        {t('admin.memo.delete', 'Delete')}
                                    </button>
                                </div>
                            )}
                        </div>
                        {entry.body && (
                            <p className="text-sm text-slate-700 whitespace-pre-wrap mt-1">
                                {entry.body}
                            </p>
                        )}
                    </div>
                )}
            </div>
            <button
                type="button"
                className="text-xs text-slate-600 px-3 py-2 hover:bg-slate-50 w-full text-left"
                onClick={() => setShowThread((s) => !s)}
            >
                {visibleCommentCount === 1
                    ? t('admin.memo.comments_count_one', '{{n}} comment', {
                          n: 1,
                      })
                    : t('admin.memo.comments_count_other', '{{n}} comments', {
                          n: visibleCommentCount,
                      })}
            </button>
            {showThread && (
                <div className="p-3 bg-slate-50/50">
                    <CommentThread
                        comments={entry.comments}
                        showResolved={showResolved}
                        currentUserId={currentUserId}
                        isOwner={isOwner}
                        members={members}
                        onPost={(b, m) => onPostComment(entry.id, b, m).then(() => undefined)}
                        onEdit={(id, b) => onEditComment(id, b).then(() => undefined)}
                        onDelete={onDeleteComment}
                        onToggleResolve={onToggleResolve}
                    />
                </div>
            )}
        </div>
    );
}
