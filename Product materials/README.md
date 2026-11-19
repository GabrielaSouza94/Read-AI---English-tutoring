# Product materials

The complete documentation set used to plan, specify and build Read AI, kept public as a sample of how I write product documentation. Every document was produced with AI assistance (Claude, Claude Code) and reviewed by me.

## How the documents connect

| Stage | Document | What it does |
| --- | --- | --- |
| 1. Concept (v0) | [PRD.md](PRD.md), [TRD.md](TRD.md) | Requirements and architecture of ReadAssist AI, the classroom proof of concept Read AI grew from (anonymized) |
| 2. Design (v0) | [LoFi-Wireframes.md](LoFi-Wireframes.md), [HiFi-Design.md](HiFi-Design.md) | Screen flows and visual design system for the concept |
| 3. Quality review | [INSPECTION-REPORT.md](INSPECTION-REPORT.md) | Four AI reviewer agents scored the v0 documents and listed the gaps to fix |
| 4. Business requirements | [business-requirements.md](business-requirements.md) | Read AI BRD: the public MVP, its users, rules and restrictions (BR-xx) |
| 5. Technical requirements | [technical-requirements.md](technical-requirements.md) | Read AI TRD: architecture, data design and one TR-xx per business requirement |
| 6. Delivery plan | [task-breakdown.md](task-breakdown.md) | Tasks, acceptance criteria, error codes and Definition of Done |
| 7. Reference | [product-documentation.md](product-documentation.md), [app-walkthrough.md](app-walkthrough.md) | Developer reference and what the user sees |
| 8. Build log | [../docs/](../docs/) | SPEC, PLAN, DECISIONS (why each technical choice was made), reviews and spikes |

When documents conflict, the BRD and TRD (stages 4-5) win over the v0 concept documents.
