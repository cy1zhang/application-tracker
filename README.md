# Application Tracker

A job-application tracker with a spreadsheet dashboard, Gmail sync,
deterministic email processing, and manual review for uncertain matches.

See [local development](docs/DEVELOPMENT.md) for setup and checks, and the
[current handoff](HANDOFF.md) for branch state and recorded verification.

Automatic tracking queues the mail its rules cannot apply, and the owner's
configured hosted AI provider drains that queue within the daily limit of 50
requests. This is verified offline only, with fake providers; live AI provider
calls with the owner's keys remain unverified.
