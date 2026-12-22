'use client'

import React, { useState } from 'react'

/**
 * A small preview of a file for server-rendered tables: the picture GameGrid already made for it
 * (/files/:id/thumbnail), on a quiet tile. When the file has no picture the tile stays empty: the image has
 * no alt text and is hidden from assistive technology, because the file's name is always written beside it.
 */
export function FileThumb({ id, size = 36 }: { id: number | null | undefined; size?: number }) {
  const [failedId, setFailedId] = useState<number | null>(null)
  return (
    <span className="gg-thumb" aria-hidden="true" style={{ width: size, height: size }}>
      {id && failedId !== id ? (
        // eslint-disable-next-line @next/next/no-img-element -- local thumbnail route; next/image would try to optimise it
        <img
          src={`/files/${id}/thumbnail`}
          alt=""
          loading="lazy"
          decoding="async"
          width={size}
          height={size}
          onError={() => setFailedId(id)}
        />
      ) : null}
    </span>
  )
}
