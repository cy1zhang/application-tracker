"""Offline guards for independent frontend correctness and dependency checks."""

import yaml

from tests.test_infra_timing import ROOT


def test_frontend_audit_cannot_skip_correctness_checks() -> None:
    jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    frontend = jobs["frontend"]
    runs = [step.get("run") for step in frontend["steps"]]
    assert "npm audit" not in runs
    assert {"npm ci", "npm run lint", "npm test", "npm run typecheck", "npm run build"} <= set(runs)
    assert "needs" not in frontend
    audit_jobs = [
        job for job in jobs.values()
        if any(step.get("run") == "npm audit" for step in job["steps"])
    ]
    assert len(audit_jobs) == 1
    audit = audit_jobs[0]
    assert "needs" not in audit
    assert not audit.get("continue-on-error", False)
    assert "npm ci" in [step.get("run") for step in audit["steps"]]
    for job in (frontend, audit):
        setup = next(step for step in job["steps"] if step.get("uses") == "actions/setup-node@v4")
        assert setup["with"]["node-version-file"] == ".nvmrc"
        for step in job["steps"]:
            if step.get("run", "").startswith("npm"):
                assert step["working-directory"] == "frontend"
                assert not step.get("continue-on-error", False)
