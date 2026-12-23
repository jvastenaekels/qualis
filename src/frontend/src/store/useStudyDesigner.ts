import { create } from 'zustand';
import type {
    StudyRead,
    StudyUpdate,
    StudyTranslationRead,
    StudyTranslationCreate,
} from '@/api/model';
import type { PreSortField, PreSortFieldOption } from '@/schemas/study';
import { normalisePresortConfig, presortFields, postsortConfig } from '@/utils/studyConfig';
import { produce } from 'immer';

/**
 * Draft-augmented translation type used inside the Zustand store.
 * Extends the API create schema with `_is_copy`, a transient flag set by
 * the language-copy action and cleared on the first edit. Using a typed
 * intersection here (rather than a discriminated union) is the right call
 * because every call site mutates the same flat record — there is no
 * branching on payload kind.
 */
export type DraftTranslation = StudyTranslationCreate & { _is_copy?: boolean };

/**
 * The designer's save state. Named and exported rather than inlined so the
 * guards that enumerate it can be checked against the type — three separate
 * enumerations of this union had each silently handled only three of its four
 * values. See `hasUnsavedWork` in useStudyPersistence.helpers.ts.
 */
export type SyncStatus = 'synced' | 'saving' | 'error' | 'modified';

export interface StudyDesignerState {
    draft: StudyUpdate | null;
    original: StudyRead | null;
    activeStep:
        | 'intro'
        | 'pre-sort'
        | 'condition'
        | 'q-sort'
        | 'post-sort'
        | 'interface'
        | 'branding';
    activeSubStep?: string;
    activeLocale: string;
    syncStatus: SyncStatus;
    lastSavedAt: Date | null;
    /** The study's texts in the languages turned off since it was opened, to give them back. */
    removedTranslations: Record<string, StudyTranslationCreate>;

    // Actions
    setStudy: (study: StudyRead) => void;
    updateDraft: (fn: (draft: StudyUpdate) => void) => void;
    updateTranslation: (lang: string, fn: (t: DraftTranslation) => void) => void;
    setActiveStep: (
        step: 'intro' | 'pre-sort' | 'condition' | 'q-sort' | 'post-sort' | 'interface' | 'branding'
    ) => void;
    setActiveSubStep: (step: string) => void;
    setActiveLocale: (locale: string) => void;
    resetDraft: () => void;
    setSyncStatus: (status: 'synced' | 'saving' | 'error' | 'modified') => void;
    setLastSavedAt: (date: Date) => void;
    updateOriginal: (study: StudyRead) => void;
    importConfig: (config: unknown) => void;
}

/**
 * Utility to project a full StudyRead object into a StudyUpdate object, in the same
 * normalised form as the draft: both can then be compared and merged.
 */
export function projectStudyToUpdate(study: StudyRead): StudyUpdate {
    const update: StudyUpdate = {
        slug: study.slug,
        state: study.state,
        grid_config: study.grid_config,
        // Copies: the questions are normalised in place below.
        presort_config: structuredClone(study.presort_config),
        postsort_config: structuredClone(study.postsort_config),
        default_language: study.default_language,
        show_statement_codes: study.show_statement_codes,
        randomize_statement_order: study.randomize_statement_order,
        symmetry_lock: study.symmetry_lock,
        // Default to true for legacy studies missing the rough_sort_enabled
        // column — mirrors the runtime fallback in `isRoughSortEnabled`.
        rough_sort_enabled: study.rough_sort_enabled ?? true,
        distribution_mode: study.distribution_mode,
        branding: study.branding,

        translations: (study.translations || []).map((t) => ({
            language_code: t.language_code,
            title: t.title,
            description: t.description,
            instructions: t.instructions,
            subtitle: t.subtitle,
            objective: t.objective,
            consent_title: t.consent_title,
            consent_description: t.consent_description,
            ui_labels: t.ui_labels,
            process_steps: t.process_steps,
            condition_of_instruction: t.condition_of_instruction,
            pre_instruction: t.pre_instruction,

            methodology_tips: t.methodology_tips ?? [],
            step_help: t.step_help ?? {},
        })),
        statements: (study.statements || []).map((s) => ({
            code: s.code,
            translations: (s.translations || []).map((st) => ({
                language_code: st.language_code,
                text: st.text,
            })),
        })),
        last_updated_at: study.updated_at,
    };
    normalizeStudyData(update);
    return update;
}

/**
 * Deeply strips internal fields AND sorts keys to ensure deterministic JSON stringification.
 */
function stripInternalFields<T>(obj: T): T {
    if (Array.isArray(obj)) {
        return obj.map(stripInternalFields) as unknown as T;
    }
    if (obj !== null && typeof obj === 'object') {
        const newObj: Record<string, unknown> = {};
        // Sort keys to ensure deterministic order
        const sortedKeys = Object.keys(obj as Record<string, unknown>).sort();

        for (const key of sortedKeys) {
            // Skip underscore-prefixed fields and last_updated_at (changes on every save)
            if (!key.startsWith('_') && key !== 'last_updated_at') {
                newObj[key] = stripInternalFields((obj as Record<string, unknown>)[key]);
            }
        }
        return newObj as unknown as T;
    }
    return obj;
}

/**
 * Normalizes a localized field (label, placeholder, etc.) from a legacy string
 * or partially populated object to a fully populated localized object.
 */
function normalizeLocalizedField(
    field: unknown,
    availableLanguages: string[],
    defaultLang = 'en'
): Record<string, string> {
    if (typeof field === 'string') {
        const result: Record<string, string> = {};
        for (const lang of availableLanguages) result[lang] = field;
        if (!result[defaultLang]) result[defaultLang] = field;
        return result;
    }
    if (field && typeof field === 'object') {
        const localized = field as Record<string, string>;
        const sourceVal = localized[defaultLang] || (Object.values(localized)[0] ?? '') || '';
        // A language that was removed keeps its text here: putting it back finds it again.
        const result: Record<string, string> = { ...localized };
        for (const lang of availableLanguages) {
            result[lang] = localized[lang] || sourceVal;
        }
        return result;
    }
    // Empty / null / undefined / non-object input
    const result: Record<string, string> = {};
    for (const lang of availableLanguages) result[lang] = '';
    return result;
}

/** Normalize a single question option (string or object form). */
function normalizeOption(
    opt: PreSortFieldOption,
    availableLanguages: string[],
    defaultLang: string
): PreSortFieldOption {
    if (typeof opt === 'string') {
        return {
            label: normalizeLocalizedField(opt, availableLanguages, defaultLang),
            value: opt,
        };
    }
    if (opt?.label) {
        return {
            ...opt,
            label: normalizeLocalizedField(opt.label, availableLanguages, defaultLang),
        };
    }
    return opt;
}

/** Normalize the label / placeholder / options of a single question. */
function normalizeQuestion(
    q: PreSortField,
    availableLanguages: string[],
    defaultLang: string
): void {
    q.label = normalizeLocalizedField(q.label, availableLanguages, defaultLang);
    if (q.placeholder) {
        q.placeholder = normalizeLocalizedField(q.placeholder, availableLanguages, defaultLang);
    }
    if (Array.isArray(q.options)) {
        q.options = q.options.map((opt: PreSortFieldOption) =>
            normalizeOption(opt, availableLanguages, defaultLang)
        );
    }
}

/** Iterate a question-id keyed map and normalize each entry. */
function normalizeQuestionMap(
    questions: Record<string, PreSortField> | undefined,
    availableLanguages: string[],
    defaultLang: string
): void {
    if (!questions) return;
    for (const qId in questions) {
        const q = questions[qId];
        if (q) normalizeQuestion(q, availableLanguages, defaultLang);
    }
}

/**
 * Traverses study configuration to normalize all recursive question fields.
 */
function normalizeStudyData(draft: StudyUpdate) {
    const availableLanguages = (draft.translations || []).map((t) => t.language_code);
    const defaultLang = draft.default_language || draft.translations?.[0]?.language_code || 'en';

    if (!availableLanguages.includes(defaultLang)) {
        availableLanguages.push(defaultLang);
    }

    // --- Normalize Pre-Sort ---
    if (draft.presort_config) {
        draft.presort_config = normalisePresortConfig(draft.presort_config);
        normalizeQuestionMap(presortFields(draft), availableLanguages, defaultLang);
    }

    // --- Normalize Post-Sort ---
    if (draft.postsort_config) {
        const questions = postsortConfig(draft)?.questions;
        normalizeQuestionMap(questions, availableLanguages, defaultLang);
    }
}

/** The questions are asked in the order of their keys, which the comparison below sorts. */
const questionOrder = (study: StudyUpdate) => [
    Object.keys(presortFields(study)),
    Object.keys(postsortConfig(study)?.questions ?? {}),
];

/**
 * Compares two study objects by ignoring internal state fields.
 */
export function areStudiesEqual(a: StudyUpdate | null, b: StudyUpdate | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;

    // With stripInternalFields sorting keys, JSON.stringify becomes deterministic
    const processedA = [stripInternalFields(a), questionOrder(a)];
    const processedB = [stripInternalFields(b), questionOrder(b)];

    const jsonA = JSON.stringify(processedA);
    const jsonB = JSON.stringify(processedB);

    if (jsonA !== jsonB) {
        return false;
    }
    return true;
}

export const useStudyDesigner = create<StudyDesignerState>((set) => ({
    draft: null,
    original: null,
    activeStep: 'intro',
    activeSubStep: 'statements',
    activeLocale: 'en',
    syncStatus: 'synced',
    lastSavedAt: null,
    removedTranslations: {},

    setStudy: (study: StudyRead) => {
        const draft = projectStudyToUpdate(study);
        const firstLang = study.default_language || study.translations?.[0]?.language_code || 'en';
        set((state: StudyDesignerState) => ({
            original: study,
            draft,
            removedTranslations: state.original?.id === study.id ? state.removedTranslations : {},
            // After a save the same study comes back: stay on the language being edited.
            activeLocale:
                state.original?.id === study.id &&
                study.translations?.some((tr) => tr.language_code === state.activeLocale)
                    ? state.activeLocale
                    : firstLang,
        }));
    },

    updateDraft: (fn: (d: StudyUpdate) => void) =>
        set((state: StudyDesignerState) => {
            if (!state.draft) return state;
            const newDraft = produce(state.draft, (d) => {
                fn(d);
                normalizeStudyData(d);
            });
            return { draft: newDraft };
        }),

    updateTranslation: (lang: string, fn: (t: DraftTranslation) => void) =>
        set((state: StudyDesignerState) => {
            if (!state.draft) return state;
            return {
                draft: produce(state.draft, (draft: StudyUpdate) => {
                    let translation = draft.translations?.find((t) => t.language_code === lang) as
                        | DraftTranslation
                        | undefined;
                    if (!translation) {
                        const newTranslation: DraftTranslation = {
                            language_code: lang,
                            title: '',
                        };
                        draft.translations?.push(newTranslation as StudyTranslationRead);
                        translation = newTranslation;
                    }
                    fn(translation);
                    // Clear copy flag on any edit
                    translation._is_copy = false;
                }),
            };
        }),

    setActiveStep: (
        step: 'intro' | 'pre-sort' | 'condition' | 'q-sort' | 'post-sort' | 'interface' | 'branding'
    ) => set({ activeStep: step }),
    setActiveSubStep: (step: string) => set({ activeSubStep: step }),
    setActiveLocale: (locale: string) => set({ activeLocale: locale }),

    resetDraft: () =>
        set((state: StudyDesignerState) => ({
            draft: state.original ? ({ ...state.original } as StudyUpdate) : null,
        })),
    setSyncStatus: (status) => set({ syncStatus: status }),
    setLastSavedAt: (date) => set({ lastSavedAt: date }),
    updateOriginal: (study) => set({ original: study }),
    importConfig: (config: unknown) =>
        set(
            produce((state: StudyDesignerState) => {
                if (!state.draft) return;
                const raw = config as Record<string, unknown>;
                const studyData = (raw.study ?? config) as Record<string, unknown>; // wrapped or unwrapped
                applyImportedSimpleFields(state.draft, studyData);
                applyImportedStructuralFields(state.draft, studyData);
                applyImportedMergedConfigs(state.draft, studyData);
                applyImportedTranslations(state.draft, studyData);
                normalizeStudyData(state.draft);
                state.syncStatus = 'modified';
            })
        ),
}));

function applyImportedSimpleFields(draft: StudyUpdate, studyData: Record<string, unknown>): void {
    const partial = studyData as Partial<StudyUpdate>;
    const keys = [
        'default_language',
        'show_statement_codes',
        'randomize_statement_order',
        'symmetry_lock',
        'rough_sort_enabled',
        'distribution_mode',
    ] as const;
    for (const key of keys) {
        if (partial[key] !== undefined) {
            // Correlated write: partial[key] has the exact type for draft[key]
            // (both are Partial<StudyUpdate>); cast to never resolves the union.
            (draft[key] as StudyUpdate[typeof key]) = partial[key] as StudyUpdate[typeof key];
        }
    }
}

function applyImportedStructuralFields(
    draft: StudyUpdate,
    studyData: Record<string, unknown>
): void {
    if (studyData.grid_config)
        draft.grid_config = studyData.grid_config as StudyUpdate['grid_config'];
    if (studyData.statements) draft.statements = studyData.statements as StudyUpdate['statements'];
}

function applyImportedMergedConfigs(draft: StudyUpdate, studyData: Record<string, unknown>): void {
    if (studyData.branding) {
        draft.branding = {
            ...(draft.branding || {}),
            ...(studyData.branding as StudyUpdate['branding']),
        };
    }
    if (studyData.presort_config) {
        draft.presort_config = {
            ...(draft.presort_config || {}),
            ...(studyData.presort_config as Record<string, unknown>),
        };
    }
    if (studyData.postsort_config) {
        draft.postsort_config = {
            ...(draft.postsort_config || {}),
            ...(studyData.postsort_config as Record<string, unknown>),
        };
    }
}

function applyImportedTranslations(draft: StudyUpdate, studyData: Record<string, unknown>): void {
    if (!Array.isArray(studyData.translations)) return;
    if (!draft.translations) draft.translations = [];
    for (const tIn of studyData.translations as StudyTranslationCreate[]) {
        const existingIdx = draft.translations.findIndex(
            (tr) => tr.language_code === tIn.language_code
        );
        if (existingIdx !== -1) {
            draft.translations[existingIdx] = {
                ...draft.translations[existingIdx],
                ...tIn,
            };
        } else {
            draft.translations.push(tIn);
        }
    }
}
