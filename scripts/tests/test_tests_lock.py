"""check.d/85-test, run in a throwaway repo against a stand-in npm: every
command it runs holds the machine-wide test lock, so two test runs on this
machine never overlap (#1010, #1016); a run that finds the lock held says so
before it waits, and fails once it has waited its bound (#1013)."""
import fcntl
import os
import selectors
import shutil
import subprocess
import unittest

from check_d_case import STEPS, CheckDCase, command

# The stand-in npm records whether it could take the lock itself ("free": nobody
# held it while that command ran) and its arguments, and the folder it ran in,
# and fails `npm test` alone with NPM_TEST_EXIT.
FAKE_NPM = """#!/bin/sh
if flock -n "$TESTS_LOCK" true; then held=free; else held=held; fi
echo "$held $*" >> "$NPM_LOG"
pwd > "$NPM_LOG.cwd"
[ "$1" = test ] && exit "${NPM_TEST_EXIT:-0}"
exit 0
"""


@unittest.skipUnless(shutil.which("flock"), "needs flock")
class TestsLock(CheckDCase, unittest.TestCase):
    step = "85-test"

    def setUp(self):
        super().setUp()
        self.bin = self.root / "bin"
        self.write("bin/npm", FAKE_NPM, track=False).chmod(0o755)
        self.log = self.root / "npm.log"
        self.lock = self.root / "tests.lock"
        self.env = {**os.environ, "NPM_LOG": str(self.log), "TESTS_LOCK": str(self.lock),
                    "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}"}

    def start_step(self, **env):
        return subprocess.Popen(command([STEPS / self.step]), cwd=self.root, text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env={**self.env, **env})

    def run_step(self, cwd=None, env=None):
        return super().run_step(cwd, {**self.env, **(env or {})})

    def first_stderr_line(self, step, timeout=10):
        """The step's first stderr line, or "" when it prints none in time."""
        with selectors.DefaultSelector() as sel:
            sel.register(step.stderr, selectors.EVENT_READ)
            return step.stderr.readline() if sel.select(timeout) else ""

    def test_prisma_generate_and_the_tests_both_run_holding_the_lock(self):
        out = self.run_step()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.log.read_text().splitlines(),
                         ["held exec -w api -- prisma generate", "held test"])

    def test_a_failing_test_run_fails_the_step(self):
        out = self.run_step(env={"NPM_TEST_EXIT": "3"})
        self.assertEqual(self.log.read_text().splitlines(),
                         ["held exec -w api -- prisma generate", "held test"])
        self.assertNotEqual(out.returncode, 0)

    # Review of #1016, 1: a killed run's orphaned npm keeps the lock, so a
    # silent wait would look like a hang.
    def test_a_held_lock_is_named_before_the_step_waits_for_it(self):
        with open(self.lock, "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            step = self.start_step()
            self.addCleanup(step.kill)
            first = self.first_stderr_line(step)
            self.assertIn(str(self.lock), first)
            self.assertIn("waiting for another test run on this machine", first)
            self.assertIsNone(step.poll())
        _, err = step.communicate(timeout=60)
        self.assertEqual(step.returncode, 0, err)
        self.assertEqual(len(self.log.read_text().splitlines()), 2)

    # Review of #1016, 2.
    def test_without_flock_the_step_says_it_needs_it(self):
        self.bin.joinpath("git").symlink_to(shutil.which("git"))
        out = self.run_step(env={"PATH": str(self.bin)})
        self.assertEqual(out.returncode, 1, out.stderr)
        self.assertIn("85-test needs flock (util-linux)", out.stderr)

    # Review of #1013, 5: the step tests the checkout it runs in, not its own.
    def test_the_step_runs_the_tests_of_the_checkout_it_is_started_in(self):
        out = self.run_step()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(self.root.joinpath("npm.log.cwd").read_text().strip(),
                         str(self.root.resolve()))

    # Review of #1013, 2: a long holder (an api Stryker run) must not keep the
    # step waiting past an agent's 10-minute command limit.
    def test_a_lock_held_past_the_bound_fails_the_step_naming_the_lock(self):
        with open(self.lock, "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            step = self.start_step(TESTS_LOCK_WAIT="1")
            self.addCleanup(step.kill)
            _, err = step.communicate(timeout=30)
        self.assertEqual(step.returncode, 1, err)
        self.assertIn("waiting for another test run on this machine", err)
        last = err.strip().splitlines()[-1]
        self.assertIn(str(self.lock), last)
        self.assertIn("another test run holds it", last)
        self.assertFalse(self.log.exists())

    def test_the_lock_defaults_to_the_machine_wide_path(self):
        self.assertIn("/tmp/swantisserie-tests.lock",
                      (STEPS / self.step).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
