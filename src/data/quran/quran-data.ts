import surahsPayload from './generated/surahs.json'
import type { QuranSurah, QuranVerse } from './types'

const surahs = surahsPayload as Array<QuranSurah>
const surahsById = new Map(surahs.map((surah) => [surah.id, surah]))
const verseChunkLoaders = import.meta.glob<Array<QuranVerse>>(
  './generated/surahs/*.json',
  {
    import: 'default',
  },
) as Partial<Record<string, () => Promise<Array<QuranVerse>>>>

// In-memory cache of loaded surah verse chunks so revisiting or turning
// to a prefetched surah resolves synchronously with zero loading delay.
const versesCache = new Map<number, Array<QuranVerse>>()
const inFlightVerseLoads = new Map<number, Promise<Array<QuranVerse>>>()

/**
 * Runtime data contract:
 * - `generated/surahs.json` is small metadata used by the Quran index.
 * - `generated/surahs/001.json` through `114.json` are lazy-loaded verse chunks.
 * - Generated files come from `resources/*` via `scripts/generate-quran-data.mjs`.
 */
export function getAllSurahs() {
  return surahs
}

export function getSurahsByLearningOrder(direction: 'asc' | 'desc') {
  return [...surahs].sort((a, b) =>
    direction === 'asc'
      ? a.learningRank - b.learningRank
      : b.learningRank - a.learningRank,
  )
}

export function getSurahById(surahId: number) {
  return surahsById.get(surahId)
}

/**
 * Synchronously returns cached verses for a surah if already loaded in memory.
 */
export function getCachedVersesBySurah(
  surahId: number,
): Array<QuranVerse> | undefined {
  return versesCache.get(surahId)
}

export async function getVersesBySurah(
  surahId: number,
): Promise<Array<QuranVerse>> {
  const cached = versesCache.get(surahId)
  if (cached) {
    return cached
  }

  const inFlight = inFlightVerseLoads.get(surahId)
  if (inFlight) {
    return inFlight
  }

  const fileName = String(surahId).padStart(3, '0')
  const loadVerseChunk =
    verseChunkLoaders[`./generated/surahs/${fileName}.json`]

  if (!loadVerseChunk) {
    throw new Error(`Missing verse chunk for surah ${surahId}`)
  }

  const promise = loadVerseChunk()
    .then((verses) => {
      versesCache.set(surahId, verses)
      inFlightVerseLoads.delete(surahId)
      return verses
    })
    .catch((error: unknown) => {
      inFlightVerseLoads.delete(surahId)
      throw error
    })

  inFlightVerseLoads.set(surahId, promise)
  return promise
}

/**
 * Silently prefetches a surah's verses into memory so subsequent navigation
 * or 3D page turns render instantly without a loading state.
 */
export function prefetchSurah(
  surahId: number,
): Promise<Array<QuranVerse> | undefined> {
  if (!Number.isInteger(surahId) || surahId < 1 || surahId > 114) {
    return Promise.resolve(undefined)
  }

  if (versesCache.has(surahId)) {
    return Promise.resolve(versesCache.get(surahId))
  }

  return getVersesBySurah(surahId).catch(() => undefined)
}

/**
 * Prefetches immediate neighbors (surahId +/- 1) right away and queues
 * nearby surahs (+/- 2, +/- 3) during browser idle time for instant flipping.
 */
export function prefetchAdjacentSurahs(surahId: number): () => void {
  prefetchSurah(surahId + 1)
  prefetchSurah(surahId - 1)

  if (typeof window === 'undefined') {
    return () => {}
  }

  const secondaryIds = [surahId + 2, surahId - 2, surahId + 3, surahId - 3]

  if ('requestIdleCallback' in window) {
    const idleId = window.requestIdleCallback(
      () => {
        for (const id of secondaryIds) {
          prefetchSurah(id)
        }
      },
      { timeout: 1500 },
    )
    return () => window.cancelIdleCallback(idleId)
  }

  const timeoutId = globalThis.setTimeout(() => {
    for (const id of secondaryIds) {
      prefetchSurah(id)
    }
  }, 400)

  return () => globalThis.clearTimeout(timeoutId)
}
