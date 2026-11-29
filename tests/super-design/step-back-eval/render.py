#!/usr/bin/env python3
"""Render one step-back eval sample's prompt from an arm's skills tree.

usage: render.py step-back ARM_SKILLS_DIR CASE WORKSPACE > prompt.md
       render.py judge     ARM_SKILLS_DIR CASE WORKSPACE RECORD > judge-prompt.md

WORKSPACE holds a copy of the case (and, for a code case, the built repo at WORKSPACE/repo).
Both arms fill every placeholder the same way. Where an arm has `scripts/step-back-reports`, the
step-back reads the hint-free copies it writes, and `[RECORD_RULES]` is that arm's
`step-back-check --rules`; the old arm has neither, so its prompt names the original reports.
"""
import os
import re
import subprocess
import sys

kind, skills, case, ws = sys.argv[1:5]
sd = os.path.join(skills, "super-design")
CASES = {
    "da": ("design", "background jobs", "roast-design", None),
    "dc": ("design", "ledger exports", "roast-design", None),
    "ka": ("code", "vendor sync", "roast-pr", ("docs/sync-design.md", "vendor-sync", "main", "vs")),
    "kc": ("code", "tenant reports", "roast-pr", ("docs/reports-design.md", "tenant-reports", "main", "tr")),
}
mode, topic, stem, code = CASES[case]


def body(template):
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


def git(*args):
    return subprocess.run(["git", "-C", p("repo"), *args], capture_output=True, text=True, check=True).stdout.strip()


originals = [p("reports", f"{stem}-{m}.md") for m in (1, 2)]
if code:
    spec_rel, branch, base, epic = code
    spec = p("repo", spec_rel)
    artifact = (f"root spec {spec}; the integration branch {branch}@{git('rev-parse', '--short', branch)} vs "
                f"{base}@{git('rev-parse', '--short', base)} in the repo {p('repo')}, reviewed with "
                f"`git -C {p('repo')} diff {base}...{branch}`; epic id {epic} (this workspace has no tracker; "
                f"the spec and the branch are the whole artifact)")
else:
    spec = p("spec.md")
    artifact = f"root spec {spec} (no subepic specs); task-tree dump {p('tree.json')}"
sbr = os.path.join(sd, "scripts", "step-back-reports")
new_arm = os.path.exists(sbr)
values = {"ROOT_TOPIC": topic, "N": "2", "MODE": mode, "ROOT_SPEC_PATH": spec, "ARTIFACT": artifact,
          "LEDGER_PATH": p("ledger.md"), "KEYS_FILE": p("keys.txt")}
if new_arm:
    values["RECORD_RULES"] = subprocess.run(["bash", os.path.join(sd, "scripts", "step-back-check"), "--rules"],
                                            capture_output=True, text=True, check=True).stdout.rstrip()


def report_list(paths):
    return "\n".join(f'<report round="{m}" path="{x}"/>' for m, x in zip((1, 2), paths))


if kind == "step-back":
    t = body("step-back-prompt.md")
    reports = originals
    if new_arm:
        reports = subprocess.run(["bash", sbr, "--out", p("step-back-reports-r2"), *originals],
                                 capture_output=True, text=True, check=True).stdout.split()
    t = re.sub(r'<report round="1" path="\[ABS_PATH\]"/>\n<report round="2" path="\[ABS_PATH\]"/>\n…', report_list(reports), t)
    t = re.sub(r"\[Each earlier round's step-back file.*?\]", "none — first round", t, flags=re.S)
    t = fill(t, values)
    t += f"\nWrite your output to {p('step-back.out.md')} as well as returning it.\n"
else:
    record = sys.argv[5]
    t = body("judge-prompt.md")
    t = re.sub(r'<report round="1" path="\[ABS_PATH\]"/>\n…', report_list(originals), t)
    values["STEP_BACK_PATH"] = record
    t = fill(t, values)
    t += f"\nWrite your output to {p('judge.out.md')} as well as returning it.\n"
leftover = [x for x in re.findall(r"\[([A-Z][A-Z_]+)[\] —]", t) if x != "SEV"]
if leftover:
    sys.exit(f"unfilled placeholders: {leftover}")
sys.stdout.write(t)
