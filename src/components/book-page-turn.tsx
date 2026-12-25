import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, ChevronLeft, ChevronRight, Play } from 'lucide-react'

import { getSurahById } from '#/data/quran/quran-data'
import type { QuranSurah, QuranVerse } from '#/data/quran/types'

export type BookTurnDirection = 'next' | 'prev'

export interface BookStageGeometry {
  stageTop: number
  colLeft: number
  colWidth: number
  padLeft: number
  padRight: number
  padTop: number
  isWide: boolean
}

export interface BookSheetSlice {
  surah: QuranSurah
  verses: Array<QuranVerse>
  isBookmarked: boolean
  showHeader: boolean
  startVerseIndex: number
  verseCount: number
  offsetY: number
}

export interface BookTurnSession {
  /** Monotonic ID so consecutive rapid turns reset cleanly */
  id: number
  direction: BookTurnDirection
  geometry: BookStageGeometry
  /** Page resting underneath during the 3D flip */
  underSheet: BookSheetSlice
  /** Page lifting and rotating around the left spine */
  turningSheet: BookSheetSlice
}

export interface BookTurnDomRefs {
  leafEl: HTMLDivElement | null
  underEl: HTMLDivElement | null
  castShadowEl: HTMLDivElement | null
  frontSheenEl: HTMLDivElement | null
  frontFaceEl: HTMLDivElement | null
  backFaceEl: HTMLDivElement | null
}

/**
 * Measures the active reading column inside <main> and the bottom edge of the
 * sticky navbar so the 3D book sheets align pixel-for-pixel with live content.
 */
export function measureBookStageGeometry(
  contentEl: HTMLElement | null,
): BookStageGeometry {
  const fallbackWidth = Math.min(window.innerWidth, 672)
  const fallbackLeft = Math.max(0, (window.innerWidth - fallbackWidth) / 2)

  const navHeader = document.querySelector('body > div > header')
  const stageTop = navHeader
    ? Math.max(0, Math.round(navHeader.getBoundingClientRect().bottom))
    : 80

  const mainEl = contentEl?.closest('main')
  if (!mainEl) {
    return {
      stageTop,
      colLeft: fallbackLeft,
      colWidth: fallbackWidth,
      padLeft: window.innerWidth >= 640 ? 24 : 16,
      padRight: window.innerWidth >= 640 ? 24 : 16,
      padTop: window.innerWidth >= 640 ? 32 : 20,
      isWide: fallbackLeft >= 72,
    }
  }

  const rect = mainEl.getBoundingClientRect()
  const style = window.getComputedStyle(mainEl)
  const padLeft = parseFloat(style.paddingLeft) || 16
  const padRight = parseFloat(style.paddingRight) || 16
  const padTop = parseFloat(style.paddingTop) || 20

  return {
    stageTop,
    colLeft: rect.left,
    colWidth: rect.width,
    padLeft,
    padRight,
    padTop,
    isWide: rect.left >= 72,
  }
}

/**
 * Captures only the currently visible slice of a surah page (at most ~10-12
 * verses) so even 286-verse surahs stay locked at 60/120fps during 3D turns.
 */
export function captureVisibleSheetSlice(
  contentEl: HTMLElement | null,
  surah: QuranSurah,
  verses: Array<QuranVerse>,
  geometry: BookStageGeometry,
  isBookmarked = false,
): BookSheetSlice {
  const scrollY = window.scrollY

  if (scrollY <= 8 || !contentEl) {
    return {
      surah,
      verses,
      isBookmarked,
      showHeader: true,
      startVerseIndex: 0,
      verseCount: 10,
      offsetY: geometry.padTop - scrollY,
    }
  }

  const headerEl = contentEl.querySelector<HTMLElement>(
    '[data-book-header="true"]',
  )
  if (headerEl) {
    const headerRect = headerEl.getBoundingClientRect()
    if (headerRect.bottom > geometry.stageTop) {
      return {
        surah,
        verses,
        isBookmarked,
        showHeader: true,
        startVerseIndex: 0,
        verseCount: 12,
        offsetY: headerRect.top - geometry.stageTop,
      }
    }
  }

  const verseEls = contentEl.querySelectorAll<HTMLElement>('[data-verse-idx]')
  for (const el of verseEls) {
    const rect = el.getBoundingClientRect()
    if (rect.bottom > geometry.stageTop) {
      const idx = Number(el.dataset.verseIdx)
      if (!Number.isNaN(idx)) {
        return {
          surah,
          verses,
          isBookmarked,
          showHeader: false,
          startVerseIndex: idx,
          verseCount: 10,
          offsetY: rect.top - geometry.stageTop,
        }
      }
    }
  }

  return {
    surah,
    verses,
    isBookmarked,
    showHeader: true,
    startVerseIndex: 0,
    verseCount: 10,
    offsetY: geometry.padTop,
  }
}

/**
 * Creates a fresh top-of-page slice for an incoming target surah.
 */
export function createTopSheetSlice(
  surah: QuranSurah,
  verses: Array<QuranVerse>,
  geometry: BookStageGeometry,
  isBookmarked = false,
): BookSheetSlice {
  return {
    surah,
    verses,
    isBookmarked,
    showHeader: true,
    startVerseIndex: 0,
    verseCount: 10,
    offsetY: geometry.padTop,
  }
}

/**
 * Applies a single 3D physical book frame directly to DOM refs at 60/120fps
 * without triggering React re-renders.
 *
 * Progress `p` runs from 0 (resting flat on current page) to 1 (turn complete).
 */
export function applyBookTurnFrame(
  refs: BookTurnDomRefs,
  progress: number,
  direction: BookTurnDirection,
  isWide: boolean,
) {
  const p = Math.max(0, Math.min(1, progress))
  const liftArc = Math.sin(p * Math.PI)

  // On wide viewports (desktop), rotate past -90deg so the page physically folds
  // onto the left half of the open spread. On narrow screens (mobile), start prev
  // right inside -88deg so the front face sweeps in on the very first pixel dragged.
  let angle: number
  let leafOpacity = 1

  if (direction === 'next') {
    const maxAngle = isWide ? 158 : 104
    angle = -p * maxAngle
    if (isWide) {
      // Smoothly dissolve the flipped reverse sheet into the left margin near end.
      leafOpacity = p > 0.72 ? Math.max(0, 1 - (p - 0.72) / 0.28) : 1
    } else {
      leafOpacity = p > 0.84 ? Math.max(0, 1 - (p - 0.84) / 0.16) : 1
    }
  } else {
    const startAngle = isWide ? -158 : -88
    angle = startAngle * (1 - p)
    if (isWide) {
      leafOpacity = p < 0.18 ? Math.min(1, p / 0.18) : 1
    } else {
      leafOpacity = p < 0.04 ? Math.min(1, p / 0.04) : 1
    }
  }

  const liftZ = liftArc * (isWide ? 24 : 14)

  // Keep leafEl opacity untouched (always 1) because opacity < 1 forces
  // transform-style: flat per CSS Transforms 2 spec, flattening the 3D back face.
  if (refs.leafEl) {
    refs.leafEl.style.transform = `translate3d(0, 0, ${liftZ.toFixed(2)}px) rotateY(${angle.toFixed(2)}deg)`
  }

  // Apply face fade directly on the terminal front/back faces instead.
  const faceOpacityStr = leafOpacity.toFixed(3)
  if (refs.frontFaceEl) {
    refs.frontFaceEl.style.opacity = faceOpacityStr
  }
  if (refs.backFaceEl) {
    refs.backFaceEl.style.opacity = faceOpacityStr
  }

  // Subtle depth settle on the page resting underneath.
  if (refs.underEl) {
    const reveal = direction === 'next' ? p : 1 - p
    const scale = 0.986 + 0.014 * reveal
    refs.underEl.style.transform = `scale(${scale.toFixed(4)})`
  }

  // Cast shadow tracks the physical projected edge of the lifting page (cos(angle)).
  if (refs.castShadowEl) {
    const angleRad = (Math.abs(angle) * Math.PI) / 180
    const projectedCoverage = angleRad < Math.PI / 2 ? Math.cos(angleRad) : 0
    const shadowWidthPct = Math.min(100, projectedCoverage * 100 + 22)

    let shadowOpacity: number
    if (direction === 'next') {
      const rampIn = Math.min(1, p * 7)
      const fadeOut = Math.max(0, 1 - p * 1.15)
      shadowOpacity = rampIn * fadeOut * 0.58
    } else {
      const rampIn = Math.min(1, p * 1.4)
      const settleOut = p > 0.88 ? Math.max(0, 1 - (p - 0.88) / 0.12) : 1
      shadowOpacity = rampIn * settleOut * 0.48
    }

    refs.castShadowEl.style.opacity = shadowOpacity.toFixed(3)
    refs.castShadowEl.style.width = `${shadowWidthPct.toFixed(1)}%`
  }

  // Paper fold sheen & spine crease highlight on the front face.
  if (refs.frontSheenEl) {
    refs.frontSheenEl.style.opacity = (liftArc * 0.9).toFixed(3)
  }

  // Soft outer-edge drop shadow while lifted off the page stack.
  if (refs.frontFaceEl) {
    const edgeAlpha = (liftArc * 0.42).toFixed(3)
    const edgeBlur = (10 + liftArc * 28).toFixed(1)
    refs.frontFaceEl.style.boxShadow = `12px 0 ${edgeBlur}px -4px rgba(0, 0, 0, ${edgeAlpha})`
  }
}

interface BookPageTurnOverlayProps {
  session: BookTurnSession
  initialProgress: number
  onRefsReady: (refs: BookTurnDomRefs) => void
}

/**
 * Full-viewport 3D physical book overlay rendered via portal.
 *
 * Uses the entire viewport width as the 3D perspective stage (no narrow
 * max-w-2xl overflow clipping) while aligning the pages to the exact measured
 * reading column so desktop pages turn freely into the open left spread.
 */
export function BookPageTurnOverlay({
  session,
  initialProgress,
  onRefsReady,
}: BookPageTurnOverlayProps) {
  const leafRef = useRef<HTMLDivElement>(null)
  const underRef = useRef<HTMLDivElement>(null)
  const castShadowRef = useRef<HTMLDivElement>(null)
  const frontSheenRef = useRef<HTMLDivElement>(null)
  const frontFaceRef = useRef<HTMLDivElement>(null)
  const backFaceRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const refs: BookTurnDomRefs = {
      leafEl: leafRef.current,
      underEl: underRef.current,
      castShadowEl: castShadowRef.current,
      frontSheenEl: frontSheenRef.current,
      frontFaceEl: frontFaceRef.current,
      backFaceEl: backFaceRef.current,
    }
    applyBookTurnFrame(
      refs,
      initialProgress,
      session.direction,
      session.geometry.isWide,
    )
    onRefsReady(refs)
  }, [session, initialProgress, onRefsReady])

  if (typeof document === 'undefined') {
    return null
  }

  const { geometry, underSheet, turningSheet } = session
  const perspectiveOriginX = geometry.colLeft + geometry.colWidth * 0.48
  const perspectiveDepth = geometry.isWide ? 2200 : 1650

  return createPortal(
    <div
      aria-hidden="true"
      className="fixed inset-x-0 bottom-0 z-30 pointer-events-none select-none overflow-hidden"
      style={{ top: `${geometry.stageTop}px` }}
    >
      {/* Full-viewport 3D perspective stage centered on the reading column */}
      <div
        className="relative h-full w-full"
        style={{
          perspective: `${perspectiveDepth}px`,
          perspectiveOrigin: `${perspectiveOriginX}px 45%`,
        }}
      >
        {/* Under-sheet: static page resting beneath the turning leaf */}
        <div
          className="absolute top-0 bottom-0 overflow-hidden bg-(--app-bg)"
          style={{
            left: `${geometry.colLeft}px`,
            width: `${geometry.colWidth}px`,
          }}
        >
          <div
            ref={underRef}
            className="h-full w-full will-change-transform origin-center"
            style={{
              paddingLeft: `${geometry.padLeft}px`,
              paddingRight: `${geometry.padRight}px`,
            }}
          >
            <BookSheetContent slice={underSheet} />
          </div>

          {/* Dynamic shadow cast by the lifting page onto the under-page */}
          <div
            ref={castShadowRef}
            className="pointer-events-none absolute inset-y-0 left-0 will-change-[opacity,width]"
            style={{
              opacity: 0,
              background:
                'linear-gradient(to right, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.32) 48%, transparent 100%)',
            }}
          />
        </div>

        {/* Turning 3D book leaf pivoting around the left binding spine */}
        <div
          ref={leafRef}
          className="absolute top-0 bottom-0 will-change-transform"
          style={{
            left: `${geometry.colLeft}px`,
            width: `${geometry.colWidth}px`,
            transformOrigin: '0% 50%',
            transformStyle: 'preserve-3d',
          }}
        >
          {/* Front face of the turning page */}
          <div
            ref={frontFaceRef}
            className="absolute inset-0 overflow-hidden bg-(--app-bg) rounded-r-md"
            style={{
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
              paddingLeft: `${geometry.padLeft}px`,
              paddingRight: `${geometry.padRight}px`,
            }}
          >
            <BookSheetContent slice={turningSheet} />

            {/* Tactile spine-crease shading & paper curvature sheen */}
            <div
              ref={frontSheenRef}
              className="pointer-events-none absolute inset-0"
              style={{
                opacity: 0,
                background:
                  'linear-gradient(to right, rgba(0, 0, 0, 0.28) 0%, rgba(255, 255, 255, 0.06) 9%, transparent 32%, rgba(0, 0, 0, 0.05) 74%, rgba(0, 0, 0, 0.22) 100%)',
              }}
            />

            {/* Subtle vertical book-spine hinge shadow */}
            <div
              className="pointer-events-none absolute inset-y-0 left-0 w-3"
              style={{
                background:
                  'linear-gradient(to right, rgba(0, 0, 0, 0.2), transparent)',
              }}
            />
          </div>

          {/* Reverse face of the physical page (visible on desktop past -90deg) */}
          <div
            ref={backFaceRef}
            className="absolute inset-0 overflow-hidden rounded-l-md border border-(--app-border)/70 bg-(--app-surface)"
            style={{
              transform: 'rotateY(180deg)',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
            }}
          >
            {/* Subtle paper translucency bars evoking reversed script through paper */}
            <div className="flex flex-col gap-5 px-8 pt-12 opacity-[0.07]">
              <div className="ml-auto h-5 w-2/5 rounded bg-(--app-text-primary)" />
              <div className="h-3 w-4/5 rounded bg-(--app-text-secondary)" />
              <div className="h-3 w-3/4 rounded bg-(--app-text-secondary)" />
              <div className="mt-4 ml-auto h-5 w-3/5 rounded bg-(--app-text-primary)" />
              <div className="h-3 w-full rounded bg-(--app-text-secondary)" />
              <div className="h-3 w-5/6 rounded bg-(--app-text-secondary)" />
              <div className="mt-4 ml-auto h-5 w-1/2 rounded bg-(--app-text-primary)" />
              <div className="h-3 w-4/5 rounded bg-(--app-text-secondary)" />
            </div>

            {/* Spine shadow on the right edge (meets the center spine when flipped) */}
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(to left, rgba(0, 0, 0, 0.34) 0%, rgba(255, 255, 255, 0.04) 14%, transparent 45%, rgba(0, 0, 0, 0.14) 100%)',
              }}
            />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Pure, zero-hook snapshot of a surah page slice matching the live reader
 * layout, typography, and theme custom properties down to the pixel.
 */
function BookSheetContent({ slice }: { slice: BookSheetSlice }) {
  const { surah, verses, showHeader, startVerseIndex, verseCount, offsetY } =
    slice
  const visibleVerses = verses.slice(
    startVerseIndex,
    startVerseIndex + verseCount,
  )
  const prevSurah = surah.id > 1 ? getSurahById(surah.id - 1) : undefined
  const nextSurah = surah.id < 114 ? getSurahById(surah.id + 1) : undefined

  return (
    <div
      className="flex flex-col gap-6"
      style={{ transform: `translate3d(0, ${offsetY}px, 0)` }}
    >
      {showHeader && (
        <header className="rounded-lg border border-(--app-border) bg-(--app-surface) p-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-(--app-border) pb-3 mb-4">
            {prevSurah ? (
              <span className="inline-flex items-center gap-1 text-sm text-(--app-text-secondary) font-medium">
                <ChevronLeft className="size-4" />
                <span>{prevSurah.nameSimple}</span>
              </span>
            ) : (
              <div className="w-10" />
            )}

            {nextSurah ? (
              <span className="inline-flex items-center gap-1 text-sm text-(--app-text-secondary) font-medium">
                <span>{nextSurah.nameSimple}</span>
                <ChevronRight className="size-4" />
              </span>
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
            <div className="flex shrink-0 flex-col items-center gap-3">
              <p
                className="quran-arabic text-right text-3xl leading-tight text-(--app-text-primary)"
                dir="rtl"
              >
                {surah.nameArabic}
              </p>
              <div className="flex items-center gap-1.5">
                <span className="flex size-9 items-center justify-center rounded-lg text-(--app-text-tertiary)">
                  <Play className="size-5 fill-current translate-x-[0.5px]" />
                </span>
                <span className="flex size-9 items-center justify-center rounded-lg text-(--app-text-tertiary)">
                  <Bookmark
                    className="size-5"
                    style={{
                      fill: slice.isBookmarked
                        ? 'var(--app-accent)'
                        : 'transparent',
                      color: slice.isBookmarked
                        ? 'var(--app-accent)'
                        : 'var(--app-text-tertiary)',
                    }}
                  />
                </span>
              </div>
            </div>
          </div>
        </header>
      )}

      {visibleVerses.length > 0 ? (
        <section className="grid gap-3">
          {visibleVerses.map((verse) => (
            <article
              key={verse.verseKey}
              className="p-3 rounded-lg border-l-4 border-transparent select-none"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="rounded-md bg-(--app-surface-raised) px-2 py-1 text-sm font-semibold text-(--app-text-secondary)">
                  {verse.verseKey}
                </span>
              </div>
              <p
                className="quran-arabic mt-5 text-right leading-relaxed text-(--app-text-primary)"
                style={{ fontSize: 'var(--arabic-fs, 26px)' }}
                dir="rtl"
                lang="ar"
              >
                {verse.arabicIndopak}
              </p>
              <p
                className="mt-4 leading-7 text-(--app-text-secondary)"
                style={{
                  fontSize: 'var(--english-fs, 16px)',
                  display: 'var(--show-en, block)',
                }}
              >
                {verse.transliterationEn}
              </p>
              <p
                className="mt-3 leading-7 text-(--app-text-muted)"
                style={{
                  fontSize: 'var(--bengali-fs, 16px)',
                  display: 'var(--show-bn, block)',
                }}
                lang="bn"
              >
                {verse.translationBnTaisirul}
              </p>
            </article>
          ))}
        </section>
      ) : (
        /* Ultra-rare fallback if user swipes before neighbor prefetch resolves */
        <section className="grid gap-4 pt-2 opacity-30">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="rounded-lg p-3 space-y-3">
              <div className="h-5 w-12 rounded bg-(--app-surface)" />
              <div className="ml-auto h-7 w-4/5 rounded bg-(--app-surface)" />
              <div className="h-4 w-3/4 rounded bg-(--app-surface)" />
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
