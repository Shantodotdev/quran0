import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Link,
  createFileRoute,
  notFound,
  useNavigate,
} from '@tanstack/react-router'
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Play,
  Pause,
  ArrowUp,
} from 'lucide-react'

import {
  getSurahById,
  getVersesBySurah,
  prefetchAdjacentSurahs,
  prefetchSurah,
} from '#/data/quran/quran-data'
import { useSettingsStore } from '#/stores/settings'
import { useBookmarksStore } from '#/stores/bookmarks'
import { useAudioStore } from '#/stores/audio'
import { useBookPageTurn } from '#/hooks/use-book-page-turn'
import { BookPageTurnOverlay } from '#/components/book-page-turn'
import { ReadingProgressBar } from '#/components/reading-progress-bar'
import { VerseList } from '#/components/verse-list'

/**
 * Route: /surah/$surahId
 *
 * Loads a single surah's metadata and verses. The surah list is resolved
 * eagerly from an in-memory JSON import; verse data is lazy-loaded per surah
 * via Vite's import.meta.glob, cached in memory, and proactively prefetched
 * for neighboring surahs so page turns render instantaneously with zero loader.
 *
 * The head block sets meta tags for the surah page and injects an inline
 * script that reads persisted settings from localStorage before the first
 * paint. This prevents a flash where default font sizes or toggle states
 * render briefly before React hydrates.
 */
/**
 * Search parameter contract for Surah routes.
 * Supports highlighting and scrolling to specific verses (e.g. from the Motivation page).
 */
type SurahSearch = {
  /** Optional verse number parameter to highlight on page load */
  verse?: number
}

export const Route = createFileRoute('/surah/$surahId')({
  // Parse and validate the optional 'verse' query parameter
  validateSearch: (search: Record<string, unknown>): SurahSearch => {
    return {
      verse: search.verse ? Number(search.verse) : undefined,
    }
  },
  staleTime: Infinity,
  preloadStaleTime: Infinity,
  loader: async ({ params }) => {
    const surahId = parseSurahId(params.surahId)
    const surah = getSurahById(surahId)

    if (!surah) {
      throw notFound()
    }

    const verses = await getVersesBySurah(surahId)

    return {
      surah,
      verses,
    }
  },
  head: ({ loaderData }) => {
    const surah = loaderData?.surah
    if (!surah) {
      return {
        meta: [{ title: 'Surah - Quran0' }],
      }
    }

    const surahId = surah.id

    return {
      meta: [
        {
          title: `Surah ${surah.nameSimple} (${surah.banglaName}) - Quran0`,
        },
        {
          name: 'description',
          content: `Read Surah ${surah.nameSimple} (${surah.banglaName}), the ${surah.id}th surah of the Quran with ${surah.versesCount} verses. Includes Bengali translation and transliteration.`,
        },
      ],
      scripts: [
        {
          children: `(function(){try{var s=JSON.parse(localStorage.getItem("quran0-settings")).state;document.documentElement.style.setProperty("--arabic-fs",s.arabicFontSize+"px");document.documentElement.style.setProperty("--english-fs",s.englishFontSize+"px");document.documentElement.style.setProperty("--bengali-fs",s.bengaliFontSize+"px");document.documentElement.style.setProperty("--show-en",s.displayEnglishSpelling?"block":"none");document.documentElement.style.setProperty("--show-bn",s.displayBengaliMeaning?"block":"none")}catch(e){}}());(function(){try{var b=JSON.parse(localStorage.getItem("quran0-bookmarks")||'null');var ids=b&&b.state?b.state.bookmarkIds:[];var f=ids.indexOf(${surahId})!==-1;document.documentElement.style.setProperty("--surah-bm-fill",f?"var(--app-accent)":"transparent");document.documentElement.style.setProperty("--surah-bm-color",f?"var(--app-accent)":"var(--app-text-tertiary)")}catch(e){}})()`,
        },
      ],
    }
  },
  component: SurahPage,
})

/**
 * Parse and validate the $surahId route parameter.
 * Accepts an integer between 1 and 114 (inclusive). Throws a 404 for
 * anything outside that range so TanStack Router renders its not-found
 * boundary instead of a broken page.
 */
function parseSurahId(value: string) {
  const surahId = Number(value)

  if (!Number.isInteger(surahId) || surahId < 1 || surahId > 114) {
    throw notFound()
  }

  return surahId
}

/**
 * Main surah reader page.
 *
 * Renders the surah header (name, metadata, Arabic title) followed by a
 * list of verses. Supports tactile 3D physical book page turns via touch
 * swipe, desktop mouse drag, Prev/Next buttons, and keyboard arrows.
 */
function SurahPage() {
  const { surah, verses } = Route.useLoaderData()
  const { verse } = Route.useSearch()
  const arabicFontSize = useSettingsStore((s) => s.arabicFontSize)
  const englishFontSize = useSettingsStore((s) => s.englishFontSize)
  const bengaliFontSize = useSettingsStore((s) => s.bengaliFontSize)
  const displayEnglishSpelling = useSettingsStore(
    (s) => s.displayEnglishSpelling,
  )
  const displayBengaliMeaning = useSettingsStore((s) => s.displayBengaliMeaning)
  const isBookmarked = useBookmarksStore((s) => s.isBookmarked(surah.id))
  const toggleBookmark = useBookmarksStore((s) => s.toggleBookmark)

  const audioSurahId = useAudioStore((s) => s.currentSurahId)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const activeVerseKey = useAudioStore((s) => s.activeVerseKey)
  const playSurah = useAudioStore((s) => s.playSurah)
  const togglePlay = useAudioStore((s) => s.togglePlay)

  const isCurrentSurah = audioSurahId === surah.id
  const isCurrentlyPlaying = isCurrentSurah && isPlaying
  const activePlayingVerse = isCurrentSurah ? activeVerseKey : null

  const navigate = useNavigate()

  // Track scroll position to conditionally show Back to Top button
  const hasAudioPlayer = useAudioStore((s) => s.currentSurahId !== null)
  const [showScrollTop, setShowScrollTop] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  // Proactively warm adjacent surahs in memory so page turns are instantaneous.
  useEffect(() => {
    return prefetchAdjacentSurahs(surah.id)
  }, [surah.id])

  useEffect(() => {
    const handleScroll = () => {
      setShowScrollTop(window.scrollY > 400)
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleNavigateSurah = useCallback(
    (targetSurahId: number) => {
      void navigate({
        to: '/surah/$surahId',
        params: { surahId: String(targetSurahId) },
      })
    },
    [navigate],
  )

  const {
    containerRef,
    session,
    initialProgress,
    handleRefsReady,
    turnToSurah,
    isTurning,
    desktopSlideClass,
  } = useBookPageTurn({
    surah,
    verses,
    onNavigate: handleNavigateSurah,
  })

  const handleTurnLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    targetSurahId: number,
  ) => {
    // Preserve native browser behavior for modified/middle clicks (open in new tab)
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return
    }
    e.preventDefault()
    turnToSurah(targetSurahId)
  }

  // Sync bookmark fill/color CSS custom properties on state change.
  // The inline <script> in head sets these before first paint via
  // localStorage so there's no flash of the wrong icon state.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty(
      '--surah-bm-fill',
      isBookmarked ? 'var(--app-accent)' : 'transparent',
    )
    root.style.setProperty(
      '--surah-bm-color',
      isBookmarked ? 'var(--app-accent)' : 'var(--app-text-tertiary)',
    )
  }, [isBookmarked])

  // Sync font sizes and display toggles to CSS custom properties.
  // The inline <script> in head sets these before first paint to avoid a
  // flash of default values; this effect keeps them updated after the user
  // changes settings via the sidebar.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--arabic-fs', `${arabicFontSize}px`)
    root.style.setProperty('--english-fs', `${englishFontSize}px`)
    root.style.setProperty('--bengali-fs', `${bengaliFontSize}px`)
    root.style.setProperty(
      '--show-en',
      displayEnglishSpelling ? 'block' : 'none',
    )
    root.style.setProperty(
      '--show-bn',
      displayBengaliMeaning ? 'block' : 'none',
    )
  }, [
    arabicFontSize,
    englishFontSize,
    bengaliFontSize,
    displayEnglishSpelling,
    displayBengaliMeaning,
  ])

  const prevSurah = surah.id > 1 ? getSurahById(surah.id - 1) : undefined
  const nextSurah = surah.id < 114 ? getSurahById(surah.id + 1) : undefined

  return (
    <div className="relative w-full">
      <ReadingProgressBar surahId={surah.id} />

      <div
        ref={containerRef}
        className={`flex w-full flex-col gap-6 will-change-transform ${
          isTurning ? 'opacity-0' : desktopSlideClass
        }`}
      >
        {/* Surah header: prev/next links, metadata, names */}
        <header
          data-book-header="true"
          className="rounded-lg border border-(--app-border) bg-(--app-surface) p-4 shadow-sm"
        >
          {/* Top navigation row */}
          <div className="flex items-center justify-between border-b border-(--app-border) pb-3 mb-4">
            {prevSurah ? (
              <Link
                to="/surah/$surahId"
                params={{ surahId: String(prevSurah.id) }}
                onClick={(e) => handleTurnLinkClick(e, prevSurah.id)}
                onPointerEnter={() => void prefetchSurah(prevSurah.id)}
                className="inline-flex items-center gap-1 text-sm text-(--app-text-secondary) hover:text-(--app-accent) transition-colors font-medium"
              >
                <ChevronLeft className="size-4" />
                <span>{prevSurah.nameSimple}</span>
              </Link>
            ) : (
              <div className="w-10" />
            )}

            {nextSurah ? (
              <Link
                to="/surah/$surahId"
                params={{ surahId: String(nextSurah.id) }}
                onClick={(e) => handleTurnLinkClick(e, nextSurah.id)}
                onPointerEnter={() => void prefetchSurah(nextSurah.id)}
                className="inline-flex items-center gap-1 text-sm text-(--app-text-secondary) hover:text-(--app-accent) transition-colors font-medium"
              >
                <span>{nextSurah.nameSimple}</span>
                <ChevronRight className="size-4" />
              </Link>
            ) : (
              <div className="w-10" />
            )}
          </div>
          <div className="mt-3 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-(--app-text-tertiary) uppercase tracking-wider">
                Surah {surah.id} · {surah.versesCount} Ayahs
              </p>
              <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-(--app-text-primary)">
                {surah.nameSimple}
              </h1>
              <p
                className="mt-0.5 text-base text-(--app-text-secondary)"
                lang="bn"
              >
                {surah.banglaName}
              </p>
              <p
                className="mt-0.5 text-sm text-(--app-text-tertiary)"
                lang="bn"
              >
                {surah.translatedNameBn}
              </p>
            </div>
            {/* Arabic surah name + bookmark button — right-aligned, RTL */}
            <div className="flex shrink-0 flex-col items-center gap-3">
              <p
                className="quran-arabic text-right text-3xl leading-tight text-(--app-text-primary)"
                dir="rtl"
              >
                {surah.nameArabic}
              </p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (isCurrentSurah) {
                      togglePlay()
                    } else {
                      playSurah(surah.id)
                    }
                  }}
                  className={`flex size-9 items-center justify-center rounded-lg border transition-colors ${
                    isCurrentlyPlaying
                      ? 'border-(--app-accent)/40 bg-(--app-accent-soft) text-(--app-accent)'
                      : 'border-transparent text-(--app-text-tertiary) hover:bg-(--app-hover-bg) hover:text-(--app-text-primary)'
                  }`}
                  aria-label={
                    isCurrentlyPlaying ? 'Pause recitation' : 'Play recitation'
                  }
                >
                  {isCurrentlyPlaying ? (
                    <Pause className="size-5 fill-current" />
                  ) : (
                    <Play className="size-5 fill-current translate-x-[0.5px]" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => toggleBookmark(surah.id)}
                  className="flex size-9 items-center justify-center rounded-lg transition-colors hover:bg-(--app-hover-bg)"
                  aria-label={
                    isBookmarked ? 'Remove bookmark' : 'Bookmark surah'
                  }
                >
                  <Bookmark
                    className="size-5"
                    style={{
                      fill: 'var(--surah-bm-fill, transparent)',
                      color: 'var(--surah-bm-color, var(--app-text-tertiary))',
                    }}
                  />
                </button>
              </div>
            </div>
          </div>
        </header>

        {/* Instant verse list — zero artificial delay or loading spinner */}
        <VerseList
          key={surah.id}
          verses={verses}
          surahId={surah.id}
          highlightVerse={verse}
          activePlayingVerse={activePlayingVerse}
        />

        {/* Bottom chapter page-turn bar so readers can flip without scrolling up */}
        <nav
          aria-label="Surah navigation"
          className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-(--app-border) bg-(--app-surface) p-3 shadow-sm"
        >
          {prevSurah ? (
            <Link
              to="/surah/$surahId"
              params={{ surahId: String(prevSurah.id) }}
              onClick={(e) => handleTurnLinkClick(e, prevSurah.id)}
              onPointerEnter={() => void prefetchSurah(prevSurah.id)}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-(--app-text-secondary) transition-colors hover:bg-(--app-hover-bg) hover:text-(--app-accent)"
            >
              <ChevronLeft className="size-4" />
              <span>{prevSurah.nameSimple}</span>
            </Link>
          ) : (
            <div />
          )}

          {nextSurah ? (
            <Link
              to="/surah/$surahId"
              params={{ surahId: String(nextSurah.id) }}
              onClick={(e) => handleTurnLinkClick(e, nextSurah.id)}
              onPointerEnter={() => void prefetchSurah(nextSurah.id)}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-(--app-text-secondary) transition-colors hover:bg-(--app-hover-bg) hover:text-(--app-accent)"
            >
              <span>{nextSurah.nameSimple}</span>
              <ChevronRight className="size-4" />
            </Link>
          ) : (
            <div />
          )}
        </nav>

        {/* Full-viewport 3D physical book page-turn overlay */}
        {session && (
          <BookPageTurnOverlay
            session={session}
            initialProgress={initialProgress}
            onRefsReady={handleRefsReady}
          />
        )}

        {/* Desktop side page-turn buttons positioned cleanly outside the book column */}
        {mounted &&
          typeof window !== 'undefined' &&
          createPortal(
            <>
              {prevSurah && (
                <button
                  type="button"
                  onClick={() => turnToSurah(prevSurah.id)}
                  onPointerEnter={() => void prefetchSurah(prevSurah.id)}
                  title={`Previous: ${prevSurah.nameSimple} (←)`}
                  aria-label={`Previous surah: ${prevSurah.nameSimple}`}
                  className="fixed left-4 top-1/2 z-20 hidden -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-(--app-border) bg-(--app-surface)/80 p-3 text-(--app-text-secondary) shadow-md backdrop-blur-sm transition-all duration-200 hover:scale-105 hover:border-(--app-accent)/50 hover:text-(--app-accent) xl:flex"
                >
                  <ChevronLeft className="size-5" />
                </button>
              )}
              {nextSurah && (
                <button
                  type="button"
                  onClick={() => turnToSurah(nextSurah.id)}
                  onPointerEnter={() => void prefetchSurah(nextSurah.id)}
                  title={`Next: ${nextSurah.nameSimple} (→)`}
                  aria-label={`Next surah: ${nextSurah.nameSimple}`}
                  className="fixed right-4 top-1/2 z-20 hidden -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-(--app-border) bg-(--app-surface)/80 p-3 text-(--app-text-secondary) shadow-md backdrop-blur-sm transition-all duration-200 hover:scale-105 hover:border-(--app-accent)/50 hover:text-(--app-accent) xl:flex"
                >
                  <ChevronRight className="size-5" />
                </button>
              )}
            </>,
            document.body,
          )}

        {/* Floating Back to Top Button rendered via Portal to bypass parent transform offsets */}
        {mounted &&
          typeof window !== 'undefined' &&
          createPortal(
            <button
              type="button"
              onClick={scrollToTop}
              className={`fixed right-4 z-30 flex size-10 items-center justify-center rounded-full bg-(--app-surface-raised) border border-(--app-border) text-(--app-accent) shadow-lg shadow-black/25 transition-all duration-300 focus:outline-none hover:bg-(--app-hover-bg) cursor-pointer ${
                hasAudioPlayer
                  ? 'bottom-[calc(148px+env(safe-area-inset-bottom))]'
                  : 'bottom-[calc(86px+env(safe-area-inset-bottom))]'
              } ${
                showScrollTop && !isTurning
                  ? 'opacity-100 translate-y-0 scale-100'
                  : 'opacity-0 translate-y-4 scale-90 pointer-events-none'
              }`}
              aria-label="Scroll to top"
            >
              <ArrowUp className="size-5" />
            </button>,
            document.body,
          )}
      </div>
    </div>
  )
}
