import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** The names index.css adds: unknown, `text-ui` would read as a colour. */
const twMerge = extendTailwindMerge<'z'>({
  extend: {
    theme: {
      text: ['tiny', 'micro', 'ui', 'figure'],
      tracking: ['caps', 'title'],
      radius: ['chip', 'control', 'panel'],
      breakpoint: ['slim', 'pair', 'rail'],
    },
    classGroups: {
      z: ['z-sticky', 'z-banner', 'z-dialog', 'z-popover', 'z-toast'],
    },
  },
});

/**
 * shadcn/ui `cn` helper — merges conditional class names and resolves
 * Tailwind conflicts (last one wins). Lives in lib/ (leaf layer): it only
 * depends on external packages, so the dependency-cruiser rules hold.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
