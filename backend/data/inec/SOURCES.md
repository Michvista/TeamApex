# INEC polling unit data

`polling-units.csv.gz` lists every polling unit in Nigeria: `pu_code, state, lga, ward, name, lat, lng`.
Codes use INEC's `SS-LL-WW-PPP` format (state, LGA, ward/registration area, unit).

- Rows: 177,299 polling units in 8,839 wards, all with GPS. INEC's official figures are 176,846 units in 8,809 wards; the difference is likely recent additions or duplicate entries on the portal.
- Load it with `npm run import:inec -- --state Anambra` (or `--lga`, `--all`). The demo seed loads Nnewi South and Nnewi North.

## Where it comes from

1. **Names, codes and GPS:** scraped from INEC's Continuous Voter Registration portal (`cvr.inecnigeria.org/pu`), as published in the `inec_scraped/` folder of [kcemenike/find-my-polling-unit](https://github.com/kcemenike/find-my-polling-unit) (snapshot of December 2026). That project says the raw data "is public and free to use". It has no formal licence file, and it is run by a party supporter (its README promotes a party), so we use only the raw INEC data, never its derived content.
2. **Cross-check:** compared code-by-code with the independent IReV scrape in [Emeka-Onwuepe/Polling_Units_in_Nigeria](https://github.com/Emeka-Onwuepe/Polling_Units_in_Nigeria).
   - 176,480 codes match (99.5%). All 5,720 Anambra units match exactly.
   - 819 codes appear only in the CVR data, mostly in Delta LGAs 23 to 25, where the two sources number LGAs differently. Check those LGAs against INEC before using Delta.

The CVR portal numbers states with its own IDs (FCT is 15 there, but 37 in INEC codes). The file was converted to INEC state codes using the IReV codes.

## What is NOT in this data

INEC does not publish the following per ward or unit as open data, so the seed fills them with illustrative values. Load official figures before the pilot:

- registered voters, PVCs collected, past turnout: `PATCH /v1/admin/wards/:code`
- late-opening history, BVAS failures, flooding, insecurity: `POST /v1/admin/import/units`
- ward boundaries: the pilot wards' shapes come from GRID3 NGA Operational Wards v4.0 (CC BY-SA 4.0) in `backend/data/boundaries/nnewi-wards.geojson`; see `DATASHEET.md` for how they were matched. Other wards: `npm run import:boundaries` with the GRID3 file.

To refresh: take an updated public release or an export INEC has authorised (don't scrape INEC systems yourself, since the hackathon rules forbid accessing live electoral systems), rebuild the CSV, then re-run `import:inec`. The import updates names and locations and keeps everything else.
