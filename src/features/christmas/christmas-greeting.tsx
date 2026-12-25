import { useEffect, useState } from 'react'
import { TreePine, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { CHRISTMAS_GREETING_STORAGE_KEY } from './christmas-config'

function readDismissed(): boolean {
  try {
    return localStorage.getItem(CHRISTMAS_GREETING_STORAGE_KEY) === 'dismissed'
  } catch {
    return false
  }
}

function saveDismissed(dismissed: boolean) {
  try {
    if (dismissed) localStorage.setItem(CHRISTMAS_GREETING_STORAGE_KEY, 'dismissed')
    else localStorage.removeItem(CHRISTMAS_GREETING_STORAGE_KEY)
  } catch {
    // The greeting still closes for this tab if storage is unavailable.
  }
}

type Props = {
  active: boolean
  /** Called after dismissal, so the host can move focus off the removed button. */
  onDismiss: () => void
}

/** Seasonal greeting. Stays dismissed until Christmas Mode is turned off and on again. */
export default function ChristmasGreeting({ active, onDismiss }: Props) {
  const [dismissed, setDismissed] = useState(readDismissed)
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    if (active) return
    setDismissed(false)
    saveDismissed(false)
  }, [active])

  return (
    <AnimatePresence>
      {active && !dismissed && (
        <motion.div
          className="christmas-greeting"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.28, ease: 'easeOut' }}
        >
          <div className="christmas-greeting-strip">
            <TreePine size={17} aria-hidden="true" />
            <p>
              <strong>Merry Christmas, Bengaluru</strong>
              <small>It’s snowing on the map and in Metro 3D.</small>
            </p>
            <button
              type="button"
              aria-label="Dismiss Christmas greeting"
              onClick={() => {
                setDismissed(true)
                saveDismissed(true)
                onDismiss()
              }}
            >
              <X size={15} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
