import { areStudiesEqual, projectStudyToUpdate, type SyncStatus } from '@/store/useStudyDesigner';
import { safeBrowserLocalStorage } from '@/store/safeStorage';
import { DEFAULT_STUDY_CONTENT } from '@/constants/studyDefaults';
import type { StudyRead, StudyTranslationRead, StudyUpdate } from '@/api/model';
import { mergeStudyUpdates, type MergeStudyResult } from '@/utils/mergeStudy';

type MergeFn = (
    local: StudyUpdate,
    server: StudyUpdate,
    original: StudyUpdate | null,
    strategy: 'local-wins'
) => MergeStudyResult;

export type ConflictResolution =
    | { kind: 'merged'; merged: StudyUpdate; warnings: string[] }
    | { kind: 'hard-conflict' };

/**
 * Resolve a 409 conflict by merging local draft against server state.
 * Caller must pre-convert serverRead/original to StudyUpdate via
 * projectStudyToUpdate before calling. Returns 'merged' with the merged
 * draft (and any warnings) on success, 'hard-conflict' otherwise.
 */
export function resolveServerConflict(
    draft: StudyUpdate,
    serverUpdate: StudyUpdate,
    originalUpdate: StudyUpdate | null,
    merge: MergeFn = mergeStudyUpdates
): ConflictResolution {
    const result = merge(draft, serverUpdate, originalUpdate, 'local-wins');
    if (result.success && result.merged) {
        return {
            kind: 'merged',
            merged: result.merged,
            warnings: result.warnings ?? [],
        };
    }
    return { kind: 'hard-conflict' };
}

/**
 * Apply locale-specific defaults to translations missing key fields. Mutates
 * the input draft in place (caller deep-clones first).
 */
export function applyTranslationDefaults(study: StudyRead): StudyRead {
    const studyWithDefaults = JSON.parse(JSON.stringify(study)) as StudyRead;

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: ports the page's defaults-application loop verbatim; cyclomatic complexity comes from independent field-by-field branches that are intentionally flat for legibility
    studyWithDefaults.translations?.forEach((tr: StudyTranslationRead) => {
        const defaults = DEFAULT_STUDY_CONTENT[tr.language_code] || DEFAULT_STUDY_CONTENT.en;
        if (!defaults) return;

        const fieldsToDefault = [
            'instructions',
            'consent_title',
            'consent_description',
            'pre_instruction',
            'condition_of_instruction',
        ] as const;

        for (const field of fieldsToDefault) {
            if (!tr[field] || tr[field]?.trim() === '') {
                tr[field] = defaults[field];
            }
        }

        if (!tr.methodology_tips || tr.methodology_tips.length === 0) {
            if (defaults.methodology_tips) {
                tr.methodology_tips = [...defaults.methodology_tips];
            }
        }

        if (!tr.process_steps || tr.process_steps.length === 0) {
            if (defaults.process_steps) {
                tr.process_steps = [...defaults.process_steps];
            }
        }
    });

    return studyWithDefaults;
}

const backupKey = (slug: string) => `qualis-draft-backup-${slug}`;

/** Keeps unsaved work in this browser, with the version it started from. */
export function writeDraftBackup(slug: string, draft: StudyUpdate, original: StudyRead | null) {
    safeBrowserLocalStorage.setItem(
        backupKey(slug),
        JSON.stringify({
            ...draft,
            _study_id: original?.id,
            _base: original && projectStudyToUpdate(original),
            _backup_at: new Date().toISOString(),
        })
    );
}

export function clearDraftBackup(slug: string): void {
    safeBrowserLocalStorage.removeItem(backupKey(slug));
}

/**
 * The work that was never saved, merged with what `study` has become since.
 * Null when there is none, or none that can be saved to this study.
 */
export function readDraftBackup(
    slug: string,
    study: StudyRead
): { draft: StudyUpdate; warnings: string[] } | null {
    const stored = safeBrowserLocalStorage.getItem(backupKey(slug));
    if (!stored || study.state !== 'draft') return null;
    try {
        const { _study_id, _base, _backup_at, ...draft } = JSON.parse(stored);
        // Without `_base`, an old backup would undo what was saved after it.
        if (_study_id !== study.id || !_base) return null;
        const server = projectStudyToUpdate(study);
        const resolution = resolveServerConflict(draft, server, _base);
        if (resolution.kind !== 'merged' || areStudiesEqual(resolution.merged, server)) return null;
        return { draft: resolution.merged, warnings: resolution.warnings };
    } catch {
        return null; // Damaged: there is nothing to give back.
    }
}

/**
 * True when the draft holds work that is not safely on the server yet, so the
 * unload guard, the navigation blocker and the localStorage backup should all
 * engage.
 *
 * This exists because those three call sites each enumerated `SyncStatus`
 * inline as `'modified' || 'saving'` — three of its four values. The omitted
 * one was `'error'`, which the sync effect deliberately refuses to downgrade
 * while the draft is dirty, so it is the *resting* state after a failed save.
 * The result was that a researcher whose save had just failed could close the
 * tab or navigate away with no warning and no local backup: the one state
 * where the guards matter most was the one state none of them covered.
 *
 * The `switch` is exhaustive on purpose. Adding a fifth `SyncStatus` without
 * deciding what it means here is a type error, not another silent omission.
 */
export function hasUnsavedWork(status: SyncStatus): boolean {
    switch (status) {
        case 'modified':
        case 'saving':
        case 'error':
            return true;
        case 'synced':
            return false;
        default: {
            const exhaustive: never = status;
            return exhaustive;
        }
    }
}
