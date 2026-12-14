import React, { useId } from "react";

/** 工作台与解锁页共用的水墨插画。随主题换色，不读取作品内容。 */
export function InkLandscape() {
  const id = useId();
  return (
    <svg
      className="zz-landscape"
      viewBox="0 0 560 210"
      fill="none"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMaxYMax meet"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <circle cx="341" cy="71" r="32" fill="var(--zz-decide)" opacity=".79" />
      <g fill={`url(#${id})`}>
        <path
          opacity=".23"
          d="M0 147 96 106 123 108 140 95 160 89 209 42 228 52 253 80 266 77 314 107 349 91 391 70 409 77 475 36 507 48 531 30 560 21V164H0Z"
        />
        <path
          opacity=".38"
          d="M10 168 59 148 80 149 122 131 133 134 169 117 188 112 241 83 258 90 273 102 291 106 324 126 359 117 373 120 442 84 457 65 474 69 506 51 519 56 560 32V174H0Z"
        />
        <path
          opacity=".64"
          d="M215 162 283 145 306 146 361 129 392 112 405 114 418 110 435 113 459 99 469 101 482 92 503 95 532 77 548 78 560 68V176Z"
        />
        <path
          opacity=".52"
          d="M28 174 89 153 125 154 158 140 184 142 217 136 237 141 251 140 304 155 335 159 344 163Z"
        />
      </g>
      <g fill="currentColor">
        <path
          opacity=".73"
          d="M560 103 527 118 511 117 476 130 457 129 439 138 415 142 391 151 368 155 422 158 398 161 560 164Z"
        />
        <path d="M431 91v-9h1v9q3 6 12 7l-7 2v5l10 4-9 1v6l11 4-10 1v6l12 5-11 1v8h-17v-8l-11-1 12-5v-6l-10-1 11-4v-6l-9-1 10-4v-5l-7-2q9-1 12-7Z" />
        <path d="M236 178q24 6 52-1l-9 6h-33Zm16 0q4-15 12-5l2 5Zm-9-2 2-8 3 9Z" />
        <circle cx="245" cy="166" r="1.8" />
        <path
          opacity=".8"
          d="M560 152q-25 0-49 14l-34 4-12 6-41 2-16 4-24 3 90 1-14 3 75 3-42 4-54 3-41 11h162Z"
        />
      </g>
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M237 171l23 15M258 63q6-1 11 5 0-6 7-8m5-12q6 0 8 4 2-6 9-7m-29-7q4 0 6 3 2-4 6-4" />
        <path
          opacity=".44"
          d="M144 177h63m-32 9h51m7 1h53m11-11h58m-92 15h38m19-7h53m-42 12h79m-52-26h72m-21 22h31M85 172h29"
        />
      </g>
    </svg>
  );
}
