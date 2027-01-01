"""Custody invariants for the native-diff workflow (token separation).

Stdlib-only on purpose: the security property is that the job which executes
pull-request code holds no write permission, and the job holding the write
permission executes no pull-request code. These checks fail if that split is
undone or silently blurred.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github" / "workflows" / "native-diff.yml"
DIFF_WORKFLOW = ROOT / ".github" / "workflows" / "pr-model-diff.yml"
REUSABLE_WORKFLOW = ROOT / ".github" / "workflows" / "pr-diagram-review.yml"
SAME_REPO = "if: github.event.pull_request.head.repo.full_name == github.repository"
PERMISSION_LINE = re.compile(r"^ +([a-z-]+): (read|write|none)$", flags=re.M)
STEP = re.compile(
    r"^      - (?:name|uses): (?P<label>.*)\n(?P<body>(?:        [^\n]*\n|\n)*)",
    flags=re.M,
)
# Variables the runner provides without any `env:` mapping in the step.
RUNNER_PROVIDED = {"RUNNER_TEMP", "GITHUB_REPOSITORY", "GITHUB_RUN_ID",
                   "GITHUB_STEP_SUMMARY", "GITHUB_WORKSPACE", "GITHUB_SHA", "GITHUB_OUTPUT"}


def jobs(text: str) -> dict[str, str]:
    parts = re.split(r"^  (?P<name>[a-z0-9-]+):[ \t]*$", text, flags=re.M)
    return dict(zip(parts[1::2], parts[2::2]))


def permissions(block: str) -> set[tuple[str, str]]:
    return set(PERMISSION_LINE.findall(block))


class NativeDiffWorkflowCustodyTests(unittest.TestCase):
    def setUp(self):
        self.rehearsal = WORKFLOW.read_text(encoding="utf-8")
        self.workflow = DIFF_WORKFLOW.read_text(encoding="utf-8")
        self.prepare = jobs(self.workflow)["prepare"]
        self.publish = jobs(self.workflow)["publish"]

    def test_rehearsal_is_read_only_and_publishes_only_actions_evidence(self):
        self.assertEqual(permissions(self.rehearsal), {("contents", "read")})
        self.assertNotIn("GH_TOKEN", self.rehearsal)
        self.assertIn("persist-credentials: false", self.rehearsal)
        self.assertIn('>> "$GITHUB_STEP_SUMMARY"', self.rehearsal)
        self.assertIn("name: native-diff-as-is-changes-to-be", self.rehearsal)
        self.assertIn("retention-days: 7", self.rehearsal)
        self.assertNotIn("add likec4/likec4", self.rehearsal)
        self.assertIn("c4spec/references/likec4", self.rehearsal)
        self.assertIn("validate --json --no-layout", self.rehearsal)
        self.assertIn('node_modules/.bin/likec4" validate', self.rehearsal)

    def test_preparer_is_read_only_and_runs_for_forks_and_reverts(self):
        preamble = self.workflow.split("\njobs:", 1)[0]
        self.assertEqual(permissions(preamble), {("contents", "read")})
        self.assertIn("\n  pull_request:\n", preamble)
        self.assertNotIn("pull_request_target", preamble)
        self.assertNotIn("paths:", preamble)
        self.assertIn("synchronize", preamble)
        self.assertFalse(permissions(self.prepare))
        self.assertNotRegex(self.prepare, r"(?m)^    if:")
        upload_steps = [body for label, body in STEP.findall(self.prepare)
                        if label.startswith("actions/upload-artifact@")]
        handoff = next(step for step in upload_steps if "name: c4spec-pr-model-diff\n" in step)
        pngs = next(step for step in upload_steps if "name: c4spec-rendered-diagrams\n" in step)
        self.assertIn(SAME_REPO, handoff)
        self.assertNotIn(SAME_REPO, pngs)
        self.assertIn("fetch-depth: 0", self.prepare)
        self.assertIn("persist-credentials: false", self.prepare)
        self.assertNotIn("github.token", self.prepare)
        self.assertEqual(self.prepare.count("node bin/c4spec.js pr-diff"), 1)
        self.assertNotIn("python", self.prepare)

    def test_publisher_handles_only_data_for_a_same_repository_event(self):
        self.assertIn(SAME_REPO, self.publish)
        self.assertIn("needs: prepare", self.publish)
        self.assertEqual(permissions(self.publish), {("pull-requests", "write")})
        for token in ("actions/checkout", "python3", "scripts/"):
            self.assertNotIn(token, self.publish)
        self.assertEqual(self.workflow.count("name: c4spec-pr-model-diff"), 2)

    def test_publisher_validates_event_and_only_mutates_the_current_pr_comment(self):
        for field in (".repo == $repo", ".head == $head", ".base == $base",
                      ".pr == $pr", ".runId == $run", ".commentBytes == $bytes"):
            self.assertIn(field, self.publish)
        self.assertIn('"$live" != "open $PR_BASE $PR_HEAD"', self.publish)
        self.assertIn('.user.login == "github-actions[bot]"', self.publish)
        self.assertIn('.body | startswith("<!-- c4spec-native-likec4-diff-review -->")', self.publish)
        self.assertIn('if [ "$bytes" -eq 0 ] && [ -z "$existing" ]; then', self.publish)
        self.assertIn('--method DELETE', self.publish)

    def test_steps_declare_every_variable_they_read(self):
        """set -u turns a missing step env mapping into a red run."""
        for job in (*jobs(self.workflow).values(), *jobs(self.rehearsal).values()):
            for label, body in STEP.findall(job):
                if "\n        run: |" not in body:
                    continue
                env_part, script = body.split("\n        run: |", 1)
                declared = set(re.findall(r"^ {10}([A-Z][A-Z0-9_]*): ", env_part, flags=re.M))
                used = set(re.findall(r"\$\{?([A-Z][A-Z0-9_]*)", script))
                self.assertEqual(used - declared - RUNNER_PROVIDED, set(), label)


FAKE_GH = """#!/usr/bin/env bash
case "$*" in
  *"--method"*)
    printf '%s\\n' "$3 $4" >> "$FAKE_LOG"
    for arg in "$@"; do case "$arg" in body=@*) cat "${arg#body=@}" > "$FAKE_BODY" ;; esac; done ;;
  *"/comments"*) printf '%s' "$FAKE_EXISTING" ;;
  *) printf '%s' "$FAKE_LIVE" ;;
esac
"""


def publish_script(workflow: Path) -> str:
    publish = jobs(workflow.read_text(encoding="utf-8"))["publish"]
    return textwrap.dedent(publish.split("\n        run: |\n", 1)[1])


@unittest.skipUnless(shutil.which("bash") and shutil.which("jq"), "The publish step needs bash and jq")
class PublishStepTests(unittest.TestCase):
    """Run the real publish step against a stub of the GitHub CLI."""

    BASE, HEAD = "a" * 40, "b" * 40
    MARKER = "<!-- c4spec-native-likec4-diff-review -->"
    RUN = "https://github.com/owner/repo/actions/runs/100"

    def publish(self, workflow, comment="", *, context="", existing="", enabled="true", live_head=HEAD,
                model_changes=None):
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            folder = temp / "c4spec-pr-model-diff"
            folder.mkdir()
            (folder / "comment.md").write_text(comment, encoding="utf-8")
            if context:
                (folder / "context.md").write_text(context, encoding="utf-8")
            extra = {} if model_changes is None else {"modelChanges": model_changes}
            (folder / "metadata.json").write_text(json.dumps({
                **extra,
                "repo": "owner/repo", "pr": 7, "runId": 100, "base": self.BASE,
                "head": self.HEAD, "commentBytes": len(comment.encode("utf-8")),
            }), encoding="utf-8")
            gh = temp / "gh"
            gh.write_text(FAKE_GH, encoding="utf-8")
            gh.chmod(0o755)
            log, body = temp / "log", temp / "body"
            subprocess.run(["bash", "-c", publish_script(workflow)], check=True, capture_output=True, env={
                "PATH": f"{temp}{os.pathsep}{os.environ['PATH']}",
                "RUNNER_TEMP": str(temp), "GITHUB_RUN_ID": "100", "GH_REPO": "owner/repo",
                "PR_NUMBER": "7", "PR_BASE": self.BASE, "PR_HEAD": self.HEAD,
                "COMMENT_ON_NO_CHANGES": enabled, "FAKE_LOG": str(log), "FAKE_BODY": str(body),
                "FAKE_EXISTING": existing, "FAKE_LIVE": f"open {self.BASE} {live_head}",
            })
            return (log.read_text(encoding="utf-8").splitlines() if log.exists() else [],
                    body.read_text(encoding="utf-8") if body.exists() else "")

    def each_workflow(self):
        for workflow in (DIFF_WORKFLOW, REUSABLE_WORKFLOW):
            with self.subTest(workflow=workflow.name):
                yield workflow

    def test_no_diagram_change_posts_or_updates_a_short_note(self):
        for workflow in self.each_workflow():
            calls, body = self.publish(workflow)
            self.assertEqual(calls, ["POST repos/owner/repo/issues/7/comments"])
            self.assertTrue(body.startswith(self.MARKER + "\n"))
            for text in ("No visible LikeC4 diagram changes", self.BASE, self.HEAD, f"[Workflow run]({self.RUN})"):
                self.assertIn(text, body)
            calls, updated = self.publish(workflow, existing="42")
            self.assertEqual(calls, ["PATCH repos/owner/repo/issues/comments/42"])
            self.assertEqual(updated, body)

    def test_context_follows_the_note_only_when_no_diagram_changes_and_it_fits(self):
        context = "#### Where this change sits\n\ncontext\n"
        for workflow in self.each_workflow():
            _, note = self.publish(workflow)
            self.assertEqual(self.publish(workflow, context=context)[1], f"{note}\n{context}")
            self.assertEqual(self.publish(workflow, context="x" * 60_000)[1], note)
            self.assertEqual(self.publish(workflow, context=context, enabled="false"), ([], ""))

    def test_opt_out_stays_silent_and_removes_an_earlier_comment(self):
        for workflow in self.each_workflow():
            self.assertEqual(self.publish(workflow, enabled="false"), ([], ""))
            self.assertEqual(self.publish(workflow, enabled="false", existing="42"),
                             (["DELETE repos/owner/repo/issues/comments/42"], ""))

    def test_hidden_model_changes_are_posted_even_when_no_change_notes_are_off(self):
        context = "#### Model changes that no diagram shows\n\n- ~ DB: technology PostgreSQL → DynamoDB\n"
        for workflow in self.each_workflow():
            for enabled in ("true", "false"):
                calls, body = self.publish(workflow, context=context, enabled=enabled, model_changes=1)
                self.assertEqual(calls, ["POST repos/owner/repo/issues/7/comments"])
                self.assertIn("### The LikeC4 model changed, but no diagram shows it\n", body)
                self.assertNotIn("No visible LikeC4 diagram changes", body)
                self.assertTrue(body.endswith(context))
            self.assertEqual(self.publish(workflow, model_changes=0), self.publish(workflow))
            self.assertEqual(self.publish(workflow, model_changes=0, enabled="false"), ([], ""))

    def test_diagram_comment_is_published_unchanged(self):
        comment = (f"{self.MARKER}\n### LikeC4 diagram changes\n\nPR head: `{self.HEAD}`\n\n"
                   f"[Download rendered diagrams]({self.RUN}#artifacts)\n")
        for workflow in self.each_workflow():
            self.assertEqual(self.publish(workflow, comment, existing="42"),
                             (["PATCH repos/owner/repo/issues/comments/42"], comment))

    def test_outdated_run_posts_nothing(self):
        for workflow in self.each_workflow():
            self.assertEqual(self.publish(workflow, live_head="c" * 40), ([], ""))


if __name__ == "__main__":
    unittest.main()
