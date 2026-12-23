import { describe, it, expect, beforeEach } from 'vitest';
import { areStudiesEqual, useStudyDesigner } from './useStudyDesigner';
import type { StudyRead, StudyUpdate } from '@/api/model';

const MOCK_STUDY: StudyRead = {
    id: 1,
    slug: 'test-study',
    state: 'draft',
    default_language: 'en',
    grid_config: [{ score: 0, capacity: 1 }],
    statements: [
        { id: 1, code: 'S1', translations: [{ language_code: 'en', text: 'Statement 1' }] },
    ],
    translations: [
        {
            language_code: 'en',
            title: 'Test Study',
            description: 'A study for testing',
            instructions: 'Original instructions',
            condition_of_instruction: 'Original COI',
            consent_title: 'Original Consent',
            consent_description: 'Original Consent Desc',
        },
    ],
    updated_at: '2025-01-01T00:00:00Z',
    created_at: '2025-01-01T00:00:00Z',
    workspace_id: 1,
    show_statement_codes: false,
    randomize_statement_order: false,
};

describe('useStudyDesigner - importConfig', () => {
    beforeEach(() => {
        useStudyDesigner.getState().setStudy(MOCK_STUDY);
    });

    it('should correctly merge top-level simple fields', () => {
        const partialConfig = {
            default_language: 'fr',
            show_statement_codes: true,
            randomize_statement_order: true,
        };

        useStudyDesigner.getState().importConfig(partialConfig);
        const draft = useStudyDesigner.getState().draft;

        expect(draft?.default_language).toBe('fr');
        expect(draft?.show_statement_codes).toBe(true);
        expect(draft?.randomize_statement_order).toBe(true);
    });

    it('should replace structural fields (grid and statements) entirely', () => {
        const structuralUpdate = {
            grid_config: [{ score: 1, capacity: 2 }],
            statements: [{ code: 'S-NEW', translations: [{ language_code: 'en', text: 'New S' }] }],
        };

        useStudyDesigner.getState().importConfig(structuralUpdate);
        const draft = useStudyDesigner.getState().draft;

        expect(draft?.grid_config).toEqual([{ score: 1, capacity: 2 }]);
        expect(draft?.statements).toHaveLength(1);
        expect(draft?.statements?.[0].code).toBe('S-NEW');
    });

    it('should merge translations by language code', () => {
        const translationUpdate = {
            translations: [
                {
                    language_code: 'en',
                    title: 'Updated English Title',
                },
                {
                    language_code: 'fr',
                    title: 'Nouveau Titre Français',
                },
            ],
        };

        useStudyDesigner.getState().importConfig(translationUpdate);
        const draft = useStudyDesigner.getState().draft;

        const enTrans = draft?.translations?.find((t) => t.language_code === 'en');
        const frTrans = draft?.translations?.find((t) => t.language_code === 'fr');

        // English should be merged (description preserved)
        expect(enTrans?.title).toBe('Updated English Title');
        expect(enTrans?.instructions).toBe('Original instructions');

        // French should be added
        expect(frTrans?.title).toBe('Nouveau Titre Français');
        expect(frTrans?.language_code).toBe('fr');
    });

    it('should handle wrapped configuration format (exported format)', () => {
        const wrappedConfig = {
            version: '1.0',
            study: {
                title: 'Wrapped Update',
                branding: { accent_color: '#ff0000' },
            },
        };

        useStudyDesigner.getState().importConfig(wrappedConfig);
        const draft = useStudyDesigner.getState().draft;

        // Note: 'title' is usually inside translations, but if it's at top level of StudyUpdate it depends on how projectStudyToUpdate handles it.
        // In useStudyDesigner, draft is StudyUpdate which doesn't have a top-level 'title' (it's in translations).
        // Our importConfig logic handles branding merge.
        expect(draft?.branding?.accent_color).toBe('#ff0000');
    });

    it('should set syncStatus to modified after import', () => {
        useStudyDesigner.getState().setSyncStatus('synced');
        useStudyDesigner.getState().importConfig({ default_language: 'fi' });
        expect(useStudyDesigner.getState().syncStatus).toBe('modified');
    });
});

describe('useStudyDesigner - setStudy normalize regression (admin-E2E crash)', () => {
    // Regression: a study with presort enabled but ZERO presort fields has
    // `presort_config: { enabled: true }` (no `fields` key). The design page
    // loads it via setStudy → normalizeStudyData. The W2 `presortFields`
    // accessor's legacy fallback used to return the wrapper object itself, so
    // normalizeQuestionMap iterated the boolean `enabled` and called
    // normalizeQuestion(true) → "TypeError: Cannot create property 'label' on
    // boolean 'true'" → StudyDesignPage error boundary → admin E2E failures
    // (study-status missing; export menu unreachable). setStudy must not throw
    // and must produce a usable draft.
    it('setStudy does not throw for presort_config:{enabled:true} (no fields)', () => {
        const study = {
            ...MOCK_STUDY,
            presort_config: { enabled: true },
        } as unknown as StudyRead;
        expect(() => useStudyDesigner.getState().setStudy(study)).not.toThrow();
        expect(useStudyDesigner.getState().draft).not.toBeNull();
        expect(useStudyDesigner.getState().draft?.statements?.length).toBe(1);
    });

    it('setStudy still normalizes real presort fields under the new wrapper', () => {
        const study = {
            ...MOCK_STUDY,
            presort_config: {
                enabled: true,
                fields: { age: { type: 'number', label: 'Age' } },
            },
        } as unknown as StudyRead;
        expect(() => useStudyDesigner.getState().setStudy(study)).not.toThrow();
        const pc = useStudyDesigner.getState().draft?.presort_config as {
            fields?: Record<string, { label?: unknown }>;
        };
        // The field survived normalization (label localized to an object map).
        expect(pc.fields?.age).toBeDefined();
    });
});

describe('useStudyDesigner - setStudy keeps the edited language', () => {
    const TWO_LANGUAGES: StudyRead = {
        ...MOCK_STUDY,
        translations: [
            ...(MOCK_STUDY.translations ?? []),
            { language_code: 'fi', title: 'Testitutkimus' },
        ],
    } as StudyRead;

    beforeEach(() => {
        useStudyDesigner.setState({ original: null, draft: null, activeLocale: 'en' });
    });

    it('setStudy keeps the active locale for the same study', () => {
        useStudyDesigner.getState().setStudy(TWO_LANGUAGES);
        useStudyDesigner.getState().setActiveLocale('fi');
        useStudyDesigner
            .getState()
            .setStudy({ ...TWO_LANGUAGES, updated_at: '2025-02-01T00:00:00Z' });
        expect(useStudyDesigner.getState().activeLocale).toBe('fi');
    });

    it('setStudy uses the default language for another study', () => {
        useStudyDesigner.getState().setStudy(TWO_LANGUAGES);
        useStudyDesigner.getState().setActiveLocale('fi');
        useStudyDesigner.getState().setStudy({ ...TWO_LANGUAGES, id: 2 });
        expect(useStudyDesigner.getState().activeLocale).toBe('en');
    });

    it('setStudy leaves a locale the study no longer has', () => {
        useStudyDesigner.getState().setStudy(TWO_LANGUAGES);
        useStudyDesigner.getState().setActiveLocale('fi');
        useStudyDesigner.getState().setStudy(MOCK_STUDY);
        expect(useStudyDesigner.getState().activeLocale).toBe('en');
    });
});

describe('useStudyDesigner - a language that is removed', () => {
    const label = { en: 'Age', fr: 'Âge' };
    const options = [{ value: 'y', label: { en: 'Young', fr: 'Jeune' } }];
    const question = { type: 'select', label, placeholder: { en: 'Pick', fr: 'Choisir' }, options };
    const study = {
        ...MOCK_STUDY,
        default_language: 'en',
        translations: [
            { language_code: 'en', title: 'Study' },
            { language_code: 'fr', title: 'Étude' },
        ],
        presort_config: { enabled: true, fields: { age: question } },
        postsort_config: { questions: { why: question } },
    } as unknown as StudyRead;
    const remove = (language: string) =>
        useStudyDesigner.getState().updateDraft((d) => {
            d.translations = d.translations?.filter((tr) => tr.language_code !== language);
        });
    const questions = () => {
        const { presort_config, postsort_config } = useStudyDesigner.getState().draft as {
            presort_config: { fields: { age: unknown } };
            postsort_config: { questions: { why: unknown } };
        };
        return [presort_config.fields.age, postsort_config.questions.why];
    };

    it('keeps its version of the questions, for the day it comes back', () => {
        useStudyDesigner.getState().setStudy(study);
        remove('fr');
        expect(questions()).toEqual([question, question]);
    });

    it('fills a language never used from the default one, as before', () => {
        useStudyDesigner.getState().setStudy(study);
        useStudyDesigner.getState().updateDraft((d) => {
            d.translations?.push({ language_code: 'fi', title: '' } as never);
        });
        expect(questions()[0]).toMatchObject({
            label: { en: 'Age', fr: 'Âge', fi: 'Age' },
            options: [{ value: 'y', label: { fi: 'Young' } }],
        });
    });
});

describe('areStudiesEqual and the order of the questions', () => {
    const age = { type: 'number', label: { en: 'Age' } };
    const city = { type: 'text', label: { en: 'City' } };
    const presort = (fields: object) =>
        ({ presort_config: { enabled: true, fields } }) as unknown as StudyUpdate;
    const postsort = (questions: object) =>
        ({ postsort_config: { questions } }) as unknown as StudyUpdate;

    it.each([
        ['first', presort],
        ['last', postsort],
    ])('sees questions moved in the %s questionnaire', (_name, withQuestions) => {
        const study = withQuestions({ age, city });
        expect(areStudiesEqual(study, withQuestions({ city, age }))).toBe(false);
        expect(areStudiesEqual(study, withQuestions({ age, city }))).toBe(true);
    });

    it('ignores the order of the settings inside a question', () => {
        const settings = { label: { en: 'Age' }, type: 'number' };
        expect(areStudiesEqual(presort({ age }), presort({ age: settings }))).toBe(true);
    });
});
