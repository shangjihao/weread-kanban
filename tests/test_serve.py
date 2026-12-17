import io
import json
import unittest
from urllib.error import HTTPError, URLError

import serve


class FakeResponse:
    def __init__(self, status=200, body=b'{"errcode": 0}', content_type="application/json"):
        self.status = status
        self._body = body
        self.headers = {"Content-Type": content_type}

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        return False


class TestServeProxy(unittest.TestCase):
    def test_forwards_authorization_and_body_to_gateway(self):
        captured = {}

        def fake_opener(req, timeout=30, context=None):
            captured["url"] = req.full_url
            captured["method"] = req.get_method()
            captured["auth"] = req.get_header("Authorization")
            captured["content_type"] = req.get_header("Content-type")
            captured["body"] = req.data
            return FakeResponse(200, b'{"errcode":0,"totalReadTime":3600}')

        payload = json.dumps({"api_name": "/readdata/detail", "mode": "overall", "skill_version": "1.0.4"}).encode("utf-8")
        status, body, content_type = serve.forward_weread_request(
            payload,
            "Bearer wrk-secret-test-key",
            opener=fake_opener,
        )

        self.assertEqual(status, 200)
        self.assertEqual(content_type, "application/json")
        self.assertEqual(json.loads(body.decode("utf-8"))["totalReadTime"], 3600)
        self.assertEqual(captured["url"], "https://i.weread.qq.com/api/agent/gateway")
        self.assertEqual(captured["method"], "POST")
        self.assertEqual(captured["auth"], "Bearer wrk-secret-test-key")
        self.assertEqual(captured["content_type"], "application/json")
        self.assertEqual(captured["body"], payload)

    def test_missing_authorization_returns_400(self):
        status, body, _ = serve.forward_weread_request(b'{"api_name":"/readdata/detail"}', "")
        self.assertEqual(status, 400)
        data = json.loads(body.decode("utf-8"))
        self.assertNotEqual(data.get("errcode", 0), 0)
        self.assertIn("密钥", data.get("errmsg", ""))

    def test_upstream_http_error_does_not_leak_key(self):
        secret_key = "wrk-super-secret-12345"

        def failing_opener(req, timeout=30, context=None):
            raise HTTPError(
                req.full_url,
                401,
                "Unauthorized",
                hdrs={},
                fp=io.BytesIO(b'{"errcode":401,"errmsg":"invalid api key"}'),
            )

        status, body, _ = serve.forward_weread_request(
            b'{"api_name":"/readdata/detail"}',
            f"Bearer {secret_key}",
            opener=failing_opener,
        )
        self.assertEqual(status, 401)
        self.assertNotIn(secret_key, body.decode("utf-8"))

    def test_upstream_network_error_returns_502_without_key(self):
        secret_key = "wrk-super-secret-99999"

        def failing_opener(req, timeout=30, context=None):
            raise URLError("connection refused")

        status, body, _ = serve.forward_weread_request(
            b'{"api_name":"/readdata/detail"}',
            f"Bearer {secret_key}",
            opener=failing_opener,
        )
        self.assertEqual(status, 502)
        text = body.decode("utf-8")
        self.assertNotIn(secret_key, text)
        self.assertIn("errmsg", json.loads(text))


if __name__ == "__main__":
    unittest.main()
