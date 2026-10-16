# Onboarding reference seed and content backfill plan

Status: proposal only. No database connection, SQL execution, or TMDB request was made.

## Current schema findings

`content` has `content_id`, `tmdb_id`, and `content_type` (`MOVIE`/`DRAMA`), but no raw TMDB genre IDs or genre text columns. `content_genre` and `content_ott` are empty per the supplied RDS counts. `content_ott` stores no region, availability kind, or observed time, so a TMDB provider backfill is only a point-in-time snapshot and can become stale. `services/ottProviders.js` does not map TMDB provider IDs to internal `ott_id`; it explicitly leaves that lookup disabled.

## Genre catalogue and proposed mappings

Canonical internal rows use the Android labels so onboarding `displayName` is stable. Source IDs are keyed by media type, TMDB genre ID, and internal genre ID because recommendation mappings can be one-to-many. Movie IDs in the proposal are Action 28, Romance 10749, Science Fiction 878, Comedy 35, Animation 16, Thriller 53, Horror 27, and Fantasy 14. TV Comedy 35 and Animation 16 map directly. Per the approved broad-recommendation policy, TV Action & Adventure 10759 maps to 액션; Sci-Fi & Fantasy 10765 maps to both SF and 판타지; Mystery 9648 and Crime 80 map to 스릴러. These are recommendation groupings, not exact taxonomy. TV has no mapping for Romance, Horror, or Superhero. 히어로 remains a product option with no TMDB genre mapping until a separately reviewed keyword/tag source exists. TMDB maintains separate official movie and TV genre catalog endpoints, so mappings remain media-type scoped ([movie genres](https://developer.themoviedb.org/reference/genre-movie-list), [TV genres](https://developer.themoviedb.org/reference/genre-tv-list)).

The mapping table proposal is `tmdb_genre_mapping(content_type, tmdb_genre_id, genre_id, source_name)`. Do not infer taxonomy from titles or silently map bundled categories.

## OTT catalogue

The nine canonical rows are Netflix/넷플릭스, TVING/티빙, Coupang Play/쿠팡플레이, Disney+/디즈니+, WATCHA/왓챠, Wavve/웨이브, Laftel/라프텔, Apple TV+/Apple TV, and Amazon Prime Video/아마존 프라임. `services/ottProviders.js` had no provider-ID mappings. A read-only catalog snapshot was fetched once per movie/TV endpoint on 2026-10-16 and saved outside the repository at `C:\Users\YESOL\litcut_backups\tmdb_kr_providers_20261016.json`. Direct catalog-name mappings in those responses: Netflix 8; TVING 1883; Coupang Play 1881; Disney Plus 337; Watcha 97; wavve 356; Apple TV 350; Amazon Prime Video 119. Netflix Standard with Ads 1796 is an alias candidate, left out pending product confirmation. Laftel had no matching provider name in either catalog and remains unmapped. Provider data is powered by JustWatch and requires attribution.

`GET /api/onboarding/options` currently returns all `ott_provider` rows; this means seeding canonical rows makes them selectable even before provider mapping is complete. If product requires only verified KR providers, the options query must be changed later to filter the mapping allowlist, with separate approval because the current task is preparation only.

## Seed order and rollback

1. Back up local `login_db` and run read-only schema/name/count preflight there first. Confirm the six onboarding tables and both mapping tables are absent, canonical-name/source-ID conflicts are understood, and the target is truly local. Do not use RDS for this first pass.
2. Apply the onboarding migration once. It creates `onboarding_mood` and inserts its 12 fixed mood rows. It also snapshots existing users as `LEGACY_SKIPPED`; schedule the cutoff with signups paused or record the exact cutoff. New users afterward have no profile row and resolve as `REQUIRED`.
3. Apply `proposed_add_tmdb_reference_mappings.sql` once. Its DDL auto-commits; if partially applied, stop and inspect rather than rerun.
4. Apply `proposed_seed_onboarding_reference_data.sql` in a reviewed transaction. It inserts canonical genres/providers idempotently by unique names and adds only absent TMDB genre mappings. Resolve every conflict result before commit. Populate OTT mapping rows only after reviewing a dated provider catalog snapshot.
5. Read-only validate option rows and mapping counts. Run the backfill in default dry-run mode and review its report. `--apply` needs separate approval. The local target (default) stays loopback-only and needs `--confirm-db-name login_db` with `--apply`; the deployment target needs `--target deployment --confirm-host <DB_HOST> --confirm-server <@@hostname> --confirm-db login_db`, and any value that differs from the environment or the connected server stops the run before content is read.

Rollback SQL is a guarded proposal, not an automatic recovery script. It deletes only listed source mappings and removes canonical rows only when no content, onboarding, or mapping references remain. Inspect affected rows and take a backup first. Never delete existing `content_genre`/`content_ott` links to force rollback.

## Content backfill feasibility and estimate

Since no genre source IDs are stored, each of 313 content rows needs one TMDB detail request to get genre IDs. To fill `content_ott` from current KR flatrate providers, each needs one additional watch-provider request: maximum 626 requests if all rows succeed and both data types are fetched. At a 250 ms minimum inter-request delay this is about 157 seconds of deliberate delay, plus network/server latency (budget at least 5–15 minutes; retries increase it). Without provider mapping rows the script skips provider calls and makes at most 313 detail requests; once a reviewed mapping exists it can make up to 626 requests. TMDB's official provider catalog endpoint supports a `watch_region` filter ([movie providers](https://developer.themoviedb.org/reference/watch-providers-movie-list)); provider IDs must come from current KR catalog results, not assumptions. 292 popularity-bearing rows do not reduce the required coverage if all 313 are in scope. The initial script should skip failed titles, record only internal content ID/TMDB ID/type and error class, preserve existing links, and use `INSERT IGNORE` after mapping resolution.

Because `content_ott` lacks region/freshness/type fields, do not use it as authoritative current availability without product approval. A future availability cache should include region, monetization type, observed time, and expiry. The script's default is dry-run; it performs no writes unless `--apply` is explicitly supplied.

## Android and API compatibility

Genre and OTT options continue to expose decimal-string internal IDs and display names. Android must translate selected labels by the returned `displayName` to `id`; never send TMDB IDs as `genreIds`/`ottIds`. The 12 mood codes remain supplied by the onboarding migration. Mapping IDs do not alter the Android request DTO.

## Source files

- `scripts/migrations/proposed_add_tmdb_reference_mappings.sql`
- `scripts/migrations/proposed_seed_onboarding_reference_data.sql`
- `scripts/migrations/proposed_rollback_onboarding_reference_data.sql`
- `scripts/backfill_tmdb_content_relations.cjs` (dry-run by default)
