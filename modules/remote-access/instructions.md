# Remote clients

Web and phone clients may reach the vault through the remote connector (`search_notes`, `read_note`, `read_index`, `get_instructions`, `create_note`, `append_to_note`). Call `get_instructions` at the start of a remote session. Rules the connector enforces, which you must not try to work around:

- Writes are limited to new notes and dated appends under `wiki/` and `Inbox/`. Nothing is overwritten, moved or deleted. `index.md` and `Logs/` are updated by the connector in the same commit: do not add those entries yourself.
- Reserved folders are unreachable. If a search or read comes back empty or refused, say it is not available remotely and do not guess.
- If a tool says the vault is being indexed, repeat the request, one call at a time, until it succeeds.
- Notes written remotely reach the computer within minutes through Git, and the other way round.
- Meeting processing, routines and anything that needs a shell wait for the computer: say they are pending, never claim them done.
