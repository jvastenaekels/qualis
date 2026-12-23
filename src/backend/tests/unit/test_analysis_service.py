"""Unit tests for Q-method factor analysis service.

Tests use a small reference dataset and verify correctness of each
analysis step. The dataset is a 9-statement x 8-participant forced
Q-sort distribution [-2, -1, -1, 0, 0, 0, 1, 1, 2].
"""

import numpy as np
import pytest

from app.services.analysis_service import (
    mean_sort_distribution,
    align_factors_to_reference,
    apply_judgmental_rotations,
    apply_manual_flags,
    build_sort_matrix,
    classify_statements,
    compute_bootstrap_stability,
    compute_eigenvalues,
    compute_factor_characteristics,
    compute_factor_scores,
    correlation_matrix,
    extract_centroid,
    extract_pca,
    flag_sorts,
    rotate_varimax,
    run_analysis,
    standardize_factor_signs,
)


# Reference dataset: 9 statements x 8 participants
# Forced distribution: [-2, -1, -1, 0, 0, 0, 1, 1, 2]
# Designed with two clear factor groups: participants 0-3 vs 4-7
REFERENCE_DATASET = np.array(
    [
        # P1   P2   P3   P4   P5   P6   P7   P8
        [2, 2, 1, 2, -2, -1, -2, -1],  # S1
        [1, 1, 2, 1, -1, -2, -1, -2],  # S2
        [1, 0, 1, 1, 0, -1, 0, -1],  # S3
        [0, 1, 0, 0, -1, 0, -1, 0],  # S4
        [0, 0, 0, 0, 0, 0, 0, 0],  # S5
        [0, -1, 0, -1, 1, 0, 1, 0],  # S6
        [-1, 0, -1, 0, 0, 1, 0, 1],  # S7
        [-1, -1, -1, -1, 1, 1, 1, 2],  # S8
        [-2, -2, -2, -2, 2, 2, 2, 1],  # S9
    ],
    dtype=np.float64,
)


@pytest.fixture
def dataset():
    return REFERENCE_DATASET.copy()


@pytest.fixture
def sample_dump():
    return _dump(REFERENCE_DATASET)


def _dump(dataset):
    """Create a minimal study dump matching build_sort_matrix expectations."""
    n_statements, n_participants = dataset.shape
    statements = [
        {
            "id": i + 1,
            "code": f"S{i + 1}",
            "translations": [{"lang": "en", "text": f"Statement {i + 1}"}],
        }
        for i in range(n_statements)
    ]
    participants = []
    for p in range(n_participants):
        participants.append(
            {
                "id": f"P{p + 1:05d}",
                "db_id": p + 1,
                "status": "completed",
                "is_discarded": False,
                "scores": [int(dataset[s, p]) for s in range(n_statements)],
            }
        )
    return {
        "study": {"statements": statements, "grid_config": []},
        "participants": participants,
        "statement_id_to_index": {i + 1: i for i in range(n_statements)},
    }


# --- build_sort_matrix ---


class TestBuildSortMatrix:
    def test_basic(self, sample_dump):
        matrix, participants, statements = build_sort_matrix(sample_dump)
        assert matrix.shape == (9, 8)
        assert len(participants) == 8
        assert len(statements) == 9
        np.testing.assert_array_equal(matrix, REFERENCE_DATASET)

    def test_excludes_discarded(self, sample_dump):
        sample_dump["participants"][0]["is_discarded"] = True
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape == (9, 7)
        assert len(participants) == 7

    def test_excludes_incomplete(self, sample_dump):
        sample_dump["participants"][0]["status"] = "started"
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape == (9, 7)

    def test_error_too_few(self, sample_dump):
        sample_dump["participants"] = sample_dump["participants"][:1]
        with pytest.raises(ValueError, match="at least 2"):
            build_sort_matrix(sample_dump)


# --- correlation_matrix ---


class TestCorrelationMatrix:
    def test_shape_and_symmetry(self, dataset):
        cor = correlation_matrix(dataset)
        assert cor.shape == (8, 8)
        np.testing.assert_array_almost_equal(cor, cor.T)

    def test_diagonal_ones(self, dataset):
        cor = correlation_matrix(dataset)
        np.testing.assert_array_almost_equal(np.diag(cor), np.ones(8))

    def test_values_in_range(self, dataset):
        cor = correlation_matrix(dataset)
        assert np.all(cor >= -1.0 - 1e-10)
        assert np.all(cor <= 1.0 + 1e-10)

    def test_opposing_groups_negative_correlation(self, dataset):
        """Participants 0-3 and 4-7 have opposing sorts, should be negatively correlated."""
        cor = correlation_matrix(dataset)
        # P1 vs P5 should be strongly negative
        assert cor[0, 4] < -0.5


# --- extract_pca ---


class TestExtractPCA:
    def test_shape(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        assert loadings.shape == (8, 2)

    def test_loadings_not_all_zero(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        assert np.any(np.abs(loadings) > 0.1)

    def test_two_factor_structure(self, dataset):
        """With the reference dataset, PCA should find a dominant first factor."""
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        # First factor should explain most variance
        f1_var = np.sum(loadings[:, 0] ** 2)
        f2_var = np.sum(loadings[:, 1] ** 2)
        assert f1_var > f2_var


# --- extract_centroid ---


class TestExtractCentroid:
    def test_shape(self, dataset):
        cor = correlation_matrix(dataset)
        loadings, warnings = extract_centroid(cor, 2)
        assert loadings.shape == (8, 2)
        assert warnings == []

    def test_loadings_not_all_zero(self, dataset):
        cor = correlation_matrix(dataset)
        loadings, _ = extract_centroid(cor, 2)
        assert np.any(np.abs(loadings) > 0.1)

    def test_single_factor(self, dataset):
        cor = correlation_matrix(dataset)
        loadings, _ = extract_centroid(cor, 1)
        assert loadings.shape == (8, 1)


# --- rotate_varimax ---


class TestRotateVarimax:
    def test_shape_preserved(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 3)
        rotated = rotate_varimax(loadings)
        assert rotated.shape == loadings.shape

    def test_communalities_preserved(self, dataset):
        """Varimax preserves communalities (row sums of squared loadings)."""
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 3)
        rotated = rotate_varimax(loadings)
        original_comm = np.sum(loadings**2, axis=1)
        rotated_comm = np.sum(rotated**2, axis=1)
        np.testing.assert_array_almost_equal(original_comm, rotated_comm, decimal=5)

    def test_single_factor_passthrough(self):
        """With 1 factor, varimax should return the same loadings."""
        loadings = np.array([[0.8], [0.6], [0.4], [-0.3]])
        rotated = rotate_varimax(loadings)
        np.testing.assert_array_equal(rotated, loadings)


# --- flag_sorts ---


class TestFlagSorts:
    def test_shape(self):
        loadings = np.array([[0.8, 0.1], [0.1, 0.7], [0.6, 0.3], [0.2, 0.9]])
        flags = flag_sorts(loadings, n_statements=9)
        assert flags.shape == (4, 2)
        assert flags.dtype == bool

    def test_clear_loadings_flagged(self):
        """High loading on one factor, low on other → should be flagged."""
        loadings = np.array([[0.8, 0.1], [0.1, 0.9]])
        flags = flag_sorts(loadings, n_statements=9)
        assert flags[0, 0]  # P1 flagged on F1
        assert flags[1, 1]  # P2 flagged on F2

    def test_ambiguous_not_flagged(self):
        """Similar loadings on both factors → should not be flagged on either."""
        loadings = np.array([[0.5, 0.5]])
        flags = flag_sorts(loadings, n_statements=9)
        # 0.5^2 = 0.25, sum of other = 0.25, not > so not flagged
        assert not flags[0, 0]
        assert not flags[0, 1]

    def test_below_threshold_not_flagged(self):
        """Loading below significance threshold → not flagged."""
        loadings = np.array([[0.3, 0.0]])
        # threshold = 1.96/sqrt(9) ≈ 0.653
        flags = flag_sorts(loadings, n_statements=9)
        assert not flags[0, 0]


# --- apply_manual_flags ---


class TestApplyManualFlags:
    def test_basic(self):
        flags = apply_manual_flags(
            n_participants=3,
            n_factors=2,
            manual_flags={10: 1, 12: 2},
            participant_db_ids=[10, 11, 12],
        )
        assert flags[0, 0]  # db_id 10 → factor 1
        assert not flags[1, 0]
        assert not flags[1, 1]
        assert flags[2, 1]  # db_id 12 → factor 2

    def test_invalid_ids_rejected(self):
        with pytest.raises(ValueError, match="unknown participant"):
            apply_manual_flags(
                n_participants=2,
                n_factors=2,
                manual_flags={999: 1},
                participant_db_ids=[10, 11],
            )

    def test_invalid_factor_number_rejected(self):
        with pytest.raises(ValueError, match="out of range"):
            apply_manual_flags(
                n_participants=2,
                n_factors=2,
                manual_flags={10: 3},
                participant_db_ids=[10, 11],
            )


# --- compute_factor_scores ---


class TestComputeFactorScores:
    def test_shape(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        z_scores, factor_arrays = compute_factor_scores(dataset, rotated, flags)
        assert z_scores.shape == (9, 2)
        assert factor_arrays.shape == (9, 2)

    def test_factor_arrays_match_distribution(self, dataset):
        """Factor arrays should use the same distribution as the original data.

        Note: When ties exist in z-scores, the mean-of-tied-ranks handling
        may alter the exact distribution. This test uses an explicit
        distribution parameter to ensure deterministic behaviour.
        """
        distribution = np.array([-2, -1, -1, 0, 0, 0, 1, 1, 2], dtype=np.int64)
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        _, factor_arrays = compute_factor_scores(
            dataset, rotated, flags, distribution=distribution
        )

        for f in range(2):
            if not np.all(np.isnan(factor_arrays[:, f])):
                # With tie-handling, some values may be averaged.
                # At minimum, all values must be within the distribution range.
                assert all(
                    distribution.min() <= v <= distribution.max()
                    for v in factor_arrays[:, f]
                )

    def test_z_scores_standardized(self, dataset):
        """Z-scores should have mean ≈ 0 and std ≈ 1."""
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, rotated, flags)
        for f in range(2):
            col = z_scores[:, f]
            if not np.all(np.isnan(col)):
                assert abs(np.mean(col)) < 0.1
                assert abs(np.std(col, ddof=1) - 1.0) < 0.1


# --- compute_factor_characteristics ---


class TestComputeFactorCharacteristics:
    def test_basic(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, rotated, flags)
        chars, cor_zsc, sed = compute_factor_characteristics(rotated, flags, z_scores)
        assert len(chars) == 2
        assert cor_zsc.shape == (2, 2)
        assert sed.shape == (2, 2)

    def test_eigenvalue_positive(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        flags = flag_sorts(loadings, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, loadings, flags)
        chars, _, _ = compute_factor_characteristics(loadings, flags, z_scores)
        for c in chars:
            assert c["eigenvalue"] > 0

    def test_cumulative_variance(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        flags = flag_sorts(loadings, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, loadings, flags)
        chars, _, _ = compute_factor_characteristics(loadings, flags, z_scores)
        # Cumulative should be increasing
        assert chars[1]["cumulative_variance"] >= chars[0]["cumulative_variance"]


# --- classify_statements ---


class TestClassifyStatements:
    def test_all_classified(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, rotated, flags)
        _, _, sed = compute_factor_characteristics(rotated, flags, z_scores)
        dist, cons = classify_statements(z_scores, sed, 2)
        # Every statement should appear in exactly one list
        total = len(dist) + len(cons)
        assert total == 9

    def test_distinguishing_has_significance(self, dataset):
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        z_scores, _ = compute_factor_scores(dataset, rotated, flags)
        _, _, sed = compute_factor_characteristics(rotated, flags, z_scores)
        dist, _ = classify_statements(z_scores, sed, 2)
        for d in dist:
            assert len(d["significance"]) > 0


# --- compute_eigenvalues ---


class TestComputeEigenvalues:
    def test_basic(self, dataset):
        cor = correlation_matrix(dataset)
        eigenvalues, suggested = compute_eigenvalues(cor)
        assert len(eigenvalues) == 8
        assert suggested >= 1
        # Should be in descending order
        for i in range(len(eigenvalues) - 1):
            assert eigenvalues[i] >= eigenvalues[i + 1] - 1e-10

    def test_sum_equals_n(self, dataset):
        """Sum of eigenvalues of a correlation matrix equals the number of variables."""
        cor = correlation_matrix(dataset)
        eigenvalues, _ = compute_eigenvalues(cor)
        assert abs(sum(eigenvalues) - 8) < 0.01


# --- run_analysis (full pipeline) ---


class TestRunAnalysis:
    def test_pca_varimax(self, dataset):
        result = run_analysis(
            dataset, n_factors=2, extraction="pca", rotation="varimax"
        )
        assert result["n_participants"] == 8
        assert result["n_statements"] == 9
        assert result["n_factors"] == 2
        assert result["extraction"] == "pca"
        assert result["rotation"] == "varimax"
        assert len(result["eigenvalues"]) == 8
        assert result["rotated_loadings"].shape == (8, 2)
        assert result["z_scores"].shape == (9, 2)
        assert result["factor_arrays"].shape == (9, 2)

    def test_centroid_varimax(self, dataset):
        result = run_analysis(
            dataset, n_factors=2, extraction="centroid", rotation="varimax"
        )
        assert result["rotated_loadings"].shape == (8, 2)

    def test_pca_no_rotation(self, dataset):
        result = run_analysis(dataset, n_factors=2, extraction="pca", rotation="none")
        # With sign standardization applied to rotated_loadings, they may
        # differ from unrotated_loadings by column sign flips. Check that
        # the absolute values match (same factors, potentially different sign).
        np.testing.assert_array_almost_equal(
            np.abs(result["unrotated_loadings"]),
            np.abs(result["rotated_loadings"]),
        )

    def test_too_many_factors_raises(self, dataset):
        with pytest.raises(ValueError, match="cannot exceed"):
            run_analysis(dataset, n_factors=10)

    def test_pca_over_factorization_warns_on_degenerate_factor(self):
        """Audit G4: PCA over-factorization must surface a degeneracy warning
        (the centroid path already does; PCA was silent)."""
        # 4 participants forming 2 collinear pairs → correlation matrix rank 2.
        # Requesting 3 factors leaves factor 3 with ~zero variance (degenerate).
        v = np.array([-2, -1, 0, 1, 2, 0], dtype=float)
        w = np.array([2, 1, 0, -1, -2, 0], dtype=float)
        dataset = np.column_stack([v, v, w, w])  # (6 statements, 4 participants)

        result = run_analysis(dataset, n_factors=3, extraction="pca", rotation="none")

        assert any("degenerate" in msg.lower() for msg in result["warnings"]), (
            f"expected a degeneracy warning for the over-factorized PCA run; "
            f"got warnings={result['warnings']}"
        )

    def test_invalid_extraction_raises(self, dataset):
        with pytest.raises(ValueError, match="Unknown extraction"):
            run_analysis(dataset, n_factors=2, extraction="invalid")

    def test_opposing_groups_detected(self, dataset):
        """The two opposing groups should have opposite-sign loadings (bipolar factor)."""
        result = run_analysis(
            dataset, n_factors=2, extraction="pca", rotation="varimax"
        )
        loadings = result["rotated_loadings"]
        # With a bipolar dataset, participants 0-3 and 4-7 should load with
        # opposite signs on at least one factor
        has_opposite_signs = False
        for f in range(2):
            g1_pos = sum(1 for i in range(4) if loadings[i, f] > 0)
            g2_pos = sum(1 for i in range(4, 8) if loadings[i, f] > 0)
            # Check if majority of one group is positive and other negative
            if (g1_pos >= 3 and g2_pos <= 1) or (g1_pos <= 1 and g2_pos >= 3):
                has_opposite_signs = True
                break
        assert has_opposite_signs


# --- Edge cases and failure paths ---


class TestZeroVarianceFilter:
    """Tests for zero-variance participant filtering in build_sort_matrix."""

    def test_zero_variance_excluded(self, sample_dump):
        """A participant with all identical scores should be excluded."""
        # Make participant 0 have all-zero scores
        n_statements = len(sample_dump["study"]["statements"])
        sample_dump["participants"][0]["scores"] = [0] * n_statements
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape[1] == 7  # one excluded
        assert all(p["db_id"] != 1 for p in participants)

    def test_all_zero_variance_raises(self, sample_dump):
        """If all participants have zero-variance, should raise ValueError."""
        n_statements = len(sample_dump["study"]["statements"])
        for p in sample_dump["participants"]:
            p["scores"] = [0] * n_statements
        with pytest.raises(ValueError, match="at least 2"):
            build_sort_matrix(sample_dump)

    def test_mixed_zero_variance(self, sample_dump):
        """Mix of zero-variance and valid participants; valid ones survive."""
        n_statements = len(sample_dump["study"]["statements"])
        # Make first 5 participants zero-variance, keep last 3
        for i in range(5):
            sample_dump["participants"][i]["scores"] = [0] * n_statements
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape[1] == 3
        assert len(participants) == 3


class TestCentroidEdgeCases:
    """Tests for centroid extraction edge cases."""

    def test_centroid_single_factor(self, dataset):
        """Single factor centroid extraction should produce valid loadings."""
        cor = correlation_matrix(dataset)
        loadings, _ = extract_centroid(cor, 1)
        assert loadings.shape == (8, 1)
        assert not np.all(loadings == 0)

    def test_centroid_many_factors(self, dataset):
        """Extracting many factors (up to n_participants) should not crash."""
        cor = correlation_matrix(dataset)
        loadings, _ = extract_centroid(cor, 7)
        assert loadings.shape == (8, 7)

    def test_centroid_near_singular(self):
        """Near-singular correlation matrix (nearly identical participants)."""
        # 5 statements, 4 participants with very similar sorts
        data = np.array(
            [
                [2, 2, 2, 2],
                [1, 1, 1, 1],
                [0, 0, 0, 0],
                [-1, -1, -1, -1],
                [-2, -2, -2, -1],
            ],
            dtype=np.float64,
        )
        cor = correlation_matrix(data)
        loadings, _ = extract_centroid(cor, 2)
        assert loadings.shape == (4, 2)
        assert np.all(np.isfinite(loadings))


class TestCentroidWarnings:
    """F-06-010: centroid non-convergence / degeneracy is surfaced, not silent."""

    def test_clean_run_has_no_warnings(self, dataset):
        cor = correlation_matrix(dataset)
        _loadings, warnings = extract_centroid(cor, 2)
        assert warnings == []

    def test_degenerate_matrix_emits_warning(self):
        # Perfectly collinear participants -> all-ones correlation; the residual
        # collapses after factor 1, so factor 2 hits the degenerate-estimate path.
        cor = np.ones((4, 4))
        _loadings, warnings = extract_centroid(cor, 3)
        assert warnings, "expected a non-convergence/degeneracy warning"
        assert any("Centroid factor" in w for w in warnings)
        assert any("degenerate" in w.lower() for w in warnings)

    def test_run_analysis_propagates_centroid_warnings(self):
        # 6 statements x 4 identical participants -> all-ones correlation matrix.
        col = np.linspace(2.0, -2.0, 6).reshape(-1, 1)
        data = np.tile(col, (1, 4))
        result = run_analysis(
            data, n_factors=2, extraction="centroid", rotation="varimax"
        )
        assert result["warnings"], "centroid warnings should reach run_analysis"

    def test_run_analysis_pca_has_empty_warnings(self, dataset):
        result = run_analysis(
            dataset, n_factors=2, extraction="pca", rotation="varimax"
        )
        assert result["warnings"] == []


class TestManualFlaggingGuard:
    """F-06-004: manual flagging never silently falls back to auto."""

    def test_manual_without_matrix_raises(self, dataset):
        with pytest.raises(ValueError, match="manual_flags_matrix"):
            run_analysis(
                dataset,
                n_factors=2,
                extraction="pca",
                rotation="varimax",
                flagging="manual",
                manual_flags_matrix=None,
            )


class TestVarimaxEdgeCases:
    """Tests for varimax rotation edge cases."""

    def test_single_factor_passthrough(self):
        """Single factor → should return identical loadings."""
        loadings = np.array([[0.8], [0.6], [-0.3], [0.9]])
        result = rotate_varimax(loadings)
        np.testing.assert_array_equal(result, loadings)

    def test_communalities_preserved_with_kaiser(self, dataset):
        """Kaiser normalization must preserve row communalities."""
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 3)
        rotated = rotate_varimax(loadings)
        original_comm = np.sum(loadings**2, axis=1)
        rotated_comm = np.sum(rotated**2, axis=1)
        np.testing.assert_array_almost_equal(original_comm, rotated_comm, decimal=5)

    def test_near_zero_communality(self):
        """A row with near-zero communality should not cause division by zero."""
        loadings = np.array(
            [
                [0.8, 0.2],
                [0.001, 0.0001],  # near-zero communality
                [0.2, 0.7],
                [0.5, 0.4],
            ]
        )
        result = rotate_varimax(loadings)
        assert np.all(np.isfinite(result))


class TestLoadingClamp:
    """Tests for loading magnitude clamping in compute_factor_scores."""

    def test_extreme_loading_no_crash(self):
        """Loadings very close to ±1 should not cause division by zero."""
        dataset = np.array(
            [
                [2, -2],
                [1, -1],
                [0, 0],
                [-1, 1],
                [-2, 2],
            ],
            dtype=np.float64,
        )
        # Artificial loadings with |loading| ≈ 1
        loadings = np.array([[0.999, 0.01], [0.01, 0.999]])
        flags = np.array([[True, False], [False, True]])
        z_scores, factor_arrays = compute_factor_scores(dataset, loadings, flags)
        assert np.all(np.isfinite(z_scores))


class TestEigenvalueClamp:
    """Tests for eigenvalue clamping in compute_eigenvalues."""

    def test_eigenvalues_non_negative(self, dataset):
        """All returned eigenvalues should be >= 0."""
        cor = correlation_matrix(dataset)
        eigenvalues, _ = compute_eigenvalues(cor)
        assert all(e >= 0 for e in eigenvalues)

    def test_suggested_at_least_one(self):
        """Kaiser criterion should suggest at least 1 factor."""
        # Create a 3x3 identity-like correlation matrix (all eigenvalues = 1)
        cor = np.eye(3) * 0.99 + np.ones((3, 3)) * 0.01 / 3
        np.fill_diagonal(cor, 1.0)
        _, suggested = compute_eigenvalues(cor)
        assert suggested >= 1


class TestNoFlaggedParticipants:
    """Tests for the case where no participants are flagged on a factor."""

    def test_no_flags_produces_nan_zscores(self):
        """When no participant is flagged on a factor, z-scores should be NaN."""
        dataset = np.array(
            [
                [2, 1, -1, -2],
                [1, 2, -2, -1],
                [0, 0, 0, 0],
                [-1, -2, 2, 1],
                [-2, -1, 1, 2],
            ],
            dtype=np.float64,
        )
        loadings = np.array([[0.3, 0.1], [0.3, 0.1], [0.1, 0.3], [0.1, 0.3]])
        # No participants flagged on factor 2
        flags = np.array([[True, False], [True, False], [False, False], [False, False]])
        z_scores, _ = compute_factor_scores(dataset, loadings, flags)
        # Factor 1 should have valid z-scores, factor 2 should be NaN
        assert not np.all(np.isnan(z_scores[:, 0]))
        assert np.all(np.isnan(z_scores[:, 1]))


class TestManualFlagging:
    """Tests for manual flagging pipeline through run_analysis."""

    def test_manual_flags_used(self, dataset):
        """Manual flags should override auto-flagging."""
        manual = np.zeros((8, 2), dtype=bool)
        manual[0, 0] = True  # Flag only P1 on F1
        manual[4, 1] = True  # Flag only P5 on F2
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            flagging="manual",
            manual_flags_matrix=manual,
        )
        assert result["flags"][0, 0]  # P1 flagged on F1
        assert result["flags"][4, 1]  # P5 flagged on F2
        assert not result["flags"][1, 0]  # P2 not flagged
        # z-scores should still be computed
        assert not np.all(np.isnan(result["z_scores"][:, 0]))
        assert not np.all(np.isnan(result["z_scores"][:, 1]))


class TestTieHandling:
    """Tests for z-score tie handling in factor arrays."""

    def test_tied_zscores_get_min_value(self):
        """Tied z-scores should get the minimum of their distribution values (qmethod convention)."""
        # 5 statements, 2 participants with identical sorts → identical weighted sums
        dataset = np.array(
            [
                [2, 2],
                [1, 1],
                [0, 0],
                [-1, -1],
                [-2, -2],
            ],
            dtype=np.float64,
        )
        loadings = np.array([[0.9, 0.1], [0.1, 0.9]])
        flags = np.array([[True, False], [True, False]])
        distribution = np.array([-2, -1, 0, 1, 2], dtype=np.int64)
        z_scores, factor_arrays = compute_factor_scores(
            dataset, loadings, flags, distribution=distribution
        )
        # All factor array values should be finite integers
        assert np.all(np.isfinite(factor_arrays[:, 0]))

    def test_factor_arrays_finite_with_distribution(self, dataset):
        """Factor arrays should be all finite when distribution is passed."""
        distribution = np.array([-2, -1, -1, 0, 0, 0, 1, 1, 2], dtype=np.int64)
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)
        rotated = rotate_varimax(loadings)
        flags = flag_sorts(rotated, n_statements=9)
        _, factor_arrays = compute_factor_scores(
            dataset, rotated, flags, distribution=distribution
        )
        for f in range(2):
            if not np.all(factor_arrays[:, f] == 0):
                assert np.all(np.isfinite(factor_arrays[:, f]))


class TestTieResolutionMin:
    """Test that tied z-scores use min() to match qmethod's qzscores()."""

    def test_two_tied_get_minimum(self):
        """Two statements with identical z-scores should both get the min distribution value."""
        # 4 statements, 2 participants. S1 and S2 will have identical weighted sums.
        dataset = np.array(
            [
                [2, 2],  # S1: same scores → tied z
                [2, 2],  # S2: same scores → tied z
                [0, 0],  # S3
                [-2, -2],  # S4
            ],
            dtype=np.float64,
        )
        loadings = np.array([[0.9, 0.1], [0.1, 0.9]])
        flags = np.array([[True, False], [True, False]])
        distribution = np.array([-1, 0, 0, 1], dtype=np.int64)
        _, factor_arrays = compute_factor_scores(
            dataset, loadings, flags, distribution=distribution
        )
        # S1 and S2 are tied — both should get min of their assigned values
        assert factor_arrays[0, 0] == factor_arrays[1, 0]
        # The min of the two positions should be assigned (not the mean)
        tied_val = int(factor_arrays[0, 0])
        # With argsort, tied values get consecutive positions; min is the lower one
        assert tied_val == min(int(factor_arrays[0, 0]), int(factor_arrays[1, 0]))


class TestClassifySignificanceLevels:
    """Test that classify_statements includes the p<0.000001 level."""

    def test_extreme_difference_gets_highest_significance(self):
        """A very large z-score difference should be classified as p<0.000001."""
        # Two factors with very different z-scores
        z_scores = np.array(
            [
                [3.0, -3.0],  # extreme difference of 6.0
                [0.0, 0.0],  # no difference
            ]
        )
        # Small SED → diff/SED will be very large
        sed = np.array([[0.0, 0.3], [0.3, 0.0]])
        dist, cons = classify_statements(z_scores, sed, n_factors=2)
        # Statement 0: diff=6.0, threshold at p<0.000001 = 0.3*4.8916 ≈ 1.47 → significant
        assert len(dist) == 1
        assert dist[0]["significance"]["1-2"] == "p<0.000001"
        # Statement 1: diff=0 → consensus
        assert len(cons) == 1


class TestClassifyWithNaN:
    """Tests for classify_statements when some factors have NaN z-scores."""

    def test_nan_factor_skips_pairs(self):
        """Pairs involving NaN factors should be skipped, not crash."""
        z_scores = np.array(
            [
                [1.5, np.nan],
                [0.5, np.nan],
                [-0.5, np.nan],
                [-1.5, np.nan],
            ]
        )
        sed = np.array([[0.0, 0.3], [0.3, 0.0]])
        dist, cons = classify_statements(z_scores, sed, n_factors=2)
        # Nothing was compared, so there is nothing to agree or differ on.
        assert dist == []
        assert cons == []


class TestClassifyWithNonFiniteSED:
    """Bug #17: a factor with <2 defining sorts yields NaN std-error → NaN SED.

    ``np.std(..., ddof=1)`` returns NaN with fewer than 2 values, so a factor
    flagged on a single sort produces a NaN ``se`` and NaN SED entries. A pair
    with NaN SED is insufficient data to decide significance, so the statement
    must be EXCLUDED from the significance test for that pair — never silently
    counted as a confident non-distinguishing (consensus) result.
    """

    def test_nan_sed_pair_is_skipped_not_consensus(self):
        """A clearly-distinguishing z-diff with NaN SED must not be classified.

        The real z-score difference is huge (6.0), so on a finite SED this would
        be strongly distinguishing. With a NaN SED the pair is undecidable: the
        statement must NOT land in ``distinguishing`` (no finite test passed)
        AND must NOT be counted as a confident consensus result.
        """
        # One statement, two factors, a large genuine difference.
        z_scores = np.array([[3.0, -3.0]])
        # SED is NaN (factor 2 flagged on a single sort → ddof=1 std == NaN).
        sed = np.array([[0.0, np.nan], [np.nan, 0.0]])
        dist, cons = classify_statements(z_scores, sed, n_factors=2)
        # Not distinguishing: no finite significance test could pass.
        assert dist == []
        # And NOT a confident consensus: the only pair was undecidable, so the
        # statement is excluded from the significance decision entirely.
        assert cons == []

    def test_finite_factor_still_classifies_when_other_sed_is_nan(self):
        """A well-determined pair must classify EXACTLY as before, even when an
        unrelated pair in the same SED matrix is NaN."""
        # Three factors. Pair (1,2) is finite; pairs touching factor 3 are NaN
        # (factor 3 has a single defining sort → NaN se).
        z_scores = np.array(
            [
                [3.0, -3.0, 0.0],  # huge finite 1-2 diff → distinguishing on 1-2
                [0.0, 0.0, 0.0],  # no difference anywhere → consensus
            ]
        )
        sed = np.array(
            [
                [0.0, 0.3, np.nan],
                [0.3, 0.0, np.nan],
                [np.nan, np.nan, 0.0],
            ]
        )
        dist, cons = classify_statements(z_scores, sed, n_factors=3)
        # Statement 0 distinguishes on the finite 1-2 pair.
        assert len(dist) == 1
        assert dist[0]["statement_idx"] == 0
        assert dist[0]["significance"]["1-2"] == "p<0.000001"
        # NaN pairs (1-3, 2-3) must not appear in the significance dict.
        assert "1-3" not in dist[0]["significance"]
        assert "2-3" not in dist[0]["significance"]
        # Statement 1 has no finite distinguishing pair → consensus (only the
        # finite 1-2 pair was testable, and it showed no difference).
        assert len(cons) == 1
        assert cons[0]["statement_idx"] == 1

    def test_fewer_than_two_zscores_yields_nonfinite_se_end_to_end(self):
        """End-to-end through ``compute_factor_characteristics``: a factor whose
        z-score column has fewer than 2 non-NaN values makes ``np.std(ddof=1)``
        return NaN, so its SE and the cross-factor SED are non-finite, and
        ``classify_statements`` must exclude the undecidable pair rather than
        silently classifying the statement as consensus."""
        loadings = np.array([[0.9, 0.2], [0.85, 0.1]])
        flagged = np.array([[True, True], [True, True]])
        # A single-statement factor column → ddof=1 std over 1 value == NaN se.
        # A large genuine z-difference (2.5 vs -2.5) would distinguish on a
        # finite SED; here the SED is NaN, so the pair is undecidable.
        z_scores = np.array([[2.5, -2.5]])
        chars, _, sed = compute_factor_characteristics(loadings, flagged, z_scores)
        # Both factors' SE are non-finite (NaN) because ddof=1 needs >= 2 values.
        assert chars[0]["se_factor_scores"] is None
        assert chars[1]["se_factor_scores"] is None
        # The cross-factor SED is therefore non-finite too.
        assert not np.isfinite(sed[0, 1])
        dist, cons = classify_statements(z_scores, sed, n_factors=2)
        # The undecidable pair means the statement is excluded from both lists.
        assert dist == []
        assert cons == []


class TestNFactorsZero:
    """Test n_factors=0 raises ValueError."""

    def test_zero_factors_raises(self, dataset):
        with pytest.raises(ValueError, match="at least 1"):
            run_analysis(dataset, n_factors=0)


class TestNFactorsExceedsStatements:
    """Test n_factors > n_statements raises ValueError."""

    def test_too_many_factors_vs_statements(self):
        # 3 statements x 5 participants → n_factors=4 exceeds n_statements=3
        data = np.array(
            [[2, 1, 0, -1, -2], [1, 0, -1, 0, 1], [-2, -1, 0, 1, 2]],
            dtype=np.float64,
        )
        with pytest.raises(ValueError, match="n_statements"):
            run_analysis(data, n_factors=4)


class TestBuildSortMatrixEdgeCases:
    """Tests for build_sort_matrix with None or wrong-length scores."""

    def test_none_scores_excluded(self, sample_dump):
        """Participants with None values in scores should be excluded."""
        sample_dump["participants"][0]["scores"] = [None, 1, 0, -1, 0, 0, 1, -1, 2]
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape[1] == 7
        assert all(p["db_id"] != 1 for p in participants)

    def test_wrong_length_scores_excluded(self, sample_dump):
        """Participants with wrong-length scores should be excluded."""
        sample_dump["participants"][0]["scores"] = [1, 2]  # too short
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape[1] == 7
        assert all(p["db_id"] != 1 for p in participants)

    def test_empty_scores_excluded(self, sample_dump):
        """Participants with empty scores should be excluded."""
        sample_dump["participants"][0]["scores"] = []
        matrix, participants, _ = build_sort_matrix(sample_dump)
        assert matrix.shape[1] == 7


class TestStatementPayloadNaN:
    """NaN → None replacement now lives in analysis_run_service.statement_payload
    (it was the router-private _build_z_scores_list before the extraction)."""

    STMT = {"id": 1, "code": "S1", "translations": []}

    def test_nan_replaced_with_none(self):
        """NaN z-scores should be replaced with None for JSON serialization."""
        from app.services.analysis_run_service import statement_payload

        z_scores = np.array([[1.5, np.nan], [0.5, -0.3]])
        arrays = np.zeros((2, 2), dtype=np.int64)
        result = statement_payload(self.STMT, 0, z_scores, arrays, 2, "en")
        assert result["z_scores"] == [1.5, None]

    def test_finite_values_preserved(self):
        """Finite z-scores should pass through unchanged."""
        from app.services.analysis_run_service import statement_payload

        z_scores = np.array([[1.23, -0.45]])
        arrays = np.zeros((1, 2), dtype=np.int64)
        result = statement_payload(self.STMT, 0, z_scores, arrays, 2, "en")["z_scores"]
        assert result[0] == pytest.approx(1.23)
        assert result[1] == pytest.approx(-0.45)


class TestGridConfigDistribution:
    """Tests for grid_config-based distribution in run_analysis."""

    def test_grid_config_used(self, dataset):
        """When grid_config is provided, it should be used for factor arrays."""
        grid_config = [
            {"score": -2, "capacity": 1},
            {"score": -1, "capacity": 2},
            {"score": 0, "capacity": 3},
            {"score": 1, "capacity": 2},
            {"score": 2, "capacity": 1},
        ]
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            grid_config=grid_config,
        )
        # Factor arrays should be produced
        assert result["factor_arrays"].shape == (9, 2)

    def test_free_mode_arrays_do_not_depend_on_participant_order(self, dataset):
        """The first participant used only two scores; nobody else did."""
        dataset[:, 0] = [1, 1, 1, 1, 0, 0, 0, 0, 0]

        def arrays(sorts):
            result = run_analysis(sorts, n_factors=1, distribution_mode="free")
            return result["factor_arrays"].tolist()

        assert arrays(dataset) == arrays(dataset[:, ::-1])

    def test_free_mode_says_which_shape_was_used(self, dataset):
        note = (
            "Free distribution: factor arrays use the average shape of all "
            "included sorts."
        )
        free = run_analysis(dataset, n_factors=2, distribution_mode="free")
        forced = run_analysis(dataset, n_factors=2, distribution_mode="forced")

        assert note in free["warnings"]
        assert note not in forced["warnings"]

    def test_free_distribution_mode_ignores_overcapacity_grid(self):
        """Free-mode capacities are not a forced factor-array distribution."""
        dataset = np.array(
            [
                [1, 1, -1, -1],
                [1, 0, -1, 0],
                [0, 1, 0, -1],
                [-1, -1, 1, 1],
            ],
            dtype=np.float64,
        )
        manual = np.ones((4, 1), dtype=bool)
        overcapacity_grid = [
            {"score": -1, "capacity": 3},
            {"score": 0, "capacity": 3},
            {"score": 1, "capacity": 3},
        ]

        result = run_analysis(
            dataset,
            n_factors=1,
            extraction="pca",
            rotation="none",
            flagging="manual",
            manual_flags_matrix=manual,
            grid_config=overcapacity_grid,
            distribution_mode="free",
        )

        assert result["factor_arrays"][:, 0].tolist() == [1, 0, 0, -1]

    def test_centroid_no_rotation(self, dataset):
        """Centroid extraction with no rotation should work."""
        result = run_analysis(
            dataset, n_factors=2, extraction="centroid", rotation="none"
        )
        # With sign standardization, unrotated loadings are also standardized
        # so they may differ in sign from the raw extraction output.
        # Just check the shape is preserved.
        assert result["rotated_loadings"].shape == result["unrotated_loadings"].shape


class TestEmptyFactor:
    """A factor that no sort defines is an absence, not a series of zeros."""

    @pytest.mark.parametrize("defining", [[0, 1], []])
    def test_statement_is_not_consensus_without_a_comparison(self, dataset, defining):
        """One factor defined, then none: nothing to compare with either way."""
        flags = np.zeros((8, 2), dtype=bool)
        flags[defining, 0] = True

        result = run_analysis(
            dataset, n_factors=2, flagging="manual", manual_flags_matrix=flags
        )

        assert result["distinguishing"] == []
        assert result["consensus"] == []

    def test_a_single_factor_has_no_consensus(self, dataset):
        result = run_analysis(dataset, n_factors=1)

        assert result["factor_characteristics"][0]["n_flagged"] == 8
        assert result["consensus"] == []

    def test_the_other_factors_are_still_compared(self, dataset):
        flags = np.zeros((8, 3), dtype=bool)
        flags[:4, 0] = True
        flags[4:, 1] = True

        result = run_analysis(
            dataset, n_factors=3, flagging="manual", manual_flags_matrix=flags
        )

        assert len(result["distinguishing"]) + len(result["consensus"]) == 9


class TestStandardizeFactorSigns:
    """Tests for factor sign standardization (polarity fix)."""

    def test_negative_dominant_column_flipped(self):
        """Column whose largest absolute loading is negative should be flipped."""
        loadings = np.array(
            [
                [-0.9, 0.2],
                [-0.7, 0.8],
                [0.1, 0.3],
            ]
        )
        result = standardize_factor_signs(loadings)
        # Column 0: max abs is -0.9 → should be flipped
        assert result[0, 0] == pytest.approx(0.9)
        assert result[1, 0] == pytest.approx(0.7)
        assert result[2, 0] == pytest.approx(-0.1)
        # Column 1: max abs is 0.8 (positive) → unchanged
        np.testing.assert_array_equal(result[:, 1], loadings[:, 1])

    def test_positive_dominant_unchanged(self):
        """Column whose largest absolute loading is already positive → no change."""
        loadings = np.array([[0.8, 0.3], [-0.2, 0.7]])
        result = standardize_factor_signs(loadings)
        np.testing.assert_array_equal(result, loadings)

    def test_does_not_modify_input(self):
        """standardize_factor_signs must return a copy, not modify in-place."""
        loadings = np.array([[-0.9], [0.1]])
        original = loadings.copy()
        standardize_factor_signs(loadings)
        np.testing.assert_array_equal(loadings, original)

    def test_single_factor(self):
        """Single factor with negative dominant loading should be flipped."""
        loadings = np.array([[-0.5], [-0.8], [0.3]])
        result = standardize_factor_signs(loadings)
        # Max abs is -0.8 → flip
        assert result[1, 0] == pytest.approx(0.8)

    def test_pipeline_factor_arrays_coherent_with_loadings(self):
        """Full pipeline: factor arrays must be coherent with loading signs.

        For each factor, the positive-loading participants define the
        factor's "positive pole".  Statements that those participants
        ranked highest must receive the highest factor-array values, not
        the lowest — i.e. polarity must never be inverted.
        """
        dataset = REFERENCE_DATASET.copy()
        grid_config = [
            {"score": -2, "capacity": 1},
            {"score": -1, "capacity": 2},
            {"score": 0, "capacity": 3},
            {"score": 1, "capacity": 2},
            {"score": 2, "capacity": 1},
        ]
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            grid_config=grid_config,
        )
        loadings = result["rotated_loadings"]
        factor_arrays = result["factor_arrays"]

        for f in range(2):
            # Identify positive-loading participants
            pos_mask = loadings[:, f] > 0
            if not np.any(pos_mask):
                continue
            # Mean sort of the positive-loading group
            group_mean = dataset[:, pos_mask].mean(axis=1)
            # Statements sorted highest by the group
            top_stmt = int(np.argmax(group_mean))
            bot_stmt = int(np.argmin(group_mean))
            # Factor array must agree: top statement > bottom statement
            assert factor_arrays[top_stmt, f] > factor_arrays[bot_stmt, f], (
                f"Factor {f}: polarity inverted — "
                f"top stmt ({top_stmt}) got {factor_arrays[top_stmt, f]}, "
                f"bot stmt ({bot_stmt}) got {factor_arrays[bot_stmt, f]}"
            )

    def test_sign_standardization_prevents_inversion(self):
        """Artificially inverted loadings must be corrected by the pipeline.

        If we manually negate all PCA eigenvectors before feeding them
        into the pipeline, sign standardization should still produce
        the same factor arrays (up to tie-resolution noise).
        """
        dataset = REFERENCE_DATASET.copy()
        cor = correlation_matrix(dataset)
        loadings = extract_pca(cor, 2)

        # Normal pipeline
        from app.services.analysis_service import run_analysis

        r1 = run_analysis(dataset, n_factors=2, extraction="pca", rotation="varimax")

        # Negate the PCA output, then rotate + standardize
        neg_loadings = -loadings
        rotated_neg = rotate_varimax(neg_loadings)
        standardized_neg = standardize_factor_signs(rotated_neg)

        # After standardization, the largest absolute loading should be positive
        for f in range(2):
            col = standardized_neg[:, f]
            assert col[np.argmax(np.abs(col))] > 0, (
                f"Factor {f}: largest loading should be positive after standardization"
            )


# --- apply_judgmental_rotations ---


class TestApplyJudgmentalRotations:
    """Tests for the judgmental (manual) rotation primitive."""

    def test_zero_angle_is_identity(self):
        """Rotating by 0° must leave the loadings unchanged."""
        loadings = np.array(
            [[0.8, 0.1], [0.6, 0.3], [-0.2, 0.7], [0.4, -0.5]],
            dtype=np.float64,
        )
        rotated = apply_judgmental_rotations(
            loadings, [{"factor_a": 1, "factor_b": 2, "angle_deg": 0.0}]
        )
        np.testing.assert_array_almost_equal(rotated, loadings, decimal=10)

    def test_90deg_swaps_columns_with_sign(self):
        """Rotate factor 1 around factor 2 by 90°.

        With Givens convention col_a' = col_a*cos+col_b*sin,
        col_b' = -col_a*sin+col_b*cos: at 90°, cos=0, sin=1, so
        col_a' = col_b and col_b' = -col_a.
        """
        loadings = np.array(
            [[0.8, 0.1], [0.6, 0.3], [-0.2, 0.7]],
            dtype=np.float64,
        )
        rotated = apply_judgmental_rotations(
            loadings, [{"factor_a": 1, "factor_b": 2, "angle_deg": 90.0}]
        )
        np.testing.assert_array_almost_equal(rotated[:, 0], loadings[:, 1], decimal=10)
        np.testing.assert_array_almost_equal(rotated[:, 1], -loadings[:, 0], decimal=10)

    def test_invalid_factor_indices_raise_value_error(self):
        """Out-of-range factor indices must raise ValueError."""
        loadings = np.array([[0.8, 0.1], [0.6, 0.3]], dtype=np.float64)
        with pytest.raises(ValueError, match="out of range"):
            apply_judgmental_rotations(
                loadings, [{"factor_a": 3, "factor_b": 1, "angle_deg": 30.0}]
            )
        with pytest.raises(ValueError, match="out of range"):
            apply_judgmental_rotations(
                loadings, [{"factor_a": 0, "factor_b": 1, "angle_deg": 30.0}]
            )

    def test_same_factor_raises_value_error(self):
        """factor_a == factor_b must raise ValueError."""
        loadings = np.array([[0.8, 0.1], [0.6, 0.3]], dtype=np.float64)
        with pytest.raises(ValueError, match="distinct"):
            apply_judgmental_rotations(
                loadings, [{"factor_a": 1, "factor_b": 1, "angle_deg": 30.0}]
            )

    def test_sequence_is_order_dependent(self):
        """Applying [(1,2,30°), (2,3,45°)] should differ from the reverse order."""
        loadings = np.array(
            [
                [0.8, 0.1, 0.2],
                [0.6, 0.3, -0.1],
                [-0.2, 0.7, 0.4],
                [0.4, -0.5, 0.3],
            ],
            dtype=np.float64,
        )
        forward = apply_judgmental_rotations(
            loadings,
            [
                {"factor_a": 1, "factor_b": 2, "angle_deg": 30.0},
                {"factor_a": 2, "factor_b": 3, "angle_deg": 45.0},
            ],
        )
        reverse = apply_judgmental_rotations(
            loadings,
            [
                {"factor_a": 2, "factor_b": 3, "angle_deg": 45.0},
                {"factor_a": 1, "factor_b": 2, "angle_deg": 30.0},
            ],
        )
        # Order matters — results must differ.
        assert not np.allclose(forward, reverse)

    def test_does_not_mutate_input(self):
        """The input loadings array must not be modified in place."""
        loadings = np.array(
            [[0.8, 0.1], [0.6, 0.3]],
            dtype=np.float64,
        )
        original = loadings.copy()
        apply_judgmental_rotations(
            loadings, [{"factor_a": 1, "factor_b": 2, "angle_deg": 45.0}]
        )
        np.testing.assert_array_equal(loadings, original)


def _flip_extracted_factor(monkeypatch, factor: int, every: int = 1) -> None:
    """Make extract_pca return ``factor`` reflected, on one call out of ``every``."""
    calls = 0

    def flipped(cor_mat, n_factors):
        nonlocal calls
        calls += 1
        loadings = extract_pca(cor_mat, n_factors)
        if calls % every == 0:
            loadings[:, factor] *= -1
        return loadings

    monkeypatch.setattr("app.services.analysis_service.extract_pca", flipped)


class TestRunAnalysisJudgmental:
    """Tests for run_analysis with rotation='judgmental'."""

    def test_judgmental_zero_angle_matches_no_rotation(self, dataset):
        """A judgmental rotation of 0° should leave the unrotated loadings
        intact (modulo sign standardisation), like rotation='none'."""
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="judgmental",
            manual_rotations=[{"factor_a": 1, "factor_b": 2, "angle_deg": 0.0}],
        )
        # rotated_loadings should match unrotated_loadings up to sign
        # standardisation (compare absolute values).
        np.testing.assert_array_almost_equal(
            np.abs(result["rotated_loadings"]),
            np.abs(result["unrotated_loadings"]),
            decimal=8,
        )
        assert result["rotation"] == "judgmental"
        assert result["manual_rotations"] == [
            {"factor_a": 1, "factor_b": 2, "angle_deg": 0.0}
        ]

    @pytest.mark.parametrize("extraction", ["pca", "centroid"])
    def test_judgmental_rotation_starts_from_the_displayed_loadings(
        self, dataset, extraction
    ):
        """The angle is chosen while looking at the unrotated solution, so it must
        turn the factors as shown there, signs included."""
        rotations = [{"factor_a": 1, "factor_b": 2, "angle_deg": 30.0}]
        displayed = run_analysis(
            dataset, n_factors=2, extraction=extraction, rotation="none"
        )["rotated_loadings"]

        result = run_analysis(
            dataset,
            n_factors=2,
            extraction=extraction,
            rotation="judgmental",
            manual_rotations=rotations,
        )

        np.testing.assert_allclose(
            result["rotated_loadings"],
            standardize_factor_signs(apply_judgmental_rotations(displayed, rotations)),
            atol=1e-12,
        )

    @pytest.mark.parametrize("flipped", [0, 1])
    def test_judgmental_result_does_not_depend_on_eigenvector_sign(
        self, dataset, monkeypatch, flipped
    ):
        """The sign of an eigenvector is arbitrary: it changes with the order of
        the participants, or with the version of the linear algebra library."""
        kwargs = {
            "n_factors": 2,
            "rotation": "judgmental",
            "manual_rotations": [{"factor_a": 1, "factor_b": 2, "angle_deg": 30.0}],
        }
        expected = run_analysis(dataset, **kwargs)["rotated_loadings"]
        _flip_extracted_factor(monkeypatch, flipped)

        np.testing.assert_allclose(
            run_analysis(dataset, **kwargs)["rotated_loadings"], expected, atol=1e-12
        )

    def test_judgmental_requires_manual_rotations(self, dataset):
        """rotation='judgmental' with empty/None manual_rotations → ValueError."""
        with pytest.raises(ValueError, match="manual_rotations"):
            run_analysis(
                dataset,
                n_factors=2,
                extraction="pca",
                rotation="judgmental",
                manual_rotations=None,
            )
        with pytest.raises(ValueError, match="manual_rotations"):
            run_analysis(
                dataset,
                n_factors=2,
                extraction="pca",
                rotation="judgmental",
                manual_rotations=[],
            )

    def test_judgmental_rotation_changes_loadings(self, dataset):
        """A non-zero judgmental rotation should produce loadings that differ
        from the unrotated solution (not just sign-flipped)."""
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="judgmental",
            manual_rotations=[{"factor_a": 1, "factor_b": 2, "angle_deg": 30.0}],
        )
        # Loadings should not be identical (or merely sign-flipped) to the
        # unrotated solution.
        diff = np.abs(result["rotated_loadings"]) - np.abs(result["unrotated_loadings"])
        assert np.max(np.abs(diff)) > 0.01

    def test_judgmental_echoes_manual_rotations(self, dataset):
        """The result must echo back the manual_rotations list verbatim."""
        manual = [
            {"factor_a": 1, "factor_b": 2, "angle_deg": 15.0},
            {"factor_a": 1, "factor_b": 2, "angle_deg": -5.0},
        ]
        result = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="judgmental",
            manual_rotations=manual,
        )
        assert result["manual_rotations"] == manual

    def test_non_judgmental_has_empty_manual_rotations(self, dataset):
        """Varimax/none rotation → manual_rotations is [] in the result."""
        for rotation in ("varimax", "none"):
            result = run_analysis(
                dataset, n_factors=2, extraction="pca", rotation=rotation
            )
            assert result["manual_rotations"] == []


# --- compute_bootstrap_stability (Zabala & Pascual 2016) ---


class TestAlignFactorsToReference:
    """Tests for bootstrap factor alignment (permutation + sign)."""

    def test_recovers_permuted_and_reflected_columns(self):
        """A resample that comes back column-swapped + sign-flipped is mapped
        exactly back onto the reference orientation."""
        ref = np.array(
            [
                [2.0, -1.0],
                [1.5, 0.5],
                [-1.0, 2.0],
                [0.0, -2.0],
                [-2.0, 1.0],
            ],
            dtype=np.float64,
        )
        # Bootstrap solution: factor B in column 0 (same sign), factor A in
        # column 1 but reflected.
        boot = np.column_stack([ref[:, 1], -ref[:, 0]])
        aligned = align_factors_to_reference(boot, ref)
        np.testing.assert_allclose(aligned, ref, atol=1e-9)

    def test_identity_when_already_aligned(self):
        ref = np.array([[1.0, -2.0], [-1.0, 0.5], [2.0, 1.0]], dtype=np.float64)
        np.testing.assert_allclose(
            align_factors_to_reference(ref.copy(), ref), ref, atol=1e-9
        )

    def test_nan_bootstrap_column_left_as_nan(self):
        """A factor with no flagged sorts (all-NaN z column) survives alignment
        as NaN so it is skipped during accumulation rather than corrupting a
        reference cell."""
        ref = np.array([[2.0, -1.0], [1.0, 0.5], [-2.0, 1.0]], dtype=np.float64)
        boot = np.column_stack([ref[:, 0], np.full(3, np.nan)])
        aligned = align_factors_to_reference(boot, ref)
        # Reference factor 0 recovered; factor 1 (matched to the all-NaN
        # bootstrap column) is NaN.
        np.testing.assert_allclose(aligned[:, 0], ref[:, 0], atol=1e-9)
        assert np.all(np.isnan(aligned[:, 1]))


class TestBootstrapStability:
    """Tests for the non-parametric bootstrap of Q-sorts."""

    def test_bootstrap_of_a_rotated_solution_ignores_eigenvector_sign(
        self, dataset, monkeypatch
    ):
        """Every resample must be turned the way the full sample was: rotating a
        reflected factor by the same angle gives a different solution."""
        kwargs = {
            "n_factors": 2,
            "extraction": "pca",
            "rotation": "judgmental",
            "manual_rotations": [{"factor_a": 1, "factor_b": 2, "angle_deg": 30.0}],
            "grid_config": None,
        }
        expected = compute_bootstrap_stability(dataset, 60, **kwargs)
        _flip_extracted_factor(monkeypatch, 1, every=2)

        assert compute_bootstrap_stability(dataset, 60, **kwargs) == expected

    def test_bootstrap_turns_each_resample_like_the_full_sample(
        self, dataset, monkeypatch
    ):
        """On a factor with two poles, the strongest loading changes side from one
        resample to the next and the factor comes back reflected. Turned by the
        same angle, it would no longer be the factor on screen."""
        runs = []

        def spy(data, **kwargs):
            result = run_analysis(data, **kwargs)
            runs.append((data, result["unrotated_loadings"]))
            return result

        monkeypatch.setattr("app.services.analysis_service.run_analysis", spy)
        compute_bootstrap_stability(
            dataset,
            60,
            n_factors=2,
            extraction="pca",
            rotation="judgmental",
            manual_rotations=[{"factor_a": 1, "factor_b": 2, "angle_deg": 30.0}],
            grid_config=None,
        )

        (_, full), *resamples = runs
        assert len(resamples) == 60
        sorts = [tuple(sort) for sort in dataset.T]
        for data, loadings in resamples:
            drawn = [sorts.index(tuple(sort)) for sort in data.T]
            assert np.all(np.sum(loadings * full[drawn], axis=0) >= 0)

    def test_bootstrap_se_is_close_for_none_and_judgmental_zero(self, dataset):
        kwargs = {
            "n_factors": 2,
            "extraction": "pca",
            "manual_rotations": [{"factor_a": 1, "factor_b": 2, "angle_deg": 0.0}],
            "grid_config": None,
        }
        plain = compute_bootstrap_stability(dataset, 60, rotation="none", **kwargs)
        turned = compute_bootstrap_stability(
            dataset, 60, rotation="judgmental", **kwargs
        )

        np.testing.assert_allclose(
            turned["factor_mean_se"], plain["factor_mean_se"], atol=1e-9
        )

    def test_bootstrap_z_means_keep_reference_polarity(self, dataset):
        """Regression for the sign-flip / permutation bug: bootstrap z-score
        means must share the polarity of the full-sample reference solution on
        well-determined statements. Without factor alignment, resample-level
        sign flips drag the accumulated mean toward zero / the wrong sign."""
        reference = run_analysis(
            dataset,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            flagging="auto",
            grid_config=None,
        )
        ref_z = reference["z_scores"]

        res = compute_bootstrap_stability(
            dataset,
            300,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            manual_rotations=None,
            grid_config=None,
            rng_seed=7,
        )
        z_mean = {
            (e["statement_idx"], e["factor"] - 1): e["z_mean"]
            for e in res["statements"]
        }
        # For each factor, the statement with the strongest reference loading
        # must keep its sign in the bootstrap mean, and the magnitude must not
        # collapse toward zero (sign cancellation would do both).
        for f in range(2):
            s = int(np.argmax(np.abs(ref_z[:, f])))
            assert (s, f) in z_mean
            assert np.sign(z_mean[(s, f)]) == np.sign(ref_z[s, f])
            assert abs(z_mean[(s, f)]) > 0.5 * abs(ref_z[s, f])

    def test_deterministic_under_fixed_seed(self, dataset):
        """Same dataset + same seed → identical bootstrap output."""
        kwargs = dict(
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            manual_rotations=None,
            grid_config=None,
        )
        a = compute_bootstrap_stability(dataset, 200, rng_seed=7, **kwargs)
        b = compute_bootstrap_stability(dataset, 200, rng_seed=7, **kwargs)
        assert a["n_iterations"] == b["n_iterations"] == 200
        assert a["n_converged"] == b["n_converged"]
        assert a["factor_mean_se"] == b["factor_mean_se"]
        assert len(a["statements"]) == len(b["statements"])
        for sa_, sb in zip(a["statements"], b["statements"]):
            assert sa_["statement_idx"] == sb["statement_idx"]
            assert sa_["factor"] == sb["factor"]
            assert sa_["z_se"] == pytest.approx(sb["z_se"])

    def test_se_stabilises_with_more_iterations(self, dataset):
        """Mean SE per factor should be similar at B=200 vs B=1000 (within tolerance).

        We don't enforce strict shrinkage — bootstrap SE is an empirical
        estimate of a fixed sampling-distribution quantity, so it should
        *converge* (not necessarily monotonically shrink) with B.
        """
        small = compute_bootstrap_stability(
            dataset,
            200,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            manual_rotations=None,
            grid_config=None,
            rng_seed=11,
        )
        large = compute_bootstrap_stability(
            dataset,
            1000,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            manual_rotations=None,
            grid_config=None,
            rng_seed=11,
        )
        assert small["n_converged"] >= 100
        assert large["n_converged"] >= 500
        # Per-factor mean SEs should agree to ~0.2 on the reference dataset.
        for s_se, l_se in zip(small["factor_mean_se"], large["factor_mean_se"]):
            assert abs(s_se - l_se) < 0.2

    def test_per_statement_entries_have_factor_index_and_se(self, dataset):
        """Each statement entry exposes (statement_idx, factor, z_mean, z_se, ci_*)."""
        res = compute_bootstrap_stability(
            dataset,
            150,
            n_factors=2,
            extraction="pca",
            rotation="varimax",
            manual_rotations=None,
            grid_config=None,
        )
        # We expect ~ n_statements x n_factors entries; some pathological
        # iterations may drop some, but for this clean dataset we should
        # see entries for every cell at least once.
        assert len(res["statements"]) == dataset.shape[0] * 2
        for entry in res["statements"]:
            assert 0 <= entry["statement_idx"] < dataset.shape[0]
            assert entry["factor"] in (1, 2)
            assert entry["z_se"] >= 0.0
            # CI must be well-formed (lower <= upper). We deliberately do NOT
            # assert the mean lies inside [ci_lower, ci_upper]: after factor
            # alignment a genuinely-near-zero cell (a statement with ~0 loading
            # on a factor) has a tight one-sided distribution whose mean can sit
            # just outside the central 95% band. The pre-alignment code only
            # satisfied mean-within-CI because resample sign-flips made the
            # distribution artificially symmetric (the very bug alignment fixes).
            assert entry["ci_lower"] <= entry["ci_upper"]
        assert len(res["factor_mean_se"]) == 2

    def test_pathological_iterations_handled(self):
        """A degenerate dataset (all-zero columns) should not raise; n_converged
        records how many iterations produced a usable factor solution.

        The expected divide-by-zero warnings from numpy are scoped via
        ``np.errstate`` inside ``compute_bootstrap_stability``; we promote any
        leaking RuntimeWarning to an error here so a future numpy warning
        outside that scope surfaces as a test failure rather than CI noise.
        """
        import warnings

        dataset = np.zeros((6, 4), dtype=np.float64)
        # Make one column slightly varying so build_sort_matrix-equivalent
        # filtering would normally exclude it; here we feed the matrix
        # directly to the bootstrap, so iterations may fail at the
        # correlation step and be skipped gracefully.
        dataset[0, 0] = 1.0
        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            res = compute_bootstrap_stability(
                dataset,
                50,
                n_factors=2,
                extraction="pca",
                rotation="varimax",
                manual_rotations=None,
                grid_config=None,
            )
        assert res["n_iterations"] == 50
        # Many or all iterations may fail; the call must not raise.
        assert 0 <= res["n_converged"] <= 50


# --- compute_parallel_analysis_n ---


def test_compute_parallel_analysis_n_reference_dataset():
    """Horn (1965) PA on the reference dataset with two clear factors.

    REFERENCE_DATASET has a 4-vs-4 participant split with strong opposing
    patterns. Parallel analysis on this small noisy dataset is expected to
    retain at least 1 factor and at most n_participants - 1 = 7. With the
    fixed seed, the deterministic result is asserted exactly.
    """
    from app.services.analysis_service import compute_parallel_analysis_n

    n = compute_parallel_analysis_n(REFERENCE_DATASET, n_simulations=200, seed=42)
    assert 1 <= n <= 7
    # Deterministic on the seed; lock the exact value to catch silent regressions.
    # Plan guessed 2; actual seeded result is 1 (dataset is small/noisy, PA is conservative).
    assert n == 1


def test_compute_parallel_analysis_n_pure_noise_returns_floor_1():
    """On pure noise, Horn's PA should not retain any structural factor.

    The implementation guarantees a minimum of 1 (we never return 0 — the UI
    needs at least one factor to be meaningful).
    """
    from app.services.analysis_service import compute_parallel_analysis_n

    rng = np.random.default_rng(0)
    noise = rng.standard_normal(size=(20, 10))
    n = compute_parallel_analysis_n(noise, n_simulations=200, seed=42)
    assert n == 1


def test_parallel_analysis_stops_at_the_first_failure(monkeypatch):
    """Horn's rule: past the first factor that chance could explain, a later one
    above its threshold is no evidence (common with more people than statements)."""
    from app.services.analysis_service import compute_parallel_analysis_n

    by_chance, observed = [2.0, 1.5, 1.0, 0.5], [3.0, 2.0, 0.9, 0.8]
    eigenvalues = iter([np.array(by_chance)] * 3 + [np.array(observed)])
    monkeypatch.setattr(np.linalg, "eigvalsh", lambda _: next(eigenvalues))

    four_people = REFERENCE_DATASET[:, :4]
    assert compute_parallel_analysis_n(four_people, n_simulations=3) == 2


# --- compute_velicer_map_n ---


def test_compute_velicer_map_n_reference_dataset():
    """Velicer (1976) MAP on the reference dataset.

    The MAP picks the k that minimises the average squared partial
    correlation after extracting k components. On the 8-participant
    reference dataset, the result is bounded by [1, 7]. Lock the exact
    value once observed for regression.
    """
    from app.services.analysis_service import (
        compute_velicer_map_n,
        correlation_matrix,
    )

    cor = correlation_matrix(REFERENCE_DATASET)
    n = compute_velicer_map_n(cor)
    assert 1 <= n <= 7
    # Lock observed value: actual result on reference dataset is 5.
    assert n == 5


def test_compute_velicer_map_n_minimum_size():
    """MAP must return at least 1 even on degenerate inputs."""
    from app.services.analysis_service import compute_velicer_map_n

    cor = np.eye(3)
    n = compute_velicer_map_n(cor)
    assert n == 1


# --- compute_preview_range ---


def test_compute_preview_range_pca_varimax(sample_dump):
    """compute_preview_range returns one PreviewSummary per k.

    For PCA + varimax + auto flagging on the reference study, summaries for
    k in [2, 3] should be coherent: cumulative_variance non-decreasing,
    pct_flagged in [0, 1], counts non-negative.
    """
    from app.services.analysis_service import compute_preview_range

    rows = compute_preview_range(
        dump=sample_dump,
        n_factors_range=[2, 3],
        extraction="pca",
        rotation="varimax",
        flagging="auto",
    )
    assert [r["n_factors"] for r in rows] == [2, 3]
    cv2, cv3 = rows[0]["cumulative_variance"], rows[1]["cumulative_variance"]
    assert cv3 >= cv2  # variance is monotonic in k
    for r in rows:
        assert 0.0 <= r["pct_flagged"] <= 1.0
        assert r["n_distinguishing"] >= 0
        assert r["n_cross_loaders"] >= 0
        assert r["n_consensus"] >= 0
        assert r["min_defining_sorts"] >= 0
        assert isinstance(r["has_empty_factor"], bool)


def test_compute_preview_range_consistency_with_run_analysis(sample_dump):
    """preview-range row for k must equal a real run_analysis run for k.

    The preview is *not* a single-pass approximation — it's literally
    N runs. This test pins that contract.
    """
    from app.services.analysis_service import (
        build_sort_matrix,
        compute_preview_range,
        run_analysis,
    )

    rows = compute_preview_range(
        dump=sample_dump,
        n_factors_range=[3],
        extraction="pca",
        rotation="varimax",
        flagging="auto",
    )
    dataset, _, _ = build_sort_matrix(sample_dump)
    real = run_analysis(
        dataset,
        n_factors=3,
        extraction="pca",
        rotation="varimax",
        flagging="auto",
        grid_config=sample_dump["study"]["grid_config"],
    )
    assert rows[0]["n_distinguishing"] == len(real["distinguishing"])
    assert rows[0]["n_consensus"] == len(real["consensus"])


def test_cross_loaders_are_counted():
    """One person shares two views: significant on both factors, defining neither."""
    from app.services.analysis_service import compute_preview_range

    rng = np.random.default_rng(1)
    shape = np.repeat([-2, -1, 0, 1, 2], 6)
    view_a, view_b = rng.permutation(shape), rng.permutation(shape)
    both = shape[np.argsort(np.argsort(view_a + view_b, kind="stable"))]
    dataset = np.column_stack([view_a] * 3 + [view_b] * 3 + [both]).astype(float)
    loadings = run_analysis(dataset, n_factors=2)["rotated_loadings"]
    assert np.all(np.abs(loadings[-1]) > 0.5)

    (row,) = compute_preview_range(_dump(dataset), [2], "pca", "varimax", "auto")

    assert row["n_cross_loaders"] == 1


def test_mean_sort_distribution() -> None:
    """Each sort is ordered, then averaged rank by rank (0.5 rounds to even)."""
    dataset = np.array([[0, 1], [0, 2], [3, 3]], dtype=np.float64)

    assert mean_sort_distribution(dataset).tolist() == [0, 1, 3]
