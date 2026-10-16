-- READ ONLY. Run after onboarding_mood is created and before mood DML.
SELECT COUNT(*) AS existing_moods FROM `onboarding_mood`;
SELECT mood_code, sort_order FROM `onboarding_mood` ORDER BY sort_order;
