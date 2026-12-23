import type { StatementCreate, StudyTranslationCreate, StudyUpdate } from '@/api/model';

type ResolutionStrategy = 'manual' | 'local-wins' | 'server-wins';

export interface MergeStudyResult {
    success: boolean;
    merged?: StudyUpdate | null;
    conflicts?: string[];
    warnings?: string[];
}

/** @deprecated Use MergeStudyResult */
type MergeResult = MergeStudyResult;

/** Track of conflicts/warnings produced while resolving each field. */
interface MergeAccumulator {
    conflicts: string[];
    warnings: string[];
}

/**
 * 3-way merge for one field. Returns the value to keep (or undefined to keep local).
 * Mutates `acc` to record conflicts/warnings.
 */
function resolveField<T>(
    fieldName: string,
    localVal: T,
    baseVal: T,
    serverVal: T,
    strategy: ResolutionStrategy,
    acc: MergeAccumulator
): { take: 'local' | 'server' } {
    const localJson = JSON.stringify(localVal);
    const baseJson = JSON.stringify(baseVal);
    const serverJson = JSON.stringify(serverVal);

    const localChanged = localJson !== baseJson;
    const serverChanged = serverJson !== baseJson;

    if (!serverChanged) return { take: 'local' };

    // Server changed and local didn't — accept server.
    if (!localChanged) return { take: 'server' };

    // Both changed to the same value — no conflict.
    if (localJson === serverJson) return { take: 'local' };

    // Both changed to different values — conflict, resolved per strategy.
    if (strategy === 'local-wins') {
        acc.warnings.push(fieldName);
        return { take: 'local' };
    }
    if (strategy === 'server-wins') {
        acc.warnings.push(fieldName);
        return { take: 'server' };
    }
    acc.conflicts.push(fieldName);
    return { take: 'local' };
}

const IGNORED_SIMPLE_FIELDS = new Set<keyof StudyUpdate>([
    'last_updated_at',
    'translations',
    'statements',
    'grid_config',
]);

function mergeSimpleFields(
    merged: StudyUpdate,
    local: StudyUpdate,
    server: StudyUpdate,
    baseline: StudyUpdate,
    strategy: ResolutionStrategy,
    acc: MergeAccumulator
): void {
    for (const key of Object.keys(local) as (keyof StudyUpdate)[]) {
        if (IGNORED_SIMPLE_FIELDS.has(key)) continue;
        const decision = resolveField(key, local[key], baseline[key], server[key], strategy, acc);
        if (decision.take === 'server') {
            // @ts-expect-error key is a valid StudyUpdate key
            merged[key] = server[key];
        }
    }
}

type List<T> = T[] | null | undefined;

interface EntryRules<T> {
    keyOf: (entry: T) => string;
    /** What the person reads when both sides changed this entry. */
    nameOf: (key: string) => string;
    mergeEntry?: (mine: T, base: T, theirs: T) => T;
    /** False when a key no longer names the same entry: the list is then one value. */
    areKeysStable?: boolean;
}

/**
 * 3-way merge of a list whose entries have a key, so that two people can work on different
 * entries. `mergeEntry` goes on inside an entry that both changed; without it, the entry is
 * one value.
 * shortcut: an order changed on both sides is not merged, the local one stays; upgrade if
 * people start sorting the same Q-set together.
 */
function mergeList<T>(
    fieldName: string,
    { keyOf, nameOf, mergeEntry, areKeysStable = true }: EntryRules<T>,
    [local, baseline, server]: [List<T>, List<T>, List<T>],
    strategy: ResolutionStrategy,
    acc: MergeAccumulator
): List<T> {
    const lists = [local ?? [], baseline ?? [], server ?? []].map(
        (list) => new Map(list.map((entry) => [keyOf(entry), entry]))
    );
    const [mine, base, theirs] = lists as [Map<string, T>, Map<string, T>, Map<string, T>];
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const oneSideChanged = same(local, baseline) || same(server, baseline) || same(local, server);
    const hasRepeatedKey =
        mine.size !== (local?.length ?? 0) || theirs.size !== (server?.length ?? 0);
    if (oneSideChanged || hasRepeatedKey || !areKeysStable) {
        const { take } = resolveField(fieldName, local, baseline, server, strategy, acc);
        return take === 'server' ? server : local;
    }

    const isLocalOrder = !same([...mine.keys()], [...base.keys()]);
    const keys = new Set(
        isLocalOrder ? [...mine.keys(), ...theirs.keys()] : [...theirs.keys(), ...mine.keys()]
    );
    return [...keys].flatMap((key) => {
        const [m, b, s] = [mine.get(key), base.get(key), theirs.get(key)];
        if (m && b && s && mergeEntry) return [mergeEntry(m, b, s)];
        // An entry that one side does not have is `undefined` there.
        const { take } = resolveField(nameOf(key), m, b, s, strategy, acc);
        return (take === 'server' ? s : m) ?? [];
    });
}

/** Whether a code now holds a text that belonged to another one ("Reset codes" does this). */
function isRenumbered(statements: List<StatementCreate>, baseline: List<StatementCreate>): boolean {
    const codesOf = new Map<string, string[]>();
    const textsOf = (statement: StatementCreate) =>
        statement.translations
            .filter((tr) => tr.text.trim())
            .map((tr) => JSON.stringify([tr.language_code, tr.text]));
    for (const statement of baseline ?? []) {
        for (const text of textsOf(statement)) {
            codesOf.set(text, [...(codesOf.get(text) ?? []), statement.code]);
        }
    }
    return (statements ?? []).some((statement) =>
        textsOf(statement).some((text) => codesOf.get(text)?.includes(statement.code) === false)
    );
}

/** The texts of a study in one language, field by field. */
function mergeTexts(
    mine: StudyTranslationCreate,
    base: StudyTranslationCreate,
    theirs: StudyTranslationCreate,
    strategy: ResolutionStrategy,
    acc: MergeAccumulator
): StudyTranslationCreate {
    const merged = { ...mine };
    for (const key of Object.keys({ ...mine, ...theirs }) as (keyof StudyTranslationCreate)[]) {
        const name = `${key} (${mine.language_code})`;
        const { take } = resolveField(name, mine[key], base[key], theirs[key], strategy, acc);
        if (take === 'server') Object.assign(merged, { [key]: theirs[key] });
    }
    return merged;
}

/**
 * Merges a local draft with a new server state, using the original state as a baseline.
 * Returns success with merged object, or failure with list of conflicting fields.
 */
export function mergeStudyUpdates(
    local: StudyUpdate,
    server: StudyUpdate,
    baseline: StudyUpdate | null,
    strategy: ResolutionStrategy = 'manual'
): MergeResult {
    if (!baseline) {
        if (strategy === 'local-wins') {
            return {
                success: true,
                merged: { ...local, last_updated_at: server.last_updated_at },
                warnings: ['Baselineless merge (Local Wins)'],
            };
        }
        return { success: false, conflicts: ['Full Study (No Baseline)'] };
    }

    const merged: StudyUpdate = { ...local };
    const acc: MergeAccumulator = { conflicts: [], warnings: [] };

    mergeSimpleFields(merged, local, server, baseline, strategy, acc);

    const grid = resolveField(
        'grid_config',
        local.grid_config,
        baseline.grid_config,
        server.grid_config,
        strategy,
        acc
    );
    if (grid.take === 'server') merged.grid_config = server.grid_config;

    merged.statements = mergeList(
        'statements',
        {
            areKeysStable:
                !isRenumbered(local.statements, baseline.statements) &&
                !isRenumbered(server.statements, baseline.statements),
            keyOf: (statement) => statement.code,
            nameOf: (code) => code,
            mergeEntry: (mine, base, theirs) => ({
                ...mine,
                translations:
                    mergeList(
                        mine.code,
                        {
                            keyOf: (text) => text.language_code,
                            nameOf: (language) => `${mine.code} (${language})`,
                        },
                        [mine.translations, base.translations, theirs.translations],
                        strategy,
                        acc
                    ) ?? [],
            }),
        },
        [local.statements, baseline.statements, server.statements],
        strategy,
        acc
    );

    merged.translations = mergeList(
        'translations',
        {
            keyOf: (texts) => texts.language_code,
            nameOf: (language) => `translations (${language})`,
            mergeEntry: (mine, base, theirs) => mergeTexts(mine, base, theirs, strategy, acc),
        },
        [local.translations, baseline.translations, server.translations],
        strategy,
        acc
    );

    merged.last_updated_at = server.last_updated_at;

    if (acc.conflicts.length > 0) {
        return { success: false, conflicts: acc.conflicts };
    }

    return { success: true, merged, warnings: acc.warnings };
}
