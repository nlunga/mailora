import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/* One set, drawn on a 20-unit grid with a 1.6 stroke, so every icon matches. */
const PATHS = {
  help: (
    <>
      <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M7.9 8.1a2.1 2.1 0 1 1 3 1.9c-.6.3-.9.7-.9 1.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="10" cy="13.7" r="0.9" fill="currentColor" />
    </>
  ),
  home: (
    <>
      <path
        d="M3 10.5 10 4l7 6.5M5 9v7h10V9"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </>
  ),
  contact: (
    <>
      <rect x="3" y="3.5" width="14" height="13" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="10" cy="8.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M6.5 14c.6-1.5 1.9-2.3 3.5-2.3s2.9.8 3.5 2.3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  list: (
    <>
      <path
        d="M4 5h12M4 10h12M4 15h7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  filter: (
    <>
      <path
        d="M3.5 4.5h13l-5 6v4.5l-3 1.5v-6l-5-6Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </>
  ),
  send: (
    <>
      <path
        d="M3 9.5 16.5 3.5 13 16.5l-3.5-5-6.5-2Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="m9.5 11.5 7-8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  flow: (
    <>
      <rect x="3" y="2.5" width="6" height="4" rx="1" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="13.5" width="6" height="4" rx="1" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M6 6.5v3.5a2 2 0 0 0 2 2h4a2 2 0 0 1 2 2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  form: (
    <>
      <rect
        x="3.5"
        y="2.5"
        width="13"
        height="15"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path d="M6.5 7h7M6.5 10.5h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="6.5" y="13" width="4" height="2" rx="0.5" fill="currentColor" />
    </>
  ),
  chart: (
    <>
      <path
        d="M3.5 16.5h13M6 13.5V9M10 13.5V5M14 13.5v-6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  shield: (
    <>
      <path
        d="M10 2.5 3.5 5v4.5c0 4 2.8 7 6.5 8 3.7-1 6.5-4 6.5-8V5L10 2.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="m7 10 2 2 4-4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M3.5 5 10 10l6.5-5M6 13h4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="3" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="3" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="11" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="7.5" cy="8.5" r="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="m3.5 14.5 4-4 3 3 2-2 4 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </>
  ),
  palette: (
    <>
      <path
        d="M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.5-1.4 0-1.2-1-1.6-1-2.6 0-.8.7-1.5 1.5-1.5h1.5A3.5 3.5 0 0 0 17 8c0-2.8-3.1-5-7-5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="6.5" cy="9" r="1" fill="currentColor" />
      <circle cx="9" cy="6" r="1" fill="currentColor" />
      <circle cx="12.5" cy="6.5" r="1" fill="currentColor" />
    </>
  ),
  download: (
    <>
      <path
        d="M10 3v9M6.5 8.5 10 12l3.5-3.5M4 14.5v1.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  plug: (
    <>
      <path
        d="M8 6V3M12 6V3M6 6h8v3a4 4 0 0 1-8 0V6ZM10 13v4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  building: (
    <>
      <path
        d="M3.5 17V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1V17M12.5 8h3a1 1 0 0 1 1 1v8M2 17h16M6.5 6.5h3M6.5 9.5h3M6.5 12.5h3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  people: (
    <>
      <circle cx="8" cy="7" r="3" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M2.5 16c.8-2.6 3-4 5.5-4s4.7 1.4 5.5 4M13 4.3a3 3 0 0 1 0 5.4M15.5 12.5c1 .7 1.6 1.9 2 3.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </>
  ),
  file: (
    <>
      <path
        d="M5.5 2.5h6l3 3v12h-9v-15ZM11.5 2.5v3h3M8 9.5h4M8 12.5h4M8 15h2.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  card: (
    <>
      <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M2.5 8h15M6 12h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  phone: (
    <path
      d="M6.2 3.5H4.6c-.7 0-1.2.6-1.1 1.3.6 6.2 5.5 11.1 11.7 11.7.7.1 1.3-.4 1.3-1.1v-1.9c0-.5-.4-1-.9-1.1l-2.3-.5c-.4-.1-.8.1-1.1.4l-.8 1a10 10 0 0 1-4.7-4.7l1-.8c.3-.3.5-.7.4-1.1l-.5-2.3c-.1-.5-.6-.9-1.1-.9Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  hash: (
    <path
      d="M7.5 3.5 6 16.5M14 3.5l-1.5 13M3.5 7.5h13.5M3 12.5h13.5"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  star: (
    <path
      d="m10 3 2.1 4.4 4.9.6-3.6 3.3 1 4.8-4.4-2.4-4.4 2.4 1-4.8L3 8l4.9-.6L10 3Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  calendar: (
    <path
      d="M4 5.5h12v11H4zM4 9h12M7.5 3.5v3M12.5 3.5v3"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  check: (
    <path
      d="M4 4h12v12H4zM7 10l2.2 2.2L13 8"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  checks: (
    <path
      d="M3.5 5.5 5 7l2.5-3M3.5 13 5 14.5l2.5-3M11 6h6M11 13.5h6"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  radio: (
    <path
      d="M10 3.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM10 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  chevron: (
    <path
      d="m6 8 4 4 4-4"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  search: (
    <>
      <circle
        cx="9"
        cy="9"
        r="5.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="m13.2 13.2 3.8 3.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  plus: (
    <>
      <path
        d="M10 4v12M4 10h12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  user: (
    <>
      <circle
        cx="10"
        cy="7"
        r="3.2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.8 17c.8-3 3.2-4.6 6.2-4.6s5.4 1.6 6.2 4.6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  logout: (
    <>
      <path
        d="M8 3.5H5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3M12.5 6.5 16 10l-3.500 3.500M16 10H8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  bolt: (
    <>
      <path
        d="M11 2.500 4.500 11.500H10l-1 6 6.500-9H10l1-6Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  clock: (
    <>
      <circle
        cx="10"
        cy="10"
        r="7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 6v4l2.600 1.800"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  branch: (
    <>
      <path
        d="M10 3v4M10 7c0 3-5 2-5 6v1M10 7c0 3 5 2 5 6v1"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="m3 12.500 2 2 2-2M13 12.500l2 2 2-2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  tag: (
    <>
      <path
        d="M3.500 4.500v5l7.200 7.200a1 1 0 0 0 1.400 0l4.600-4.600a1 1 0 0 0 0-1.400L9.500 3.500h-5a1 1 0 0 0-1 1Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7" cy="7" r="1.1" fill="currentColor" />
    </>
  ),
  edit: (
    <>
      <path
        d="m4 16 .800-3.500L13.500 3.800a1.400 1.400 0 0 1 2 0l.700.700a1.400 1.400 0 0 1 0 2L7.500 15.200 4 16Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'user-plus': (
    <>
      <circle
        cx="8"
        cy="7"
        r="3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.500 16.500c.700-2.700 2.800-4.200 5.500-4.200 1.300 0 2.500.400 3.400 1M15 11v5M12.500 13.500h5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'user-minus': (
    <>
      <circle
        cx="8"
        cy="7"
        r="3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.500 16.500c.700-2.700 2.800-4.200 5.500-4.200 1.300 0 2.500.400 3.400 1M12.500 13.500h5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  link: (
    <>
      <path
        d="M8.500 11.500a3 3 0 0 0 4.300 0l2.700-2.700a3 3 0 0 0-4.300-4.300l-1 1M11.500 8.500a3 3 0 0 0-4.300 0l-2.700 2.700a3 3 0 0 0 4.300 4.300l1-1"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  heading: (
    <>
      <path
        d="M5 4v12M15 4v12M5 10h10"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  text: (
    <>
      <path
        d="M4 5.500h12M4 10h12M4 14.500h7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  button: (
    <>
      <rect
        x="2.500"
        y="6"
        width="15"
        height="8"
        rx="2.500"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7 10h6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  divider: (
    <>
      <path
        d="M3 10h14"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6 5h8M6 15h8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.35"
      />
    </>
  ),
  spacer: (
    <>
      <path
        d="M4 3.500h12M4 16.500h12M10 6.500v7M8 8l2-2 2 2M8 12l2 2 2-2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  share: (
    <>
      <circle
        cx="5.500"
        cy="10"
        r="2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="14"
        cy="5"
        r="2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="14"
        cy="15"
        r="2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="m7.300 9 4.900-3M7.300 11l4.900 3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  menu: (
    <>
      <path
        d="M3 5h14M3 10h14M3 15h14"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  close: (
    <>
      <path
        d="m5 5 10 10M15 5 5 15"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  play: (
    <>
      <rect
        x="2.500"
        y="4"
        width="15"
        height="12"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="m8.500 7.500 4 2.500-4 2.500v-5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  code: (
    <>
      <path
        d="m7 6-4 4 4 4M13 6l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  rss: (
    <>
      <path
        d="M4 9a7 7 0 0 1 7 7M4 4a12 12 0 0 1 12 12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="5" cy="15" r="1.300" fill="currentColor" />
    </>
  ),
  section: (
    <>
      <rect
        x="3"
        y="3.500"
        width="14"
        height="5"
        rx="1.200"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="3"
        y="11.500"
        width="14"
        height="5"
        rx="1.200"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

/** Decorative by default: the control or text beside it carries the name. */
export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={cn('size-4.5 shrink-0', className)}
    >
      {PATHS[name]}
    </svg>
  );
}
