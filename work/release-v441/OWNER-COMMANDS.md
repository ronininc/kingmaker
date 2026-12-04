# v4.4.1 — owner upload commands (Mac)

Run from the folder where you unzipped the release set (the folder containing
`kingmaker-manifest.json`, `RELEASE-NOTES.md` and this file). Upload-first
discipline: the release is created as a **draft**, every asset goes up, and
only then is it published — the site's "latest release" download route never
points at a half-filled release.

## 0. (download the set zip first — link supplied by Muse — then:)

```sh
cd ~/Downloads && unzip -o kingmaker-v441-set.zip && cd release-v441
```

## 1. Create the v4.4.1 release as a draft, with the notes

```sh
gh release create v4.4.1 --repo ronininc/kingmaker --draft --title "Kingmaker v4.4.1" --notes-file RELEASE-NOTES.md
```

## 2. Upload the four release-parts files

```sh
gh release upload v4.4.1 --repo ronininc/kingmaker kingmaker-payload.tar.part-aa PARTS-SHA256SUMS.txt SHA256SUMS-4.4.1.txt kingmaker-manifest.json
```

## 3. Re-upload the Launcher 0.3.2 assets from your Downloads

So the newest release keeps serving the Launcher downloads (the site route
reads the latest published release):

```sh
gh release upload v4.4.1 --repo ronininc/kingmaker ~/Downloads/Ronin-Launcher-0.3.2.dmg ~/Downloads/Ronin-Launcher-0.3.2_amd64.AppImage
```

Expected hashes, if you want to check before uploading:

- `Ronin-Launcher-0.3.2.dmg` — `7b1b24d18eb4f3c20d9af48a6ddb9df13aa6679a0f1453436755cfcba8e22f16`
- `Ronin-Launcher-0.3.2_amd64.AppImage` — `cc8a17c6cd70d7343ffcb999d670a8d167bdc7330c11787643c501fbeb0ca9fa`
- `kingmaker-payload.tar.part-aa` — `c553e9a41e6940e18d6adf934b4745891b0f489b38a8f470a220818dccbe7e2a`

## 4. Publish, then list the final asset set

```sh
gh release edit v4.4.1 --repo ronininc/kingmaker --draft=false
gh release view v4.4.1 --repo ronininc/kingmaker --json assets --jq '.assets[].name'
```

The listing should show exactly six assets: `kingmaker-manifest.json`,
`kingmaker-payload.tar.part-aa`, `PARTS-SHA256SUMS.txt`,
`SHA256SUMS-4.4.1.txt`, `Ronin-Launcher-0.3.2.dmg`,
`Ronin-Launcher-0.3.2_amd64.AppImage`.
