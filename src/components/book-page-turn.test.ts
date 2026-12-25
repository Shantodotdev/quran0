import { describe, expect, it } from 'vitest'

import { applyBookTurnFrame } from './book-page-turn'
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
  }
}

describe('applyBookTurnFrame (soft curved page peel)', () => {
  it('leaves the page flat at rest and clears all peel overlays at endpoints', () => {
    const refs = createMockRefs()

    applyBookTurnFrame(refs, 0, 'next', desktopGeometry)
    expect(refs.frontClipEl?.style.clipPath).toBe('none')
    expect(refs.flapClipEl?.style.opacity).toBe('0')
    expect(refs.underShadowPathEl?.getAttribute('d')).toBe('')

    applyBookTurnFrame(refs, 1, 'next', desktopGeometry)
    expect(refs.flapClipEl?.style.opacity).toBe('0')
    expect(refs.flapCylinderPathEl?.getAttribute('d')).toBe('')
  })

  it('peels along a curved multi-point Bezier arc from the top-right with mirrored back flap', () => {
    const refs = createMockRefs()

    applyBookTurnFrame(refs, 0.35, 'next', desktopGeometry)

    const frontClip = refs.frontClipEl?.style.clipPath ?? ''
    const flapClip = refs.flapClipEl?.style.clipPath ?? ''

    // Multi-point Bezier curve has > 10 vertices along the curved crease
    expect(frontClip.startsWith('polygon(')).toBe(true)
    expect(frontClip.split(',').length).toBeGreaterThan(10)
    expect(flapClip.startsWith('polygon(')).toBe(true)
    expect(flapClip.split(',').length).toBeGreaterThan(10)
    expect(Number(refs.flapClipEl?.style.opacity)).toBe(1)

    // Mirrored back face uses an exact 2D reflection matrix
    expect(refs.flapMirrorEl?.style.transform).toContain('matrix(')

    // Cast shadow and cylindrical paper highlight paths are populated
    expect(refs.underShadowPathEl?.getAttribute('d')).toContain('M ')
    expect(refs.flapCylinderPathEl?.getAttribute('d')).toContain('M ')
    expect(refs.flapDropShadowPathEl?.getAttribute('d')).toContain('M ')
  })

  it('peels symmetrically from the top-left corner on previous-page turns', () => {
    const refs = createMockRefs()

    // At p=0, page is completely flat
    applyBookTurnFrame(refs, 0, 'prev', mobileGeometry)
    expect(refs.frontClipEl?.style.clipPath).toBe('none')
    expect(refs.flapClipEl?.style.opacity).toBe('0')

    // At p=0.25, top-left corner has lifted and curled down-right with mirrored back flap
    applyBookTurnFrame(refs, 0.25, 'prev', mobileGeometry)
    expect(refs.frontClipEl?.style.clipPath.startsWith('polygon(')).toBe(true)
    expect(refs.flapClipEl?.style.clipPath.startsWith('polygon(')).toBe(true)
    expect(Number(refs.flapClipEl?.style.opacity)).toBe(1)
    expect(refs.flapMirrorEl?.style.transform).toContain('matrix(')

    // At p=1, current page has completely peeled away to reveal the previous surah
    applyBookTurnFrame(refs, 1, 'prev', mobileGeometry)
    expect(refs.flapClipEl?.style.opacity).toBe('0')
  })

  it('runs a smooth dual-layer cross-slide in desktop slide mode without clipping', () => {
    const refs = createMockRefs()

    applyBookTurnFrame(refs, 0, 'next', desktopGeometry, 0.14, 'slide')
    expect(Number(refs.frontClipEl?.style.opacity)).toBe(1)
    expect(Number(refs.underSheetEl?.style.opacity)).toBe(0)

    applyBookTurnFrame(refs, 0.5, 'next', desktopGeometry, 0.14, 'slide')
    expect(refs.frontClipEl?.style.transform).toContain('translate3d(-')
    expect(refs.underSheetEl?.style.transform).toContain('translate3d(')
    expect(Number(refs.underSheetEl?.style.opacity)).toBeGreaterThan(0.5)

    applyBookTurnFrame(refs, 1, 'next', desktopGeometry, 0.14, 'slide')
    expect(Number(refs.frontClipEl?.style.opacity)).toBe(0)
    expect(Number(refs.underSheetEl?.style.opacity)).toBe(1)
  })
})

describe('detectPageEdgeZone', () => {
  it('activates only on the left and right edges and ignores the center', () => {
    // Desktop column: left=384, width=672 (right=1056), edgeWidth=96
    expect(detectPageEdgeZone(400, 384, 672)).toBe('left')
    expect(detectPageEdgeZone(720, 384, 672)).toBeNull()
    expect(detectPageEdgeZone(1040, 384, 672)).toBe('right')

    // Mobile column: left=0, width=390, edgeWidth≈70
    expect(detectPageEdgeZone(24, 0, 390)).toBe('left')
    expect(detectPageEdgeZone(195, 0, 390)).toBeNull()
    expect(detectPageEdgeZone(365, 0, 390)).toBe('right')
  })
})

describe('isMobileBookViewport', () => {
  it('enables 3D curved peel only on mobile viewports (< 768px)', () => {
    expect(isMobileBookViewport(390)).toBe(true)
    expect(isMobileBookViewport(767)).toBe(true)
    expect(isMobileBookViewport(768)).toBe(false)
    expect(isMobileBookViewport(1440)).toBe(false)
  })
})
