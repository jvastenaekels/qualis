/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * Tucker's congruence coefficient (φ) — normalised dot product over
 * z-score (or loadings) vectors. Used by the Compare panel (PR 5) to
 * align factors across two analysis runs and detect ambiguous matches.
 */
export function tuckerPhi(a: readonly number[], b: readonly number[]): number {
    if (a.length !== b.length) {
        throw new Error(`tuckerPhi: length mismatch (${a.length} vs ${b.length})`);
    }
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        const x = a[i] ?? 0;
        const y = b[i] ?? 0;
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if (na === 0 || nb === 0) return 0;
    return dot / Math.sqrt(na * nb);
}

export interface FactorMatch {
    aIndex: number; // 0-based factor index in run A
    bIndex: number; // 0-based factor index in run B
    phi: number; // sign-preserved (negative for flipped match)
}

/**
 * Pair the factors of two runs, closest pairs first (highest |φ|), each factor used
 * once. The sign of φ is kept: a flipped match is negative. A factor without scores
 * (all zeros) resembles nothing and stays out, as does one left without a partner.
 *
 * `aMatrix` and `bMatrix` are statement-by-factor (rows = statements,
 * cols = factors). The number of statements must match (length-mismatch
 * raises in tuckerPhi).
 */
export function matchFactorsByPhi(
    aMatrix: readonly (readonly number[])[],
    bMatrix: readonly (readonly number[])[]
): FactorMatch[] {
    const bFactors = scoredFactors(bMatrix);
    const pairs = scoredFactors(aMatrix)
        .flatMap((a) =>
            bFactors.map((b) => ({
                aIndex: a.index,
                bIndex: b.index,
                phi: tuckerPhi(a.scores, b.scores),
            }))
        )
        .sort((x, y) => Math.abs(y.phi) - Math.abs(x.phi));
    const matches: FactorMatch[] = [];
    for (const pair of pairs) {
        if (matches.some((m) => m.aIndex === pair.aIndex || m.bIndex === pair.bIndex)) continue;
        matches.push(pair);
    }
    return matches.sort((x, y) => x.aIndex - y.aIndex);
}

function scoredFactors(matrix: readonly (readonly number[])[]) {
    return (matrix[0] ?? [])
        .map((_, index) => ({ index, scores: matrix.map((row) => row[index] ?? 0) }))
        .filter(({ scores }) => scores.some((z) => z !== 0));
}
