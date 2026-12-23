import { act, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { StudyRead } from '@/api/model';
import { useStudyDesigner } from '@/store/useStudyDesigner';
import { renderWithStore } from '@/test-utils/renderWithStore';
import LanguageManagerModal from './LanguageManagerModal';

describe('LanguageManagerModal', () => {
    const study = {
        id: 1,
        slug: 's',
        default_language: 'en',
        statements: [],
        translations: [
            { language_code: 'en', title: 'Study' },
            { language_code: 'fr', title: 'Étude' },
        ],
    } as unknown as StudyRead;
    const titles = () =>
        useStudyDesigner
            .getState()
            .draft?.translations?.map((tr) => `${tr.language_code}: ${tr.title}`);

    it.each([
        ['saved', 'fr', /Français/],
        ['added since the last save', 'fi', /Suomi/],
    ])('gives back what was typed in a language %s', (_name, language, label) => {
        renderWithStore(<LanguageManagerModal isOpen onClose={() => undefined} />);
        act(() => {
            useStudyDesigner.getState().setStudy(study);
            useStudyDesigner.getState().updateTranslation(language, (tr) => {
                tr.title = 'Just typed';
            });
        });
        const toggle = () => fireEvent.click(screen.getByRole('button', { name: label }));

        toggle();
        expect(titles()?.join()).not.toContain('Just typed');
        toggle();
        expect(titles()).toContain(`${language}: Just typed`);
    });

    it('forgets it in another study', () => {
        renderWithStore(<LanguageManagerModal isOpen onClose={() => undefined} />);
        act(() => useStudyDesigner.getState().setStudy(study));
        const toggle = () => fireEvent.click(screen.getByRole('button', { name: /Français/ }));
        toggle();
        const other = { ...study, id: 2, translations: study.translations.slice(0, 1) };
        act(() => useStudyDesigner.getState().setStudy(other));
        toggle();
        expect(titles()).toEqual(['en: Study', 'fr: ']);
    });
});
