"""Hermetic tests for the Aider codegen driver — no CLI, no network.

Proves: when the aider CLI exits NONZERO it must NOT accept a partial index.html it left
behind; the driver raises NotConfigured so the orchestrator falls back to the deterministic
built-in generator (subscribers never receive a broken PAID artifact).

Run:  cd apps/appforge/backend && pytest -q tests/test_codegen_aider.py
"""
from __future__ import annotations

import os
import subprocess

import pytest

from app.forge import codegen_aider


def _spec() -> dict:
    return {
        "name": "Demo",
        "entities": [{"name": "Item", "fields": [{"name": "title", "type": "text"}]}],
    }


def test_nonzero_aider_exit_rejects_partial_file(tmp_path, monkeypatch):
    monkeypatch.setattr(codegen_aider.shutil, "which", lambda _cmd: "/usr/bin/aider")

    def fake_run(*_args, **kwargs):
        # Simulate aider writing a PARTIAL index.html then failing (nonzero exit).
        with open(os.path.join(kwargs["cwd"], "index.html"), "w", encoding="utf-8") as fh:
            fh.write("<html><!-- truncated, generation aborted -->")
        return subprocess.CompletedProcess(args=_args, returncode=1, stdout="", stderr="boom")

    monkeypatch.setattr(codegen_aider.subprocess, "run", fake_run)

    with pytest.raises(codegen_aider.NotConfigured):
        codegen_aider.generate(_spec(), "build me an app", str(tmp_path), [])


def test_zero_exit_with_file_is_accepted(tmp_path, monkeypatch):
    monkeypatch.setattr(codegen_aider.shutil, "which", lambda _cmd: "/usr/bin/aider")

    def fake_run(*_args, **kwargs):
        with open(os.path.join(kwargs["cwd"], "index.html"), "w", encoding="utf-8") as fh:
            fh.write("<html><body>complete app</body></html>")
        return subprocess.CompletedProcess(args=_args, returncode=0, stdout="ok", stderr="")

    monkeypatch.setattr(codegen_aider.subprocess, "run", fake_run)

    steps: list[str] = []
    files = codegen_aider.generate(_spec(), "build me an app", str(tmp_path), steps)
    assert "index.html" in files
    assert steps  # recorded a success step
