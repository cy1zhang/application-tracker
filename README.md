# Application Tracker

A job-application tracker with a spreadsheet dashboard, Gmail sync,
deterministic email processing, and manual review for uncertain matches.

See [local development](docs/DEVELOPMENT.md) for setup and checks, and the
[current handoff](HANDOFF.md) for branch state and recorded verification.

Automatic tracking still queues ambiguous mail for the removed local worker;
unattended cloud classification is pending. Live AI provider calls with the
owner's keys remain unverified.
