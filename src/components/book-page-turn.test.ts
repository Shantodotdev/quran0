import { describe, expect, it } from 'vitest'

import {
  applyDesktopSlideFrame,
  applyPaperCornerFrame,
  constrainCornerToSpine,
  getCornerCompletionPoint,
  getCornerOrigin,
  sampleProgrammaticCornerPath,
} from './book-page-turn'
import type { BookStageGeometry, BookTurnDomRefs } from './book-page-turn'
import {
  detectPageEdgeZone,
  isMobileBookViewport,
} from '#/hooks/use-book-page-turn'

const desktopGeometry: BookStageGeometry = {
  stageTop: 80,
  stageWidth: 1440,
  stageHeight: 820,
  colLeft: 384,
  colWidth: 672,
  padLeft: 24,
  padRight: 24,
  padTop: 32,
  isWide: true,
}

const mobileGeometry: BookStageGeometry = {
  stageTop: 80,
  stageWidth: 390,
  stageHeight: 760,
  colLeft: 0,
  colWidth: 390,
  padLeft: 16,
  padRight: 16,
  padTop: 20,
  isWide: false,
}

function createMockRefs(): BookTurnDomRefs {
  const svgNS = 'http://www.w3.org/2000/svg'
  return {
    underSheetEl: document.createElement('div'),
    frontClipEl: document.createElement('div'),
    flapClipEl: document.createElement('div'),
    flapMirrorEl: document.createElement('div'),
    underShadowPathEl: document.createElementNS(svgNS, 'path'),
    underShadowGradEl: document.createElementNS(svgNS, 'linearGradient'),
    frontBendPathEl: document.createElementNS(svgNS, 'path'),
    frontBendGradEl: document.createElementNS(svgNS, 'linearGradient'),
    flapDropShadowPathEl: document.createElementNS(svgNS, 'path'),
    flapDropShadowGradEl: document.createElementNS(svgNS, 'linearGradient'),
    flapCylinderPathEl: document.createElementNS(svgNS, 'path'),
    flapCylinderGradEl: document.createElementNS(svgNS, 'linearGradient'),
    flapEdgeRimPathEl: document.createElementNS(svgNS, 'path'),
  }
}

describe('2D physical paper spine constraints', () => {
  it('keeps pulled corners within both physical book-spine circles', () => {
    const W = 390
    const H = 760

    const clamped = constrainCornerToSpine(
      { x: 200, y: 900 },
      'top-right',
      W,
      H,
    )
    expect(Math.hypot(clamped.x, clamped.y)).toBeLessThanOrEqual(W + 0.01)
    expect(Math.hypot(clamped.x, clamped.y - H)).toBeLessThanOrEqual(
      Math.hypot(W, H) + 0.01,
    )
  })

  it('produces a smooth curved programmatic path from resting corner to opposite spine', () => {
    const W = 390
    const H = 760
    const start = sampleProgrammaticCornerPath(0, 'top-right', W, H)
    const mid = sampleProgrammaticCornerPath(0.4, 'top-right', W, H)
    const end = sampleProgrammaticCornerPath(1, 'top-right', W, H)

    expect(start.x).toBeCloseTo(W - 0.25, 1)
    // Mid-path arcs downward and inward like a real hand lifting the top corner
    expect(mid.y).toBeGreaterThan(40)
    expect(mid.x).toBeLessThan(W * 0.7)
    expect(end.x).toBeCloseTo(-W, 1)
  })
})

describe('applyPaperCornerFrame (2D real-paper curl)', () => {
  it('leaves the page flat at resting corner and clears cleanly at completion', () => {
    const refs = createMockRefs()
    const { colWidth: W, stageHeight: H } = mobileGeometry

    applyPaperCornerFrame(
      refs,
      getCornerOrigin('top-right', W, H),
      'top-right',
      mobileGeometry,
    )
    expect(refs.frontClipEl?.style.clipPath).toBe('none')
    expect(refs.flapClipEl?.style.opacity).toBe('0')

    applyPaperCornerFrame(
      refs,
      getCornerCompletionPoint('top-right', W, H),
      'top-right',
      mobileGeometry,
    )
    expect(refs.flapClipEl?.style.opacity).toBe('0')
    expect(refs.flapCylinderPathEl?.getAttribute('d')).toBe('')
  })

  it('follows arbitrary 2D cursor coordinates (up, down, diagonal) with full reflected paper flap', () => {
    const refs = createMockRefs()

    // Pull top-right corner down and left
    applyPaperCornerFrame(refs, { x: 160, y: 240 }, 'top-right', mobileGeometry)
    const downClip = refs.frontClipEl?.style.clipPath ?? ''
    const downFlap = refs.flapClipEl?.style.clipPath ?? ''
    expect(downClip.startsWith('polygon(')).toBe(true)
    expect(downFlap.startsWith('polygon(')).toBe(true)
    expect(Number(refs.flapClipEl?.style.opacity)).toBe(1)
    expect(refs.flapMirrorEl?.style.transform).toContain('matrix(')

    // Pull the same corner upward instead — fold polygon must dynamically change
    applyPaperCornerFrame(refs, { x: 160, y: -40 }, 'top-right', mobileGeometry)
    const upClip = refs.frontClipEl?.style.clipPath ?? ''
    expect(upClip).not.toBe(downClip)
    expect(refs.flapEdgeRimPathEl?.getAttribute('d')).toContain('M ')
  })

  it('peels symmetrically from top-left and bottom-left corners', () => {
    const refs = createMockRefs()

    applyPaperCornerFrame(refs, { x: 220, y: 180 }, 'top-left', mobileGeometry)
    expect(refs.frontClipEl?.style.clipPath.startsWith('polygon(')).toBe(true)
    expect(Number(refs.flapClipEl?.style.opacity)).toBe(1)

    applyPaperCornerFrame(
      refs,
      { x: 220, y: 540 },
      'bottom-left',
      mobileGeometry,
    )
    expect(refs.frontClipEl?.style.clipPath.startsWith('polygon(')).toBe(true)
    expect(Number(refs.flapClipEl?.style.opacity)).toBe(1)
  })
})

describe('applyDesktopSlideFrame', () => {
  it('runs a smooth dual-layer cross-slide without clipping', () => {
    const refs = createMockRefs()

    applyDesktopSlideFrame(refs, 0, 'next', desktopGeometry)
    expect(Number(refs.frontClipEl?.style.opacity)).toBe(1)
    expect(Number(refs.underSheetEl?.style.opacity)).toBe(0)

    applyDesktopSlideFrame(refs, 0.5, 'next', desktopGeometry)
    expect(refs.frontClipEl?.style.transform).toContain('translate3d(-')
    expect(refs.underSheetEl?.style.transform).toContain('translate3d(')
    expect(Number(refs.underSheetEl?.style.opacity)).toBeGreaterThan(0.5)

    applyDesktopSlideFrame(refs, 1, 'next', desktopGeometry)
    expect(Number(refs.frontClipEl?.style.opacity)).toBe(0)
    expect(Number(refs.underSheetEl?.style.opacity)).toBe(1)
  })
})

describe('edge-zone and viewport helpers', () => {
  it('activates only on left/right edges and ignores center', () => {
    expect(detectPageEdgeZone(24, 0, 390)).toBe('left')
    expect(detectPageEdgeZone(195, 0, 390)).toBeNull()
    expect(detectPageEdgeZone(365, 0, 390)).toBe('right')
  })

  it('enables 3D paper curl only on mobile viewports (< 768px)', () => {
    expect(isMobileBookViewport(390)).toBe(true)
    expect(isMobileBookViewport(767)).toBe(true)
    expect(isMobileBookViewport(768)).toBe(false)
    expect(isMobileBookViewport(1440)).toBe(false)
  })
})
