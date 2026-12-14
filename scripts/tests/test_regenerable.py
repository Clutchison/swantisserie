"""The project's .claude/regenerable, read by the hooks' workflow.changes() as
squash-ticket's require_clean calls it, on a ticket worktree in a throwaway repo
holding this project's .gitignore."""
import sys
import unittest
from pathlib import Path

_hooks = Path(__file__).resolve().parents[2] / ".claude" / "hooks"
sys.path.insert(0, str(_hooks / "tests"))
sys.path.insert(0, str(_hooks))
from gitsandbox import GitSandbox  # noqa: E402
import workflow  # noqa: E402


class Regenerable(unittest.TestCase):
    def test_a_set_up_worktree_is_clean_with_its_prisma_client_and_env(self):
        s = GitSandbox()
        self.addCleanup(s.close)
        s.install(".gitignore", ".claude/regenerable", ".env.local-dev")
        tree = s.worktree("XX-21", start="main")
        (tree / "api/src/generated").mkdir(parents=True)
        (tree / "api/src/generated/client.ts").write_text("export {};\n")
        (tree / ".env").write_text((tree / ".env.local-dev").read_text())
        self.assertEqual(workflow.changes(str(tree), untracked_all=True), [])

    def test_a_file_git_would_commit_still_counts(self):
        s = GitSandbox()
        self.addCleanup(s.close)
        s.install(".gitignore", ".claude/regenerable")
        tree = s.worktree("XX-21", start="main")
        (tree / ".env.local-dev").write_text("DATABASE_URL=x\n")
        self.assertEqual(workflow.changes(str(tree), untracked_all=True),
                         ["?? .env.local-dev"])


if __name__ == "__main__":
    unittest.main()
