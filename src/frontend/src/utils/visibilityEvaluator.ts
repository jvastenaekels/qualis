/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

type Operator = 'equals' | 'not_equals' | 'contains' | 'greater_than' | 'less_than';

interface VisibilityCondition {
    depends_on: string;
    operator: Operator;
    value?: unknown;
}

// biome-ignore lint/suspicious/noExplicitAny: form values can be anything
type FormValues = Record<string, any>;
// biome-ignore lint/suspicious/noExplicitAny: config structure is dynamic
type QuestionsConfig = Record<string, any>;

/** Comparison when the actual value is empty (undefined / null / ''). */
function evaluateEmpty(operator: Operator, actualValue: unknown, targetValue: unknown): boolean {
    if (operator === 'not_equals') {
        return String(actualValue) !== String(targetValue);
    }
    return false;
}

// biome-ignore lint/suspicious/noExplicitAny: dynamic option type
const optionValue = (option: any): string =>
    String(typeof option === 'object' && option !== null ? option.value : option);

// biome-ignore lint/suspicious/noExplicitAny: dynamic option type
const optionLabels = (option: any): string[] => {
    const label = option?.label;
    return label && typeof label === 'object' ? Object.values(label).map(String) : [String(label)];
};

/** The option that `name` stands for: its value first, else its label in any language. */
function findOption(question: QuestionsConfig | undefined, name: string): unknown {
    if (!Array.isArray(question?.options)) return undefined;
    return (
        question.options.find((option) => optionValue(option) === name) ??
        question.options.find((option) => optionLabels(option).includes(name))
    );
}

/**
 * Whether the answer and the condition name the same option. Either may use its value or a label:
 * conditions were written with both, and so were answers.
 */
function sameOption(question: QuestionsConfig | undefined, actual: string, target: string) {
    if (actual === target) return true;
    const option = findOption(question, target);
    return option !== undefined && option === findOption(question, actual);
}

function compareValues(
    operator: Operator,
    actualValue: unknown,
    targetValue: unknown,
    question: QuestionsConfig | undefined
): boolean {
    const targetStr = String(targetValue);
    const isTarget = (value: unknown) => sameOption(question, String(value), targetStr);

    switch (operator) {
        case 'equals':
            return isTarget(actualValue);
        case 'not_equals':
            return !isTarget(actualValue);
        case 'contains':
            if (Array.isArray(actualValue)) return actualValue.some(isTarget);
            if (typeof actualValue !== 'string') return false;
            return actualValue.includes(targetStr) || isTarget(actualValue);
        case 'greater_than':
            return Number(actualValue) > Number(targetValue);
        case 'less_than':
            return Number(actualValue) < Number(targetValue);
        default:
            return true;
    }
}

/**
 * Evaluates a visibility condition against current form values.
 *
 * @param condition The visibility condition to check
 * @param values The current form values
 * @param questionsConfig All the questions, to resolve options and hidden questions
 * @returns true if the condition is met, false otherwise
 */
export function evaluateVisibilityCondition(
    condition: VisibilityCondition | undefined,
    values: FormValues,
    questionsConfig: QuestionsConfig = {}
): boolean {
    if (!condition) return true;

    // What depends on a hidden question is hidden too, whatever answer it still holds. Each question
    // is looked at once, so two questions that depend on each other do not loop.
    const { [condition.depends_on]: question, ...others } = questionsConfig;
    if (!evaluateVisibilityCondition(question?.visibility_condition, values, others)) return false;

    const actualValue = values[condition.depends_on];
    const targetValue = condition.value;

    if (actualValue === undefined || actualValue === null || actualValue === '') {
        return evaluateEmpty(condition.operator, actualValue, targetValue);
    }

    return compareValues(condition.operator, actualValue, targetValue, question);
}

/** The answers without those to questions that are hidden, given the other answers. */
export function visibleAnswers<T>(
    questions: QuestionsConfig,
    values: Record<string, T>
): Record<string, T> {
    return Object.fromEntries(
        Object.entries(values).filter(([key]) =>
            evaluateVisibilityCondition(questions[key]?.visibility_condition, values, questions)
        )
    );
}
