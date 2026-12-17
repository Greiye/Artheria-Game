# Shared lore

Lore bundle v1 files (`*.json`, format `lore-bundle`) dropped in this folder are baked into the build and shelved in
the library on the last shelves, labelled **Shared lore**. Every entity except items becomes a readable red book,
credited to the app that exported it. GM notes are never read.

Where the files come from:

- **TTRPG Session Tool (Tavern Screen):** `GET /api/lore/export?notes=0` on its local server, saved as a `.json` file.
- **MLLM-Texttale:** `python scripts/lore.py export-canon artheria -o artheria.lore.json`
  or `python scripts/lore.py export-world data/worlds/<world> -o <world>.lore.json --no-gm-notes`.
- **Lore repo:** its own bundle export.

This repository is public, so only add files whose text you are happy to publish. Players can also import a bundle
on their own device in **Extras → Shared lore**; that copy stays in their browser and is not part of a backup.
