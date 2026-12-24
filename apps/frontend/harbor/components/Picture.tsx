/** A picture of the console in the visitor's own colours. They are taken from
 *  the console on its mock backend (`pnpm --filter @tropis/helm dev:mock`). */
export function Picture({
  name,
  alt,
  width,
  height,
  first = false,
}: {
  /** With its language: `overview-zh`. */
  name: string;
  alt: string;
  width: number;
  height: number;
  /** In view when the page opens: load it before everything else. */
  first?: boolean;
}) {
  return (
    <picture>
      <source
        srcSet={`/product/${name}-dark.webp`}
        media="(prefers-color-scheme: dark)"
      />
      <img
        src={`/product/${name}-light.webp`}
        alt={alt}
        width={width}
        height={height}
        loading={first ? 'eager' : 'lazy'}
        fetchPriority={first ? 'high' : 'auto'}
      />
    </picture>
  );
}
