"use client";

import type { ImgProps } from "next/dist/shared/lib/get-img-props";
import { preload } from "react-dom";

/**
 * A photo as the `<img>` next/image renders, from props the server parent
 * resolved with photoProps() (lib/image-loader.ts), attributes in
 * next/image's order, so neither the photo manifest, the variant lookup nor
 * next/image's client component ships with it (PRV-37). `priority` adds the
 * image preload next/image adds for a priority photo.
 *
 * It is a client component, as next/image's `<Image>` is: React's server
 * component renderer turns an eagerly loaded `<img>` into an image preload
 * hint in the page's RSC payload, which the browser then acts on whenever a
 * link prefetches the page, so `/seth` would preload Christine's portrait.
 */
export default function Photo({
  props,
  priority = false,
}: {
  props: ImgProps;
  priority?: boolean;
}) {
  const {
    fetchPriority,
    loading,
    width,
    height,
    decoding,
    className,
    style,
    sizes,
    srcSet,
    src,
    ...rest
  } = props;
  if (priority && src)
    preload(src, {
      as: "image",
      imageSrcSet: srcSet,
      imageSizes: sizes,
      fetchPriority,
    });
  return (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- photoProps() is next/image's own output, alt included
    <img
      {...rest}
      fetchPriority={fetchPriority}
      loading={loading}
      width={width}
      height={height}
      decoding={decoding}
      data-nimg="1"
      className={className}
      style={style}
      sizes={sizes}
      srcSet={srcSet}
      src={src}
    />
  );
}
