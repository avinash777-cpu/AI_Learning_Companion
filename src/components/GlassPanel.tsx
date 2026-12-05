import type { HTMLAttributes } from 'react'

interface GlassPanelProps extends HTMLAttributes<HTMLDivElement> {
  as?: 'div' | 'section' | 'aside'
}

export function GlassPanel({ className = '', children, as = 'div', ...rest }: GlassPanelProps) {
  const Tag = as
  return (
    <Tag className={`glass ${className}`.trim()} data-glass-panel {...rest}>
      {children}
    </Tag>
  )
}
