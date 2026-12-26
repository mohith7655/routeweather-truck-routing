"""Route scoring, lexicographic ranking, and plain-English recommendation rationale."""

from __future__ import annotations

from dataclasses import dataclass

from .models import Checkpoint, RiskLevel, RouteScore


@dataclass(frozen=True)
class RankingResult:
    ordered_indices: list[int]
    recommended_index: int | None
    least_risky_index: int | None
    all_routes_blocked: bool
    incomplete_forecast: bool
    reasons_by_index: dict[int, str]


_CRITERION_DESCRIPTIONS = (
    ("No Travel miles", "miles"),
    ("Severe miles", "miles"),
    ("High miles", "miles"),
    ("average risk", "risk"),
    ("travel time", "duration"),
)


def score_route(checkpoints: list[Checkpoint], total_seconds: float) -> RouteScore:
    """Aggregate checkpoint segment miles per risk level and compute distance-weighted mean risk."""
    miles_by_risk: dict[RiskLevel, float] = {level: 0.0 for level in RiskLevel}
    missing_miles = 0.0

    for cp in checkpoints:
        if cp.assessment is None:
            missing_miles += cp.segment_miles
        else:
            miles_by_risk[cp.assessment.level] += cp.segment_miles

    known_miles = sum(miles_by_risk.values())
    total_miles = known_miles + missing_miles
    average_risk = (
        sum(int(level) * miles for level, miles in miles_by_risk.items()) / known_miles
        if known_miles > 0.0
        else None
    )

    return RouteScore(
        miles_by_risk=miles_by_risk,
        missing_forecast_miles=missing_miles,
        average_risk=average_risk,
        total_miles=total_miles,
        total_seconds=total_seconds,
    )


def format_display_miles(miles: float) -> float:
    """Round miles to 0.1 without hiding small nonzero hazardous stretches as 0.0."""
    if miles <= 0.0:
        return 0.0
    return max(round(miles, 1), 0.1)


def _format_duration(seconds: float) -> str:
    total_min = round(seconds / 60.0)
    hours, mins = divmod(total_min, 60)
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{mins}m"


def _format_metric(metric_type: str, value: float, high_precision: bool = False) -> str:
    if metric_type == "miles":
        if high_precision:
            return f"{value:.3f} mi"
        return f"{format_display_miles(value):g} mi"
    if metric_type == "risk":
        return f"{value:.4f}" if high_precision else f"{value:.2f}"
    if high_precision:
        return f"{round(value)}s"
    return _format_duration(value)


def _explain_difference(
    mine: RouteScore,
    other: RouteScore,
    prefix: str,
    other_label: str,
) -> str:
    """Describe the highest-priority criterion separating two routes."""
    for (my_val, other_val), (name, kind) in zip(
        zip(mine.sort_key(), other.sort_key(), strict=True),
        _CRITERION_DESCRIPTIONS,
        strict=True,
    ):
        if my_val == other_val:
            continue

        is_better = my_val < other_val
        my_text = _format_metric(kind, my_val)
        other_text = _format_metric(kind, other_val)
        if my_text == other_text:
            my_text = _format_metric(kind, my_val, high_precision=True)
            other_text = _format_metric(kind, other_val, high_precision=True)

        if kind == "duration":
            adj = "shorter" if is_better else "longer"
            return (
                f"{prefix}: equal weather risk with {adj} travel time "
                f"({my_text} vs {other_text} on {other_label})."
            )
        if kind == "risk":
            adj = "lower" if is_better else "higher"
            base = f"{prefix}: {adj} average risk ({my_text} vs {other_text} on {other_label})."
            # When ranking picks a noticeably slower route because average risk ranks before
            # travel time, give the ACTUAL reason (fewer Moderate miles vs extra Low-risk miles).
            if is_better and mine.total_seconds > other.total_seconds + 300:
                extra = _format_duration(mine.total_seconds - other.total_seconds)
                my_mod = mine.miles_by_risk[RiskLevel.MODERATE]
                other_mod = other.miles_by_risk[RiskLevel.MODERATE]
                if my_mod < other_mod:
                    return (
                        f"{prefix}: {adj} average risk ({my_text} vs {other_text} on {other_label}). "
                        f"Even though this route is {extra} longer, it avoids Moderate risk miles "
                        f"({format_display_miles(my_mod):g} mi vs {format_display_miles(other_mod):g} mi), "
                        f"lowering its overall average risk (ranked before travel time)."
                    )
                return (
                    f"{prefix}: {adj} average risk ({my_text} vs {other_text} on {other_label}). "
                    f"Even though this route is {extra} longer, extra Low-risk miles lower its overall "
                    f"average risk (ranked before travel time)."
                )
            return base
        adj = "fewer" if is_better else "more"
        return f"{prefix}: {adj} {name} ({my_text} vs {other_text} on {other_label})."

    return f"{prefix}: tied on all risk and travel-time metrics with {other_label}."


def rank_routes(scores: list[RouteScore]) -> RankingResult:
    """Rank candidate routes according to safety & efficiency hierarchy."""
    if not scores:
        return RankingResult(
            ordered_indices=[],
            recommended_index=None,
            least_risky_index=None,
            all_routes_blocked=False,
            incomplete_forecast=False,
            reasons_by_index={},
        )

    incomplete = any(s.has_missing_forecast for s in scores)
    if incomplete:
        reasons = {}
        for idx, s in enumerate(scores):
            if s.has_missing_forecast:
                missing_str = f"{format_display_miles(s.missing_forecast_miles):g} mi"
                reasons[idx] = f"Not ranked: {missing_str} extend beyond available forecast hours."
            else:
                reasons[idx] = "Not ranked: another candidate route lacks complete forecast data."
        return RankingResult(
            ordered_indices=list(range(len(scores))),
            recommended_index=None,
            least_risky_index=None,
            all_routes_blocked=False,
            incomplete_forecast=True,
            reasons_by_index=reasons,
        )

    ordered = sorted(range(len(scores)), key=lambda i: scores[i].sort_key())
    best_idx = ordered[0]
    best_score = scores[best_idx]
    all_blocked = all(s.has_no_travel for s in scores)

    if len(ordered) == 1:
        label = (
            "Only route found (contains No Travel conditions — delay departure)"
            if best_score.has_no_travel
            else "Only distinct route available for this corridor."
        )
        return RankingResult(
            ordered_indices=ordered,
            recommended_index=None if all_blocked else best_idx,
            least_risky_index=best_idx if all_blocked else None,
            all_routes_blocked=all_blocked,
            incomplete_forecast=False,
            reasons_by_index={best_idx: label},
        )

    runner_up_score = scores[ordered[1]]
    top_prefix = "Least risky (Do Not Travel)" if all_blocked else "Recommended"
    compare_target = "the least risky route" if all_blocked else "the recommended route"

    reasons: dict[int, str] = {}
    for idx in ordered:
        if idx == best_idx:
            reasons[idx] = _explain_difference(
                best_score, runner_up_score, top_prefix, "the next best option"
            )
        else:
            reasons[idx] = _explain_difference(
                scores[idx], best_score, "Alternative", compare_target
            )

    return RankingResult(
        ordered_indices=ordered,
        recommended_index=None if all_blocked else best_idx,
        least_risky_index=best_idx if all_blocked else None,
        all_routes_blocked=all_blocked,
        incomplete_forecast=False,
        reasons_by_index=reasons,
    )
