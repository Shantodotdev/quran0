import { useCallback, useEffect, useRef, useState } from 'react'

import {
  applyDesktopSlideFrame,
  applyPaperCornerFrame,
  captureVisibleSheetSlice,
  createTopSheetSlice,
  getCornerCompletionPoint,
  getCornerOrigin,
  measureBookStageGeometry,
  sampleProgrammaticCornerPath,
} from '#/components/book-page-turn'
import type {
  BookStageGeometry,
  BookTurnDirection,
  BookTurnDomRefs,
  BookTurnMode,
  BookTurnSession,
  PaperCorner,
  Point2D,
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
 * Returns true on mobile viewports (< 768px) where the 3D physical paper curl
 * is enabled. Desktop (>= 768px) uses a smooth unclipped cross-slide.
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
  const edgeWidth = Math.max(64, Math.min(96, colWidth * 0.2))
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

  let u = t
  for (let i = 0; i < 5; i++) {
    const x = ((ax * u + bx) * u + cx) * u - t
    const dx = (3 * ax * u + 2 * bx) * u + cx
    if (Math.abs(dx) < 1e-6) break
    u = Math.max(0, Math.min(1, u - x / dx))
  }

  return ((ay * u + by) * u + cy) * u
}

/** Smooth natural ease-in-out so button-click turns lift gently and glide cleanly */
function easePaperTurn(t: number): number {
  return sampleCubicBezier(t, 0.32, 0.04, 0.22, 1.0)
}

/** Smooth, relaxed paper-settling ease when releasing a drag in the middle */
function easeRelaxedRelease(t: number): number {
  return sampleCubicBezier(t, 0.26, 0.1, 0.2, 1.0)
}

/** Gentler deceleration curve used only when the user flicks fast */
function easeFlickRelease(t: number): number {
  return sampleCubicBezier(t, 0.18, 0.52, 0.22, 1.0)
}

function easeDesktopSlide(t: number): number {
  return sampleCubicBezier(t, 0.24, 0.8, 0.24, 1.0)
}

type PendingAnimation =
  | {
      kind: 'programmatic-peel'
      sessionId: number
      durationMs: number
    }
  | {
      kind: 'desktop-slide'
      sessionId: number
      durationMs: number
    }

/**
 * Coordinates:
 * - Mobile (< 768px): True 2D physical paper curl that follows your finger or
 *   mouse in any direction (up, down, left, right, diagonally) from the left or
 *   right edge, plus natural human-hand curved turns on Prev/Next clicks.
 * - Desktop (>= 768px): Smooth dual-layer horizontal cross-slide.
 */
export function useBookPageTurn({
  surah,
  verses,
  onNavigate,
}: UseBookPageTurnOptions) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [session, setSession] = useState<BookTurnSession | null>(null)

  const domRefsRef = useRef<BookTurnDomRefs | null>(null)
  const sessionRef = useRef<BookTurnSession | null>(null)
  const cornerPosRef = useRef<Point2D>({ x: 0, y: 0 })
  const rafIdRef = useRef<number | null>(null)
  const pendingAnimRef = useRef<PendingAnimation | null>(null)
  const isLaunchingRef = useRef(false)
  const turnCounterRef = useRef(0)

  // Always-fresh refs so native event listeners never see stale closures
  const surahRef = useRef(surah)
  const versesRef = useRef(verses)
  const onNavigateRef = useRef(onNavigate)
  surahRef.current = surah
  versesRef.current = verses
  onNavigateRef.current = onNavigate

  const prevRenderedRef = useRef<{
    surah: QuranSurah
    verses: Array<QuranVerse>
  }>({ surah, verses })
  const initiatedTargetRef = useRef<number | null>(null)

  const cancelAnimation = useCallback(() => {
    pendingAnimRef.current = null
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const finishSession = useCallback(() => {
    cancelAnimation()
    isLaunchingRef.current = false
    sessionRef.current = null
    domRefsRef.current = null
    setSession(null)
  }, [cancelAnimation])

  useEffect(() => {
    return () => {
      cancelAnimation()
    }
  }, [cancelAnimation])

  const runRafLoop = useCallback(
    (durationMs: number, onTick: (t: number) => void, onDone: () => void) => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      const startTime = performance.now()

      const tick = (now: number) => {
        if (!sessionRef.current) return
        const elapsed = now - startTime
        const t = durationMs <= 0 ? 1 : Math.min(1, elapsed / durationMs)
        onTick(t)

        if (t < 1) {
          rafIdRef.current = window.requestAnimationFrame(tick)
        } else {
          rafIdRef.current = null
          onDone()
        }
      }

      // Paint frame 0 immediately so there's zero startup flash
      onTick(0)
      rafIdRef.current = window.requestAnimationFrame(tick)
    },
    [],
  )

  const startPendingAnimation = useCallback(
    (refs: BookTurnDomRefs, active: BookTurnSession) => {
      const pending = pendingAnimRef.current
      if (!pending || pending.sessionId !== active.id) return
      pendingAnimRef.current = null

      if (pending.kind === 'desktop-slide') {
        runRafLoop(
          pending.durationMs,
          (t) => {
            const p = easeDesktopSlide(t)
            applyDesktopSlideFrame(refs, p, active.direction, active.geometry)
          },
          finishSession,
        )
        return
      }

      // Programmatic mobile paper turn: smooth human-hand Bezier curve from top corner
      runRafLoop(
        pending.durationMs,
        (t) => {
          const eased = easePaperTurn(t)
          const pt = sampleProgrammaticCornerPath(
            eased,
            active.corner,
            active.geometry.colWidth,
            active.geometry.stageHeight,
          )
          cornerPosRef.current = pt
          applyPaperCornerFrame(refs, pt, active.corner, active.geometry)
        },
        finishSession,
      )
    },
    [finishSession, runRafLoop],
  )

  /**
   * Smoothly animates the held paper corner from its current live 2D position
   * to a destination point (either finishing off the spine or falling back flat).
   */
  const animateCornerFromTo = useCallback(
    (
      from: Point2D,
      to: Point2D,
      durationMs: number,
      arcSagY: number,
      easing: (t: number) => number,
      onDone: () => void,
    ) => {
      runRafLoop(
        durationMs,
        (t) => {
          const active = sessionRef.current
          const refs = domRefsRef.current
          if (!active || !refs) return

          const e = easing(t)
          const pt: Point2D = {
            x: from.x + (to.x - from.x) * e,
            y: from.y + (to.y - from.y) * e + Math.sin(e * Math.PI) * arcSagY,
          }
          cornerPosRef.current = pt
          applyPaperCornerFrame(refs, pt, active.corner, active.geometry)
        },
        onDone,
      )
    },
    [runRafLoop],
  )

  const createSession = useCallback(
    (
      mode: BookTurnMode,
      direction: BookTurnDirection,
      corner: PaperCorner,
      fromSurah: QuranSurah,
      fromVerses: Array<QuranVerse>,
      targetSurah: QuranSurah,
      targetVerses: Array<QuranVerse>,
      geometry: BookStageGeometry,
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
        mode,
        direction,
        corner,
        geometry,
        underSheet: targetSlice,
        topSheet: currentSlice,
      }
    },
    [],
  )

  /**
   * Programmatic page turn (Prev/Next buttons, desktop side arrows, keyboard).
   * Starts cleanly at t=0 once overlay refs mount so the corner lift is never skipped.
   */
  const turnToSurah = useCallback(
    (targetSurahId: number) => {
      // Wait for an active page turn to finish so rapid clicks never chop off
      // or speed up the physical page animation.
      if (sessionRef.current !== null || isLaunchingRef.current) {
        return
      }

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
      const mode: BookTurnMode = isMobileBookViewport() ? 'peel' : 'slide'
      const corner: PaperCorner =
        direction === 'next' ? 'top-right' : 'top-left'

      const targetSurah = getSurahById(targetSurahId)
      if (!targetSurah) return

      const launchTurn = (resolvedTargetVerses: Array<QuranVerse>) => {
        isLaunchingRef.current = false
        cancelAnimation()
        const geometry = measureBookStageGeometry(containerRef.current)
        const nextSession = createSession(
          mode,
          direction,
          corner,
          surahRef.current,
          versesRef.current,
          targetSurah,
          resolvedTargetVerses,
          geometry,
        )

        cornerPosRef.current = getCornerOrigin(
          corner,
          geometry.colWidth,
          geometry.stageHeight,
        )
        sessionRef.current = nextSession
        pendingAnimRef.current = {
          kind: mode === 'peel' ? 'programmatic-peel' : 'desktop-slide',
          sessionId: nextSession.id,
          durationMs: mode === 'peel' ? 680 : 400,
        }
        setSession(nextSession)

        initiatedTargetRef.current = targetSurahId
        onNavigateRef.current(targetSurahId)
        window.scrollTo({ top: 0, behavior: 'instant' })
      }

      const cached = getCachedVersesBySurah(targetSurahId)
      if (cached) {
        launchTurn(cached)
        return
      }

      isLaunchingRef.current = true
      void prefetchSurah(targetSurahId)
        .then((loaded) => {
          launchTurn(loaded ?? [])
        })
        .catch(() => {
          isLaunchingRef.current = false
        })
    },
    [cancelAnimation, createSession],
  )

  // Handle external surah-to-surah navigations (browser Back/Forward or AudioPlayer).
  useEffect(() => {
    const prev = prevRenderedRef.current
    prevRenderedRef.current = { surah, verses }

    if (prev.surah.id === surah.id) {
      return
    }

    if (initiatedTargetRef.current === surah.id) {
      initiatedTargetRef.current = null
      return
    }

    if (prefersReducedMotion()) {
      return
    }

    const direction: BookTurnDirection =
      surah.id > prev.surah.id ? 'next' : 'prev'
    const mode: BookTurnMode = isMobileBookViewport() ? 'peel' : 'slide'
    const corner: PaperCorner = direction === 'next' ? 'top-right' : 'top-left'

    const geometry = measureBookStageGeometry(containerRef.current)
    const nextSession = createSession(
      mode,
      direction,
      corner,
      prev.surah,
      prev.verses,
      surah,
      verses,
      geometry,
    )

    cornerPosRef.current = getCornerOrigin(
      corner,
      geometry.colWidth,
      geometry.stageHeight,
    )
    sessionRef.current = nextSession
    pendingAnimRef.current = {
      kind: mode === 'peel' ? 'programmatic-peel' : 'desktop-slide',
      sessionId: nextSession.id,
      durationMs: mode === 'peel' ? 600 : 360,
    }
    setSession(nextSession)
  }, [surah, verses, createSession])

  // Keyboard ArrowLeft / ArrowRight navigation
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

  // Interactive 2D real-paper edge drag controller (mobile viewports < 768px)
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
      corner: 'top-right' as PaperCorner,
      targetId: 0,
      geometry: null as BookStageGeometry | null,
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
      const localStartY = gesture.startY - geometry.stageTop
      const isBottomGrab = localStartY > geometry.stageHeight * 0.58

      const corner: PaperCorner =
        direction === 'next'
          ? isBottomGrab
            ? 'bottom-right'
            : 'top-right'
          : isBottomGrab
            ? 'bottom-left'
            : 'top-left'

      gesture.direction = direction
      gesture.corner = corner
      gesture.targetId = targetId
      gesture.geometry = geometry

      const cachedVerses = getCachedVersesBySurah(targetId)
      const nextSession = createSession(
        'peel',
        direction,
        corner,
        currentSurah,
        versesRef.current,
        targetSurah,
        cachedVerses ?? [],
        geometry,
      )

      cornerPosRef.current = getCornerOrigin(
        corner,
        geometry.colWidth,
        geometry.stageHeight,
      )
      sessionRef.current = nextSession
      setSession(nextSession)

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
          setSession(patched)
        })
      }
    }

    const computeLiveCornerPoint = (
      clientX: number,
      clientY: number,
      geometry: BookStageGeometry,
      corner: PaperCorner,
    ): Point2D => {
      const W = geometry.colWidth
      const H = geometry.stageHeight
      const origin = getCornerOrigin(corner, W, H)

      const dx = clientX - gesture.startX
      const dy = clientY - gesture.startY

      // Map horizontal drag smoothly across the full 2*W physical fold span so
      // dragging edge-to-edge on mobile peels the entire sheet while keeping
      // vertical up/down cursor motion 1:1 responsive like real paper.
      const isRight = corner === 'top-right' || corner === 'bottom-right'
      const isTop = corner === 'top-right' || corner === 'top-left'
      const inwardDx = isRight ? Math.min(0, dx) : Math.max(0, dx)

      // Gentle vertical peel sag gives natural paper weight even on purely horizontal drags
      const naturalSag =
        (isTop ? 1 : -1) * Math.min(44, Math.abs(inwardDx) * 0.14)

      // If grabbed near the corner, follow cursor Y directly; if grabbed mid-edge,
      // blend smoothly from the corner so there is zero jump on frame 1 while still
      // responding freely when moving up, down, left, or right!
      const localCurrY = clientY - geometry.stageTop
      const distFromCornerY = Math.abs(
        gesture.startY - geometry.stageTop - origin.y,
      )
      const directBlend =
        distFromCornerY < 110 ? 1 : Math.min(1, Math.hypot(dx, dy) / 220) * 0.65

      const deltaDrivenY = origin.y + dy * 1.25 + naturalSag
      const targetY =
        deltaDrivenY * (1 - directBlend) +
        (localCurrY + naturalSag * 0.3) * directBlend

      return {
        x: origin.x + inwardDx * 1.85,
        y: targetY,
      }
    }

    const beginPointer = (
      clientX: number,
      clientY: number,
      pointerType: 'touch' | 'mouse',
    ): boolean => {
      if (prefersReducedMotion()) return false
      if (!isMobileBookViewport()) return false
      if (sessionRef.current !== null || isLaunchingRef.current) return false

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
      gesture.geometry = null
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
        const lockThreshold = gesture.pointerType === 'mouse' ? 10 : 8

        const validInwardDrag =
          (gesture.edgeZone === 'right' && dx < -lockThreshold) ||
          (gesture.edgeZone === 'left' && dx > lockThreshold)

        if (validInwardDrag && absX > absY * 0.9) {
          gesture.mode = 'turn'
          if (gesture.pointerType === 'mouse') {
            document.body.style.cursor = 'grabbing'
            document.body.style.userSelect = 'none'
          }
          startInteractiveTurn(gesture.edgeZone === 'right' ? 'next' : 'prev')
        } else if (absY > 12 && absY > absX * 1.3) {
          gesture.mode = 'scroll'
          return
        } else {
          return
        }
      }

      preventDefault()

      if (gesture.mode === 'boundary') {
        const damped = Math.max(-28, Math.min(28, dx * 0.14))
        const tiltDeg = Math.max(-7, Math.min(7, (dx / 300) * 6))
        container.style.transform = `perspective(1600px) translate3d(${damped.toFixed(1)}px, 0, 0) rotateY(${tiltDeg.toFixed(2)}deg)`
        return
      }

      const active = sessionRef.current
      const geometry = gesture.geometry ?? active?.geometry
      if (!active || !geometry) return

      const cornerPt = computeLiveCornerPoint(
        clientX,
        clientY,
        geometry,
        active.corner,
      )
      cornerPosRef.current = cornerPt

      if (domRefsRef.current) {
        applyPaperCornerFrame(
          domRefsRef.current,
          cornerPt,
          active.corner,
          geometry,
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
      const active = sessionRef.current
      if (!active) return

      const W = active.geometry.colWidth
      const H = active.geometry.stageHeight
      const currentPt = cornerPosRef.current
      const isRight =
        active.corner === 'top-right' || active.corner === 'bottom-right'
      const progress = isRight
        ? Math.max(0, Math.min(1, (W - currentPt.x) / (2 * W)))
        : Math.max(0, Math.min(1, currentPt.x / (2 * W)))

      const absVelocity = Math.abs(gesture.velocityX)
      const isFlick =
        progress > 0.05 &&
        ((gesture.direction === 'next' && gesture.velocityX < -0.45) ||
          (gesture.direction === 'prev' && gesture.velocityX > 0.45))
      const shouldCommit = progress > 0.25 || isFlick

      if (shouldCommit && gesture.targetId >= 1 && gesture.targetId <= 114) {
        const targetId = gesture.targetId
        initiatedTargetRef.current = targetId
        onNavigateRef.current(targetId)
        window.scrollTo({ top: 0, behavior: 'instant' })

        const dest = getCornerCompletionPoint(active.corner, W, H)
        const remaining = 1 - progress
        // Keep the paper settle smooth and relaxed when released gently mid-page;
        // only move slightly quicker when the user intentionally flicks fast.
        const isFastFlick = isFlick && absVelocity > 0.85
        const durationMs = isFastFlick
          ? Math.max(380, Math.round(remaining * 580))
          : Math.max(520, Math.round(remaining * 820))
        const sag =
          (active.corner === 'top-right' || active.corner === 'top-left'
            ? 1
            : -1) * Math.min(36, remaining * 48)
        animateCornerFromTo(
          currentPt,
          dest,
          durationMs,
          sag,
          isFastFlick ? easeFlickRelease : easeRelaxedRelease,
          finishSession,
        )
      } else {
        const origin = getCornerOrigin(active.corner, W, H)
        const durationMs = Math.max(380, Math.round(progress * 640))
        animateCornerFromTo(
          currentPt,
          origin,
          durationMs,
          0,
          easeRelaxedRelease,
          finishSession,
        )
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
  }, [animateCornerFromTo, cancelAnimation, createSession, finishSession])

  const handleRefsReady = useCallback(
    (refs: BookTurnDomRefs) => {
      domRefsRef.current = refs
      const active = sessionRef.current
      if (!active) return

      if (pendingAnimRef.current?.sessionId === active.id) {
        startPendingAnimation(refs, active)
        return
      }

      if (active.mode === 'peel') {
        applyPaperCornerFrame(
          refs,
          cornerPosRef.current,
          active.corner,
          active.geometry,
        )
      }
    },
    [startPendingAnimation],
  )

  return {
    containerRef,
    session,
    handleRefsReady,
    turnToSurah,
    isTurning: session !== null,
  }
}
