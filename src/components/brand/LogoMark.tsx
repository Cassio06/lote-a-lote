import type { SVGProps } from 'react'

type LogoMarkProps = Omit<SVGProps<SVGSVGElement>, 'width' | 'height' | 'viewBox'> & {
  /** Lado do símbolo em pixels. */
  readonly size?: number
}

/** Símbolo "dois L" da marca. O nome "Lote a Lote" fica em texto ao lado. */
export function LogoMark({ size = 40, 'aria-label': ariaLabel, ...props }: LogoMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      data-testid="logo-mark"
      aria-hidden={ariaLabel ? undefined : true}
      aria-label={ariaLabel}
      role={ariaLabel ? 'img' : undefined}
      focusable="false"
      {...props}
    >
      <rect width="64" height="64" rx="14" fill="#4FD1A1" />
      <path d="M17 13V47H35" stroke="#06281C" strokeWidth="7" fill="none" strokeLinecap="square" />
      <path d="M47 51V17H29" stroke="#06281C" strokeWidth="7" fill="none" strokeLinecap="square" />
      <rect x="28.5" y="28.5" width="7" height="7" fill="#06281C" />
    </svg>
  )
}
