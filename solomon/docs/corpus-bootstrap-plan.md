<!-- Sourced 2026-07-26 by a 13-agent licence-gated sweep. Sizes/URLs/licences are as verified in that pass; -->
<!-- items marked `likely`/`unconfirmed` were NOT settled and must be re-checked before ingest. -->

# SOLOMON CORPUS BOOTSTRAP PLAN
**Target:** macOS, 8 GB RAM, SAFE_LOCAL, hash-keyed verify-once + monthly re-arm.
**Provenance note:** every size, URL and licence below is carried from the supplied verified pool. I did not re-fetch this pass. Items the pool marked `likely` or `unconfirmed` are labelled as such and must not be treated as settled.

---

## 1. TIER 1 — START HERE
**Total: ~15.2 GB on disk compressed.** Two items expand materially (see notes). Provision 40 GB before starting.

| # | Corpus | Artefact | Licence | Size |
|---|---|---|---|---|
| 1 | **Spec & standards bundle** — IETF RFCs (rsync `rsync://rsync.rfc-editor.org/rfcs-text-only/`), WHATWG (html/dom/fetch/url/streams/encoding/infra tarballs), ECMA-262+402, CPython 3.14 docs-text, Rust 1.97.1 docs, Go 1.26.5 src, Linux man-pages 6.15, OpenAPI Spec, NIST CODATA 2022 `allascii.txt` | rsync tree + .tar.gz/.tar.xz/.tar.bz2 + 1 ASCII file | IETF TLP 5.0 (verbatim only), CC BY 4.0, Ecma alt-notice (derivatives OK), PSF-2.0, MIT/Apache-2.0, BSD-3, mixed FOSS incl. copyleft (man-pages), Apache-2.0, US-gov PD | **627 MB** |
| 2 | **English Wikisource XML dump** | `enwikisource-latest-pages-articles.xml.bz2` (multistream + index recommended) | CC BY-SA 4.0 / GFDL (transcriptions); sources PD | **3.39 GB** |
| 3 | **Kaikki English wiktextract** | `kaikki.org-dictionary-English.jsonl.gz` | CC BY-SA 4.0 + GFDL **by inheritance** — kaikki publishes no licence of its own | **498 MB** (3.19 GB expanded) |
| 4 | **Open English WordNet 2025** | `english-wordnet-2025.xml.gz` | CC BY 4.0 | **11 MB** |
| 5 | **Stack Exchange trio** — english.stackexchange, unix.stackexchange, softwareengineering | `.7z` XML per site (archive.org) | CC BY-SA 2.5/3.0/4.0 by post date | **1.52 GB** |
| 6 | **Scripture core (multi-tradition)** — SuttaCentral bilara-data 917 MB, STEPBible-Data 685 MB, SARIT 170 MB, morphhb/OSHB 81 MB, Nestle1904 15 MB, SBLGNT 2.4 MB | git repos (JSON/TSV/TEI/OSIS/XML) | CC0; CC BY 4.0; CC BY-SA 3.0; PD+CC BY 4.0; mixed CC0/PD/CC BY-SA 4.0; CC BY 4.0 | **1.87 GB** |
| 7 | **Perseus canonical-greekLit + canonical-latinLit** | git repos, TEI/EpiDoc XML | CC BY-SA 4.0 | **1.14 GB** |
| 8 | **GovInfo US law** — `CFR/2024/CFR-2024.zip`, `FR/2024/FR-2024.zip`, `USCODE/2023`, `ECFR.zip` | .zip of USLM XML | US-gov public domain (17 U.S.C. §105) | **~600 MB** |
| 9 | **Economic ground truth** — World Bank WDI_CSV.zip 270 MB, BLS `time.series` (cu + ce) ~400 MB, SEC DERA quarterly 2021Q1–2026Q1 ~1.5 GB | .zip CSV / TSV flat files / .zip TSV | CC BY 4.0; US-gov PD; US-gov PD | **2.17 GB** |
| 10 | **FRUS (Foreign Relations of the United States)** | `git clone --depth 1` of `HistoryAtState/frus`, `volumes/` only | PD + CC0 1.0 | **3.34 GB** |

**Why each one, in a line:**
1. The normative text of the machines Solomon runs on — nothing else states what the protocols and languages actually *are*, rather than what someone says they are.
2. The only clean-licence bulk corpus of raw primary documents (treaties, constitutions, judgments, speeches, scripture editions) that forbids original writing by policy.
3. The only free lexicon that treats slang, profanity, register and internet coinage as first-class entries with attestations — already Lua-expanded, so no MediaWiki parser needed.
4. Sense structure and hypernymy at 11 MB; nothing else gives Solomon a graph of what words *mean* structurally.
5. Explained idiom and explained engineering, with the disagreement preserved as competing voted answers instead of resolved into one view.
6. Four independent religious traditions in their original languages with variant/versification apparatus intact — the contest is carried, not settled.
7. Greek and Latin primary text pinnable to Stephanus/Bekker citation, so a passage can be re-verified rather than paraphrased.
8. US federal law and regulation as promulgated, GPO-authenticated — and far smaller than anyone expects (whole CFR = one 188 MB zip).
9. The measured economic record upstream of FRED, plus filed corporate financials — the numbers before a vendor normalised them.
10. The declassified diplomatic paper record; no other corpus in the pool carries actual cables and NSC minutes under a clean licence.

---

## 2. TIER 2 — ADD WHEN THERE IS ROOM
Ordered by value-per-byte.

| Corpus | Size | Licence | Note |
|---|---|---|---|
| Sacred Books of the East, `format=DjVuTXT` only | **54 MB** | PD (1879–1910) | Best byte-for-byte item on the whole list; 50 volumes of multi-tradition scripture. Pull DjVuTXT only — the full IA item is 17.17 GB. |
| cppreference `html-book-20250209.tar.xz` | 6.65 MB | tooling GPL-3.0; **content CC BY-SA 3.0 asserted, NOT verified** (Cloudflare-blocked) | The only stand-in for the paywalled ISO C/C++ standards. |
| Controls Engineering in FRC (PDF) | 10 MB | CC BY-SA 4.0 text / BSD-3 code | Only permissive control-theory text found. |
| Styer, *The Physics of QM* (PDF) | 3.86 MB | CC BY-SA 4.0 | Author's own front matter says it is an unfinished draft. |
| Levy, *From Qubit to Qubit* (arXiv 2605.01585) | tens of MB | CC BY 4.0 (verified via OAI-PMH `<license>`) | Graduate QM; pin the version you harvested. |
| ROS 2 docs, **jazzy branch** | 39.1 MB | CC BY 4.0 | Take jazzy (LTS), not rolling. |
| OpenStax CC BY 4.0 shelf (Economics 2e, Macro 2e, Micro 2e, AP 2e, Intro to Business **1e**, Intro Business Statistics **1e**, Introductory Statistics **1e**, Statistics, Physics) | ~400 MB | CC BY 4.0 **per title, not per edition** | 2e/3e is *not* the rule — see §4. |
| Wikiquote (`enwikiquote-latest-pages-articles.xml.bz2` or ZIM 330 MB) | 212 MB | CC BY-SA 4.0 | Preserve the "Misattributed"/"Disputed" sections; do not flatten. |
| ConceptNet 5.7.0 | 498 MB | CC BY-SA 4.0 | Lowest-trust passing item; structural hints only, frozen 2019. |
| DevDocs ZIM, latest-of-each-topic (231 files) | 589 MB | **MIXED — per-file triage required** | Filenames have no tildes: `devdocs_en_<topic>_<YYYY-MM>.zim`. |
| UD v2.18 `ud-treebanks-v2.18.tgz` | 652 MB | **MIXED — delete every treebank whose LICENSE.txt contains NonCommercial or NoDerivatives (~65 of 444)** | |
| Tatoeba (sentences + links + tags; `sentences_CC0` for zero obligation) | ~700 MB | CC BY 2.0 FR / CC0 | Learner-authored, not natural speech. |
| ParlaMint 5.0, 2–3 countries (e.g. GB 520 MB) | <1 GB of 6.05 GB | CC BY 4.0 | ~2015–2022 only; contemporary politics, not history. |
| CAP per-volume, US Reports | ~1 GB (572 vols) | PD / CC0 (verified on HF mirror only) | Per-volume `.sha256` published. |
| All The Tropes ZIM 2020-06 | 1.96 GB | CC BY-SA 4.0/3.0 | The licence-clean TV Tropes fork. Frozen 2020; pull `Special:DataDump` for current. |
| Wikiversity `_nopic_` | 1.5 GB | CC BY-SA 4.0 / GFDL | |
| Chronicling America, 5 selected batches | ~2 GB of multi-TB | PD (rights *statement*, not a grant; unverified this pass) | `ocr_checksums.yaml` gives sha256 + byte size per batch. |
| Wikibooks `_nopic_` 2026-04 | 3.3 GB | CC BY-SA 4.0 / GFDL | Mostly abandoned stubs; never let it outrank a spec. |
| CourtListener cherry-pick (opinion-clusters 2.46 GB + citation-map 526 MB + citations 127 MB + FJC 280 MB + courts 81 KB) | 3.4 GB | Public Domain Mark | Bucket listing is broken — construct the dated URL. **Skip `opinions` (54.6 GB).** |
| Open Library `works` + `authors` | 4.79 GB | CC0 (contributions) + no-new-rights disclaimer | Skip `editions` (12.5 GB). |
| Gutenberg LCC-B ZIM (Philosophy/Psychology/Religion) | 6.37 GB | PD (US) | Strip the PG trademark header. |
| MusicBrainz `mbdump.tar.bz2` **only** | 7 GB | CC0 | `mbdump-derived/-edit/-editor/-stats/-cover-art` are CC BY-NC-SA — **do not take them**. |
| Sefaria, selective directories | filter down from 15 GB+ | **MIXED per text** — read each JSON's `license` field, drop `CC-BY-NC` | No repo-wide licence exists. |
| eBible corpus, **filtered** | ~20% of 808 MB | **MIXED** — keep only `Public Domain`, `by`, `by-sa` from `metadata/licences.tsv` | 1,072 of 1,335 translations (80%) fail the gate. |
| UK Hansard 1803–2005 | low single-digit GB | **Open Parliament Licence v3.0 — believed to pass, `likely` not `verified`** | OPL exclusion list names "Parliamentary Archives"; site banner says all rights reserved. Operator judgement call. |

---

## 3. TOO BIG / STREAMING-ONLY — AND WHAT TO TAKE INSTEAD

| Resource | Full size | Take instead |
|---|---|---|
| Google Books Ngrams 1-grams | **13.42 GB compressed** (all 24 shards, corrected — not 6.4 GB) | Stream-filter on ingest to a single frequency+first-attestation table keyed by word. **Never touch 2-grams (~230 GB) or higher.** |
| CIA CREST (4 parts) | ~568 GB | The **203 MB CSV metadata index** for CREST-1; fetch individual documents on demand. |
| AmericanStories | 340.4 GB (180 per-year tarballs) | One year `faro_<YYYY>.tar.gz` ≈ 1 GB, or one decade ≈ 4–10 GB. Pull the tarball directly; do not use `load_dataset`. |
| Caselaw Access Project (cleaned HF) | 38.1 GB | Per-volume `.zip` from `static.case.law` for the jurisdictions you need. |
| LoC-PD-Books | 27.76 GB / 136 shards | 5–20 Parquet shards (0.6–3.5 GB); each is a self-contained ~1,000-book unit. |
| Crystallography Open Database | 17.2–25 GB | Filtered `rsync://www.crystallography.net/cod-cif` subset. **The 25 MB `cod-rdf.nt.xz` is a 2014 dump — not a lightweight index.** |
| Gutenberg LCC-Q ZIM (Science) | 17.72 GB | Cherry-pick the specific pre-1929 physics texts you want; the ZIM is the second-largest single file in the pool. |
| Wikisource ZIM `nopic` | 11.82 GB | The 3.39 GB XML dump (Tier 1) — smaller footprint, same content, keeps the scan audit trail you lose in the ZIM anyway. |
| Wikipedia ZIM | 52.69 GB nopic / 123.98 GB maxi | `en_all_mini` 12.53 GB, or skip entirely — Wikipedia's notability rules exclude precisely the contested material the operator asked for. |
| Project Gutenberg full mirror | **1.07 TB** (3.4 M files); all `.txt` = 63 GB; UTF-8 `-0.txt` = 28.5 GB | Never bare-rsync. Use `harvest?filetypes[]=txt`, or cherry-pick: #5402 Grose 1811, #10681 Roget, #29765 Webster's Unabridged, #673 — under 5 MB each and the highest value-per-byte items anywhere in the pool. |
| NARA catalog descriptions export | 187 GB | `zip/nac_export_authorities_2026-03-12.zip` — **48 MB**. |
| Chronicling America (full) | multi-TB | 5 batches, ~2 GB. |
| Stack Overflow itself | Posts 23 GB + PostHistory 37.7 GB | The smaller technical sites (Tier 1/2). |
| CERN Open Data | petabytes | Educational/derived samples and NanoAOD only — and note it is binary event data needing ROOT/CMSSW, so it will not feed a text corpus at all. |
| HathiTrust Extracted Features | 4 TB | Nothing. Licence passes (CC BY 4.0) but it is a **bag-of-words with no word order** — you cannot retrieve or verify a quotation from it. Do not propose it again on the strength of its licence. |
| Sefaria (whole) | 15 GB+ | Selective directories with per-file licence filtering. |

---

## 4. FAILS THE LICENCE GATE — DO NOT INGEST

| Resource | Why it fails | Best legal substitute |
|---|---|---|
| **arXiv bulk S3 full text** (~9.2 TB) | Default "arXiv perpetual non-exclusive licence" grants distribution to *arXiv*, not you; ToU forbids serving e-prints from your servers | Harvest only records whose OAI-PMH `<license>` is CC BY 4.0 / CC BY-SA 4.0 / CC0 via `oaipmh.arxiv.org` (metadata harvest is CC0 and *is* bulk; full text is per-paper) |
| **OpenStax University Physics / College Physics / Chemistry / Astronomy / Calculus / Accounting / Finance / Business Law / Business Ethics; and ALL 2e & 3e statistics/business editions** | CC BY-**NC**-SA 4.0 | `osbooks-physics` (the one CC BY 4.0 physical-science title, 57 MB) and the CC BY 4.0 titles listed in Tier 2. **There is no CC BY OpenStax accounting, finance or business-law text — that gap is real.** |
| **MIT OpenCourseWare, LibreTexts** | CC BY-NC-SA; also no bulk artefact | Nothing equivalent. Wikibooks/Wikiversity at much lower quality. |
| **NIST Standard Reference Data** (Chemistry WebBook, Atomic Spectra, JANAF) | Copyrighted under the Standard Reference Data Act; notice explicitly forbids storage in a retrieval system | NIST CODATA constants (Tier 1) — a *different* NIST product with an unrestricted royalty-free grant. "NIST = public domain" is false as a blanket rule. |
| **Feynman Lectures** | Caltech copyright, no licence, no artefact | Styer + Levy (Tier 2) |
| **ISO/IEC C & C++ standards, POSIX/SUS, cplusplus/draft** | Paywalled; the public C++ working-draft repo has **no LICENSE at all** (worse than restrictive — nothing to rely on) | cppreference offline archive (Tier 2), with its content licence flagged unverified |
| **W3C Recommendations (CSS, WCAG, SVG, ARIA)** | W3C Document License 2023 grants copy+distribute but **no right to create derivatives**; also no bulk archive | WHATWG (Tier 1) for HTML/DOM/Fetch/URL — more current *and* cleanly CC BY 4.0. **CSS and WCAG have no permissive equivalent.** Verbatim local storage + verbatim quotation is licensed; rewording is not. |
| **The Stack v2 / StarCoder2** | Licence field literally `other`; gated; bulk needs a separate Software Heritage/INRIA agreement; includes *unlicensed* (= all-rights-reserved) files | Nothing at that scale. Use the specs (Tier 1) plus per-repo permissive sources you vet yourself. |
| **Founders Online** | CC BY-**NC** (the UVA Press editorial apparatus binds the dataset); metadata-only anyway | Wikisource — Federalist Papers, Farewell Address, Jefferson correspondence, all CC BY-SA from PD print editions |
| **Old Bailey Online** (315 MB, perfect size, painful loss) | CC BY-NC 4.0 | None. Non-elite pre-20th-century voices are a genuine hole. |
| **UN Treaty Series** | UN asserts compilation copyright, written permission required; no bulk artefact | Wikisource's selection of UNTS texts |
| **Avalon Project** | Only `© 2008 Lillian Goldman Law Library`, no licence; no bulk artefact | Wikisource (most Avalon holdings are PD gov documents) |
| **FRED / ALFRED** | Third-party copyright on many series; **no bulk artefact exists at all** | Go upstream: BLS + Census + SEC (all Tier 1/2, all PD) |
| **IMF (IFS, WEO, BOP, GFS)** | Terms prohibit automated bulk download *and* prohibit use for training LLMs without permission | World Bank WDI (CC BY 4.0, Tier 1) |
| **Pile of Law** | CC BY-NC-SA 4.0 + mixed constituent licences | CourtListener bulk (PDM) + CAP (PD/CC0) |
| **OECD Data Explorer, Google Patents Public Data** | Licences probably fine (OECD unverified — 403) but **no bulk artefact**: SDMX API and BigQuery only | Eurostat bulk TSV (verified real files) and BLS/Census |
| **USPTO patent bulk** | Licence passes (PD) but `bulkdata.uspto.gov` no longer resolves at all; the replacement API requires an ID.me-verified account. PatentsView S3 returns 403. | Nothing clean. Patents are a gap. |
| **EUR-Lex data dump** | Licence fine (2011/833/EU) but behind mandatory EU Login; nothing about the artefact could be verified | GovInfo for US law; no EU equivalent obtainable unattended |
| **IMDb datasets** | "personal and non-commercial use" | Wikidata (CC0) for entities — *flagged as an unverified pointer, not verified in this pool* — plus Wikiquote for the actual lines |
| **OPUS OpenSubtitles** | **No licence stated at all**; OPUS manages risk by DMCA takedown, i.e. it redistributes unlicensed derivative works of copyrighted screenplays. Both "scraped-without-licence" and "unclear". | **None.** See gaps. |
| **TV Tropes** | CC BY-NC-SA since July 2012; no dump | All The Tropes (Tier 2) — the licence-clean pre-2012 fork |
| **Green's Dictionary of Slang** | Proprietary, subscription, no artefact | Grose 1811 (Gutenberg #5402) + Wiktionary slang tags + english.stackexchange. Pre-1900 only; modern slang unserved. |
| **COCA** | Paid proprietary licence requiring a signed agreement (commercial tier exists at $795–$1,395 — so it is *not* research-only, it is simply not free); and 5% removed for copyright even when bought | Google Ngrams — books only, weaker, not equivalent |
| **Stanford Encyclopedia of Philosophy** | Authors grant Stanford an *exclusive* licence; distribution capped at closed groups ≤30 | Gutenberg LCC-B for the primary philosophical works themselves |
| **GRETIL** | Every file header: "FOR REFERENCE PURPOSES ONLY! COPYRIGHT AND TERMS OF USAGE AS FOR SOURCE FILE"; no corpus-wide licence, `/copyright.htm` 404s | SARIT (CC BY-SA 3.0, Tier 1) + Sacred Books of the East vols 1/8/15/25/32/34/38/41–44/46/48 |
| **sacred-texts.com** | Licence page unreadable behind Cloudflare; secondary reports describe NC + asserted compilation copyright over PD material | Gutenberg LCC-B, Wikisource, SBE IA item |
| **Tanzil Quran** | Says "CC BY 3.0" then adds "CHANGING IT IS NOT ALLOWED" — a no-derivatives condition CC BY does not contain. **Self-contradictory; operator judgement.** | Verbatim-only storage may be operationally fine, but any normalisation/diacritic-stripping is arguably a derivative. Flag before ingest. |
| **Kanripo (premodern Chinese canon)** | **Licence entirely unconfirmed** — no LICENSE file, null GitHub field, no rights statement in the files. Third-party description ≠ grant. CBETA subset has separate historically-NC terms. | None. East Asian canon is a hole (see gaps). |

**Also filter, don't skip:** Sefaria (drop CC-BY-NC texts), eBible (drop 80%), UD (drop ~65 treebanks), MusicBrainz (core dump only), DevDocs ZIM (per-file), Linux man-pages (redistributable but largely **copyleft**, not permissive — triage by SPDX header if permissive-only matters).

---

## 5. COVERAGE GAPS — WHAT CANNOT BE SOURCED CLEANLY

Blunt list. Do not let Solomon answer confidently in these areas from this corpus.

1. **Contemporary spoken English, slang, and register — the largest hole.** OpenSubtitles is unlicensed scraped material. COCA is paid proprietary. Green's is subscription. There is **no clean corpus of naturalistic contemporary conversational English at volume.** What you get instead is four partial proxies, none adequate: Wiktionary slang tags (excludes anything not attested in print three times over a year — i.e. structurally excludes new spoken slang), english.stackexchange (only idioms someone found *puzzling*), Wikiquote (memorable lines, not ordinary speech), Gutenberg (pre-1929 vernacular). **Accept the gap. Do not substitute Google Ngrams and call it equivalent — Ngrams is books only, zero speech, zero internet.**

2. **Pop culture and media reference.** IMDb is non-commercial. TV Tropes is non-commercial. All The Tropes is a fan wiki with wild rigour variance, Western/anime skew, images not covered by its own licence, and a ZIM frozen at 2020. Anything post-2020 in film/TV/games/music beyond MusicBrainz entities is unserved.

3. **Anything after early-to-mid 2024.** Stack Exchange stopped publishing to archive.org in April 2024 (confirmed by mtime on every file). Everything else here is a dated snapshot. Solomon must carry fetch-date with every citation or it will confidently quote removed or superseded text — this is acute for WHATWG "living" standards, which change daily and have no versioned snapshots.

4. **Medicine, clinical guidance, nutrition.** The pool contains **nothing**. Not a thin domain — an empty one. The operator explicitly named nutrition as a contested field; it is not covered at all.

5. **Modern peer-reviewed science full text.** arXiv's permissive slice is a minority of an unquantified size, and it is preprints. No journal literature. No chemistry reference data (NIST SRD is copyrighted). No ISO/IEC standards, no C/C++ normative text, no CSS/WCAG under a derivative-permitting licence.

6. **Non-Western and non-Anglophone primary record.** FRUS gives the US side of every Cold War dispute; Soviet, Chinese and Iranian counterpart archives are unavailable under any permissive licence. The East Asian canon (Kanripo) has no confirmable licence. Sanskrit is served only by SARIT (~250 texts) because GRETIL is unlicensable. Every one of the big corpora here — Wikisource, Gutenberg, Stack Exchange, LoC — is Anglophone by construction.

7. **Non-elite historical voices.** Old Bailey Online is the single best source and it is CC BY-NC. Chronicling America partially compensates but with severe OCR degradation and digitisation-selection bias.

8. **Accounting, finance, business law pedagogy.** No CC BY OpenStax title exists in any of the three.

9. **Patents.** Licence passes, acquisition does not: the USPTO bulk host is gone, the replacement requires ID.me identity verification, and PatentsView S3 returns 403.

10. **EU law.** Behind EU Login; not obtainable unattended.

---

## 6. BIAS LEDGER — CARRY THESE ALONGSIDE EVERY TIER 1 CITATION

| Tier 1 corpus | One-line bias Solomon must state when citing it |
|---|---|
| **1. Specs bundle** | Vendor-consensus engineering records: TC39 is browser-vendor-dominated, WHATWG is governed by four browser makers and has no stable version points, Go and Python document a single implementation as if it were the language, and RFCs put Standards Track, Experimental, Historic and April-1st joke documents in one flat directory — **status must be read from the header or the corpus will cite a joke as a standard.** CODATA is the one item with no identified editorial bias. |
| **2. English Wikisource** | Inclusion is governed by US copyright, not importance — dense before 1929, near-empty after, exactly inverting the era most likely to be contested; Anglophone/US-UK state documents dominate and non-Western sources appear only in translation, which is itself an editorial act; volunteer proofreading quality does not survive into the XML. |
| **3. Kaikki / Wiktionary** | Editor-consensus lexicography whose Criteria For Inclusion require three durably-archived citations over a year, systematically **under**-covering new and spoken-only slang and **over**-covering literary and Usenet-era coinage; a missing field means "not extracted", never "not in Wiktionary". |
| **4. Open English WordNet** | 1980s–90s American-English editorial core: thin on slang, profanity and non-US regional usage, over-fine sense granularity, and **it encodes no frequency at all** — it cannot tell you which sense is common. |
| **5. Stack Exchange** | A **moderated** record with survivorship bias: "opinion-based" and "too broad" questions are deleted without trace, score rewards early and popular answers rather than correct ones, the accepted answer is frequently the stalest, and the whole corpus is frozen at April 2024. |
| **6. Scripture core** | Each component is one tradition's reading: bilara-data is Early-Buddhist-Texts-scoped with one monastic lineage's English; STEPBible is an evangelical Protestant institute (its own "no doctrinal bias" claim is an intention, not a verified property); OSHB is a single manuscript (Leningrad Codex) including its scribal errors and silently disagrees with the LXX and the Dead Sea Scrolls; SBLGNT is one editor's eclectic Alexandrian-leaning judgement against the Byzantine tradition; SARIT reproduces critical editions privileging a Brahmanical northern recension. **The variant/versification/apparatus layers are the least biased material and should be surfaced, not flattened.** |
| **7. Perseus** | The bundled English translations are Victorian/Edwardian public-domain (Jowett, Perrin) carrying period euphemism on sexuality and slavery; the canon is elite, male, Athenian/Roman and literary, with epigraphy, papyri and non-elite record absent; and the ancient historians are participants with agendas, not neutral witnesses. |
| **8. GovInfo** | The US federal government's account of its own acts: no state law, no case law, no dissent, no correction of a claim later shown false. The CFR annual edition has **staggered revision dates by title**, so "the CFR as of a date" is not one coherent document; the eCFR is current but explicitly unofficial. |
| **9. Economic data** | **The methodology is the editorial decision.** BLS headline unemployment (U-3) excludes discouraged workers who appear only in U-4/U-5/U-6; CPI uses owners' equivalent rent for ~a quarter of the basket, hedonic adjustment, and geometric-mean substitution — each defensible, each moving the headline. World Bank WDI does not measure anything: it harmonises member-state statistics and silently back-revises values between releases (pin v129). SEC facts are management-prepared and filer-tagged; the same economic fact appears under different XBRL concepts across companies. |
| **10. FRUS** | A named state perspective under two filters — the Office of the Historian selects what constitutes "the record", and originating agencies (CIA, DoD, NSC) redact before publication; FRUS has been publicly criticised for omitting covert action (the 1952–54 Iran volume, later re-issued). **No Soviet, Chinese or Iranian counterpart exists in this corpus, so the asymmetry must be stated at retrieval time, not just noted here.** |

---

## 7. ORDER OF ACQUISITION AND DISK BUDGET

**Disk budget**
- Tier 1: **15.2 GB** compressed on disk. Add ~3 GB if you keep the kaikki JSONL expanded, and 15–20 GB if you ever fully extract the Wikisource XML (use the multistream index instead and don't).
- Tier 2 in full: **~+25 GB** → running total ~40 GB.
- Working headroom for verification, indexes and hashes: **+20 GB**.
- **Provision 100 GB.** Anything in §3 goes on an external disk or not at all.
- RAM note: nothing here needs to fit in 8 GB. ZIM files are memory-mapped and read lazily; the JSONL and Ngrams files must be **streamed line-by-line and filtered on ingest**, never loaded.

**Acquisition order** — cheapest and most load-bearing first, so Solomon is useful after wave 1 and each wave is independently verifiable.

**Wave 0 (minutes, ~700 MB) — the deterministic spine.**
CODATA constants → Open English WordNet → ECMA-262/402 → OpenAPI → Linux man-pages → Python docs → Rust docs → Go source → WHATWG set → RFC rsync. These are small, checksummable, and give Solomon a factual floor before anything ambiguous lands. Record the fetch date on WHATWG at ingest.

**Wave 1 (~2.4 GB) — language and reasoning about language.**
Kaikki English JSONL → Stack Exchange trio → Wikiquote (cheap, pull it now rather than in Tier 2). This is what lets Solomon parse the operator, not just answer him.

**Wave 2 (~3.4 GB) — the primary-document spine.**
Wikisource XML multistream + index. Single largest interpretive payoff per byte. Do it as one job; it is one file.

**Wave 3 (~3.0 GB) — contested traditions.**
Scripture core (all six repos) → Perseus (both repos) → Sacred Books of the East DjVuTXT (54 MB, promote from Tier 2, take it here). Ingest with the tradition and edition recorded per file, or the whole point is lost.

**Wave 4 (~2.8 GB) — law and numbers.**
GovInfo CFR/FR/USCODE/eCFR → World Bank WDI → BLS cu + ce → SEC DERA 5-year slice. Declare a User-Agent with a contact email for SEC and BLS or you will get 403s.

**Wave 5 (~3.3 GB) — the archival record.**
FRUS `--depth 1`, `volumes/` only. Last in Tier 1 because it is the single biggest item and the most editorially loaded; do not bootstrap it before the corpora that can contextualise it.

**Wave 6 — Tier 2, by value-per-byte order as listed in §2**, stopping wherever disk runs out. Run the **licence filters before ingest, not after**: Sefaria per-JSON `license`, eBible `licences.tsv`, UD LICENSE.txt scan, MusicBrainz core-only, DevDocs per-file. A filter run after ingest means non-permissive data was on disk, which is precisely the thing the operator said must not happen.

**Verification hooks to wire once, at wave 0**
- Checksums exist and should be enforced where published: RFC (rsync), man-pages, Wikimedia `md5sums`/`sha1sums`, CAP per-volume `.sha256`, Chronicling America `ocr_checksums.yaml`, MusicBrainz `.asc` GPG signatures, UD MD5 `e9bfd544a48eac63ea3bb41e80c78813`, arXiv per-version `<license>` pinning.
- Store **fetch date + source URL + licence string + required attribution text** as first-class fields per document. Three Tier 1 items impose binding attribution: Stack Exchange (site + post link + each author), Perseus/Wikisource/Wikibooks (CC BY-SA share-alike propagates to derivatives), OPL/Hansard if taken ("Contains Parliamentary information licensed under the Open Parliament Licence v3.0").
- Mark IETF, W3C and Tanzil documents **verbatim-only** in the store, so any rewriting path refuses on them.

---

## 8. V2 SAVANT + REASONING FIELDS (added to close the presence-gate gap)

`contracts/knowledge-fields.json` marks `world-history`, `philosophy`, `engine-codegen`, `engine-titan`,
`engine-fabrication` and `encyclopedia` **required**, but the Tier-1 manifest above never provisioned them, so
`knowledgeStatus()` could never reach `PRESENT` even after a full download. These sources close that gap so
**one** provisioning run covers the whole required contract. Each was licence-verified against its **own**
rights page in a 2026-08 pass (URL in the "Verified via" column); Gutenberg items use the `cache/epub/<id>/pg<id>.txt`
plain-text URL (the extractor keys on the `.txt` extension).

| Field | Source | Licence | Verified via | Size |
|---|---|---|---|---|
| **philosophy** | First1KGreek `github.com/OpenGreekAndLatin/First1KGreek` (git, TEI Greek) | CC-BY-SA-4.0 | `raw.githubusercontent.com/OpenGreekAndLatin/First1KGreek/master/license.md` | ~950 MB |
| **engine-codegen** | google/eng-practices; OWASP/CheatSheetSeries; heroku/12factor (git) | CC-BY-3.0; CC-BY-SA-4.0; MIT | each repo's `LICENSE`/`LICENSE.md` | ~48 MB |
| **engine-titan** | Blender manual (`projects.blender.org/blender/blender-manual`, reST); godotengine/godot-docs; KhronosGroup/glTF | CC-BY-SA-4.0; CC-BY-3.0; CC-BY-4.0 | each repo's `LICENSE`/`LICENSE.txt`/`LICENSE.adoc` | ~2.1 GB |
| **engine-fabrication** | Vitruvius *Ten Books* (Gutenberg #20239); Palladio *Four Books* (archive.org `gri_33125011569684`) | PD (US) | `gutenberg.org/ebooks/20239`; `archive.org/details/gri_33125011569684` | ~2 MB |
| **encyclopedia** | Simple English Wikipedia dump (`simplewiki-latest-pages-articles.xml.bz2`) | CC-BY-SA-4.0 / GFDL | `dumps.wikimedia.org/legal.html` | ~338 MB |
| **world-history** | Herodotus *Histories* v.1 (Gutenberg #2707); Sacred Books of the East I — Upanishads (archive.org, PD 1879) | PD (US) | `gutenberg.org/ebooks/2707`; `archive.org/details/in.ernet.dli.2015.283701` | ~2 MB |

**Documented gaps (do not paper over):**
- **world-history** — the *non-Western ORIGINAL-language* record (Classical Chinese Twenty-Four Histories,
  Persian, Nahuatl, Sanskrit originals) is **unlicensable** (§4/§5.6: Kanripo has no licence, GRETIL is
  reference-only). The sources above seed the field with the clean **PD-translation** layer only.
- **philosophy** — First1KGreek is original Greek; a clean bulk artefact of English-prose Western philosophy
  does not exist (Standard Ebooks' bulk zips are Patrons-gated; Gutenberg has no philosophy-scoped bulk pull).
- **engine-fabrication** — Vitruvius + Palladio are the PD architecture canon; NIST/NTSB/CSB engineering
  **failure-study** bulk artefacts have no clean single download (NTSB moved to the CAROL search app), so the
  failure-post-mortem layer is a gap.