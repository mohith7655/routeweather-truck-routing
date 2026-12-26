"""Custom DRF exception handler translating ProviderError subclasses cleanly to JSON."""

from __future__ import annotations

from rest_framework.response import Response
from rest_framework.views import exception_handler

from ..providers.errors import ProviderError


def custom_exception_handler(exc, context):
    if isinstance(exc, ProviderError):
        payload = {"error": exc.message, "code": exc.code}
        if exc.retry_after is not None:
            payload["retry_after"] = exc.retry_after
        response = Response(payload, status=exc.status_code)
        if exc.retry_after is not None:
            response["Retry-After"] = str(exc.retry_after)
        return response

    response = exception_handler(exc, context)
    if response is not None and isinstance(response.data, dict):
        if "detail" in response.data and "error" not in response.data:
            response.data = {"error": str(response.data["detail"]), "code": "request_error"}
    return response
