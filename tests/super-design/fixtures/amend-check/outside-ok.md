owners:
- [Blocking] src/a.sh:10 → outside: "Goal: retries stay per call"
- [Should-fix] src/b.sh:5; src/c.sh:7 → local
- [Should-fix] src/d.sh:3 → local
- [Must-fix] reviewer item, with comma → local
- [Nit] a | b → disputed: not a real issue
amended: none
work:
- Fix b and d | owns: b; consumes: none | scripts/b.sh | covers: [Should-fix] src/b.sh:5; src/c.sh:7, [Should-fix] src/d.sh:3, [Must-fix] reviewer item, with comma
unchanged:
- Existing CLI stays the same
