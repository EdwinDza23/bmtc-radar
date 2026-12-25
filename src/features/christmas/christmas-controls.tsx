import type { KeyboardEvent } from 'react'
import { SkipForward, Snowflake, Volume2, VolumeX } from 'lucide-react'
import { Button } from '../../components/ui/button'
import type { ChristmasSound } from './christmas-sound'

type Props = {
  enabled: boolean
  onToggle: () => void
  sound: ChristmasSound
  /** Button look of the host toolbar. */
  variant: 'outline' | 'ghost'
  buttonClassName: string
}

/** The 3D ride binds Space to play/pause on `window`; keep it on the focused button instead. */
function keepSpace(event: KeyboardEvent) {
  if (event.code === 'Space') event.nativeEvent.stopPropagation()
}

/** Christmas Mode toggle, plus the music controls while the mode is on. */
export function ChristmasControls({ enabled, onToggle, sound, variant, buttonClassName }: Props) {
  const soundTitle = sound.blocked
    ? 'Your browser blocked the music. Try again.'
    : sound.playing
      ? `Mute Christmas music (playing ${sound.songTitle})`
      : 'Play Christmas music'
  return (
    <>
      <Button
        variant={variant}
        size="icon"
        className={`${buttonClassName} christmas-button`}
        onClick={onToggle}
        onKeyDown={keepSpace}
        aria-label="Christmas Mode"
        aria-pressed={enabled}
        title={enabled ? 'Turn off Christmas Mode' : 'Turn on Christmas Mode'}
      >
        <Snowflake size={16} />
      </Button>
      {enabled && (
        <>
          <Button
            variant={variant}
            size="icon"
            className={`${buttonClassName} christmas-button`}
            onClick={sound.toggle}
            onKeyDown={keepSpace}
            aria-label="Christmas music"
            aria-pressed={sound.playing}
            title={soundTitle}
          >
            {sound.playing ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </Button>
          {sound.playing && (
            <Button
              variant={variant}
              size="icon"
              className={`${buttonClassName} christmas-button`}
              onClick={sound.next}
              onKeyDown={keepSpace}
              aria-label="Next Christmas song"
              title="Next Christmas song"
            >
              <SkipForward size={16} />
            </Button>
          )}
          <span role="status" className="sr-only">
            {sound.blocked ? soundTitle : sound.playing ? `Playing ${sound.songTitle}` : ''}
          </span>
        </>
      )}
    </>
  )
}
