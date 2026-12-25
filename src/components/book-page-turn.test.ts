import { describe, expect, it } from 'vitest'

import { applyBookTurnFrame } from './book-page-turn'
import type { BookTurnDomRefs } from './book-page-turn'

function createMockRefs(): BookTurnDomRefs {
  return {
    leafEl: document.createElement('div'),
    underEl: document.createElement('div'),
    castShadowEl: document.createElement('div'),
    frontSheenEl: document.createElement('div'),
    frontFaceEl: document.createElement('div'),
    backFaceEl: document.createElement('div'),
  }
}

describe('applyBookTurnFrame', () => {
  it('never sets opacity on the preserve-3d leaf container so 3D faces stay unflattened', () => {
    const refs = createMockRefs()

    applyBookTurnFrame(refs, 0.85, 'next', true)

    expect(refs.leafEl?.style.opacity).toBe('')
    expect(Number(refs.backFaceEl?.style.opacity)).toBeLessThan(1)
    expect(Number(refs.backFaceEl?.style.opacity)).toBeGreaterThan(0)
  })

  it('rotates past -90deg on desktop next turns and stays crisp on mobile prev turns', () => {
    const desktopRefs = createMockRefs()
    applyBookTurnFrame(desktopRefs, 1, 'next', true)
    expect(desktopRefs.leafEl?.style.transform).toMatch(
      /rotateY\(-158(\.0+)?deg\)/,
    )

    const mobilePrevStart = createMockRefs()
    applyBookTurnFrame(mobilePrevStart, 0, 'prev', false)
    expect(mobilePrevStart.leafEl?.style.transform).toMatch(
      /rotateY\(-88(\.0+)?deg\)/,
    )

    const mobilePrevEnd = createMockRefs()
    applyBookTurnFrame(mobilePrevEnd, 1, 'prev', false)
    expect(mobilePrevEnd.leafEl?.style.transform).toMatch(
      /rotateY\(0(\.0+)?deg\)/,
    )
  })

  it('animates cast shadow and paper fold sheen during mid-turn and clears at rest', () => {
    const refs = createMockRefs()

    applyBookTurnFrame(refs, 0, 'next', true)
    expect(Number(refs.castShadowEl?.style.opacity)).toBe(0)
    expect(Number(refs.frontSheenEl?.style.opacity)).toBe(0)

    applyBookTurnFrame(refs, 0.4, 'next', true)
    expect(Number(refs.castShadowEl?.style.opacity)).toBeGreaterThan(0.1)
    expect(Number(refs.frontSheenEl?.style.opacity)).toBeGreaterThan(0.5)

    applyBookTurnFrame(refs, 1, 'next', true)
    expect(Number(refs.castShadowEl?.style.opacity)).toBe(0)
    expect(Number(refs.frontSheenEl?.style.opacity)).toBe(0)
  })
})
