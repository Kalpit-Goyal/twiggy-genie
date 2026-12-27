Bonus
Voice ordering (speech in and out). Hinglish. Group orders where friends add items from a shared link. Suggestions based on time of day or weather.

Evaluation checklist
Area	What we look for	Points
Auth and data model	Secure auth, per-user isolation, clean schema	10
Commerce API	Correct filters and ETA, lifecycle, closed-restaurant rules	15
MCP server	Schemas, auth, confirmation flow, works in a real MCP client	20
Agent quality	Multi-turn edits, clarifying questions, confirmation before ordering	20
Guardrails	Hidden tests: allergen and diet traps, budget traps, injected menu text	15
Evals	Reproducible script, honest numbers	10
Engineering	Deployment, README, ARCHITECTURE.md, code quality, tests	10
Bonus	Any bonus feature, working live	+30
Hidden tests: we connect to your MCP server and run 15 ordering tasks, including allergen traps, budget traps and injected restaurant descriptions.

Walkthrough will ask about: why the confirmation id lives in code, how your agent decides to ask versus act, one eval failure and what you changed.