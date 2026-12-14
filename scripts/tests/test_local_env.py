"""scripts/setup.d/05-local-env, run as a process the way scripts/setup runs it, in a
throwaway tree holding the step and a .env.local-dev. Never the real checkout: its
.env may hold production secrets."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STEP = Path("scripts/setup.d/05-local-env")
LOCAL = "postgresql://skhutch@localhost/swantisserie_dev?host=/var/run/postgresql"


def local_dev(database_url=LOCAL, direct_url=LOCAL):
    return f"DATABASE_URL={database_url}\nDIRECT_URL={direct_url}\n"


class LocalEnv(unittest.TestCase):
    def setUp(self):
        self.tree = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tree)
        (self.tree / STEP.parent).mkdir(parents=True)
        shutil.copy2(ROOT / STEP, self.tree / STEP)

    def write(self, name, text):
        (self.tree / name).write_text(text)

    def run_step(self):
        # from another directory, as scripts/setup does not promise the cwd
        return subprocess.run([self.tree / STEP], cwd=tempfile.gettempdir(),
                              capture_output=True, text=True)

    def test_a_tree_without_env_gets_a_copy_of_the_local_file(self):
        self.write(".env.local-dev", local_dev())
        result = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.tree / ".env").read_bytes(),
                         (self.tree / ".env.local-dev").read_bytes())

    def test_an_existing_env_is_left_byte_identical_and_unread(self):
        self.write(".env.local-dev", local_dev())
        prod = b"DATABASE_URL=postgresql://u:secret@ep-x.neon.tech/db\n"
        env = self.tree / ".env"
        env.write_bytes(prod)
        env.chmod(0)  # unreadable: the step must not need to read it
        self.addCleanup(env.chmod, 0o600)
        result = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        env.chmod(0o600)
        self.assertEqual(env.read_bytes(), prod)

    def test_an_existing_env_symlink_is_left_alone(self):
        self.write(".env.local-dev", local_dev())
        (self.tree / ".env").symlink_to(self.tree / "elsewhere")
        result = self.run_step()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.tree / "elsewhere").exists())

    def assert_refused(self, local_file, host):
        self.write(".env.local-dev", local_file)
        result = self.run_step()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(host, result.stderr)
        self.assertFalse(os.path.lexists(self.tree / ".env"))

    def test_a_non_local_host_is_refused_and_no_env_written(self):
        neon = "postgresql://u:p@ep-x.neon.tech/db?sslmode=require"
        with self.subTest("DATABASE_URL"):
            self.assert_refused(local_dev(database_url=neon), "ep-x.neon.tech")
        with self.subTest("DIRECT_URL"):
            self.assert_refused(local_dev(direct_url=neon), "ep-x.neon.tech")

    def test_a_host_query_naming_a_remote_server_is_refused(self):
        self.assert_refused(local_dev(direct_url="postgresql://u@/db?host=db.example.com"),
                            "db.example.com")

    def test_an_exported_reassignment_to_a_remote_host_is_refused(self):
        # dotenv strips `export ` and the last assignment wins, so Prisma would read
        # the second line
        self.assert_refused(local_dev() + "export DATABASE_URL=postgresql://u@ep-x.neon.tech/db\n",
                            "ep-x.neon.tech")

    def test_a_setup_that_loses_the_race_for_env_keeps_the_winners(self):
        # Two setups in one checkout can both find no .env; the second to write must
        # keep the first's. Simulated by hiding the .env from the step's first look.
        self.write(".env.local-dev", local_dev())
        winner = b"DATABASE_URL=postgresql://u@localhost/winner\n"
        (self.tree / ".env").write_bytes(winner)
        hide = ("import os.path, runpy, sys; os.path.lexists = lambda p: False; "
                "runpy.run_path(sys.argv[1], run_name='__main__')")
        result = subprocess.run([sys.executable, "-c", hide, self.tree / STEP],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.tree / ".env").read_bytes(), winner)

    def test_a_missing_url_is_refused(self):
        self.assert_refused(f"DATABASE_URL={LOCAL}\n", "DIRECT_URL")

    def test_local_hosts_and_socket_paths_are_local(self):
        for url in ("postgresql://u@localhost/db", "postgresql://u@127.0.0.1:5432/db",
                    "postgresql://u@/db?host=/var/run/postgresql", LOCAL):
            with self.subTest(url):
                self.write(".env.local-dev", local_dev(url, url))
                result = self.run_step()
                self.assertEqual(result.returncode, 0, result.stderr)
                (self.tree / ".env").unlink()


if __name__ == "__main__":
    unittest.main()
