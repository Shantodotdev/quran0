import { useCallback, useEffect, useRef, useState } from 'react'

import {
  applyBookTurnFrame,
  captureVisibleSheetSlice,
  createTopSheetSlice,
  measureBookStageGeometry,
} from '#/components/book-page-turn'
import type {
  BookStageGeometry,
  BookTurnDirection,
  BookTurnDomRefs,
  BookTurnSession,
} from '#/components/book-page-turn'
import {
  getCachedVersesBySurah,
  getSurahById,
  prefetchSurah,
} from '#/data/quran/quran-data'
import { useBookmarksStore } from '#/stores/bookmarks'
import type { QuranSurah, QuranVerse } from '#/data/quran/types'

interface UseBookPageTurnOptions {
  surah: QuranSurah
  verses: Array<QuranVerse>
  onNavigate: (targetSurahId: number) => void
}

type GestureMode = 'idle' | 'scroll' | 'turn' | 'boundary'
export type PageEdgeZone = 'left' | 'right' | null

/**
 * Returns true on mobile viewports (< 768px) where the 3D curved soft-paper
 * page peel is enabled. Desktop (>= 768px) uses a smooth unclipped slide.
 */
export function isMobileBookViewport(width?: number): boolean {
  const viewportWidth =
    width ?? (typeof window !== 'undefined' ? window.innerWidth : 1024)
  return viewportWidth < 768
}

/**
 * Returns whether a horizontal pointer start position lies inside the left or
 * right edge-grab zone of the reading column (ignoring drags from the center).
 */
export function detectPageEdgeZone(
  clientX: number,
  colLeft: number,
  colWidth: number,
): PageEdgeZone {
  if (colWidth <= 0) return null
  const edgeWidth = Math.max(56, Math.min(96, colWidth * 0.18))
  const localX = clientX - colLeft

  if (localX >= -24 && localX <= edgeWidth) {
    return 'left'
  }
  if (localX >= colWidth - edgeWidth && localX <= colWidth + 24) {
    return 'right'
  }
  return null
}

const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [data-no-swipe]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest(INTERACTIVE_SELECTOR) !== null
}

function prefersReducedMotion(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Evaluates a cubic-bezier easing curve (P1x, P1y, P2x, P2y) for t in [0, 1].
 * Used for a crisp paper lift and cushioned landing on programmatic page turns.
 */
function sampleCubicBezier(
  t: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  if (t <= 0) return 0
  if (t >= 1) return 1

  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx

  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by

  // Solve x(u) = t with 5 Newton-Raphson iterations
  let u = t
  for (let i = 0; i < 5; i++) {
    const x = ((ax * u + bx) * u + cx) * u - t
    const dx = (3 * ax * u + 2 * bx) * u + cx
    if (Math.abs(dx) < 1e-6) break
    u = Math.max(0, Math.min(1, u - x / dx))
  }

  return ((ay * u + by) * u + cy) * u
}

function easeBookTurn(t: number): number {
  return sampleCubicBezier(t, 0.22, 0.68, 0.2, 1.0)
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

/**
 * Coordinates interactive 3D physical book page turns (via touch swipe, desktop
 * mouse drag, Prev/Next buttons, keyboard arrows, and browser Back/Forward).
 *
 * All per-frame transforms run through direct DOM refs in requestAnimationFrame
 * so both interactive dragging and animated page turns stay locked at 60/120fps.
 */
export function useBookPageTurn({
  surah,
  verses,
  onNavigate,
}: UseBookPageTurnOptions) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [session, setSession] = useState<BookTurnSession | null>(null)
  const [initialProgress, setInitialProgress] = useState(0)
  const [desktopSlideClass, setDesktopSlideClass] = useState('')

  const domRefsRef = useRef<BookTurnDomRefs | null>(null)
  const sessionRef = useRef<BookTurnSession | null>(null)
  const progressRef = useRef(0)
  const rafIdRef = useRef<number | null>(null)
  const desktopSlideTimerRef = useRef<number | null>(null)
  const turnCounterRef = useRef(0)

  // Always-fresh refs so native event listeners never see stale closures
  const surahRef = useRef(surah)
  const versesRef = useRef(verses)
  const onNavigateRef = useRef(onNavigate)
  surahRef.current = surah
  versesRef.current = verses
  onNavigateRef.current = onNavigate

  // Track previous rendered surah so browser Back/Forward or AudioPlayer
  // route changes can also trigger a seamless 3D page turn.
  const prevRenderedRef = useRef<{
    surah: QuranSurah
    verses: Array<QuranVerse>
  }>({ surah, verses })
  const initiatedTargetRef = useRef<number | null>(null)

  const cancelAnimation = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const finishSession = useCallback(() => {
    cancelAnimation()
    sessionRef.current = null
    domRefsRef.current = null
    progressRef.current = 0
    setSession(null)
  }, [cancelAnimation])

  const triggerDesktopSlide = useCallback((direction: BookTurnDirection) => {
    if (prefersReducedMotion()) return
    if (desktopSlideTimerRef.current !== null) {
      window.clearTimeout(desktopSlideTimerRef.current)
      desktopSlideTimerRef.current = null
    }
    const cls =
      direction === 'next'
        ? 'animate-desktop-slide-next'
        : 'animate-desktop-slide-prev'
    setDesktopSlideClass('')
    window.requestAnimationFrame(() => {
      setDesktopSlideClass(cls)
    })
    desktopSlideTimerRef.current = window.setTimeout(() => {
      setDesktopSlideClass('')
      desktopSlideTimerRef.current = null
    }, 280)
  }, [])

  // Clean up any running animation strictly on unmount (not on surah change).
  useEffect(() => {
    return () => {
      cancelAnimation()
      if (desktopSlideTimerRef.current !== null) {
        window.clearTimeout(desktopSlideTimerRef.current)
      }
    }
  }, [cancelAnimation])

  const animateProgress = useCallback(
    (
      from: number,
      to: number,
      durationMs: number,
      easing: (t: number) => number,
      onDone: () => void,
    ) => {
      cancelAnimation()
      const startTime = performance.now()

      const tick = (now: number) => {
        const active = sessionRef.current
        if (!active) return

        const elapsed = now - startTime
        const t = durationMs <= 0 ? 1 : Math.min(1, elapsed / durationMs)
        const eased = easing(t)
        const current = from + (to - from) * eased
        progressRef.current = current

        if (domRefsRef.current) {
          applyBookTurnFrame(
            domRefsRef.current,
            current,
            active.direction,
            active.geometry,
            active.grabYRatio,
          )
        }

        if (t < 1) {
          rafIdRef.current = window.requestAnimationFrame(tick)
        } else {
          rafIdRef.current = null
          onDone()
        }
      }

      rafIdRef.current = window.requestAnimationFrame(tick)
    },
    [cancelAnimation],
  )

  const createSession = useCallback(
    (
      direction: BookTurnDirection,
      fromSurah: QuranSurah,
      fromVerses: Array<QuranVerse>,
      targetSurah: QuranSurah,
      targetVerses: Array<QuranVerse>,
      geometry: BookStageGeometry,
      grabYRatio = 0.14,
    ): BookTurnSession => {
      const bookmarks = useBookmarksStore.getState()
      const currentSlice = captureVisibleSheetSlice(
        containerRef.current,
        fromSurah,
        fromVerses,
        geometry,
        bookmarks.isBookmarked(fromSurah.id),
      )
      const targetSlice = createTopSheetSlice(
        targetSurah,
        targetVerses,
        geometry,
        bookmarks.isBookmarked(targetSurah.id),
      )

      turnCounterRef.current += 1

      return {
        id: turnCounterRef.current,
        direction,
        geometry,
        grabYRatio,
        underSheet: targetSlice,
        topSheet: currentSlice,
      }
    },
    [],
  )

  /**
   * Starts a full programmatic 3D page turn (used by Prev/Next links,
   * bottom nav links, side arrows, and keyboard ArrowLeft/ArrowRight).
   */
  const turnToSurah = useCallback(
    (targetSurahId: number) => {
      const currentSurah = surahRef.current
      if (
        targetSurahId === currentSurah.id ||
        targetSurahId < 1 ||
        targetSurahId > 114
      ) {
        return
      }

      if (prefersReducedMotion()) {
        initiatedTargetRef.current = targetSurahId
        onNavigateRef.current(targetSurahId)
        return
      }

      const direction: BookTurnDirection =
        targetSurahId > currentSurah.id ? 'next' : 'prev'

      // Desktop uses a clean, unclipped horizontal slide instead of the 3D peel
      if (!isMobileBookViewport()) {
        finishSession()
        initiatedTargetRef.current = targetSurahId
        onNavigateRef.current(targetSurahId)
        window.scrollTo({ top: 0, behavior: 'instant' })
        triggerDesktopSlide(direction)
        return
      }

      const targetSurah = getSurahById(targetSurahId)
      if (!targetSurah) return

      const launchTurn = (resolvedTargetVerses: Array<QuranVerse>) => {
        cancelAnimation()
        const geometry = measureBookStageGeometry(containerRef.current)
        const nextSession = createSession(
          direction,
          surahRef.current,
          versesRef.current,
          targetSurah,
          resolvedTargetVerses,
          geometry,
        )

        sessionRef.current = nextSession
        progressRef.current = 0
        setInitialProgress(0)
        setSession(nextSession)

        initiatedTargetRef.current = targetSurahId
        onNavigateRef.current(targetSurahId)
        window.scrollTo({ top: 0, behavior: 'instant' })

        const durationMs = geometry.isWide ? 520 : 440
        animateProgress(0, 1, durationMs, easeBookTurn, finishSession)
      }

      const cached = getCachedVersesBySurah(targetSurahId)
      if (cached) {
        launchTurn(cached)
        return
      }

      // Rare uncached target (e.g. direct jump): load quickly then flip cleanly.
      void prefetchSurah(targetSurahId).then((loaded) => {
        launchTurn(loaded ?? [])
      })
    },
    [
      animateProgress,
      cancelAnimation,
      createSession,
      finishSession,
      triggerDesktopSlide,
    ],
  )

  // Handle external surah-to-surah navigations (browser Back/Forward or AudioPlayer).
  useEffect(() => {
    const prev = prevRenderedRef.current
    prevRenderedRef.current = { surah, verses }

    if (prev.surah.id === surah.id) {
      return
    }

    // If this transition was already initiated by swipe/button/keyboard, don't duplicate.
    if (initiatedTargetRef.current === surah.id) {
      initiatedTargetRef.current = null
      return
    }

    if (prefersReducedMotion()) {
      return
    }

    const direction: BookTurnDirection =
      surah.id > prev.surah.id ? 'next' : 'prev'

    if (!isMobileBookViewport()) {
      triggerDesktopSlide(direction)
      return
    }

    const geometry = measureBookStageGeometry(containerRef.current)
    const nextSession = createSession(
      direction,
      prev.surah,
      prev.verses,
      surah,
      verses,
      geometry,
    )

    sessionRef.current = nextSession
    progressRef.current = 0
    setInitialProgress(0)
    setSession(nextSession)

    const durationMs = geometry.isWide ? 500 : 420
    animateProgress(0, 1, durationMs, easeBookTurn, finishSession)
  }, [
    surah,
    verses,
    animateProgress,
    createSession,
    finishSession,
    triggerDesktopSlide,
  ])

  // Keyboard ArrowLeft / ArrowRight book flipping on desktop.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return

      const target = e.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      if (e.key === 'ArrowRight' && surahRef.current.id < 114) {
        e.preventDefault()
        turnToSurah(surahRef.current.id + 1)
      } else if (e.key === 'ArrowLeft' && surahRef.current.id > 1) {
        e.preventDefault()
        turnToSurah(surahRef.current.id - 1)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [turnToSurah])

  // Interactive 1:1 finger & desktop mouse drag-to-turn-page controller.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const gesture = {
      active: false,
      pointerType: 'touch' as 'touch' | 'mouse',
      edgeZone: null as PageEdgeZone,
      mode: 'idle' as GestureMode,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastTime: 0,
      velocityX: 0,
      direction: 'next' as BookTurnDirection,
      targetId: 0,
      dragSpan: 320,
      boundaryResetTimer: null as number | null,
    }

    const clearBoundaryTilt = () => {
      if (gesture.boundaryResetTimer !== null) {
        window.clearTimeout(gesture.boundaryResetTimer)
        gesture.boundaryResetTimer = null
      }
      container.style.transition =
        'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)'
      container.style.transform = ''
      gesture.boundaryResetTimer = window.setTimeout(() => {
        container.style.transition = ''
        container.style.transformOrigin = ''
        gesture.boundaryResetTimer = null
      }, 290)
    }

    const startInteractiveTurn = (direction: BookTurnDirection) => {
      const currentSurah = surahRef.current
      const targetId =
        direction === 'next' ? currentSurah.id + 1 : currentSurah.id - 1
      const targetSurah = getSurahById(targetId)

      if (!targetSurah) {
        gesture.mode = 'boundary'
        container.style.transition = 'none'
        container.style.transformOrigin =
          direction === 'next' ? '0% 50%' : '100% 50%'
        return
      }

      cancelAnimation()
      const geometry = measureBookStageGeometry(container)
      gesture.direction = direction
      gesture.targetId = targetId
      gesture.dragSpan = Math.max(240, Math.min(geometry.colWidth * 0.85, 440))

      const grabYRatio = Math.max(
        0,
        Math.min(
          1,
          (gesture.startY - geometry.stageTop) / geometry.stageHeight,
        ),
      )

      const cachedVerses = getCachedVersesBySurah(targetId)
      const nextSession = createSession(
        direction,
        currentSurah,
        versesRef.current,
        targetSurah,
        cachedVerses ?? [],
        geometry,
        grabYRatio,
      )

      sessionRef.current = nextSession
      progressRef.current = 0
      setInitialProgress(0)
      setSession(nextSession)

      // If neighbor chunk wasn't finished prefetching yet, hydrate sheet once ready.
      if (!cachedVerses) {
        const sessionId = nextSession.id
        void prefetchSurah(targetId).then((loaded) => {
          if (!loaded || sessionRef.current?.id !== sessionId) return
          const updatedSlice = createTopSheetSlice(
            targetSurah,
            loaded,
            geometry,
            useBookmarksStore.getState().isBookmarked(targetSurah.id),
          )
          const patched: BookTurnSession = {
            ...nextSession,
            underSheet: updatedSlice,
          }
          sessionRef.current = patched
          setInitialProgress(progressRef.current)
          setSession(patched)
        })
      }
    }

    const beginPointer = (
      clientX: number,
      clientY: number,
      pointerType: 'touch' | 'mouse',
    ): boolean => {
      if (prefersReducedMotion()) return false
      if (!isMobileBookViewport()) return false

      // Only initiate a page-peel drag when grabbing from the left or right edge
      const mainEl = container.closest('main') ?? container
      const rect = mainEl.getBoundingClientRect()
      const edgeZone = detectPageEdgeZone(clientX, rect.left, rect.width)
      if (!edgeZone) {
        return false
      }

      gesture.active = true
      gesture.pointerType = pointerType
      gesture.edgeZone = edgeZone
      gesture.mode = 'idle'
      gesture.startX = clientX
      gesture.startY = clientY
      gesture.lastX = clientX
      gesture.lastTime = performance.now()
      gesture.velocityX = 0
      return true
    }

    const movePointer = (
      clientX: number,
      clientY: number,
      preventDefault: () => void,
    ) => {
      if (!gesture.active || gesture.mode === 'scroll') return

      const dx = clientX - gesture.startX
      const dy = clientY - gesture.startY
      const now = performance.now()
      const dt = Math.max(1, now - gesture.lastTime)
      gesture.velocityX = (clientX - gesture.lastX) / dt
      gesture.lastX = clientX
      gesture.lastTime = now

      if (gesture.mode === 'idle') {
        const absX = Math.abs(dx)
        const absY = Math.abs(dy)
        const lockThreshold = gesture.pointerType === 'mouse' ? 14 : 10

        // Require inward drag matching the grabbed edge (right edge -> drag left; left edge -> drag right)
        const validInwardDrag =
          (gesture.edgeZone === 'right' && dx < -lockThreshold) ||
          (gesture.edgeZone === 'left' && dx > lockThreshold)

        if (validInwardDrag && absX > absY * 1.15) {
          gesture.mode = 'turn'
          if (gesture.pointerType === 'mouse') {
            document.body.style.cursor = 'grabbing'
            document.body.style.userSelect = 'none'
          }
          startInteractiveTurn(gesture.edgeZone === 'right' ? 'next' : 'prev')
        } else if (absY > 10 && absY >= absX) {
          gesture.mode = 'scroll'
          return
        } else {
          return
        }
      }

      preventDefault()

      if (gesture.mode === 'boundary') {
        // Gentle book-cover resistance at Surah 1 / Surah 114
        const damped = Math.max(-28, Math.min(28, dx * 0.14))
        const tiltDeg = Math.max(-7, Math.min(7, (dx / 300) * 6))
        container.style.transform = `perspective(1600px) translate3d(${damped.toFixed(1)}px, 0, 0) rotateY(${tiltDeg.toFixed(2)}deg)`
        return
      }

      const active = sessionRef.current
      if (!active) return

      const raw =
        gesture.direction === 'next'
          ? Math.max(0, -dx) / gesture.dragSpan
          : Math.max(0, dx) / gesture.dragSpan
      const p = Math.max(0, Math.min(1, raw))
      progressRef.current = p

      if (domRefsRef.current) {
        applyBookTurnFrame(
          domRefsRef.current,
          p,
          active.direction,
          active.geometry,
          active.grabYRatio,
        )
      }
    }

    const endPointer = () => {
      if (!gesture.active) return
      const wasMouseDrag =
        gesture.pointerType === 'mouse' &&
        (gesture.mode === 'turn' || gesture.mode === 'boundary')

      gesture.active = false

      if (gesture.pointerType === 'mouse') {
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }

      if (wasMouseDrag) {
        // Suppress trailing click event after a mouse book-drag
        const blockClick = (ev: MouseEvent) => {
          ev.preventDefault()
          ev.stopPropagation()
        }
        window.addEventListener('click', blockClick, {
          capture: true,
          once: true,
        })
        window.setTimeout(
          () => window.removeEventListener('click', blockClick, true),
          100,
        )
      }

      if (gesture.mode === 'boundary') {
        gesture.mode = 'idle'
        clearBoundaryTilt()
        return
      }

      if (gesture.mode !== 'turn') {
        gesture.mode = 'idle'
        return
      }

      gesture.mode = 'idle'
      const currentP = progressRef.current
      const isFlick =
        currentP > 0.04 &&
        ((gesture.direction === 'next' && gesture.velocityX < -0.35) ||
          (gesture.direction === 'prev' && gesture.velocityX > 0.35))
      const shouldCommit = currentP > 0.22 || isFlick

      if (shouldCommit && gesture.targetId >= 1 && gesture.targetId <= 114) {
        const targetId = gesture.targetId
        initiatedTargetRef.current = targetId
        onNavigateRef.current(targetId)
        window.scrollTo({ top: 0, behavior: 'instant' })

        const remaining = 1 - currentP
        const durationMs = Math.max(170, Math.round(remaining * 360))
        animateProgress(currentP, 1, durationMs, easeOutCubic, finishSession)
      } else {
        const durationMs = Math.max(150, Math.round(currentP * 260))
        animateProgress(currentP, 0, durationMs, easeOutCubic, finishSession)
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      if (isInteractiveTarget(e.target)) return
      const touch = e.touches[0]
      beginPointer(touch.clientX, touch.clientY, 'touch')
    }

    const onTouchMove = (e: TouchEvent) => {
      if (!gesture.active || gesture.pointerType !== 'touch') return
      if (e.touches.length !== 1) {
        endPointer()
        return
      }
      const touch = e.touches[0]
      movePointer(touch.clientX, touch.clientY, () => {
        if (e.cancelable) e.preventDefault()
      })
    }

    const onTouchEnd = () => {
      if (gesture.pointerType === 'touch') {
        endPointer()
      }
    }

    const onMouseMove = (e: MouseEvent) => {
      if (!gesture.active || gesture.pointerType !== 'mouse') return
      movePointer(e.clientX, e.clientY, () => e.preventDefault())
    }

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      if (gesture.pointerType === 'mouse') {
        endPointer()
      }
    }

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      if (isInteractiveTarget(e.target)) return
      if (!beginPointer(e.clientX, e.clientY, 'mouse')) return
      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    }

    container.addEventListener('touchstart', onTouchStart, { passive: true })
    container.addEventListener('touchmove', onTouchMove, { passive: false })
    container.addEventListener('touchend', onTouchEnd, { passive: true })
    container.addEventListener('touchcancel', onTouchEnd, { passive: true })
    container.addEventListener('mousedown', onMouseDown)

    return () => {
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('touchmove', onTouchMove)
      container.removeEventListener('touchend', onTouchEnd)
      container.removeEventListener('touchcancel', onTouchEnd)
      container.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [animateProgress, cancelAnimation, createSession, finishSession])

  const handleRefsReady = useCallback((refs: BookTurnDomRefs) => {
    domRefsRef.current = refs
    const active = sessionRef.current
    if (active) {
      applyBookTurnFrame(
        refs,
        progressRef.current,
        active.direction,
        active.geometry,
        active.grabYRatio,
      )
    }
  }, [])

  return {
    containerRef,
    session,
    initialProgress,
    handleRefsReady,
    turnToSurah,
    isTurning: session !== null,
    desktopSlideClass,
  }
}
