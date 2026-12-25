import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, ChevronLeft, ChevronRight, Play } from 'lucide-react'

import { getSurahById } from '#/data/quran/quran-data'
import type { QuranSurah, QuranVerse } from '#/data/quran/types'

export type BookTurnDirection = 'next' | 'prev'
export type BookTurnMode = 'peel' | 'slide'

export interface BookStageGeometry {
  stageTop: number
  stageWidth: number
  stageHeight: number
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
  mode: BookTurnMode
  direction: BookTurnDirection
  geometry: BookStageGeometry
  /** Vertical drag origin ratio (0 = top, 1 = bottom). Defaults near top (0.14). */
  grabYRatio: number
  /** Target surah resting underneath / sliding in */
  underSheet: BookSheetSlice
  /** Current surah peeling away ('peel') or sliding out ('slide') */
  topSheet: BookSheetSlice
}

export interface BookTurnDomRefs {
  /** Incoming/revealed page container (animated on desktop slide, static on mobile peel) */
  underSheetEl: HTMLDivElement | null
  /** Clipped front face of the peeling/outgoing page */
  frontClipEl: HTMLDivElement | null
  /** Full-viewport container clipped to the curved curled-over paper back */
  flapClipEl: HTMLDivElement | null
  /** Reflected translucent reverse copy of the page inside the curled flap */
  flapMirrorEl: HTMLDivElement | null
  /** SVG path for soft shadow cast onto the revealed page underneath */
  underShadowPathEl: SVGPathElement | null
  /** SVG linearGradient for the under-page cast shadow */
  underShadowGradEl: SVGLinearGradientElement | null
  /** SVG path for subtle bend shadow on the front edge right before the curl */
  frontBendPathEl: SVGPathElement | null
  /** SVG linearGradient for the front edge curl-up shading */
  frontBendGradEl: SVGLinearGradientElement | null
  /** SVG path for soft drop shadow cast by the curled flap onto the page below */
  flapDropShadowPathEl: SVGPathElement | null
  /** SVG linearGradient for the curled flap drop shadow */
  flapDropShadowGradEl: SVGLinearGradientElement | null
  /** SVG path for the cylindrical paper highlight & shading on the curled flap */
  flapCylinderPathEl: SVGPathElement | null
  /** SVG linearGradient for the cylindrical paper highlight */
  flapCylinderGradEl: SVGLinearGradientElement | null
}

interface Point {
  x: number
  y: number
}

const CURVE_SAMPLES = 10

/**
 * Measures the active reading column inside <main> and the full viewport stage
 * below the sticky navbar so curved page peels align pixel-for-pixel.
 */
export function measureBookStageGeometry(
  contentEl: HTMLElement | null,
): BookStageGeometry {
  const stageWidth = window.innerWidth
  const fallbackWidth = Math.min(stageWidth, 672)
  const fallbackLeft = Math.max(0, (stageWidth - fallbackWidth) / 2)

  const navHeader = document.querySelector('body > div > header')
  const stageTop = navHeader
    ? Math.max(0, Math.round(navHeader.getBoundingClientRect().bottom))
    : 80
  const stageHeight = Math.max(320, window.innerHeight - stageTop)

  const mainEl = contentEl?.closest('main')
  if (!mainEl) {
    return {
      stageTop,
      stageWidth,
      stageHeight,
      colLeft: fallbackLeft,
      colWidth: fallbackWidth,
      padLeft: stageWidth >= 640 ? 24 : 16,
      padRight: stageWidth >= 640 ? 24 : 16,
      padTop: stageWidth >= 640 ? 32 : 20,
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
    stageWidth,
    stageHeight,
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
 * verses) so even 286-verse surahs stay locked at 60/120fps during page curls.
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
 * Clips a convex polygon against half-plane (p.x * nx + p.y * ny <= limit).
 */
function clipPolygonHalfPlane(
  poly: Array<Point>,
  nx: number,
  ny: number,
  limit: number,
): Array<Point> {
  if (poly.length === 0) return []
  const output: Array<Point> = []

  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i]
    const prev = poly[(i + poly.length - 1) % poly.length]
    const dCurr = curr.x * nx + curr.y * ny - limit
    const dPrev = prev.x * nx + prev.y * ny - limit
    const currInside = dCurr <= 1e-4
    const prevInside = dPrev <= 1e-4

    if (currInside !== prevInside) {
      const denom = dPrev - dCurr
      const t = Math.abs(denom) > 1e-6 ? dPrev / denom : 0.5
      output.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      })
    }

    if (currInside) {
      output.push(curr)
    }
  }

  return output
}

function reflectPoint(p: Point, nx: number, ny: number, c: number): Point {
  const d = p.x * nx + p.y * ny - c
  return {
    x: p.x - 2 * d * nx,
    y: p.y - 2 * d * ny,
  }
}

function sampleQuadBezier(
  a: Point,
  ctrl: Point,
  b: Point,
  steps: number,
): Array<Point> {
  const pts: Array<Point> = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const inv = 1 - t
    pts.push({
      x: inv * inv * a.x + 2 * inv * t * ctrl.x + t * t * b.x,
      y: inv * inv * a.y + 2 * inv * t * ctrl.y + t * t * b.y,
    })
  }
  return pts
}

/**
 * Replaces the straight edge on line (x*nx + y*ny = c) inside a clipped
 * convex polygon with a softly bowed quadratic Bezier arc so the paper crease
 * curves naturally instead of folding like sharp origami.
 */
function bowPolygonCreaseEdge(
  poly: Array<Point>,
  nx: number,
  ny: number,
  c: number,
  bowAmount: number,
): { polygon: Array<Point>; a: Point; b: Point; ctrl: Point } | null {
  if (poly.length < 3) return null

  const onLineIndices: Array<number> = []
  for (let i = 0; i < poly.length; i++) {
    const d = Math.abs(poly[i].x * nx + poly[i].y * ny - c)
    if (d < 0.75) {
      onLineIndices.push(i)
    }
  }

  if (onLineIndices.length < 2) return null

  // Find the consecutive edge (i -> next) lying on the fold line
  let edgeStart = -1
  let edgeEnd = -1
  for (const idx of onLineIndices) {
    const next = (idx + 1) % poly.length
    if (onLineIndices.includes(next)) {
      edgeStart = idx
      edgeEnd = next
      break
    }
  }

  if (edgeStart === -1 || edgeEnd === -1) return null

  const a = poly[edgeStart]
  const b = poly[edgeEnd]
  const midX = (a.x + b.x) * 0.5
  const midY = (a.y + b.y) * 0.5
  const ctrl: Point = {
    x: midX + nx * bowAmount,
    y: midY + ny * bowAmount,
  }

  const arc = sampleQuadBezier(a, ctrl, b, CURVE_SAMPLES)
  const curved: Array<Point> = []

  // Traverse all vertices in order, splicing the curved arc between edgeStart and edgeEnd
  for (let i = 0; i < poly.length; i++) {
    if (i === edgeStart) {
      for (const pt of arc) {
        curved.push(pt)
      }
    } else if (i === edgeEnd) {
      // Already included as the final point of `arc`
      continue
    } else {
      curved.push(poly[i])
    }
  }

  return { polygon: curved, a, b, ctrl }
}

function toCssPolygon(pts: Array<Point>): string {
  return `polygon(${pts.map((p) => `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`).join(', ')})`
}

function toSvgPath(pts: Array<Point>): string {
  if (pts.length === 0) return ''
  const [first, ...rest] = pts
  return `M ${first.x.toFixed(1)} ${first.y.toFixed(1)} ${rest.map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')} Z`
}

function setLinearGradientCoords(
  el: SVGLinearGradientElement | null,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
) {
  if (!el) return
  el.setAttribute('x1', x1.toFixed(1))
  el.setAttribute('y1', y1.toFixed(1))
  el.setAttribute('x2', x2.toFixed(1))
  el.setAttribute('y2', y2.toFixed(1))
}

/**
 * Applies a single frame of the soft, curvy paper page-peel directly to DOM
 * and SVG refs at 60/120fps without triggering React re-renders.
 *
 * Progress `p` runs from 0 (resting flat on current page) to 1 (turn complete).
 * - 'next': peels smoothly from the top-right corner toward the bottom-left.
 * - 'prev': peels smoothly from the top-left corner toward the bottom-right.
 */
export function applyBookTurnFrame(
  refs: BookTurnDomRefs,
  progress: number,
  direction: BookTurnDirection,
  geometry: BookStageGeometry,
  grabYRatio = 0.14,
  mode: BookTurnMode = 'peel',
) {
  const u = Math.max(0, Math.min(1, progress))

  if (mode === 'slide') {
    // Smooth, unclipped dual-layer horizontal glide for desktop:
    // outgoing surah glides smoothly out while incoming surah glides smoothly in.
    const travel = Math.min(220, Math.max(140, geometry.colWidth * 0.28))
    const sign = direction === 'next' ? 1 : -1

    const outX = -sign * travel * u
    const outOpacity = Math.max(0, Math.pow(1 - u, 1.45))

    const inX = sign * travel * (1 - u)
    const inOpacity = Math.min(1, Math.pow(u, 0.7))

    if (refs.frontClipEl) {
      refs.frontClipEl.style.clipPath = 'none'
      refs.frontClipEl.style.transform = `translate3d(${outX.toFixed(1)}px, 0, 0)`
      refs.frontClipEl.style.opacity = outOpacity.toFixed(3)
    }

    if (refs.underSheetEl) {
      refs.underSheetEl.style.transform = `translate3d(${inX.toFixed(1)}px, 0, 0)`
      refs.underSheetEl.style.opacity = inOpacity.toFixed(3)
    }

    return
  }

  // Ensure slide transforms are neutral during mobile curved peel mode
  if (refs.underSheetEl) {
    refs.underSheetEl.style.transform = ''
    refs.underSheetEl.style.opacity = '1'
  }
  if (refs.frontClipEl) {
    refs.frontClipEl.style.transform = ''
    refs.frontClipEl.style.opacity = '1'
  }

  const W = geometry.colWidth
  const H = geometry.stageHeight
  const ox = geometry.colLeft

  const clearOverlayPaths = () => {
    if (refs.flapClipEl) {
      refs.flapClipEl.style.clipPath = 'polygon(0 0, 0 0, 0 0)'
      refs.flapClipEl.style.opacity = '0'
    }
    if (refs.underShadowPathEl) refs.underShadowPathEl.setAttribute('d', '')
    if (refs.frontBendPathEl) refs.frontBendPathEl.setAttribute('d', '')
    if (refs.flapDropShadowPathEl) {
      refs.flapDropShadowPathEl.setAttribute('d', '')
    }
    if (refs.flapCylinderPathEl) refs.flapCylinderPathEl.setAttribute('d', '')
  }

  if (u <= 0.002) {
    if (refs.frontClipEl) {
      refs.frontClipEl.style.clipPath = 'none'
    }
    clearOverlayPaths()
    return
  }

  if (u >= 0.998) {
    if (refs.frontClipEl) {
      refs.frontClipEl.style.clipPath = 'polygon(0 0, 0 0, 0 0)'
    }
    clearOverlayPaths()
    return
  }

  // Diagonal peel angle tilted from the top corner so the top always opens
  // first with a graceful, natural arc; adapts gently to where the user grabbed.
  const clampedGrab = Math.max(0, Math.min(1, grabYRatio))
  const startTiltDeg = 33 - clampedGrab * 15 // ~31deg from top, ~18deg from bottom
  const tiltDeg = startTiltDeg * (1 - 0.48 * u)
  const phi = (tiltDeg * Math.PI) / 180

  // Unit normal pointing toward the peeling top corner:
  // 'next' -> up-right (+cos, -sin); 'prev' -> up-left (-cos, -sin).
  const dirSign = direction === 'next' ? 1 : -1
  const nx = dirSign * Math.cos(phi)
  const ny = -Math.sin(phi)

  const pageRect: Array<Point> = [
    { x: 0, y: 0 },
    { x: W, y: 0 },
    { x: W, y: H },
    { x: 0, y: H },
  ]

  // Project rectangle extremes onto normal so u=0 touches the peeling top corner
  // and u=1 cleanly clears the opposite bottom corner.
  const projections = pageRect.map((pt) => pt.x * nx + pt.y * ny)
  const sMax = Math.max(...projections)
  const sMin = Math.min(...projections)
  const c = sMax - u * (sMax - sMin)

  // Gentle organic curve arch along the fold line (peaks mid-turn, zero at endpoints)
  const arcBell = Math.sin(u * Math.PI)
  const bow = Math.min(26, W * 0.042) * arcBell

  // 1. Unpeeled remaining front sheet of topSheet (page-local coordinates)
  const unpeeledRaw = clipPolygonHalfPlane(pageRect, nx, ny, c)
  const unpeeledCurved = bowPolygonCreaseEdge(unpeeledRaw, nx, ny, c, bow)

  if (refs.frontClipEl) {
    if (unpeeledCurved) {
      refs.frontClipEl.style.clipPath = toCssPolygon(unpeeledCurved.polygon)
    } else if (unpeeledRaw.length >= 3) {
      refs.frontClipEl.style.clipPath = toCssPolygon(unpeeledRaw)
    } else {
      refs.frontClipEl.style.clipPath = 'polygon(0 0, 0 0, 0 0)'
    }
  }

  // 2. Peeled portion bounded to a realistic soft paper curl width so it rolls
  // gracefully like flexible paper rather than stretching flat across the screen
  const maxCurlWidth = Math.min(W * 0.56, geometry.isWide ? 280 : 210)
  const peeledAll = clipPolygonHalfPlane(pageRect, -nx, -ny, -c)
  const peeledStrip = clipPolygonHalfPlane(peeledAll, nx, ny, c + maxCurlWidth)

  if (peeledStrip.length < 3 || !unpeeledCurved) {
    clearOverlayPaths()
    return
  }

  // Reflect peeled strip across the fold line into full-viewport stage coordinates
  // so on desktop the curved flap swings freely past the left column edge unclipped.
  const reflectedRaw = peeledStrip.map((pt) => {
    const r = reflectPoint(pt, nx, ny, c)
    return { x: r.x + ox, y: r.y }
  })

  // Apply the exact same curved Bezier arc along the fold edge (in stage coords)
  // so front page and curled back flap meet with 0px seam!
  const cStage = c + ox * nx
  const reflectedCurved = bowPolygonCreaseEdge(
    reflectedRaw,
    nx,
    ny,
    cStage,
    bow,
  )
  const flapPoly = reflectedCurved ? reflectedCurved.polygon : reflectedRaw

  // Softly fade the trailing roll only right as it starts/finishes
  const edgeFade =
    u < 0.05 ? u / 0.05 : u > 0.9 ? Math.max(0, (1 - u) / 0.1) : 1

  if (refs.flapClipEl) {
    refs.flapClipEl.style.clipPath = toCssPolygon(flapPoly)
    refs.flapClipEl.style.opacity = edgeFade.toFixed(3)
  }

  // Exact 2D reflection matrix for the translucent mirrored reverse side of the page
  if (refs.flapMirrorEl) {
    const a = 1 - 2 * nx * nx
    const b = -2 * nx * ny
    const d = 1 - 2 * ny * ny
    const tx = 2 * c * nx
    const ty = 2 * c * ny
    refs.flapMirrorEl.style.transform = `matrix(${a.toFixed(5)}, ${b.toFixed(5)}, ${b.toFixed(5)}, ${d.toFixed(5)}, ${tx.toFixed(2)}, ${ty.toFixed(2)})`
  }

  // Compute the fold line midpoint in stage coordinates for directional lighting
  const foldA = { x: unpeeledCurved.a.x + ox, y: unpeeledCurved.a.y }
  const foldB = { x: unpeeledCurved.b.x + ox, y: unpeeledCurved.b.y }
  const foldMidX = (foldA.x + foldB.x) * 0.5 + nx * bow * 0.5
  const foldMidY = (foldA.y + foldB.y) * 0.5 + ny * bow * 0.5

  // 3. Cylindrical paper highlight & crease shading across the curved curled flap
  const curlVisualDepth = Math.min(maxCurlWidth, 160 + arcBell * 80)
  if (refs.flapCylinderPathEl) {
    refs.flapCylinderPathEl.setAttribute('d', toSvgPath(flapPoly))
    refs.flapCylinderPathEl.setAttribute('opacity', edgeFade.toFixed(3))
    setLinearGradientCoords(
      refs.flapCylinderGradEl,
      foldMidX,
      foldMidY,
      foldMidX - nx * curlVisualDepth,
      foldMidY - ny * curlVisualDepth,
    )
  }

  // 4. Soft curved cast shadow on the revealed under-page (hugging the peeled side of L)
  const underShadowWidth = 42 + arcBell * 48
  const stageRect: Array<Point> = pageRect.map((pt) => ({
    x: pt.x + ox,
    y: pt.y,
  }))
  const underShadowStripRaw = clipPolygonHalfPlane(
    clipPolygonHalfPlane(stageRect, -nx, -ny, -cStage),
    nx,
    ny,
    cStage + underShadowWidth,
  )
  const underShadowCurved = bowPolygonCreaseEdge(
    underShadowStripRaw,
    nx,
    ny,
    cStage,
    bow,
  )
  if (refs.underShadowPathEl) {
    const shadowPts = underShadowCurved
      ? underShadowCurved.polygon
      : underShadowStripRaw
    refs.underShadowPathEl.setAttribute(
      'd',
      shadowPts.length >= 3 ? toSvgPath(shadowPts) : '',
    )
    refs.underShadowPathEl.setAttribute(
      'opacity',
      (edgeFade * (0.55 + arcBell * 0.45)).toFixed(3),
    )
    setLinearGradientCoords(
      refs.underShadowGradEl,
      foldMidX,
      foldMidY,
      foldMidX + nx * underShadowWidth,
      foldMidY + ny * underShadowWidth,
    )
  }

  // 5. Subtle curl-up shading right on the front page before it bends over
  const frontBendWidth = 28 + arcBell * 24
  const frontBendRaw = clipPolygonHalfPlane(
    clipPolygonHalfPlane(stageRect, nx, ny, cStage),
    -nx,
    -ny,
    -(cStage - frontBendWidth),
  )
  const frontBendCurved = bowPolygonCreaseEdge(
    frontBendRaw,
    nx,
    ny,
    cStage,
    bow,
  )
  if (refs.frontBendPathEl) {
    const bendPts = frontBendCurved ? frontBendCurved.polygon : frontBendRaw
    refs.frontBendPathEl.setAttribute(
      'd',
      bendPts.length >= 3 ? toSvgPath(bendPts) : '',
    )
    refs.frontBendPathEl.setAttribute(
      'opacity',
      (edgeFade * (0.4 + arcBell * 0.6)).toFixed(3),
    )
    setLinearGradientCoords(
      refs.frontBendGradEl,
      foldMidX,
      foldMidY,
      foldMidX - nx * frontBendWidth,
      foldMidY - ny * frontBendWidth,
    )
  }

  // 6. Floating drop shadow cast by the curled flap onto the page underneath it
  const flapShadowOffset = 18 + arcBell * 26
  const shiftedFlapShadow = flapPoly.map((pt) => ({
    x: pt.x - nx * flapShadowOffset,
    y: pt.y - ny * flapShadowOffset,
  }))
  if (refs.flapDropShadowPathEl) {
    refs.flapDropShadowPathEl.setAttribute('d', toSvgPath(shiftedFlapShadow))
    refs.flapDropShadowPathEl.setAttribute(
      'opacity',
      (edgeFade * (0.35 + arcBell * 0.5)).toFixed(3),
    )
    setLinearGradientCoords(
      refs.flapDropShadowGradEl,
      foldMidX,
      foldMidY,
      foldMidX - nx * (curlVisualDepth + flapShadowOffset),
      foldMidY - ny * (curlVisualDepth + flapShadowOffset),
    )
  }
}

interface BookPageTurnOverlayProps {
  session: BookTurnSession
  initialProgress: number
  onRefsReady: (refs: BookTurnDomRefs) => void
}

/**
 * Full-viewport soft curved page-peel overlay rendered via portal.
 *
 * Peels like a real flexible paper sheet opening from the top-right corner
 * with a curved Bezier crease, cylindrical paper highlight, subtle mirrored
 * page translucency, and floating directional shadows—never clipped at the
 * narrow desktop column boundary.
 */
export function BookPageTurnOverlay({
  session,
  initialProgress,
  onRefsReady,
}: BookPageTurnOverlayProps) {
  const underSheetRef = useRef<HTMLDivElement>(null)
  const frontClipRef = useRef<HTMLDivElement>(null)
  const flapClipRef = useRef<HTMLDivElement>(null)
  const flapMirrorRef = useRef<HTMLDivElement>(null)
  const underShadowPathRef = useRef<SVGPathElement>(null)
  const underShadowGradRef = useRef<SVGLinearGradientElement>(null)
  const frontBendPathRef = useRef<SVGPathElement>(null)
  const frontBendGradRef = useRef<SVGLinearGradientElement>(null)
  const flapDropShadowPathRef = useRef<SVGPathElement>(null)
  const flapDropShadowGradRef = useRef<SVGLinearGradientElement>(null)
  const flapCylinderPathRef = useRef<SVGPathElement>(null)
  const flapCylinderGradRef = useRef<SVGLinearGradientElement>(null)

  useEffect(() => {
    const refs: BookTurnDomRefs = {
      underSheetEl: underSheetRef.current,
      frontClipEl: frontClipRef.current,
      flapClipEl: flapClipRef.current,
      flapMirrorEl: flapMirrorRef.current,
      underShadowPathEl: underShadowPathRef.current,
      underShadowGradEl: underShadowGradRef.current,
      frontBendPathEl: frontBendPathRef.current,
      frontBendGradEl: frontBendGradRef.current,
      flapDropShadowPathEl: flapDropShadowPathRef.current,
      flapDropShadowGradEl: flapDropShadowGradRef.current,
      flapCylinderPathEl: flapCylinderPathRef.current,
      flapCylinderGradEl: flapCylinderGradRef.current,
    }
    applyBookTurnFrame(
      refs,
      initialProgress,
      session.direction,
      session.geometry,
      session.grabYRatio,
      session.mode,
    )
    onRefsReady(refs)
  }, [session, initialProgress, onRefsReady])

  if (typeof document === 'undefined') {
    return null
  }

  const { geometry, underSheet, topSheet, mode } = session
  const gradSuffix = String(session.id)

  if (mode === 'slide') {
    return createPortal(
      <div
        aria-hidden="true"
        className="fixed inset-x-0 bottom-0 z-30 pointer-events-none select-none overflow-hidden bg-(--app-bg)"
        style={{ top: `${geometry.stageTop}px` }}
      >
        <div className="relative h-full w-full">
          {/* Outgoing surah smoothly gliding out */}
          <div
            ref={frontClipRef}
            className="absolute top-0 bottom-0 overflow-hidden will-change-[transform,opacity]"
            style={{
              left: `${geometry.colLeft}px`,
              width: `${geometry.colWidth}px`,
              paddingLeft: `${geometry.padLeft}px`,
              paddingRight: `${geometry.padRight}px`,
            }}
          >
            <BookSheetContent slice={topSheet} />
          </div>

          {/* Incoming surah smoothly gliding in */}
          <div
            ref={underSheetRef}
            className="absolute top-0 bottom-0 overflow-hidden will-change-[transform,opacity]"
            style={{
              left: `${geometry.colLeft}px`,
              width: `${geometry.colWidth}px`,
              paddingLeft: `${geometry.padLeft}px`,
              paddingRight: `${geometry.padRight}px`,
              opacity: 0,
            }}
          >
            <BookSheetContent slice={underSheet} />
          </div>
        </div>
      </div>,
      document.body,
    )
  }

  return createPortal(
    <div
      aria-hidden="true"
      className="fixed inset-x-0 bottom-0 z-30 pointer-events-none select-none overflow-hidden"
      style={{ top: `${geometry.stageTop}px` }}
    >
      <div className="relative h-full w-full">
        {/* Layer 1: Revealed page sitting crisp and steady underneath */}
        <div
          ref={underSheetRef}
          className="absolute top-0 bottom-0 overflow-hidden bg-(--app-bg)"
          style={{
            left: `${geometry.colLeft}px`,
            width: `${geometry.colWidth}px`,
            paddingLeft: `${geometry.padLeft}px`,
            paddingRight: `${geometry.padRight}px`,
          }}
        >
          <BookSheetContent slice={underSheet} />
        </div>

        {/* Layer 2: Cast shadow on revealed page + floating shadow under curled flap */}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          width={geometry.stageWidth}
          height={geometry.stageHeight}
        >
          <defs>
            <linearGradient
              ref={underShadowGradRef}
              id={`book-under-shadow-${gradSuffix}`}
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="rgba(0, 0, 0, 0.42)" />
              <stop offset="35%" stopColor="rgba(0, 0, 0, 0.16)" />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
            </linearGradient>
          </defs>
          <path
            ref={underShadowPathRef}
            fill={`url(#book-under-shadow-${gradSuffix})`}
          />
        </svg>

        {/* Layer 3: Unpeeled front face of the peeling page, clipped along curved crease */}
        <div
          ref={frontClipRef}
          className="absolute top-0 bottom-0 overflow-hidden bg-(--app-bg) will-change-[clip-path]"
          style={{
            left: `${geometry.colLeft}px`,
            width: `${geometry.colWidth}px`,
            paddingLeft: `${geometry.padLeft}px`,
            paddingRight: `${geometry.padRight}px`,
          }}
        >
          <BookSheetContent slice={topSheet} />
        </div>

        {/* Layer 4: Subtle front curl-up bend shading + floating shadow under curled flap */}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          width={geometry.stageWidth}
          height={geometry.stageHeight}
        >
          <defs>
            <linearGradient
              ref={frontBendGradRef}
              id={`book-front-bend-${gradSuffix}`}
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="rgba(0, 0, 0, 0.2)" />
              <stop offset="45%" stopColor="rgba(0, 0, 0, 0.05)" />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
            </linearGradient>
            <linearGradient
              ref={flapDropShadowGradRef}
              id={`book-flap-shadow-${gradSuffix}`}
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="rgba(0, 0, 0, 0.3)" />
              <stop offset="55%" stopColor="rgba(0, 0, 0, 0.14)" />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
            </linearGradient>
          </defs>
          <path
            ref={frontBendPathRef}
            fill={`url(#book-front-bend-${gradSuffix})`}
          />
          <path
            ref={flapDropShadowPathRef}
            fill={`url(#book-flap-shadow-${gradSuffix})`}
          />
        </svg>

        {/* Layer 5: Curled-over soft paper back flap (full-viewport unclipped!) */}
        <div
          ref={flapClipRef}
          className="absolute inset-0 bg-(--app-surface) will-change-[clip-path,opacity]"
          style={{ clipPath: 'polygon(0 0, 0 0, 0 0)', opacity: 0 }}
        >
          {/* Faint mirrored reverse bleed-through of the actual page text */}
          <div
            className="absolute top-0 bottom-0"
            style={{
              left: `${geometry.colLeft}px`,
              width: `${geometry.colWidth}px`,
            }}
          >
            <div
              ref={flapMirrorRef}
              className="h-full w-full opacity-[0.16] will-change-transform"
              style={{
                transformOrigin: '0 0',
                paddingLeft: `${geometry.padLeft}px`,
                paddingRight: `${geometry.padRight}px`,
              }}
            >
              <BookSheetContent slice={topSheet} />
            </div>
          </div>
        </div>

        {/* Layer 6: Cylindrical 3D paper highlight & curved roll shading on top of flap */}
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full"
          width={geometry.stageWidth}
          height={geometry.stageHeight}
        >
          <defs>
            <linearGradient
              ref={flapCylinderGradRef}
              id={`book-flap-cyl-${gradSuffix}`}
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="rgba(0, 0, 0, 0.24)" />
              <stop offset="10%" stopColor="rgba(255, 255, 255, 0.24)" />
              <stop offset="24%" stopColor="rgba(255, 255, 255, 0.1)" />
              <stop offset="52%" stopColor="rgba(0, 0, 0, 0.04)" />
              <stop offset="84%" stopColor="rgba(0, 0, 0, 0.14)" />
              <stop offset="100%" stopColor="rgba(0, 0, 0, 0.26)" />
            </linearGradient>
          </defs>
          <path
            ref={flapCylinderPathRef}
            fill={`url(#book-flap-cyl-${gradSuffix})`}
          />
        </svg>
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
