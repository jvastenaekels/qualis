import { describe, it, expect } from 'vitest';
import { evaluateVisibilityCondition, visibleAnswers } from './visibilityEvaluator';

describe('evaluateVisibilityCondition', () => {
    it('should return true when values match exactly', () => {
        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: 'Yes' },
            { q1: 'Yes' }
        );
        expect(result).toBe(true);
    });

    it('should return false when values do not match', () => {
        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: 'Yes' },
            { q1: 'No' }
        );
        expect(result).toBe(false);
    });

    it('should return true for numeric string comparison (loose equality)', () => {
        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: '10' },
            { q1: 10 }
        );
        expect(result).toBe(true);
    });

    it('should match against localized labels if exact match fails (Workaround)', () => {
        const questionsConfig = {
            q1: {
                type: 'radio',
                options: [
                    { value: 'yes_val', label: { en: 'Yes', fr: 'Oui' } },
                    { value: 'no_val', label: { en: 'No', fr: 'Non' } },
                ],
            },
        };

        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: 'yes_val' },
            { q1: 'Oui' }, // User submitted "Oui" (label) instead of "yes_val"
            // biome-ignore lint/suspicious/noExplicitAny: mock config
            questionsConfig as any
        );

        // This should pass with the new logic
        expect(result).toBe(true);
    });

    it('should still fail if localized label does not match target option', () => {
        const questionsConfig = {
            q1: {
                type: 'radio',
                options: [
                    { value: 'yes_val', label: { en: 'Yes', fr: 'Oui' } },
                    { value: 'no_val', label: { en: 'No', fr: 'Non' } },
                ],
            },
        };

        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: 'yes_val' },
            { q1: 'Non' }, // Matching "no_val" label
            // biome-ignore lint/suspicious/noExplicitAny: mock config
            questionsConfig as any
        );

        expect(result).toBe(false);
    });

    it('should match when option VALUE is localized ("Kyllä") but condition expects English LABEL ("Yes")', () => {
        // Regression test for user reported issue
        const questionsConfig = {
            q1: {
                type: 'radio',
                options: [
                    { value: 'Kyllä', label: { en: 'Yes' } },
                    { value: 'Ei', label: { en: 'No' } },
                ],
            },
        };

        const result = evaluateVisibilityCondition(
            { depends_on: 'q1', operator: 'equals', value: 'Yes' }, // Condition expects Label
            { q1: 'Kyllä' }, // Actual value is Value
            // biome-ignore lint/suspicious/noExplicitAny: mock config
            questionsConfig as any
        );

        expect(result).toBe(true);
    });
});

describe('a condition names an option by its identifier or by any of its labels', () => {
    const questions = {
        q1: {
            type: 'radio',
            options: [
                { value: 'opt_1', label: { en: 'Yes', fr: 'Oui' } },
                { value: 'opt_2', label: 'No' },
            ],
        },
    };
    const met = (operator: 'equals' | 'not_equals' | 'contains', value: string, q1: unknown) =>
        evaluateVisibilityCondition({ depends_on: 'q1', operator, value }, { q1 }, questions);

    it.each([
        ['Yes', 'opt_1'],
        ['opt_1', 'Oui'],
        ['Oui', 'Yes'],
        ['No', 'opt_2'],
    ])('%s is the answer %s', (condition, answer) => {
        expect(met('equals', condition, answer)).toBe(true);
        expect(met('not_equals', condition, answer)).toBe(false);
        expect(met('contains', condition, answer)).toBe(true);
        expect(met('contains', condition, ['other', answer])).toBe(true);
    });

    it('another option is another answer', () => {
        expect(met('equals', 'Yes', 'opt_2')).toBe(false);
        expect(met('not_equals', 'Yes', 'opt_2')).toBe(true);
        expect(met('contains', 'Yes', 'opt_2')).toBe(false);
        expect(met('contains', 'Yes', ['opt_2'])).toBe(false);
        expect(met('contains', 'Yes', [])).toBe(false);
    });

    it('a code is not mistaken for the label of another option', () => {
        const scale = {
            q1: {
                options: [
                    { value: '0', label: { en: '1' } },
                    { value: '1', label: { en: '2' } },
                ],
            },
        };
        const isOne = (q1: string) =>
            evaluateVisibilityCondition(
                { depends_on: 'q1', operator: 'equals', value: '1' },
                { q1 },
                scale
            );
        expect(isOne('1')).toBe(true);
        expect(isOne('0')).toBe(false);
    });

    it('a free text still contains a word', () => {
        expect(
            evaluateVisibilityCondition(
                { depends_on: 'why', operator: 'contains', value: 'Yes' },
                { why: 'Yes, often' },
                { why: { type: 'text' } }
            )
        ).toBe(true);
    });
});

describe('visibleAnswers', () => {
    const when = (depends_on: string, value: string) => ({
        visibility_condition: { depends_on, operator: 'equals' as const, value },
    });

    it('leaves out the answer to a question hidden since', () => {
        const fields = { car: {}, brand: when('car', 'yes') };
        expect(visibleAnswers(fields, { car: 'yes', brand: 'X' })).toEqual({
            car: 'yes',
            brand: 'X',
        });
        expect(visibleAnswers(fields, { car: 'no', brand: 'X' })).toEqual({ car: 'no' });
    });

    it('a hidden question no longer shows the questions that depend on it', () => {
        const fields = {
            car: {},
            electric: when('car', 'yes'),
            range: when('electric', 'yes'),
        };
        expect(visibleAnswers(fields, { car: 'no', electric: 'yes', range: '300' })).toEqual({
            car: 'no',
        });
    });

    it('a hidden question hides what is asked when its answer differs', () => {
        const fields = {
            job: {},
            fullTime: when('job', 'yes'),
            whyNot: {
                visibility_condition: {
                    depends_on: 'fullTime',
                    operator: 'not_equals' as const,
                    value: 'yes',
                },
            },
        };
        const answers = { fullTime: 'yes', whyNot: 'x' };
        expect(visibleAnswers(fields, { ...answers, job: 'yes' })).not.toHaveProperty('whyNot');
        expect(visibleAnswers(fields, { ...answers, job: 'no' })).toEqual({ job: 'no' });
        // Asked and left empty: still shown, as before.
        expect(visibleAnswers(fields, { job: 'yes', whyNot: 'x' })).toHaveProperty('whyNot');
    });

    it('survives two questions that depend on each other', () => {
        const fields = { a: when('b', 'yes'), b: when('a', 'yes') };
        expect(visibleAnswers(fields, { a: 'yes', b: 'yes' })).toEqual({ a: 'yes', b: 'yes' });
    });
});
