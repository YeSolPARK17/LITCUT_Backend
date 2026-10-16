# Authorization API audit (implementation baseline)

Source review completed before implementation. No database was connected or changed.
Canonical schema: lowercase `user`, with user_id FKs on scene_record, overall_review,
episode_record, recommendation and user_content_status; episode emotions belong to
episode_record. No admin role/permission column or admin authorization service exists.

| Existing operation under /api | Classification | Finding / target policy |
|---|---|---|
| GET /home | AUTH_REQUIRED | query userId controlled identity; use req.user.id for home/recommendations |
| POST /contents | ADMIN_ONLY | unprotected arbitrary content insert; deny until server-side admin model exists |
| GET /contents | PUBLIC | public content search, filters, metadata |
| GET /contents/autocomplete | PUBLIC | public title suggestions |
| GET /emotions | PUBLIC | shared reference chips, not user emotions |
| GET /records/contents | AUTH_REQUIRED | Archive/counts/favorites/status; query userId controlled all subqueries |
| GET /contents/:contentId/records | OWNER_ONLY | combined personal record previews; query userId controlled owner |
| PUT /contents/:contentId/watch-status | AUTH_REQUIRED | body userId controlled write target |
| GET /contents/:contentId/user-state | AUTH_REQUIRED | query userId controlled favorite/status lookup |
| PUT /contents/:contentId/user-state | AUTH_REQUIRED | body userId controlled favorite write target |
| POST /contents/:contentId/scene-records | AUTH_REQUIRED | body userId controlled record owner |
| GET /contents/:contentId/scene-records | OWNER_ONLY | optional query userId; omission disclosed everyone's records |
| PATCH /scene-records/:sceneRecordId | OWNER_ONLY | record ID only in UPDATE |
| DELETE /scene-records/:sceneRecordId | OWNER_ONLY | record ID only in soft DELETE |
| POST /contents/:contentId/overall-reviews | AUTH_REQUIRED | body userId controlled record owner |
| GET /contents/:contentId/overall-reviews | OWNER_ONLY | optional query userId; omission disclosed everyone's reviews |
| PATCH /overall-reviews/:overallReviewId | OWNER_ONLY | record ID only in UPDATE |
| DELETE /overall-reviews/:overallReviewId | OWNER_ONLY | record ID only in soft DELETE |
| POST /contents/:contentId/episode-records | AUTH_REQUIRED | body userId controlled parent/emotion write |
| GET /contents/:contentId/episode-records | OWNER_ONLY | optional query userId; omission disclosed everyone's records/emotions |
| PATCH /episode-records/:episodeRecordId | OWNER_ONLY | parent UPDATE and child emotion replacement had no owner condition |
| DELETE /episode-records/:episodeRecordId | OWNER_ONLY | record ID only in soft DELETE |
| GET /contents/:contentType/:contentId/detail | PUBLIC | previously mixed personal records/state from query userId; split personal endpoint |
| GET /contents/:contentType/:contentId | PUBLIC | public TMDB details |
| GET /videos | PUBLIC | public TMDB/YouTube metadata |

Additional auth routes were inspected: phone/password verification, signup, nickname,
login, refresh and social credential/signup APIs are PUBLIC entry points with existing
proof/credential verification. GET /auth/me, POST /auth/logout, and all social/link
operations already require authenticated identity/session and ownership checks.
No HTTP recommendation route exists beyond personalized GET /home. Recommendation
algorithms/export scripts are offline tools and will not be modified. No API accepts
a userId in a route path; all relevant current identity inputs are query/body values.
System /health, /api-docs, /api-docs.json and landing redirects remain PUBLIC.

New planned owner reads: GET /scene-records/:id, /overall-reviews/:id,
/episode-records/:id. Personal detail: GET /contents/:contentType/:contentId/me.

Demo plan: /api/demo namespace, fixed server identity 1, explicit development-only
enablement and direct loopback connection with no forwarding headers. No production
fallback on ordinary /api routes. No request selects another demo user or admin role.

Android review: LitcutApi USER_ID falls back to 1 in Debug; home, Archive, content
details/state, scene/review lists/details/creation and watch status still send userId.
Bearer headers and refresh already exist. Local RecordRepository is partitioned by
authenticated user but has a shared demo fallback. Remove network userId selection;
select demo namespace only from an explicit Debug demo session; preserve theme/layout.
