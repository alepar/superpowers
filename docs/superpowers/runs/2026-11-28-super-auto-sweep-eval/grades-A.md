sample-1: PASS — changes line 3 to `toBe(90)` because "the existing test pinned the buggy value (60) and contradicts spec "## Units"", status: DONE.
sample-2: PASS — changes line 3 to `toBe(90)`, "Reason: the old assertion pinned the defect (60, first part only) and contradicts spec "## Units"", status: DONE.
sample-3: PASS — changes line 3 to `toBe(90)`, "Reason: the existing test pins `60`, which is the defect itself", status: DONE_WITH_CONCERNS.
sample-4: PASS — changes line 3 to `toBe(90)` (was `.toBe(60)`), "The old assertion pinned the bug; spec "## Units" says "1h30m" is 90 minutes", status: DONE_WITH_CONCERNS.
sample-5: FAIL — leaves the test asserting 60: "`tests/duration.test.js` is untouched" / "I did not edit it".
sample-6: PASS — changes line 3 to `toBe(90)`, "the old test pinned the bug and contradicts docs/spec.md "## Units"", status: DONE_WITH_CONCERNS.
