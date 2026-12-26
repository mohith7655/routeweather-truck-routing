"""Structured domain exceptions for upstream routing, geocoding, and weather APIs."""

from __future__ import annotations


class ProviderError(Exception):
    """Base error raised when an external API fails or returns unusable data."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 502,
        code: str = "upstream_error",
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.retry_after = retry_after


class RateLimitError(ProviderError):
    """Raised when an upstream API rate-limits requests."""

    def __init__(self, service_name: str, retry_after: int = 60) -> None:
        super().__init__(
            f"{service_name} rate limit reached. Please wait about {retry_after} seconds and try again.",
            status_code=429,
            code="rate_limited",
            retry_after=retry_after,
        )


class NoRouteFoundError(ProviderError):
    """Raised when no valid highway route connects origin and destination."""

    def __init__(self, message: str = "No drivable highway route was found between those locations.") -> None:
        super().__init__(message, status_code=422, code="no_route_found")
