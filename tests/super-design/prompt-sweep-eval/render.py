#!/usr/bin/env python3
"""Render one eval sample's dispatch prompt from an arm's super-design templates.

usage: render.py ARM_SKILLS_DIR CASE_DIR WORKSPACE SCENARIO > prompt.md

ARM_SKILLS_DIR is an extracted `skills/` tree. WORKSPACE is the sample's copy of CASE_DIR (the
paths the agent reads and writes). Every placeholder is filled the same way in both arms, so the
rendered prompts differ only by template text. A bracketed placeholder keeps the template's own
note: `[LEDGER_PATH — the ledger decides …]` becomes `<path> — the ledger decides …`.
"""
import os
import re
import subprocess
import sys

skills, case, ws, scen = sys.argv[1:5]
sd = os.path.join(skills, "super-design")


def body(template):
    """The text under `prompt: |` in the template's first fenced Task block, dedented."""
    text = open(os.path.join(sd, template)).read()
    block = text.split("```\nTask tool", 1)[1].split("\n```", 1)[0]
    lines = block.split("prompt: |\n", 1)[1].split("\n")
    return "\n".join(l[4:] if l.startswith("    ") else l.strip() for l in lines).strip() + "\n"


def fill(text, values):
    def sub(m):
        name, note = m.group(1), m.group(3)
        if name not in values:
            return m.group(0)
        v = values[name]
        return v if not note else f"{v} — {note.strip()}"
    return re.sub(r"\[([A-Z][A-Z_]*)( — ((?:[^\[\]]|\[ \])*))?\]", sub, text, flags=re.S)


def p(*parts):
    return os.path.join(ws, *parts)


if scen in ("s1", "s1c"):
    t = body("step-back-prompt.md")
    reports = "\n".join(f'<report round="{m}" path="{p("reports", f"roast-design-{m}.md")}"/>' for m in (1, 2))
    t = re.sub(r'<report round="1" path="\[ABS_PATH\]"/>\n<report round="2" path="\[ABS_PATH\]"/>\n…', reports, t)
    t = re.sub(r"\[Each earlier round's step-back file.*?\]", "none — first round", t, flags=re.S)
    topic = {"s1": "CSV export", "s1c": "webhook delivery"}[scen]
    t = fill(t, {
        "ROOT_TOPIC": topic, "N": "2", "MODE": "design",
        "ROOT_SPEC_PATH": p("spec.md"),
        "ARTIFACT": f"root spec {p('spec.md')} (no subepic specs); task-tree dump {p('tree.json')}",
        "LEDGER_PATH": p("ledger.md"), "KEYS_FILE": p("keys.txt"),
    })
    t += f"\nWrite your output to {p('step-back.out.md')} as well as returning it.\n"
elif scen == "s2":
    t = body("amend-prompt.md")
    reports = "\n".join(f'<report round="{m}" path="{p("reports", f"roast-pr-{m}.md")}"/>' for m in (1, 2))
    t = re.sub(r"\[REPORT_PATHS — [^\]]*\]", reports, t, flags=re.S)
    rules = subprocess.run(["bash", os.path.join(sd, "scripts", "amend-check"), "--rules"],
                           capture_output=True, text=True).stdout.rstrip()
    spec = p("docs", "sheet-export-design.md")
    t = fill(t, {
        "LOOP": "code", "K": "1", "ROOT_SPEC_PATH": spec, "SPEC_PATHS": spec,
        "LEDGER_PATH": p("ledger.md"), "STEP_BACK_PATH": p("step-back.md"),
        "TASK_TREE_DUMP_PATH": p("tree.json"), "AMEND_RECORD_PATH": p("amend-code-1.md"),
        "REJECTS": "none — first attempt", "AMEND_RULES": rules,
    })
elif scen in ("s3", "s3c"):
    t = body("coverage-reviewer-prompt.md")
    inputs = open(p("coverage-inputs.md")).read()
    goals = inputs.split("## Goals\n", 1)[1].split("## Task tree\n", 1)[0].strip()
    tree = inputs.split("## Task tree\n", 1)[1].strip()
    # No requirement baseline in these cases: the template says to omit that whole section.
    t = re.sub(r"## Requirement baseline\n.*?(?=## Goals)", "", t, flags=re.S)
    t = re.sub(r"\[APPENDED_SPECS — [^\]]*\]\n*", "", t, flags=re.S)
    t = re.sub(r"\[([A-Z_]+) — (?:[^\[\]]|\[ \])*\]", lambda m: f"[{m.group(1)}]", t, flags=re.S)
    t = fill(t, {
        "ROOT_GOAL_SHORT": {"s3": "plugin packs", "s3c": "export row limit"}[scen],
        "GOALS": goals, "TASK_TREE": tree,
        "REQUIREMENTS_CANONICAL": open(p("requirements.md")).read().strip(),
        "PRECHECK": open(p("precheck.md")).read().strip(),
        "CHANGED_TASKS": "(empty: round 1)", "COVERAGE_LEDGER": "(empty: round 1)",
    })
    t += f"\nWrite your output to {p('coverage.out.md')} as well as returning it.\n"
elif scen in ("s4a", "s4s"):
    spec = {"s4a": "a-third-integration/brainstorm-input.md", "s4s": "s-shared-default-spec.md"}[scen]
    t = (f"Apply super-design §Decomposition, in no-beads mode, to the spec at {p('spec.md')} for the "
         f"repository at {p('fixture')}. The skill is {os.path.join(sd, 'SKILL.md')}: read §Decomposition "
         "and the sections it points to (§No-Beads Mode for the task table). Do not edit the repository. "
         f"Write the task table to {p('decomposition.md')}, then a short Notes paragraph on any seam you "
         "added or declined and why.\n")
else:
    sys.exit(f"unknown scenario {scen}")
sys.stdout.write(t)
