"""The exceptions of TikTokApi.exceptions that can happen here, under the same names."""

from __future__ import annotations

from typing import Any, Optional


class TikTokException(Exception):
    """Every other exception here is a subclass of this one."""

    def __init__(self, raw_response: Any, message: str, error_code: Optional[str] = None) -> None:
        self.raw_response = raw_response
        self.message = message
        self.error_code = error_code
        super().__init__(message)

    def __str__(self) -> str:
        return f"{self.error_code} -> {self.message}" if self.error_code else self.message


class NotFoundException(TikTokException):
    """The post or profile is private, deleted, or never existed."""


class InvalidResponseException(TikTokException):
    """TikTok couldn't be read for this link."""


class NotSupportedException(TikTokException, NotImplementedError):
    """TikTokApi has this and Importly doesn't."""

    def __init__(self, what: str) -> None:
        super().__init__(
            None,
            f"{what} isn't available through Importly. tiktokapi-importly covers video.info(), video.bytes() and user.videos(); "
            "use TikTokApi for the rest.",
        )
