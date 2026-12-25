import {
  HeadContent,
  Scripts,
  createRootRoute,
  useRouterState,
} from '@tanstack/react-router'
import { Analytics } from '@vercel/analytics/react'
import { useEffect, useRef, useState } from 'react'

import { BottomNav } from '#/components/bottom-nav'
import { Navbar } from '#/components/navbar'
import { PwaInstallPrompt } from '#/components/pwa-install-prompt'
import { AudioPlayer } from '#/components/audio-player'
import { useThemeStore } from '#/stores/theme'
import { useAudioStore } from '#/stores/audio'
import { usePwaStore } from '#/stores/pwa'
import { useProgressStore } from '#/stores/progress'
import appCss from '../styles.css?url'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      {
        name: 'theme-color',
        content: '#0d1117',
      },
      {
        name: 'apple-mobile-web-app-capable',
        content: 'yes',
      },
      {
        name: 'apple-mobile-web-app-status-bar-style',
        content: 'black-translucent',
      },
      {
        name: 'apple-mobile-web-app-title',
        content: 'Quran0',
      },
      {
        title: 'Quran0 — Read the Quran Online',
      },
      {
        name: 'description',
        content:
          'Read the Quran online with Bengali translations. Browse all 114 surahs, search by ease of learning, and follow along with transliteration.',
      },
    ],
    links: [
      {
        rel: 'icon',
        href: '/logo.png',
      },
      {
        rel: 'stylesheet',
        href: appCss,
      },
      {
        rel: 'manifest',
        href: '/manifest.webmanifest',
      },
      {
        rel: 'apple-touch-icon',
        href: '/apple-touch-icon.png',
      },
    ],
    scripts: [
      {
        children:
          "(()=>{try{const value=JSON.parse(localStorage.getItem('quran0-theme')||'null')?.state?.theme;document.documentElement.setAttribute('data-theme',['dark','white','sepia','green'].includes(value)?value:'dark')}catch{document.documentElement.setAttribute('data-theme','dark')}})()",
      },
    ],
  }),
  shellComponent: RootDocument,
})

function ThemeSync() {
  const theme = useThemeStore((s) => s.theme)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  return null
}

const TAB_ORDER = ['/progress', '/memorize', '/', '/bookmarks', '/motivation']

function getTabIndex(pathname: string): number {
  if (pathname === '/') return 2
  const idx = TAB_ORDER.findIndex(
    (tab) => tab !== '/' && pathname.startsWith(tab),
  )
  return idx
}

/**
 * Adds a smooth, unclipped 3D book-page entrance when switching top-level tabs
 * or opening a surah from the index. Surah-to-surah transitions are handled
 * directly by the full 3D physical book engine inside the surah reader.
 */
function RouteBookStage({ children }: { children: React.ReactNode }) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const prevPathRef = useRef<string | null>(null)
  const [animClass, setAnimClass] = useState('')

  useEffect(() => {
    const prev = prevPathRef.current
    prevPathRef.current = pathname

    // Skip animation on initial load/hydration
    if (prev === null || prev === pathname) {
      return
    }

    const prevIsSurah = prev.startsWith('/surah/')
    const nextIsSurah = pathname.startsWith('/surah/')

    // Surah-to-surah flips are driven by BookPageTurnOverlay
    if (prevIsSurah && nextIsSurah) {
      setAnimClass('')
      return
    }

    let nextClass = 'animate-book-open'
    if (nextIsSurah) {
      nextClass = 'animate-book-open'
    } else if (prevIsSurah) {
      nextClass = 'animate-book-close'
    } else {
      const prevIdx = getTabIndex(prev)
      const nextIdx = getTabIndex(pathname)
      if (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx) {
        nextClass =
          nextIdx > prevIdx ? 'animate-book-tab-next' : 'animate-book-tab-prev'
      }
    }

    setAnimClass('')
    const rafId = window.requestAnimationFrame(() => {
      setAnimClass(nextClass)
    })

    const clearTimer = window.setTimeout(() => {
      setAnimClass('')
    }, 380)

    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(clearTimer)
    }
  }, [pathname])

  return (
    <div className={`book-route-stage flex w-full flex-col gap-6 ${animClass}`}>
      {children}
    </div>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  // Expand bottom padding when the audio player is visible so the last
  // verse card can be scrolled fully above the floating player UI.
  const hasAudioPlayer = useAudioStore((s) => s.currentSurahId !== null)
  const { initPwaListeners } = usePwaStore()
  const logVisit = useProgressStore((s) => s.logVisit)

  useEffect(() => {
    logVisit()
  }, [logVisit])

  useEffect(() => {
    return initPwaListeners()
  }, [initPwaListeners])

  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body suppressHydrationWarning>
        <ThemeSync />
        <div className="min-h-screen overflow-x-clip bg-(--app-bg) text-(--app-text-primary)">
          <Navbar />
          <main
            className={`mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 pt-5 sm:px-6 sm:pt-8 ${
              hasAudioPlayer ? 'pb-56' : 'pb-28'
            }`}
          >
            <RouteBookStage>{children}</RouteBookStage>
          </main>
          <AudioPlayer />
          <PwaInstallPrompt />
          <BottomNav />
        </div>
        <Analytics />
        <Scripts />
      </body>
    </html>
  )
}
