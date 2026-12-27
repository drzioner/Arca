import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// tailwind-merge only knows Tailwind's own scales. Without the app's radius and shadow
// tokens (globals.css) an override such as "rounded-clear-tile" over "rounded-full" keeps
// both classes and the component's own one wins.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ["clear-card", "clear-dialog", "clear-tile", "clear-row", "clear-icon"],
      shadow: ["clear-dialog", "clear-float"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
