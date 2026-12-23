import { describe, it, expect } from 'vitest';
import { mergeStudyUpdates } from './mergeStudy';
import type { StudyUpdate } from '@/api/model';

describe('mergeStudyUpdates', () => {
    // Helper to create minimal study objects
    const createBase = (overrides: Partial<StudyUpdate> = {}): StudyUpdate => ({
        slug: 'test-study',
        grid_config: [],
        presort_config: {},
        postsort_config: {},
        // @ts-expect-error
        translations: [],
        ...overrides,
    });

    it('should overwrite local with server if only server changed (Safe Merge)', () => {
        const base = createBase({ slug: 'original' });
        const local = createBase({ slug: 'original' }); // Unchanged
        const server = createBase({ slug: 'server-updated' }); // Changed

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(true);
        expect(result.merged?.slug).toBe('server-updated');
        expect(result.conflicts).toBeUndefined();
    });

    it('should keep local change if server did not change (Safe Keep)', () => {
        const base = createBase({ slug: 'original' });
        const local = createBase({ slug: 'local-updated' }); // Changed
        const server = createBase({ slug: 'original' }); // Unchanged

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(true);
        expect(result.merged?.slug).toBe('local-updated');
    });

    it('should merge disjoint changes (Safe 3-way)', () => {
        // Base
        const base = createBase({
            slug: 'original',
            default_language: 'en',
        });

        // Local changed Slug
        const local = createBase({
            slug: 'local-slug',
            default_language: 'en',
        });

        // Server changed Language
        const server = createBase({
            slug: 'original',
            default_language: 'fr',
        });

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(true);
        expect(result.merged?.slug).toBe('local-slug');
        expect(result.merged?.default_language).toBe('fr');
    });

    it('should detect conflict if both changed the same simple field to different values', () => {
        const base = createBase({ slug: 'original' });
        const local = createBase({ slug: 'local-change' });
        const server = createBase({ slug: 'server-change' });

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(false);
        expect(result.conflicts).toContain('slug');
    });

    it('should auto-resolve if both changed same field to SAME value (Idempotent)', () => {
        const base = createBase({ slug: 'original' });
        const local = createBase({ slug: 'agreed-change' });
        const server = createBase({ slug: 'agreed-change' });

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(true);
        expect(result.merged?.slug).toBe('agreed-change');
    });

    it('should detect conflict on complex objects (Grid Config)', () => {
        // Deeply different grids
        const base = createBase({ grid_config: [{ score: 0, capacity: 1 }] });
        const local = createBase({ grid_config: [{ score: 0, capacity: 2 }] });
        const server = createBase({ grid_config: [{ score: 0, capacity: 3 }] });

        const result = mergeStudyUpdates(local, server, base);

        expect(result.success).toBe(false);
        expect(result.conflicts).toContain('grid_config');
    });

    describe('two people working on the statements', () => {
        const card = (code: string, en: string, fr?: string) => ({
            code,
            translations: [
                { language_code: 'en', text: en },
                ...(fr === undefined ? [] : [{ language_code: 'fr', text: fr }]),
            ],
        });
        const base = createBase({
            statements: [card('s1', 'One', 'Un'), card('s2', 'Two', 'Deux')],
        });
        const merge = (local: StudyUpdate['statements'], server: StudyUpdate['statements']) =>
            mergeStudyUpdates(
                createBase({ statements: local }),
                createBase({ statements: server }),
                base,
                'local-wins'
            );

        it('keeps both when they edit different statements, or different languages of one', () => {
            const result = merge(
                [card('s1', 'One!', 'Un'), card('s2', 'Two', 'Deux')],
                [card('s1', 'One', 'Un !'), card('s2', 'Two!', 'Deux')]
            );
            expect(result.merged?.statements).toEqual([
                card('s1', 'One!', 'Un !'),
                card('s2', 'Two!', 'Deux'),
            ]);
            expect(result.warnings).toEqual([]);
        });

        it('names the text that both changed, and keeps the local one', () => {
            const result = merge(
                [card('s1', 'Mine', 'Un'), card('s2', 'Two', 'Deux')],
                [card('s1', 'Theirs', 'Un'), card('s2', 'Two', 'Deux !')]
            );
            expect(result.merged?.statements).toEqual([
                card('s1', 'Mine', 'Un'),
                card('s2', 'Two', 'Deux !'),
            ]);
            expect(result.warnings).toEqual(['s1 (en)']);
        });

        it('keeps what each added and removed', () => {
            const result = merge(
                [card('s2', 'Two', 'Deux'), card('mine', 'M')],
                [card('s1', 'One', 'Un'), card('s2', 'Two', 'Deux!'), card('imported', 'I')]
            );
            expect(result.merged?.statements?.map((s) => s.code)).toEqual([
                's2',
                'mine',
                'imported',
            ]);
            expect(result.warnings).toEqual([]);
        });

        it('says so when one removed what the other rewrote', () => {
            const result = merge(
                [card('s2', 'Two', 'Deux'), card('s3', 'New')],
                [card('s1', 'Rewritten', 'Un'), card('s2', 'Two', 'Deux')]
            );
            expect(result.merged?.statements?.map((s) => s.code)).toEqual(['s2', 's3']);
            expect(result.warnings).toEqual(['s1']);
        });

        it('takes the order that changed', () => {
            const [one, two] = [card('s1', 'One', 'Un'), card('s2', 'Two', 'Deux')];
            const reworded = card('s1', 'One!', 'Un');
            const codes = (r: ReturnType<typeof merge>) => r.merged?.statements?.map((s) => s.code);
            expect(codes(merge([two, one], [reworded, two]))).toEqual(['s2', 's1']);
            expect(codes(merge([reworded, two], [two, one]))).toEqual(['s2', 's1']);
        });

        it('never gives a text to another statement when one side renumbered the codes', () => {
            const [one, two] = [card('s1', 'One', 'Un'), card('s2', 'Two', 'Deux')];
            const translated = [card('s1', 'One', 'Premier'), two];
            // Statement one removed or moved, then "Reset codes".
            for (const renumbered of [
                [card('s1', 'Two', 'Deux')],
                [card('s1', 'Two', 'Deux'), card('s2', 'One', 'Un')],
            ]) {
                expect(merge(translated, renumbered)).toMatchObject({
                    merged: { statements: translated },
                    warnings: ['statements'],
                });
                expect(merge(renumbered, translated)).toMatchObject({
                    merged: { statements: renumbered },
                    warnings: ['statements'],
                });
                expect(merge([one, two], renumbered)).toMatchObject({
                    merged: { statements: renumbered },
                    warnings: [],
                });
            }
        });

        it('does not lose a statement whose code is there twice', () => {
            const twice = [card('s1', 'One', 'Un'), card('s1', 'Again'), card('s2', 'Two', 'Deux')];
            const result = merge(twice, [card('s1', 'Theirs', 'Un'), card('s2', 'Two', 'Deux')]);
            expect(result.merged?.statements).toEqual(twice);
            expect(result.warnings).toEqual(['statements']);
        });
    });

    it('merges the texts of a study by language and by field', () => {
        const texts = (language_code: string, title: string, description: string) => ({
            language_code,
            title,
            description,
        });
        const of = (...translations: unknown[]) =>
            createBase({ translations: translations as StudyUpdate['translations'] });
        const result = mergeStudyUpdates(
            of(texts('en', 'Mine', 'About'), texts('fr', 'Titre', 'À propos')),
            of(texts('en', 'Title', 'Theirs'), texts('fr', 'Le leur', 'À propos')),
            of(texts('en', 'Title', 'About'), texts('fr', 'Titre', 'À propos'))
        );
        expect(result.merged?.translations).toEqual([
            texts('en', 'Mine', 'Theirs'),
            texts('fr', 'Le leur', 'À propos'),
        ]);
    });
});
