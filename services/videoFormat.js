// One response shape for TMDB videos (used by /api/videos and the detail page).
// Only official YouTube videos are returned; nothing else is substituted (copyright).

const ALLOWED_TYPES = new Set(['Trailer', 'Teaser', 'Clip', 'Featurette']);
const TYPE_PRIORITY = { Trailer: 0, Teaser: 1 };
const VIDEO_LANGUAGES = new Set(['ko', 'en']);

const toVideoItem = (item) => {
  const key = item.key;
  const webUrl = `https://www.youtube.com/watch?v=${key}`;

  return {
    key,
    name: item.name || '',
    type: item.type,
    official: true,
    language: item.iso_639_1 || null,
    publishedAt: item.published_at || null,
    webUrl,
    appUrlIos: `youtube://www.youtube.com/watch?v=${key}`,
    appUrlAndroid: `vnd.youtube:${key}`,
    thumbnailUrl: `https://img.youtube.com/vi/${key}/hqdefault.jpg`,
    // Legacy fields kept for existing clients.
    videoId: key,
    title: item.name || '',
    url: webUrl,
    embedUrl: `https://www.youtube.com/embed/${key}`,
    channelTitle: null,
    source: 'TMDB',
  };
};

const isOfficialYoutube = (item) => item
  && item.site === 'YouTube'
  && item.official === true
  && ALLOWED_TYPES.has(item.type)
  && VIDEO_LANGUAGES.has(item.iso_639_1)
  && typeof item.key === 'string'
  && /^[\w-]+$/.test(item.key);

const publishedTime = (video) => Date.parse(video.publishedAt) || 0;

// Korean first, then Trailer > Teaser > others, then newest first.
const sortPreferredVideos = (a, b) => (
  Number(b.language === 'ko') - Number(a.language === 'ko')
  || (TYPE_PRIORITY[a.type] ?? 2) - (TYPE_PRIORITY[b.type] ?? 2)
  || publishedTime(b) - publishedTime(a)
);

const dedupeByKey = (videos) => {
  const seen = new Set();
  return videos.filter((video) => {
    if (seen.has(video.key)) return false;
    seen.add(video.key);
    return true;
  });
};

const pickTmdbVideos = (results, limit) => dedupeByKey(
  (Array.isArray(results) ? results : [])
    .filter(isOfficialYoutube)
    .map(toVideoItem)
    .sort(sortPreferredVideos),
).slice(0, limit);

module.exports = {
  pickTmdbVideos,
};
