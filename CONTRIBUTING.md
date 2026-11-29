# Contributing

Thanks for helping. The kit stays useful by staying small, so:

- **New integrations are modules.** Copy the closest folder in `modules/`, follow [modules/README.md](modules/README.md), and keep the core untouched.
- **No personal data.** Examples use invented names. Run `python3 scripts/privacy-check.py` before every commit.
- **Tests pass.** `python3 -m unittest discover -s tests` for the kit; `npm test` in `modules/remote-access/connector` for the connector.
- **Plain language.** Instructions are read by agents and people alike: short sentences, concrete rules, no jargon.

Open an issue first for larger changes, so we can agree on the shape.
