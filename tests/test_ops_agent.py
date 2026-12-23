"""Legacy offline policy checks. No RPC runtime is shipped by the assistant."""
import unittest
from collector import ops


class TestPolicy(unittest.TestCase):
    def test_secret_paths_denied(self):
        for p in ("data/assistant.env", "data/assistant_secret",
                  ".ssh/id_ed25519", "data/update_password.sha256"):
            decision, _ = ops.classify_path(p, ops._REPO_ROOT, "read")
            self.assertEqual(decision, "deny", p)

    def test_path_escape_denied(self):
        for p in ("/etc/passwd", "../etc/passwd"):
            decision, _ = ops.classify_path(p, ops._REPO_ROOT, "read")
            self.assertEqual(decision, "deny", p)

    def test_write_allow_and_ask(self):
        self.assertEqual(ops.classify_path(
            "collector/export.py", ops._REPO_ROOT, "write")[0], "allow")
        self.assertEqual(ops.classify_path(
            "deploy/daimonkey.service", ops._REPO_ROOT, "write")[0], "ask")
        self.assertEqual(ops.classify_path(
            "data/cache/x.json", ops._REPO_ROOT, "write")[0], "allow")

    def test_bash_classification(self):
        self.assertEqual(ops.classify_bash("rm -rf /")[0], "deny")
        self.assertEqual(ops.classify_bash("cat data/assistant.env")[0], "deny")
        self.assertEqual(ops.classify_bash("git status")[0], "allow")
        self.assertEqual(ops.classify_bash(
            "systemctl restart daimonkey")[0], "ask")
        self.assertEqual(ops.classify_bash(
            "git status && rm -rf x")[0], "ask")
        self.assertEqual(ops.classify_bash("git status > /tmp/x")[0], "ask")

    def test_policy_file_is_valid(self):
        policy = ops.load_policy()
        self.assertGreaterEqual(policy["version"], 1)
        self.assertTrue(policy["secret_paths"])
        self.assertTrue(str(policy["repo_root"]).strip())


if __name__ == "__main__":
    unittest.main()
