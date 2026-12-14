"""check.d/86-stryker-mutate, run in a scratch git repo: every file a
workspace's Stryker `mutate` list names exists (#1018)."""
import json
import unittest

from check_d_case import CheckDCase


def config(body):
    return f"export default {{\n  testRunner: 'vitest',\n{body}\n}};\n"


class StrykerMutate(CheckDCase, unittest.TestCase):
    step = "86-stryker-mutate"

    def setUp(self):
        super().setUp()
        self.workspaces(["api", "web", "engine"])

    def workspaces(self, names):
        self.write("package.json", json.dumps({"workspaces": names}))

    def test_a_missing_file_fails_naming_the_config_and_the_entry(self):
        self.write("api/src/drafts/turns.service.ts", "export {};\n")
        self.write("api/stryker.config.mjs", config(
            "  mutate: ['src/drafts/turns.service.ts', 'src/drafts/gone.ts'],"))
        out = self.assertFails("api/stryker.config.mjs", "src/drafts/gone.ts")
        self.assertNotIn("turns.service.ts", out.stderr)

    def test_globs_and_exclusions_are_left_alone(self):
        self.write("engine/stryker.config.mjs", config(
            "  mutate: ['src/**/*.ts', '!src/**/*.spec.ts', '!src/gone.ts',"
            " 'src/a?.ts', 'src/[ab].ts', 'src/{a,b}.ts'],"))
        self.assertPasses()

    def test_every_workspace_the_root_package_names_is_read(self):
        self.workspaces(["tools", "packages/*"])
        for workspace in ("tools", "packages/one", "packages/two"):
            self.write(f"{workspace}/stryker.config.mjs",
                       config("  mutate: ['src/gone.ts'],"))
        self.write("other/stryker.config.mjs",
                   config("  mutate: ['src/not-a-workspace.ts'],"))
        out = self.assertFails("tools/stryker.config.mjs",
                               "packages/one/stryker.config.mjs",
                               "packages/two/stryker.config.mjs")
        self.assertNotIn("not-a-workspace", out.stderr)

    def test_a_workspace_without_a_config_or_a_config_without_mutate_passes(self):
        self.write("engine/stryker.config.mjs", config(""))
        self.assertPasses()

    def test_a_computed_list_is_read_as_stryker_reads_it(self):
        self.write("api/stryker.config.mjs", config(
            "  mutate: ['turns', 'gone'].map((name) => `src/${name}.ts`),"))
        self.write("api/src/turns.ts", "export {};\n")
        self.assertFails("api/stryker.config.mjs", "src/gone.ts")

    def test_a_config_logging_on_import_does_not_hide_the_failure(self):
        self.write("api/stryker.config.mjs",
                   "console.log('Stryker concurrency: 3 (sized)');\n"
                   + config("  mutate: ['src/gone.ts'],"))
        out = self.assertFails("api/stryker.config.mjs", "src/gone.ts")
        self.assertNotIn("Stryker concurrency", out.stdout + out.stderr)

    # Review of #1018, 1: Stryker's mutation-range form names the file before the range.
    def test_a_range_entry_checks_the_file_before_the_range(self):
        self.write("api/src/app.ts", "export {};\n")
        self.write("api/stryker.config.mjs", config(
            "  mutate: ['src/app.ts:1-11', 'src/app.ts:5:4-6:4', 'src/gone.ts:1-2'],"))
        out = self.assertFails("api/stryker.config.mjs", "src/gone.ts:1-2")
        self.assertNotIn("src/app.ts", out.stderr)

    # Review of #1018, 2: an extglob is a glob to Stryker (minimatch).
    def test_an_extglob_is_left_alone(self):
        self.write("api/stryker.config.mjs", config(
            "  mutate: ['src/drafts/@(turns.service|turn-read).ts', 'src/+(a|b).ts'],"))
        self.assertPasses()

    # Review of #1018, 3: Stryker mutates nothing for a folder entry.
    def test_a_folder_entry_fails_saying_it_is_a_folder(self):
        self.write("api/src/drafts/turns.service.ts", "export {};\n")
        self.write("api/stryker.config.mjs", config("  mutate: ['src/drafts'],"))
        out = self.assertFails("api/stryker.config.mjs", "src/drafts")
        self.assertIn("directory", out.stderr)

    # Review of #1018, 4: a string is not a list of entries.
    def test_a_mutate_that_is_not_a_list_fails_once_naming_the_config(self):
        self.write("api/src/a.ts", "export {};\n")
        self.write("api/stryker.config.mjs", config("  mutate: 'src/a.ts',"))
        out = self.assertFails("api/stryker.config.mjs", "not a list")
        self.assertEqual(len(out.stderr.strip().splitlines()), 1, out.stderr)

    # Review of #1013, 1: sizing a run's runners on import throws when memory is
    # short, and `--concurrency` on the command line skips that sizing.
    def test_a_config_that_sizes_its_runners_on_import_is_read_without_sizing(self):
        self.write("api/src/a.ts", "export {};\n")
        self.write("api/stryker.config.mjs",
                   "if (!process.argv.includes('--concurrency'))"
                   " throw new Error('Not enough memory to start Stryker');\n"
                   + config("  mutate: ['src/a.ts'],"))
        self.assertPasses()


if __name__ == "__main__":
    unittest.main()
