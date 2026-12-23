import type { AnalysisResult } from '@/api/model';
import type { Worksheet } from 'exceljs';

/** Set column widths based on content, capped at 50 characters. */
type SheetCell = string | number | boolean | null;

function autoSizeColumns(ws: Worksheet, data: SheetCell[][]) {
    if (data.length === 0) return;
    const maxCols = Math.max(...data.map((row) => row.length));
    const widths: number[] = [];
    for (let c = 0; c < maxCols; c++) {
        let max = 8;
        for (const row of data) {
            const len = row[c] != null ? String(row[c]).length : 0;
            if (len > max) max = len;
        }
        widths.push(Math.min(max + 2, 50));
    }
    widths.forEach((width, index) => {
        ws.getColumn(index + 1).width = width;
    });
}

/** Apply an Excel number format (e.g. "0.000") to a rectangular range of numeric cells. */
function formatRange(
    ws: Worksheet,
    startRow: number,
    endRow: number,
    startCol: number,
    endCol: number,
    fmt: string
) {
    for (let r = startRow; r <= endRow; r++) {
        for (let c = startCol; c <= endCol; c++) {
            const cell = ws.getCell(r + 1, c + 1);
            if (typeof cell.value === 'number') {
                cell.numFmt = fmt;
            }
        }
    }
}

/** Freeze the top row so headers stay visible while scrolling. */
function freezeHeaderRow(ws: Worksheet) {
    ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];
}

/**
 * Generates a multi-sheet XLSX workbook with the complete analysis.
 * Uses dynamic import to keep the spreadsheet exporter out of the main bundle.
 *
 * `factorNotes` (optional) is the per-factor interpretive narrative dict
 * keyed by stringified 1-indexed factor number. When provided and at least
 * one entry is non-empty, a "Factor Narratives" sheet is included.
 */
export async function generateAnalysisXlsx(
    result: AnalysisResult,
    factorNotes?: Record<string, string> | null
): Promise<Blob> {
    const { Workbook } = await import('exceljs');
    const wb = new Workbook();
    const nf = result.n_factors;

    const makeSheet = (name: string, data: SheetCell[][]): Worksheet => {
        const ws = wb.addWorksheet(name);
        ws.addRows(data);
        autoSizeColumns(ws, data);
        return ws;
    };

    // 1. Overview — consistent 2-column key/value layout
    const overviewRows: (string | number)[][] = [
        ['Extraction', result.extraction.toUpperCase()],
        ['Rotation', capitalize(result.rotation)],
        ['N Participants', result.n_participants],
        ['N Statements', result.n_statements],
        ['N Factors', result.n_factors],
        ['Total Variance Explained (%)', result.total_variance_explained],
    ];
    for (let i = 0; i < result.eigenvalues.length; i++) {
        overviewRows.push([`Eigenvalue ${i + 1}`, result.eigenvalues[i] ?? 0]);
    }
    const wsOverview = makeSheet('Overview', overviewRows);
    formatRange(wsOverview, 5, 5, 1, 1, '0.0'); // variance
    formatRange(wsOverview, 6, 6 + result.eigenvalues.length - 1, 1, 1, '0.0000'); // eigenvalues

    // 2. Factor Loadings
    const loadingsHeader = [
        'Participant',
        ...Array.from({ length: nf }, (_, f) => `F${f + 1}`),
        'Flagged',
    ];
    const loadingsRows = result.participants.map((p) => [
        p.label,
        ...p.loadings,
        (p.flagged_factors ?? []).map((f) => `F${f}`).join(', ') || '',
    ]);
    const wsLoadings = makeSheet('Factor Loadings', [loadingsHeader, ...loadingsRows]);
    freezeHeaderRow(wsLoadings);
    formatRange(wsLoadings, 1, loadingsRows.length, 1, nf, '0.0000');

    // 3. Statement Scores
    const dIds = new Set(result.distinguishing.map((d) => d.statement_id));
    const cIds = new Set(result.consensus.map((c) => c.statement_id));
    const scoresHeader = [
        'Code',
        'Statement',
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Z-Score`),
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Array`),
        'Type',
    ];
    const scoresRows = result.statement_scores.map((s) => [
        s.code,
        s.text,
        ...s.z_scores,
        ...s.factor_arrays,
        dIds.has(s.statement_id) ? 'D' : cIds.has(s.statement_id) ? 'C' : '',
    ]);
    const wsScores = makeSheet('Statement Scores', [scoresHeader, ...scoresRows]);
    freezeHeaderRow(wsScores);
    formatRange(wsScores, 1, scoresRows.length, 2, 1 + nf, '0.00'); // z-scores
    formatRange(wsScores, 1, scoresRows.length, 2 + nf, 1 + 2 * nf, '0'); // arrays

    // 4. Distinguishing
    const distHeader = [
        'Code',
        'Statement',
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Z-Score`),
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Array`),
        'Significance',
    ];
    const distRows = result.distinguishing.map((d) => [
        d.code,
        d.text,
        ...d.z_scores,
        ...d.factor_arrays,
        Object.entries(d.significance ?? {})
            .map(([pair, sig]) => `${pair}: ${sig}`)
            .join('; '),
    ]);
    const wsDist = makeSheet('Distinguishing', [distHeader, ...distRows]);
    freezeHeaderRow(wsDist);
    formatRange(wsDist, 1, distRows.length, 2, 1 + nf, '0.00');
    formatRange(wsDist, 1, distRows.length, 2 + nf, 1 + 2 * nf, '0');

    // 5. Consensus
    const consHeader = [
        'Code',
        'Statement',
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Z-Score`),
        ...Array.from({ length: nf }, (_, f) => `F${f + 1} Array`),
    ];
    const consRows = result.consensus.map((c) => [
        c.code,
        c.text,
        ...c.z_scores,
        ...c.factor_arrays,
    ]);
    const wsCons = makeSheet('Consensus', [consHeader, ...consRows]);
    freezeHeaderRow(wsCons);
    formatRange(wsCons, 1, consRows.length, 2, 1 + nf, '0.00');
    formatRange(wsCons, 1, consRows.length, 2 + nf, 1 + 2 * nf, '0');

    // 6. Factor Characteristics — per-row formats
    const chars = result.factor_characteristics;
    const charHeader: (string | number)[] = ['Metric', ...chars.map((c) => `F${c.factor}`)];
    const charMetrics: { label: string; values: (number | null)[]; fmt: string }[] = [
        { label: 'Eigenvalue', values: chars.map((c) => c.eigenvalue), fmt: '0.000' },
        {
            label: 'Variance Explained (%)',
            values: chars.map((c) => c.variance_explained),
            fmt: '0.0',
        },
        {
            label: 'Cumulative Variance (%)',
            values: chars.map((c) => c.cumulative_variance),
            fmt: '0.0',
        },
        { label: 'N Flagged Sorts', values: chars.map((c) => c.n_flagged), fmt: '0' },
        { label: 'Avg Reliability Coef', values: chars.map((c) => c.avg_rel_coef), fmt: '0.000' },
        {
            label: 'Composite Reliability',
            values: chars.map((c) => c.composite_reliability),
            fmt: '0.000',
        },
        {
            label: 'SE of Factor Scores',
            values: chars.map((c) => c.se_factor_scores),
            fmt: '0.000',
        },
    ];
    const charData: SheetCell[][] = [charHeader, ...charMetrics.map((m) => [m.label, ...m.values])];
    const wsChars = makeSheet('Factor Characteristics', charData);
    freezeHeaderRow(wsChars);
    for (let i = 0; i < charMetrics.length; i++) {
        const metric = charMetrics[i];
        if (metric) formatRange(wsChars, i + 1, i + 1, 1, chars.length, metric.fmt);
    }

    // 7. Correlation Matrix
    const corrHeader: (string | number)[] = [
        '',
        ...Array.from({ length: nf }, (_, f) => `F${f + 1}`),
    ];
    // Older results hold 0 for a factor without scores.
    const corrRows: SheetCell[][] = result.correlation_matrix.map((row, i) => [
        `F${i + 1}`,
        ...row.map((v, j) => (chars[i]?.n_flagged === 0 || chars[j]?.n_flagged === 0 ? null : v)),
    ]);
    const wsCorr = makeSheet('Correlation Matrix', [corrHeader, ...corrRows]);
    freezeHeaderRow(wsCorr);
    formatRange(wsCorr, 1, corrRows.length, 1, nf, '0.000');

    // 8. Factor Narratives (per-factor interpretive memos, when provided).
    // Skipped entirely if no narratives were authored — no empty sheet.
    if (factorNotes) {
        const narrativeRows: (string | number)[][] = [['Factor', 'Narrative']];
        let any = false;
        for (let f = 0; f < nf; f++) {
            const note = factorNotes[String(f + 1)] ?? '';
            if (note.trim()) {
                any = true;
                narrativeRows.push([`F${f + 1}`, note]);
            }
        }
        if (any) {
            const wsNotes = makeSheet('Factor Narratives', narrativeRows);
            freezeHeaderRow(wsNotes);
            // Wider second column to fit prose; row heights default.
            wsNotes.getColumn(1).width = 8;
            wsNotes.getColumn(2).width = 80;
        }
    }

    // Write to binary and return as Blob
    const wbout = await wb.xlsx.writeBuffer();
    return new Blob([wbout], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}
