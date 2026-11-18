'use strict';

const TV_NON_DRAMA_GENRES = new Set(['10763', '10764', '10767']); // News, Reality, Talk.

function isKnownNonDrama(row) {
  if (row.content_type !== 'DRAMA') return false;
  if (['Reality', 'Talk Show', 'News', 'Variety'].includes(row.tv_type)) return true;
  if ((row.genres || []).some(genre => TV_NON_DRAMA_GENRES.has(String(genre.id)))) return true;
  // The current 200-title model contains one Scripted-classified sketch show:
  // SNL Korea Reboot (TMDB keyword 156203). This exact source marker is
  // sufficient to exclude it without suppressing ordinary Comedy dramas.
  return (row.keywords || []).some(keyword => String(keyword.id) === '156203' && keyword.name === 'sketch comedy');
}

module.exports = { isKnownNonDrama };
