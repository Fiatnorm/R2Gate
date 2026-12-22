import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from botocore.exceptions import ClientError

import upload_r2


class FakeClient:
    def __init__(self, exists=False, head_error=None):
        self.exists = exists
        self.head_error = head_error
        self.uploaded = None

    def head_object(self, **kwargs):
        if self.head_error is not None:
            raise self.head_error
        if not self.exists:
            raise ClientError({"Error": {"Code": "404"}}, "HeadObject")

    def upload_file(self, *args, **kwargs):
        self.uploaded = (args, kwargs)


class UploadR2Tests(unittest.TestCase):
    def run_upload(
        self,
        local_name,
        object_key,
        exists=False,
        head_error=None,
        create_local=True,
        extra_config=None,
    ):
        with tempfile.TemporaryDirectory() as directory:
            directory_path = Path(directory)
            local_file = directory_path / local_name
            if create_local:
                local_file.write_bytes(b"test")
            config_data = {
                "R2_ACCOUNT_ID": "account-id",
                "R2_ACCESS_KEY_ID": "access-key-id",
                "R2_SECRET_ACCESS_KEY": "secret-access-key",
                "R2_BUCKET_NAME": "bucket-name",
                "LOCAL_FILE": local_name,
                "R2_OBJECT_KEY": object_key,
            }
            if extra_config is not None:
                config_data.update(extra_config)
            config_path = directory_path / "config.json"
            config_path.write_text(json.dumps(config_data), encoding="utf-8")
            client = FakeClient(exists=exists, head_error=head_error)
            output = io.StringIO()
            error = io.StringIO()

            with (
                patch.object(upload_r2, "CONFIG_PATH", config_path),
                patch("boto3.client", return_value=client),
                contextlib.redirect_stdout(output),
                contextlib.redirect_stderr(error),
            ):
                result = upload_r2.main()

            return result, output.getvalue(), error.getvalue(), client.uploaded

    def test_create_and_update(self):
        for exists, marker in ((False, "[CREATE]"), (True, "[UPDATE]")):
            with self.subTest(exists=exists):
                result, output, _, uploaded = self.run_upload(
                    "payload.bin", "scripts/run.sh", exists
                )
                self.assertEqual(result, 0)
                self.assertIn(marker, output)
                self.assertIn("[SUCCESS] Upload completed", output)
                args, kwargs = uploaded
                self.assertEqual(args[1:], ("bucket-name", "scripts/run.sh"))
                self.assertEqual(kwargs["ExtraArgs"]["ContentType"], "text/x-sh")

    def test_content_type_priority_and_fallbacks(self):
        cases = (
            ("payload.txt", "files/data.json", "application/json"),
            ("payload.csv", "files/data", "text/csv"),
            ("payload.unknown", "files/data", "application/octet-stream"),
        )

        for local_name, object_key, expected in cases:
            with self.subTest(object_key=object_key, expected=expected):
                result, _, _, uploaded = self.run_upload(local_name, object_key)
                self.assertEqual(result, 0)
                self.assertEqual(uploaded[1]["ExtraArgs"]["ContentType"], expected)

    def test_common_mime_overrides(self):
        for extension, expected in upload_r2.MIME_TYPE_OVERRIDES.items():
            with self.subTest(extension=extension):
                actual = upload_r2.guess_content_type(f"file{extension}")
                self.assertEqual(actual, expected)

    def test_missing_config_returns_error(self):
        missing_path = Path("missing-config.json").resolve()
        error = io.StringIO()

        with (
            patch.object(upload_r2, "CONFIG_PATH", missing_path),
            contextlib.redirect_stderr(error),
        ):
            result = upload_r2.main()

        self.assertEqual(result, 1)
        self.assertIn("[ERROR] Config file not found", error.getvalue())

    def test_invalid_json_and_non_object_config(self):
        for raw, expected in (
            ("{not-json", "Failed to read config file"),
            ("[]", "Config file must contain a JSON object"),
        ):
            with self.subTest(raw=raw):
                with tempfile.TemporaryDirectory() as directory:
                    config_path = Path(directory) / "config.json"
                    config_path.write_text(raw, encoding="utf-8")
                    error = io.StringIO()
                    with (
                        patch.object(upload_r2, "CONFIG_PATH", config_path),
                        contextlib.redirect_stderr(error),
                    ):
                        result = upload_r2.main()
                    self.assertEqual(result, 1)
                    self.assertIn(expected, error.getvalue())

    def test_missing_values_missing_file_and_invalid_key(self):
        result, _, error, uploaded = self.run_upload(
            "payload.bin", "files/ok.txt", extra_config={"R2_BUCKET_NAME": "  "}
        )
        self.assertEqual(result, 1)
        self.assertIn("Missing config values: R2_BUCKET_NAME", error)
        self.assertIsNone(uploaded)

        result, _, error, uploaded = self.run_upload(
            "missing.bin", "files/ok.txt", create_local=False
        )
        self.assertEqual(result, 1)
        self.assertIn("Local file not found", error)
        self.assertIsNone(uploaded)

        result, _, error, uploaded = self.run_upload(
            "payload.bin", "/leading-slash.txt"
        )
        self.assertEqual(result, 1)
        self.assertIn("Invalid R2_OBJECT_KEY", error)
        self.assertIsNone(uploaded)

    def test_head_object_forbidden_does_not_fall_back_to_create(self):
        result, _, error, uploaded = self.run_upload(
            "payload.bin",
            "files/private.txt",
            head_error=ClientError({"Error": {"Code": "403"}}, "HeadObject"),
        )
        self.assertEqual(result, 1)
        self.assertIn("Upload failed", error)
        self.assertIsNone(uploaded)


if __name__ == "__main__":
    unittest.main()
