import { useCallback, useEffect, useRef, useState } from 'react'

const VOLUME = 0.5
const FADE_IN_MS = 1_200

export type ChristmasSong = { title: string; src: string }

/** Public domain recordings; see DATA-SOURCES.md for performers and originals. */
export const CHRISTMAS_SONGS: readonly ChristmasSong[] = [
  { title: 'Jingle Bells', src: '/audio/christmas/jingle-bells.mp3' },
  {
    title: 'We Wish You a Merry Christmas',
    src: '/audio/christmas/we-wish-you-a-merry-christmas.mp3',
  },
  { title: 'Joy to the World', src: '/audio/christmas/joy-to-the-world.mp3' },
]

export function nextChristmasSongIndex(index: number): number {
  return (index + 1) % CHRISTMAS_SONGS.length
}

export type ChristmasSound = {
  playing: boolean
  /** The browser refused to play after the user asked for sound. */
  blocked: boolean
  songTitle: string
  play: () => void
  toggle: () => void
  next: () => void
}

/**
 * Christmas playlist: three songs in turn, repeating. Nothing is downloaded or played until a click
 * asks for it, so it never runs into autoplay rules. It stops with Christmas Mode and pauses while
 * the tab is hidden.
 */
export function useChristmasSound(enabled: boolean): ChristmasSound {
  const [playing, setPlaying] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [songIndex, setSongIndex] = useState(0)
  const audioRef = useRef<HTMLAudioElement | undefined>(undefined)
  const songIndexRef = useRef(0)
  const fadeRef = useRef<number | undefined>(undefined)

  const stop = useCallback(() => {
    window.clearInterval(fadeRef.current)
    const audio = audioRef.current
    audioRef.current = undefined
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    setPlaying(false)
  }, [])

  const fail = useCallback(
    (audio: HTMLAudioElement, error: unknown) => {
      // A pause or a song change also rejects play(); only the current song failing counts
      if (audioRef.current !== audio || (error as DOMException)?.name === 'AbortError') return
      stop()
      setBlocked(true)
    },
    [stop],
  )

  const playSong = useCallback(
    (index: number) => {
      songIndexRef.current = index
      setSongIndex(index)
      setBlocked(false)
      let audio = audioRef.current
      if (!audio) {
        const created = new Audio()
        audio = created
        audioRef.current = created
        created.addEventListener('ended', () => {
          if (audioRef.current === created) playSong(nextChristmasSongIndex(songIndexRef.current))
        })
        created.addEventListener('error', () => fail(created, undefined))
        created.volume = 0
        const startedAt = performance.now()
        fadeRef.current = window.setInterval(() => {
          const progress = Math.min(1, (performance.now() - startedAt) / FADE_IN_MS)
          created.volume = VOLUME * progress
          if (progress === 1) window.clearInterval(fadeRef.current)
        }, 50)
      }
      const current = audio
      current.src = CHRISTMAS_SONGS[index]!.src
      setPlaying(true)
      current.play().catch((error: unknown) => fail(current, error))
    },
    [fail],
  )

  const play = useCallback(() => {
    if (!audioRef.current) playSong(songIndexRef.current)
  }, [playSong])

  const toggle = useCallback(() => {
    setBlocked(false)
    if (audioRef.current) stop()
    else playSong(songIndexRef.current)
  }, [playSong, stop])

  const next = useCallback(() => {
    playSong(nextChristmasSongIndex(songIndexRef.current))
  }, [playSong])

  useEffect(() => {
    if (!enabled) {
      stop()
      setBlocked(false)
    }
  }, [enabled, stop])

  useEffect(() => {
    const onVisibility = () => {
      const audio = audioRef.current
      if (!audio) return
      if (document.hidden) audio.pause()
      else audio.play().catch((error: unknown) => fail(audio, error))
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [fail, stop])

  return { playing, blocked, songTitle: CHRISTMAS_SONGS[songIndex]!.title, play, toggle, next }
}
