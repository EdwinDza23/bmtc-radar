type YieldingScheduler = { yield?: () => Promise<void> }

/** Lets the browser paint and handle input before the caller carries on. */
export function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: YieldingScheduler }).scheduler
  if (scheduler?.yield) return scheduler.yield()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Runs `visit` over a long list in slices short enough to keep the page responsive. */
export async function forEachInSlices<T>(
  items: readonly T[],
  visit: (item: T, index: number) => void,
  sliceMs = 4,
): Promise<void> {
  let sliceEnd = performance.now() + sliceMs
  for (let index = 0; index < items.length; index += 1) {
    visit(items[index]!, index)
    // Often enough that slow items, or code that has only just loaded, cannot overrun the slice
    if (index % 8 !== 7 || performance.now() < sliceEnd) continue
    await yieldToMain()
    sliceEnd = performance.now() + sliceMs
  }
}
