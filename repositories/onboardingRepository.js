const pool = require('../config/db');

const queryOptions = sql => ({ sql, timezone: 'Z', supportBigNumbers: true, bigNumberStrings: true });
const execute = (db, sql, values = []) => db.execute(queryOptions(sql), values);
const insertPairs = async (db, table, valueColumns, rows) => {
  if (!rows.length) return;
  const tuple = `(${valueColumns.map(() => '?').join(', ')})`;
  const values = rows.flatMap(row => row);
  await execute(db, `INSERT INTO \`${table}\` (${valueColumns.map(column => `\`${column}\``).join(', ')}) VALUES ${rows.map(() => tuple).join(', ')}`, values);
};
// Genres hidden from onboarding (genre.is_onboarding_visible = 0) are used only for classification.
// Without that column (migration not applied yet) every genre is offered, as before.
const VISIBLE_GENRE_CONDITION = 'is_onboarding_visible = 1';
const withoutMissingColumn = async (run, fallback) => {
  try {
    return await run();
  } catch (error) {
    if (error?.code !== 'ER_BAD_FIELD_ERROR') throw error;
    return fallback();
  }
};

const referenceError = () => Object.assign(new Error('Unknown or unavailable onboarding option.'), {
  status: 400,
  code: 'UNKNOWN_REFERENCE_ID',
});

const createOnboardingRepository = (dbPool = pool) => {
  const getRecommendationPreferences = async userId => {
    const [profiles] = await execute(dbPool,
      `SELECT onboarding_status FROM user_onboarding_profile WHERE user_id = ? LIMIT 1`, [userId]);
    if (profiles[0]?.onboarding_status !== 'COMPLETED') {
      return { genreIds: [], ottIds: [], moodCodes: [] };
    }
    const [genres, otts, moods] = await Promise.all([
      execute(dbPool, 'SELECT genre_id FROM user_preferred_genre WHERE user_id = ? ORDER BY genre_id', [userId]),
      execute(dbPool, 'SELECT ott_id FROM user_preferred_ott WHERE user_id = ? ORDER BY ott_id', [userId]),
      execute(dbPool, 'SELECT mood_code FROM user_preferred_mood WHERE user_id = ? ORDER BY mood_code', [userId]),
    ]);
    return {
      genreIds: genres[0].map(row => String(row.genre_id)),
      ottIds: otts[0].map(row => String(row.ott_id)),
      moodCodes: moods[0].map(row => row.mood_code),
    };
  };

  const getOnboarding = async userId => {
    const [profiles] = await execute(dbPool,
      `SELECT onboarding_status, preferred_content_type, completed_at
       FROM user_onboarding_profile WHERE user_id = ? LIMIT 1`, [userId]);
    const profile = profiles[0];
    if (!profile) return null;
    if (profile.onboarding_status === 'LEGACY_SKIPPED') {
      return { status: 'LEGACY_SKIPPED', preferences: null };
    }

    const [genres, contents, moods, otts] = await Promise.all([
      execute(dbPool, 'SELECT genre_id FROM user_preferred_genre WHERE user_id = ? ORDER BY genre_id', [userId]),
      execute(dbPool, 'SELECT content_id FROM user_interested_content WHERE user_id = ? ORDER BY content_id', [userId]),
      execute(dbPool, 'SELECT mood_code FROM user_preferred_mood WHERE user_id = ? ORDER BY mood_code', [userId]),
      execute(dbPool, 'SELECT ott_id FROM user_preferred_ott WHERE user_id = ? ORDER BY ott_id', [userId]),
    ]);
    return {
      status: 'COMPLETED',
      completedAt: profile.completed_at,
      preferences: {
        preferredContentType: profile.preferred_content_type,
        interestedContentIds: contents[0].map(row => String(row.content_id)),
        genreIds: genres[0].map(row => String(row.genre_id)),
        moodCodes: moods[0].map(row => row.mood_code),
        ottIds: otts[0].map(row => String(row.ott_id)),
      },
    };
  };

  // contentIds: a ranked list (already filtered by contentType) to page through instead of the DB
  // popularity order; used for the curated list when there is no search query.
  const getOptions = async ({ contentQuery = '', contentType = null, page = 0, size = 20, contentIds = null } = {}) => {
    const contentWhere = ['deleted_at IS NULL'];
    const contentParams = [];
    if (contentQuery) {
      contentWhere.push('title LIKE ?');
      contentParams.push(`%${contentQuery}%`);
    }
    if (contentType) {
      contentWhere.push('content_type = ?');
      contentParams.push(contentType);
    }
    const whereSql = contentWhere.join(' AND ');
    const offset = page * size;
    const pageIds = contentIds ? contentIds.slice(offset, offset + size) : null;
    const contentQueries = contentIds
      ? [
        pageIds.length
          ? execute(dbPool,
            `SELECT content_id, title, content_type, release_year, poster_url
             FROM content WHERE deleted_at IS NULL AND content_id IN (${pageIds.map(() => '?').join(', ')})
             ORDER BY FIELD(content_id, ${pageIds.map(() => '?').join(', ')})`,
            [...pageIds, ...pageIds])
          : Promise.resolve([[]]),
        Promise.resolve([[{ totalElements: contentIds.length }]]),
      ]
      : [
        execute(dbPool,
          `SELECT content_id, title, content_type, release_year, poster_url
           FROM content WHERE ${whereSql} ORDER BY popularity DESC, content_id DESC LIMIT ? OFFSET ?`,
          [...contentParams, size, offset]),
        execute(dbPool, `SELECT COUNT(*) AS totalElements FROM content WHERE ${whereSql}`, contentParams),
      ];
    const [genres, moods, ottProviders, contents, contentCounts] = await Promise.all([
      withoutMissingColumn(
        () => execute(dbPool, `SELECT genre_id, genre_name FROM genre WHERE ${VISIBLE_GENRE_CONDITION} ORDER BY genre_name, genre_id`),
        () => execute(dbPool, 'SELECT genre_id, genre_name FROM genre ORDER BY genre_name, genre_id'),
      ),
      execute(dbPool, 'SELECT mood_code, display_name FROM onboarding_mood WHERE is_active = TRUE ORDER BY sort_order'),
      execute(dbPool, 'SELECT ott_id, ott_name FROM ott_provider ORDER BY ott_name, ott_id'),
      ...contentQueries,
    ]);
    const totalElements = Number(contentCounts[0][0]?.totalElements || 0);
    return {
      genres: genres[0],
      moods: moods[0],
      ottProviders: ottProviders[0],
      interestedContents: {
        contents: contents[0], page, size, totalElements,
        totalPages: Math.ceil(totalElements / size),
        hasNext: offset + contents[0].length < totalElements,
      },
    };
  };

  const validateReferences = async (connection, preferences) => {
    const checks = [
      ['content_id', 'content', preferences.interestedContentIds, 'deleted_at IS NULL'],
      // A hidden genre id is rejected like an unknown one (400). Saved preferences are not touched.
      ['genre_id', 'genre', preferences.genreIds, VISIBLE_GENRE_CONDITION],
      ['ott_id', 'ott_provider', preferences.ottIds, null],
      ['mood_code', 'onboarding_mood', preferences.moodCodes, 'is_active = TRUE'],
    ];
    for (const [column, table, expected, condition] of checks) {
      const placeholders = expected.map(() => '?').join(', ');
      const filter = condition ? ` AND ${condition}` : '';
      const lock = table === 'content' ? ' FOR UPDATE' : '';
      const select = (where) => execute(connection,
        `SELECT \`${column}\` AS selected_id FROM \`${table}\` WHERE \`${column}\` IN (${placeholders})${where}${lock}`,
        expected);
      const [rows] = table === 'genre'
        ? await withoutMissingColumn(() => select(filter), () => select(''))
        : await select(filter);
      const found = new Set(rows.map(row => String(row.selected_id)));
      if (expected.some(value => !found.has(value))) throw referenceError();
    }
  };

  const replacePreferences = async (userId, preferences) => {
    const connection = await dbPool.getConnection();
    let began = false;
    try {
      await connection.beginTransaction();
      began = true;
      await validateReferences(connection, preferences);
      await execute(connection,
        `INSERT INTO user_onboarding_profile
          (user_id, preferred_content_type, onboarding_status, completed_at)
         VALUES (?, ?, 'COMPLETED', UTC_TIMESTAMP(3))
         ON DUPLICATE KEY UPDATE
          preferred_content_type = VALUES(preferred_content_type),
          onboarding_status = 'COMPLETED',
          completed_at = COALESCE(completed_at, UTC_TIMESTAMP(3)),
          updated_at = UTC_TIMESTAMP(3)`,
        [userId, preferences.preferredContentType]);

      await execute(connection, 'DELETE FROM user_preferred_genre WHERE user_id = ?', [userId]);
      await execute(connection, 'DELETE FROM user_interested_content WHERE user_id = ?', [userId]);
      await execute(connection, 'DELETE FROM user_preferred_mood WHERE user_id = ?', [userId]);
      await execute(connection, 'DELETE FROM user_preferred_ott WHERE user_id = ?', [userId]);
      await insertPairs(connection, 'user_preferred_genre', ['user_id', 'genre_id'], preferences.genreIds.map(id => [userId, id]));
      await insertPairs(connection, 'user_interested_content', ['user_id', 'content_id'], preferences.interestedContentIds.map(id => [userId, id]));
      await insertPairs(connection, 'user_preferred_mood', ['user_id', 'mood_code'], preferences.moodCodes.map(code => [userId, code]));
      await insertPairs(connection, 'user_preferred_ott', ['user_id', 'ott_id'], preferences.ottIds.map(id => [userId, id]));
      const [profiles] = await execute(connection,
        'SELECT completed_at FROM user_onboarding_profile WHERE user_id = ? LIMIT 1', [userId]);
      await connection.commit();
      began = false;
      return { status: 'COMPLETED', completedAt: profiles[0]?.completed_at ?? null, preferences };
    } catch (error) {
      if (began) await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  };

  return { getOnboarding, getOptions, getRecommendationPreferences, replacePreferences };
};

module.exports = { createOnboardingRepository };
