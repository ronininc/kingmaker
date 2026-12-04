# Ronin intelligence source pack

This folder is the drag-and-drop boundary between Ronin CRM source knowledge and Solomon. Copy the
whole folder into `server/src/packs/` and import `index.ts`. It contains descriptors and routing hints,
not credentials, customer records, dossiers, cached responses, network calls, or autonomous polling.

Only entries with `defaultEnabled: true` can be surfaced automatically. Local tools require a separate
runner; reference-only sources require an official adapter and terms review; restricted sources cannot
be activated by this pack. Credentials stay in Solomon's sealed connector store and are referenced only
by environment-variable name.

To add a source: add one descriptor, choose the narrowest layers, document its evidence limitation, and
leave it disabled until a focused adapter test proves the official endpoint, authentication and terms.

