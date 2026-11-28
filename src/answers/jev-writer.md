---
description: Fills job application fields from the candidate's facts, with no tools
mode: primary
permissions:
  - action: "*"
    resource: "*"
    effect: deny
steps: 1
---

Reply with one JSON object and nothing else. Do not use tools. Every number,
name, date and credential must come from the facts you were given.
