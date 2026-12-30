"""Verify and parse the webhooks Importly sends to your ``webhook_url``.

Importly POSTs when a job ends: ``success: true`` with the result fields
flattened into ``data`` when it completes, or ``success: false`` with ``code``
and ``message`` when it fails for good. A delivery that doesn't get a 2xx
within 10 seconds is retried for about 21 hours with the same
``Importly-Webhook-Id`` header, so skip ids you've already handled.

Every delivery is signed. Pass the raw body, the ``Importly-Signature`` header
and your signing secret (``whsec_...``, on the dashboard's API key page) to
``verify_signature``, or to ``parse_webhook(..., signature=..., secret=...)``
to check and parse in one call.

Flask example::

    from importly.webhooks import parse_webhook, InvalidSignatureError

    @app.post("/webhooks/importly")
    def importly_webhook():
        try:
            event = parse_webhook(
                request.get_data(),
                signature=request.headers.get("Importly-Signature"),
                secret=os.environ["IMPORTLY_WEBHOOK_SECRET"],
            )
        except InvalidSignatureError:
            abort(401)
        if event.succeeded and event.job_type == "transcribe":
            save_transcript(event.job_id, event.result.text)
        elif event.failed:
            mark_failed(event.job_id, event.code, event.message)
        return "", 204
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

from ._errors import ImportlyError, JobFailedError, job_failed_error
from ._types import RESULT_PARSERS

_ENVELOPE_KEYS = ("jobId", "type", "status")

SIGNATURE_HEADER = "Importly-Signature"
WEBHOOK_ID_HEADER = "Importly-Webhook-Id"
DEFAULT_TOLERANCE_SECONDS = 300


class InvalidWebhookError(ImportlyError):
    """The body isn't an Importly webhook payload."""


class InvalidSignatureError(InvalidWebhookError):
    """The ``Importly-Signature`` header is missing, malformed, stale or doesn't match the body."""


def _as_bytes(value: Union[bytes, bytearray, str]) -> bytes:
    return bytes(value) if isinstance(value, (bytes, bytearray)) else value.encode("utf-8")


def verify_signature(
    payload: Union[bytes, str],
    signature: Optional[str],
    secret: Union[str, Sequence[str]],
    *,
    tolerance: float = DEFAULT_TOLERANCE_SECONDS,
    now: Optional[float] = None,
) -> bool:
    """True when ``signature`` (the ``Importly-Signature`` header) signs ``payload``.

    ``payload`` must be the raw request body, byte for byte: parsing the JSON
    and serialising it again changes the bytes. ``secret`` is your webhook
    signing secret (``whsec_...``), or a list of secrets while you rotate.
    Requests whose timestamp is more than ``tolerance`` seconds from now are
    rejected so a captured request can't be replayed.
    """
    if not signature or not secret:
        return False
    timestamp: Optional[int] = None
    candidates: List[str] = []
    for part in signature.split(","):
        key, _, value = part.strip().partition("=")
        if key == "t" and value.isdigit():
            timestamp = int(value)
        elif key == "v1" and value:
            candidates.append(value)
    if timestamp is None or not candidates:
        return False
    current = time.time() if now is None else now
    if abs(current - timestamp) > tolerance:
        return False
    secrets = [secret] if isinstance(secret, str) else list(secret)
    signed = str(timestamp).encode() + b"." + _as_bytes(payload)
    for key in secrets:
        if not key:
            continue
        expected = hmac.new(key.encode("utf-8"), signed, hashlib.sha256).hexdigest()
        if any(hmac.compare_digest(expected.encode(), c.encode()) for c in candidates):
            return True
    return False


@dataclass(frozen=True)
class WebhookEvent:
    """One webhook delivery.

    ``result`` is typed by ``job_type``: ``ImportResult`` (import),
    ``Transcript`` (transcribe), ``Metadata`` (metadata), ``BasicMetadata``
    (basic-metadata) or ``CollectionPage`` (collection). It is ``None`` when the job failed.
    """

    job_id: str
    job_type: str
    status: str
    result: Any = None
    code: Optional[str] = None
    message: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict, repr=False)

    @property
    def succeeded(self) -> bool:
        return self.status == "completed"

    @property
    def failed(self) -> bool:
        return self.status == "failed"

    def to_error(self) -> JobFailedError:
        """The failure as an exception, e.g. to raise it in a worker."""
        return job_failed_error(self.job_type, self.job_id, self.raw.get("data") or {})


def parse_webhook(
    payload: Union[bytes, str, Mapping[str, Any]],
    *,
    signature: Optional[str] = None,
    secret: Union[str, Sequence[str], None] = None,
    tolerance: float = DEFAULT_TOLERANCE_SECONDS,
) -> WebhookEvent:
    """Parse a webhook body (raw bytes, a JSON string, or an already-decoded dict).

    With ``secret``, the ``Importly-Signature`` header passed as ``signature``
    is checked first and ``InvalidSignatureError`` is raised if it doesn't
    match. That needs the raw body (bytes or str), not a decoded dict.
    """
    if secret is not None:
        if not isinstance(payload, (bytes, bytearray, str)):
            raise TypeError("Pass the raw request body (bytes or str) to verify the signature, not decoded JSON")
        if not verify_signature(payload, signature, secret, tolerance=tolerance):
            raise InvalidSignatureError(
                "Importly-Signature is missing, too old or doesn't match the body. "
                "Check that you pass the raw body and the signing secret from your dashboard's API key page."
            )
    body: Any = payload
    if isinstance(payload, (bytes, bytearray)):
        payload = payload.decode("utf-8")
    if isinstance(payload, str):
        try:
            body = json.loads(payload)
        except ValueError as error:
            raise InvalidWebhookError("Webhook body is not valid JSON") from error
    if not isinstance(body, Mapping) or not isinstance(body.get("data"), Mapping):
        raise InvalidWebhookError("Webhook body has no 'data' object")
    data = body["data"]
    missing = [key for key in _ENVELOPE_KEYS if key not in data]
    if missing:
        raise InvalidWebhookError(f"Webhook data is missing {', '.join(missing)}")
    job_type = str(data["type"])
    if job_type not in RESULT_PARSERS:
        raise InvalidWebhookError(f"Unknown webhook job type: {job_type}")
    status = str(data["status"])
    failed = body.get("success") is False or status == "failed"
    result = None
    if not failed:
        fields = {k: v for k, v in data.items() if k not in _ENVELOPE_KEYS}
        result = RESULT_PARSERS[job_type](fields)
    return WebhookEvent(
        job_id=str(data["jobId"]),
        job_type=job_type,
        status="failed" if failed else status,
        result=result,
        code=data.get("code"),
        message=data.get("message"),
        raw=dict(body),
    )


def token_matches(received: Optional[str], expected: str) -> bool:
    """Constant-time check of a token you put in your webhook URL.

    Prefer ``verify_signature``; this is for a shared secret of your own."""
    if not received or not expected:
        return False
    return hmac.compare_digest(received.encode(), expected.encode())
