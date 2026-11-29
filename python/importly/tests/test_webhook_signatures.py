import hashlib
import hmac

import pytest

from importly import InvalidSignatureError, InvalidWebhookError, ImportResult, parse_webhook, verify_signature

SECRET = "whsec_test_secret"
BODY = b'{"success":true,"data":{"jobId":"job-1","type":"import","status":"completed"}}'
T = 1700000000
# Computed with the workers' signer (Node createHmac("sha256", secret).update(`${t}.${body}`)), so this
# pins byte-for-byte compatibility with what the API sends.
NODE_SIGNATURE = "9ef1464bdce4486d14b1f4f293961ff3f35b3a983d2ae5d9ff127af7e8985ade"


def sign(secret: str, t: int, body: bytes) -> str:
    return hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()


def test_matches_the_server_signer():
    assert sign(SECRET, T, BODY) == NODE_SIGNATURE
    assert verify_signature(BODY, f"t={T},v1={NODE_SIGNATURE}", SECRET, now=T)
    assert verify_signature(BODY.decode(), f"t={T}, v1={NODE_SIGNATURE}", SECRET, now=T + 10)


def test_rejects_changed_body_wrong_secret_and_stale_timestamp():
    header = f"t={T},v1={NODE_SIGNATURE}"
    assert not verify_signature(BODY.replace(b"job-1", b"job-2"), header, SECRET, now=T)
    assert not verify_signature(BODY, header, "whsec_other", now=T)
    assert not verify_signature(BODY, header, SECRET, now=T + 301)
    assert not verify_signature(BODY, header, SECRET, now=T - 301)
    assert verify_signature(BODY, header, SECRET, now=T + 299)


def test_rotation_accepts_any_v1_and_any_secret():
    header = f"t={T},v1={sign('whsec_new', T, BODY)},v1={sign('whsec_old', T, BODY)}"
    assert verify_signature(BODY, header, "whsec_old", now=T)
    assert verify_signature(BODY, header, ["whsec_unrelated", "whsec_new"], now=T)
    assert not verify_signature(BODY, header, "whsec_unrelated", now=T)


@pytest.mark.parametrize("header", [None, "", "garbage", f"t=abc,v1={NODE_SIGNATURE}", f"v1={NODE_SIGNATURE}", f"t={T}"])
def test_malformed_headers_are_rejected(header):
    assert not verify_signature(BODY, header, SECRET, now=T)


def test_empty_secret_is_rejected():
    assert not verify_signature(BODY, f"t={T},v1={NODE_SIGNATURE}", "", now=T)


def test_parse_webhook_verifies_when_given_a_secret(monkeypatch):
    monkeypatch.setattr("importly.webhooks.time.time", lambda: T)
    event = parse_webhook(BODY, signature=f"t={T},v1={NODE_SIGNATURE}", secret=SECRET)
    assert event.job_id == "job-1" and isinstance(event.result, ImportResult)
    with pytest.raises(InvalidSignatureError):
        parse_webhook(BODY, signature=None, secret=SECRET)
    with pytest.raises(InvalidWebhookError):  # InvalidSignatureError is an InvalidWebhookError
        parse_webhook(BODY, signature=f"t={T},v1=00", secret=SECRET)


def test_parse_webhook_needs_raw_body_to_verify():
    with pytest.raises(TypeError, match="raw request body"):
        parse_webhook({"success": True}, signature="t=1,v1=x", secret=SECRET)
