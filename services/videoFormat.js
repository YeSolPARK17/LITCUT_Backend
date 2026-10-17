// One response shape for TMDB and YouTube videos (used by /api/videos and the detail page).

const TYPE_PRIORITY = {
  Trailer: 0,
  Teaser: 1,
  'Behind the Scenes': 2,
  Featurette: 3,
  Clip: 4,
};

const toVideoItem = ({ videoId, title, type = null, official = null, publishedAt = null, thumbnailUrl = null, channelTitle = null, source }) => ({
  videoId,
  title: title || '',
  type: type || null,
  official,
  publishedAt: publishedAt || null,
  thumbnailUrl: thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  url: `https://www.youtube.com/watch?v=${videoId}`,
  embedUrl: `https://www.youtube.com/embed/${videoId}`,
  channelTitle,
  source,
});

const fromTmdbVideo = (item) => toVideoItem({
  videoId: item.key,
  title: item.name,
  type: item.type,
  official: Boolean(item.official),
  publishedAt: item.published_at,
  source: 'TMDB',
});

const hasOfficialTitle = (video) => /공식|official/i.test(video.title || '');

const sortPreferredVideos = (a, b) => {
  const officialDiff = Number(Boolean(b.official)) - Number(Boolean(a.official));
  if (officialDiff !== 0) return officialDiff;

  const officialTitleDiff = Number(hasOfficialTitle(b)) - Number(hasOfficialTitle(a));
  if (officialTitleDiff !== 0) return officialTitleDiff;

  return (TYPE_PRIORITY[a.type] ?? 99) - (TYPE_PRIORITY[b.type] ?? 99);
};

const dedupeByVideoId = (videos) => {
  const seen = new Set();
  return videos.filter((video) => {
    if (seen.has(video.videoId)) return false;
    seen.add(video.videoId);
    return true;
  });
};

// YouTube only; Korean videos if any, otherwise English, otherwise whatever is left.
const pickTmdbVideos = (results, limit) => {
  const youtube = (results || []).filter((item) => item.site === 'YouTube' && item.key);
  const byLanguage = (language) => youtube.filter((item) => item.iso_639_1 === language);
  const korean = byLanguage('ko');
  const english = byLanguage('en');
  const pool = korean.length ? korean : (english.length ? english : youtube);

  return dedupeByVideoId(pool.map(fromTmdbVideo).sort(sortPreferredVideos)).slice(0, limit);
};

module.exports = {
  toVideoItem,
  pickTmdbVideos,
  dedupeByVideoId,
};
