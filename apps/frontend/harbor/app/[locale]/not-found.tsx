/**
 * Next takes the title of every answer with status 404 from this file, also
 * when a page of ours is what it shows (./[...rest]/page.tsx).
 */
export { generateMetadata } from './[...rest]/page';

/** Not shown: no page calls notFound() for a visitor (middleware.ts). */
export default function NotFound() {
  return null;
}
