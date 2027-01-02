// @ts-check
import { TRENDING_GIFS } from '../components/chat/emojiData.js';

// API keys are deployment configuration. A bundled key is public and will be
// abused by anyone who can load the web app; without one the local curated GIF
// catalogue remains available.
const TENOR_API_KEY = String(import.meta.env?.VITE_TENOR_API_KEY || '').trim();
const TENOR_CLIENT_KEY = 'tenor_web';
const BASE_URL = 'https://tenor.googleapis.com/v2';

export const TENOR_CATEGORIES = [
  { id: 'trending', label: '🔥 Тренды', query: '' },
  { id: 'reactions', label: '😂 Реакции', query: 'reactions' },
  { id: 'memes', label: '🐸 Мемы', query: 'memes' },
  { id: 'cats', label: '🐱 Котики', query: 'cats' },
  { id: 'anime', label: '✨ Аниме', query: 'anime' },
  { id: 'love', label: '❤️ Любовь', query: 'love' },
  { id: 'dance', label: '💃 Танцы', query: 'dance' },
  { id: 'sad', label: '🥺 Грусть', query: 'sad' }
];

/**
 * @typedef {object} GifResult
 * @property {string} id
 * @property {string} title
 * @property {string} url
 * @property {string} preview
 * @property {number} width
 * @property {number} height
 */

/**
 * @param {any} item raw Tenor v2 result
 * @returns {GifResult}
 */
function normalizeTenorItem(item) {
  const formats = item.media_formats || {};
  const gifUrl = formats.gif?.url || formats.mediumgif?.url || formats.tinygif?.url || item.url;
  const previewUrl = formats.tinygif?.url || formats.nanogif?.url || gifUrl;
  const dims = formats.tinygif?.dims || formats.gif?.dims || [180, 120];

  return {
    id: item.id || `gif-${Math.random()}`,
    title: item.content_description || item.title || 'GIF',
    url: gifUrl,
    preview: previewUrl,
    width: dims[0],
    height: dims[1]
  };
}

/** @typedef {{ source: 'curated' | 'tenor', value: string }} GifCursor */

/**
 * Filter curated GIFs with tokenized multilingual search and pagination
 *
 * @param {string} [query]
 * @param {string} [category]
 * @param {string | null} [pos] offset cursor
 * @param {number} [limit]
 */
function searchLocalGifs(query = '', category = '', pos = null, limit = 20) {
  const clean = String(query || '').trim().toLowerCase();
  const cat = String(category || '').trim().toLowerCase();
  const offset = pos ? parseInt(pos, 10) || 0 : 0;

  let pool = TRENDING_GIFS;

  if (cat && cat !== 'trending') {
    const catFiltered = pool.filter((g) => g.category === cat || g.tags?.includes(cat));
    if (catFiltered.length > 0) {
      pool = catFiltered;
    }
  }

  if (clean && clean !== cat) {
    const tokens = clean.split(/\s+/).filter(Boolean);
    pool = pool.filter((gif) => {
      const title = (gif.title || '').toLowerCase();
      const tags = (gif.tags || []).map((t) => t.toLowerCase());
      const gCat = (gif.category || '').toLowerCase();

      return tokens.every((token) => {
        if (title.includes(token) || gCat.includes(token)) return true;
        return tags.some((tag) => tag.includes(token) || token.includes(tag));
      });
    });
  }

  const paged = pool.slice(offset, offset + limit);
  /** @type {GifCursor | null} */
  const nextPos = offset + limit < pool.length ? { source: 'curated', value: String(offset + limit) } : null;

  return {
    results: paged.map((g) => ({
      id: g.id,
      title: g.title,
      url: g.url,
      preview: g.preview || g.url,
      // Curated local GIFs carry no dimensions; use the grid's default tile.
      width: /** @type {{ width?: number }} */ (g).width || 180,
      height: /** @type {{ height?: number }} */ (g).height || 120
    })),
    nextPos
  };
}

/**
 * @param {string} path Tenor endpoint, e.g. `search`
 * @param {Record<string, string | number | null | undefined>} params
 */
async function fetchTenor(path, params) {
  if (!TENOR_API_KEY) return null;

  const url = new URL(`${BASE_URL}/${path}`);
  url.searchParams.set('key', TENOR_API_KEY);
  url.searchParams.set('client_key', TENOR_CLIENT_KEY);
  url.searchParams.set('media_filter', 'gif,tinygif,nanogif');
  url.searchParams.set('contentfilter', 'medium');
  for (const [name, value] of Object.entries(params)) {
    if (value != null && value !== '') url.searchParams.set(name, String(value));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    if (!response.ok) throw new Error(`Tenor API responded with status ${response.status}`);
    return await response.json(); // The response body may stall after the headers.
  } finally { clearTimeout(timer); }
}

/**
 * Each continuation belongs to exactly one catalogue. A remote cursor is
 * opaque, not an offset into our curated list (or vice versa).
 * @param {string} query
 * @param {string} category
 * @param {GifCursor | null} cursor
 * @param {number} limit
 */
async function loadGifPage(query, category, cursor, limit) {
  if (TENOR_API_KEY && cursor?.source !== 'curated') {
    try {
      const q = query || category;
      const data = await fetchTenor(q ? 'search' : 'featured', { q: q || undefined, limit, pos: cursor?.value });
      if (!Array.isArray(data?.results)) throw new Error('Invalid Tenor response');
      /** @type {GifCursor | null} */
      const nextPos = data.next ? { source: 'tenor', value: String(data.next) } : null;
      return { results: data.results.map(normalizeTenorItem), nextPos };
    } catch (error) {
      // Only a new search may switch catalogues. Let the picker retry the
      // same remote page without adding unrelated results or losing its cursor.
      if (cursor) throw error;
      console.warn('Tenor unavailable, using curated GIFs:', error);
    }
  }
  return searchLocalGifs(query, category || query || 'trending', cursor?.value ?? null, limit);
}

/** @param {GifCursor | null} [cursor] @param {number} [limit] */
export function fetchTrendingTenorGifs(cursor = null, limit = 20) {
  return loadGifPage('', '', cursor, limit);
}

/** @param {string} query @param {GifCursor | null} [cursor] @param {number} [limit] @param {string} [category] */
export function searchTenorGifs(query, cursor = null, limit = 20, category = '') {
  return loadGifPage(String(query || '').trim(), category, cursor, limit);
}
