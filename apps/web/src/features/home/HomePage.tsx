import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { PlanSummary, PublicPlans } from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { buttonClass } from '../../components/ui/button-styles';
import { Icon, type IconName } from '../../components/ui/Icon';
import { Logo } from '../../components/ui/Logo';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { usePlatformStatus } from '../admin/api';
import { useMe } from '../auth/session';
import { HELP_URL } from '../shell/nav';
import automation from './images/automation.webp';
import builder from './images/builder.webp';
import form from './images/form.webp';
import overview from './images/overview.webp';

const TITLE = 'Mailora: email marketing for small teams';
/** Content of the dark panels, and of the page: their edges line up. */
const PANEL = 'mx-auto w-full max-w-6xl px-4 sm:px-8';
const WRAP = 'mx-auto w-full max-w-[73rem] px-6 sm:px-10';
const H2 =
  'text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-balance text-ink-900 sm:text-4xl';
/** The main action on the dark panels. */
const EMBER =
  'inline-flex h-12 items-center justify-center rounded-md bg-brand-500 px-6 text-base font-semibold whitespace-nowrap text-ink-900 transition-colors hover:bg-brand-400 focus-visible:outline-white';

function usePlans() {
  return useQuery({
    queryKey: ['public-plans'],
    queryFn: () => api<PublicPlans>('/api/plans'),
    staleTime: 5 * 60_000,
  });
}

/** Where the main button leads: signed in, signed out, or sign-ups closed. */
function useEntry() {
  const { data: me } = useMe();
  const { data: status } = usePlatformStatus();
  if (me) return { kind: 'member' as const, to: '/app', label: 'Open Mailora' };
  if (status?.signupsEnabled === false) {
    return { kind: 'closed' as const, to: '/login', label: 'Sign in' };
  }
  return { kind: 'new' as const, to: '/register', label: 'Start free' };
}

/**
 * The public home page. Everything it says is something the product does, the
 * prices are the plans on sale, and the pictures are the real app with a
 * sample shop's data (e2e/tests/marketing-screenshots.spec.ts).
 */
export default function HomePage() {
  useEffect(() => {
    const before = document.title;
    document.title = TITLE;
    return () => {
      document.title = before;
    };
  }, []);

  return (
    <div className="min-h-screen scroll-smooth bg-ink-50">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-white px-4 py-2 text-ink-900 focus:not-sr-only focus:absolute focus:top-4 focus:left-4"
      >
        Skip to the content
      </a>
      <Hero />
      <main id="main">
        <Builder />
        <Features />
        <Delivery />
        <Included />
        <Pricing />
        <Questions />
      </main>
      <Closing />
    </div>
  );
}

// ---- The opening ------------------------------------------------------------------

const COLS = 23;
const ROWS = 16;
const STEP = 16;
/** The mark, drawn in dots the way the dashboard draws its figures. */
const ENVELOPE = Array.from({ length: COLS * ROWS }, (_, i) => ({
  x: i % COLS,
  y: Math.floor(i / COLS),
})).filter(
  ({ x, y }) =>
    x === 0 || x === COLS - 1 || y === 0 || y === ROWS - 1 || y === 11 - Math.abs(x - 11),
);

function DotEnvelope() {
  return (
    <svg
      viewBox={`0 0 ${COLS * STEP} ${ROWS * STEP}`}
      className="absolute top-20 right-4 hidden w-[42%] overflow-visible sm:right-8 lg:block"
      aria-hidden="true"
    >
      <defs>
        <pattern id="home-dots" width={STEP} height={STEP} patternUnits="userSpaceOnUse">
          <circle cx="8" cy="8" r="1.3" className="fill-ink-700" />
        </pattern>
        <linearGradient id="home-fade">
          <stop offset="0" stopColor="#000" />
          <stop offset="0.16" stopColor="#fff" />
        </linearGradient>
        <mask id="home-mask" maskUnits="userSpaceOnUse" x="-96" y="-320" width="1600" height="1280">
          <rect x="-96" y="-320" width="1600" height="1280" fill="url(#home-fade)" />
        </mask>
      </defs>
      {/* The field runs on past the envelope to the panel's edges. */}
      <rect
        x="-96"
        y="-320"
        width="1600"
        height="1280"
        fill="url(#home-dots)"
        mask="url(#home-mask)"
      />
      {ENVELOPE.map(({ x, y }) => (
        <circle
          key={`${x}-${y}`}
          cx={x * STEP + STEP / 2}
          cy={y * STEP + STEP / 2}
          r="3.8"
          className="fill-brand-400 motion-safe:animate-dot-in"
          style={{ animationDelay: `${x * 28 + y * 10}ms` }}
        />
      ))}
    </svg>
  );
}

function Hero() {
  const entry = useEntry();
  const { data } = usePlans();
  const free = data?.plans.find((p) => p.priceMinor === 0);
  return (
    <div className="p-2">
      <div className="relative overflow-hidden rounded-xl bg-ink-900 pb-44 text-white sm:pb-64 lg:pb-80">
        <header className={cn(PANEL, 'relative z-10 flex h-20 items-center gap-8')}>
          <Logo inverse />
          <nav aria-label="On this page" className="hidden gap-6 text-sm text-ink-200 md:flex">
            <SectionLinks className="hover:text-white" />
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {entry.kind === 'new' && (
              <Link
                to="/login"
                className="rounded-md px-3 py-2 text-sm font-medium text-ink-200 hover:text-white focus-visible:outline-white"
              >
                Sign in
              </Link>
            )}
            <Link
              to={entry.to}
              className="rounded-md bg-white px-4 py-2 text-sm font-medium whitespace-nowrap text-ink-900 hover:bg-ink-100 focus-visible:outline-white"
            >
              {entry.label}
            </Link>
          </div>
        </header>
        <div className={cn(PANEL, 'relative pt-14 pb-16 sm:pt-20')}>
          <DotEnvelope />
          <h1 className="relative max-w-[13ch] text-[2.6rem] leading-[1.02] font-semibold tracking-[-0.045em] text-balance sm:text-6xl lg:text-7xl">
            Email marketing your small team can run
          </h1>
          <p className="mt-6 max-w-[40ch] text-lg leading-relaxed text-ink-200">
            Design your emails, collect sign-ups, automate the follow-up and see what people read,
            all in one place.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
            <Link to={entry.to} className={EMBER}>
              {entry.label}
            </Link>
            <a
              href="#pricing"
              className="rounded-sm font-medium text-white underline decoration-ink-500 underline-offset-4 hover:decoration-white focus-visible:outline-white"
            >
              See the plans
            </a>
          </div>
          <p className="mt-6 min-h-5 text-sm text-ink-300">
            {entry.kind === 'closed'
              ? 'New accounts are closed for the moment.'
              : free && entry.kind === 'new'
                ? `Free for ${amount(free.limits.contacts, 'contacts')} and ${amount(free.limits.monthlyEmails, 'emails')} a month. No card needed.`
                : ''}
          </p>
        </div>
      </div>
    </div>
  );
}

function SectionLinks({ className }: { className?: string }) {
  return (
    <>
      <a href="#features" className={className}>
        Features
      </a>
      <a href="#pricing" className={className}>
        Pricing
      </a>
      <a href="#questions" className={className}>
        Questions
      </a>
    </>
  );
}

// ---- The product ------------------------------------------------------------------

function Builder() {
  return (
    <section aria-labelledby="home-builder" className={cn(WRAP, 'relative')}>
      <img
        src={builder}
        width={2400}
        height={1500}
        fetchPriority="high"
        alt="The email builder: a coffee shop’s newsletter in the middle, blocks to add on the left and the settings of its heading on the right"
        className="-mt-44 h-96 w-full rounded-lg border border-ink-200 bg-white object-cover object-[46%_top] shadow-lg sm:-mt-64 sm:h-auto lg:-mt-80"
      />
      <div className="mt-14 grid gap-x-12 gap-y-8 lg:grid-cols-[1.1fr_1fr_1fr]">
        <h2 id="home-builder" className={H2}>
          What you see is what they get
        </h2>
        <p className="leading-relaxed text-ink-600">
          Start from a ready-made design or a blank page. Drag in pictures, buttons and products,
          type straight onto the email, and check it at computer and phone size.
        </p>
        <p className="leading-relaxed text-ink-600">
          A brand kit adds your colours, fonts and logo in one click. Changes save themselves, and
          an earlier version is always there to go back to.
        </p>
      </div>
    </section>
  );
}

function Feature({
  title,
  children,
  picture,
  flip,
}: {
  title: string;
  children: ReactNode;
  picture: ReactNode;
  flip?: boolean;
}) {
  return (
    <section className="grid items-center gap-8 lg:grid-cols-12 lg:gap-14">
      <div className={cn('lg:col-span-5', flip && 'lg:order-2')}>
        <h2 className={H2}>{title}</h2>
        <div className="mt-5 max-w-[52ch] space-y-4 leading-relaxed text-ink-600">{children}</div>
      </div>
      <div className={cn('lg:col-span-7', flip && 'lg:order-1')}>{picture}</div>
    </section>
  );
}

function Features() {
  return (
    <div id="features" className={cn(WRAP, 'scroll-mt-4 space-y-24 pt-28 sm:space-y-32 sm:pt-36')}>
      <Feature
        title="A welcome that sends itself"
        picture={
          <div className="bg-dots flex justify-center overflow-hidden rounded-xl border border-ink-200 px-4 py-6 sm:px-8">
            <img
              src={automation}
              loading="lazy"
              width={1272}
              height={1428}
              alt="An automation: someone subscribes, gets a welcome email, and three days later is tagged as a regular if they opened it"
              className="h-auto w-full max-w-lg mix-blend-multiply"
            />
          </div>
        }
      >
        <p>
          Someone subscribes and the series begins: an email, a few days’ wait, then a different
          path for the people who opened it. You draw it once, and it runs for each person at their
          own pace.
        </p>
        <p>Birthdays, orders, abandoned carts, tags and forms can start one too.</p>
      </Feature>

      <Feature
        flip
        title="Forms that ask what you want to know"
        picture={
          <div className="flex justify-center rounded-xl bg-[#1f3b33] px-4 pt-10 sm:px-12 sm:pt-14">
            <img
              src={form}
              loading="lazy"
              width={976}
              height={1212}
              alt="A sign-up form called Join the coffee club, asking for an email address, a name, how you brew and what you would like to hear about"
              className="h-auto w-full max-w-md rounded-t-lg"
            />
          </div>
        }
      >
        <p>
          Put a form on your website, show it as a pop-up or give it a page of its own. Ask with
          drop-downs, ratings, dates and more.
        </p>
        <p>
          The answers are kept with each contact, so your next email can go to the people who said
          “Events” and leave the others in peace.
        </p>
      </Feature>

      <section>
        <div className="grid gap-x-12 gap-y-5 lg:grid-cols-2">
          <h2 className={H2}>Reports that admit what they can’t know</h2>
          <p className="leading-relaxed text-ink-600">
            Some mail apps open every email by themselves, which makes open rates look better than
            they are. Mailora leaves out the automatic opens it recognises and labels the rest as an
            estimate, so a good week really was one.
          </p>
        </div>
        <img
          src={overview}
          loading="lazy"
          width={2200}
          height={1375}
          alt="The overview: emails sent, open and click rates and subscribers, each compared with the month before, with charts by day"
          className="mt-10 h-80 w-full rounded-lg border border-ink-200 bg-white object-cover object-[42%_top] shadow-lg sm:h-auto"
        />
        <p className="mt-3 text-sm text-ink-500">
          The pictures on this page show a made-up shop with sample figures.
        </p>
      </section>
    </div>
  );
}

// ---- Getting there ----------------------------------------------------------------

const DELIVERY = [
  [
    'Sent from your own domain',
    'Mailora gives you the records to add, checks for them and tells you when each one is found.',
  ],
  [
    'Consent you can show',
    'New subscribers confirm by email. What they agreed to, and when, stays with the contact.',
  ],
  [
    'A last check before sending',
    'A button without a link, an empty picture, a missing unsubscribe link: you hear about it before your readers do.',
  ],
  [
    'A clean way out',
    'One click to unsubscribe, in every campaign. Importing an old list never brings those people back.',
  ],
  [
    'Bad addresses drop out',
    'Mailboxes that don’t exist and people who report spam are left out of whatever you send next.',
  ],
] as const;

function Delivery() {
  return (
    <section className="mt-28 bg-ink-100 py-20 sm:mt-36 sm:py-28">
      <div className={cn(WRAP, 'grid gap-12 lg:grid-cols-12')}>
        <div className="lg:col-span-5">
          <h2 className={cn(H2, 'lg:sticky lg:top-16')}>Good manners get you into the inbox</h2>
        </div>
        <dl className="lg:col-span-7">
          {DELIVERY.map(([term, text]) => (
            <div
              key={term}
              className="grid gap-x-8 gap-y-1 border-t border-ink-300 py-6 sm:grid-cols-[13rem_1fr]"
            >
              <dt className="font-semibold text-ink-900">{term}</dt>
              <dd className="leading-relaxed text-ink-600">{text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

const INCLUDED: Array<[IconName, string, string]> = [
  ['filter', 'Segments', 'Groups that keep themselves up to date'],
  ['chart', 'Subject line tests', 'Try up to three, send the winner'],
  ['rss', 'Blog posts by email', 'New posts go out on the day you choose'],
  ['card', 'Receipts and notices', 'One-to-one emails from your own app'],
  ['plug', 'API and webhooks', 'Connect your shop or your website'],
  ['people', 'Roles for your team', 'From full access to reading only'],
  ['shield', 'Two-factor sign-in', 'Ask for a code as well as a password'],
  ['image', 'Image library', 'Pictures resized and hosted for you'],
  ['download', 'Import and export', 'Your contacts in and out as CSV'],
];

function Included() {
  return (
    <section className={cn(WRAP, 'py-24 sm:py-32')}>
      <h2 className={H2}>And the rest of the toolbox</h2>
      <ul className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
        {INCLUDED.map(([icon, name, text]) => (
          <li key={name} className="flex gap-4">
            <Icon name={icon} className="mt-0.5 size-5 shrink-0 text-brand-700" />
            <div>
              <h3 className="font-semibold text-ink-900">{name}</h3>
              <p className="mt-0.5 text-ink-600">{text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- Prices -----------------------------------------------------------------------

const number = new Intl.NumberFormat('en-GB');

/** "500 contacts", "1 user", "Unlimited contacts". */
function amount(limit: number | null, things: string): string {
  if (limit === null) return `Unlimited ${things}`;
  return `${number.format(limit)} ${limit === 1 ? things.replace(/s$/, '') : things}`;
}

function price(plan: PlanSummary): string {
  return new Intl.NumberFormat('en-ZA', {
    style: 'currency',
    currency: plan.currency,
    minimumFractionDigits: plan.priceMinor % 100 === 0 ? 0 : 2,
  }).format(plan.priceMinor / 100);
}

function Pricing() {
  const entry = useEntry();
  const { data, isPending, refetch, isFetching } = usePlans();
  return (
    <section id="pricing" className="scroll-mt-4 border-t border-ink-200 bg-white py-20 sm:py-28">
      <div className={WRAP}>
        <h2 className={H2}>Start free, pay when you grow</h2>
        <p className="mt-4 max-w-[60ch] leading-relaxed text-ink-600">
          Every plan has the whole builder, forms, automations and reports. You pay by the month and
          can cancel whenever you like.
        </p>
        {data ? (
          <ul className="mt-10 grid overflow-hidden rounded-lg border border-ink-200 sm:grid-cols-2 lg:grid-cols-4">
            {data.plans.map((plan) => (
              <li
                key={plan.key}
                className="-mt-px -ml-px flex flex-col border-t border-l border-ink-200 p-6"
              >
                <h3 className="font-semibold text-ink-900">{plan.name}</h3>
                <p className="mt-3 flex items-baseline gap-1.5 whitespace-nowrap">
                  <span className="text-3xl font-semibold tracking-[-0.03em] text-ink-900 tabular-nums">
                    {price(plan)}
                  </span>
                  {plan.priceMinor > 0 && <span className="text-sm text-ink-500">a month</span>}
                </p>
                <ul className="mt-6 mb-8 space-y-2.5 text-ink-700">
                  <li className="font-medium text-ink-900">
                    {amount(plan.limits.contacts, 'contacts')}
                  </li>
                  <li>{amount(plan.limits.monthlyEmails, 'emails')} a month</li>
                  <li>{amount(plan.limits.users, 'users')}</li>
                  <li>{amount(plan.limits.audiences, 'audiences')}</li>
                  <li>{amount(plan.limits.automations, 'automations')}</li>
                  <li>
                    {plan.limits.integrations === 0
                      ? 'No API keys or webhooks'
                      : amount(plan.limits.integrations, 'API keys and webhooks')}
                  </li>
                </ul>
                <Link
                  to={entry.kind === 'member' ? '/app/billing' : entry.to}
                  className={buttonClass({
                    variant: plan.priceMinor === 0 ? 'primary' : 'secondary',
                    className: 'mt-auto w-full',
                  })}
                  aria-label={`${entry.kind === 'new' ? (plan.priceMinor === 0 ? 'Start free' : `Start with ${plan.name}`) : entry.kind === 'member' ? `See ${plan.name} in Billing` : 'Sign in'}`}
                >
                  {entry.kind === 'new'
                    ? plan.priceMinor === 0
                      ? 'Start free'
                      : `Start with ${plan.name}`
                    : entry.kind === 'member'
                      ? 'See in Billing'
                      : 'Sign in'}
                </Link>
              </li>
            ))}
          </ul>
        ) : isPending ? (
          <p className="mt-10 min-h-96 text-ink-500" role="status">
            Loading the plans…
          </p>
        ) : (
          <div className="mt-10 rounded-lg border border-ink-200 p-6">
            <p className="text-ink-700">The plans could not be loaded just now.</p>
            <Button
              variant="secondary"
              className="mt-4"
              loading={isFetching}
              onClick={() => void refetch()}
            >
              Try again
            </Button>
          </div>
        )}
        {data && (
          <p className="mt-4 text-sm text-ink-500">
            Prices are in South African rand{data.vatIncluded ? ' and include VAT' : ''}. Every
            account starts on the free plan; you choose a paid one inside Mailora.
          </p>
        )}
      </div>
    </section>
  );
}

// ---- Questions and the close --------------------------------------------------------

const QUESTIONS = [
  [
    'Do I need my own domain?',
    'To send to subscribers, yes: it proves the email is really from you. Mailora shows you which records to add where you bought the domain. You can design emails, build forms and import contacts in the meantime.',
  ],
  [
    'Can I bring the list I already have?',
    'Yes. Upload it as a CSV file, match its columns, and any rows with a problem come back to you with the reason. Only bring people who agreed to hear from you.',
  ],
  [
    'What happens if I reach a limit?',
    'Nothing is deleted. You can’t add more until you upgrade or make room, and a campaign that runs out of emails part-way waits, then carries on next month or as soon as you upgrade.',
  ],
  [
    'How do I pay, and how do I stop?',
    'By card, once a month, through Paystack. If you cancel, your plan stays until the end of the month you paid for, and then the free plan’s limits apply.',
  ],
  [
    'Can I leave with my contacts?',
    'Yes. Export them as a CSV file, with their details and tags, whenever you want.',
  ],
] as const;

function Questions() {
  return (
    <section
      id="questions"
      className={cn(WRAP, 'grid scroll-mt-4 gap-10 py-20 sm:py-28 lg:grid-cols-12')}
    >
      <h2 className={cn(H2, 'lg:col-span-5')}>Questions people ask first</h2>
      <div className="border-b border-ink-300 lg:col-span-7">
        {QUESTIONS.map(([question, answer]) => (
          <details key={question} className="group border-t border-ink-300">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-lg font-medium text-ink-900 [&::-webkit-details-marker]:hidden">
              {question}
              <Icon
                name="chevron"
                className="size-5 shrink-0 text-ink-500 transition-transform group-open:rotate-180"
              />
            </summary>
            <p className="max-w-[62ch] pb-6 leading-relaxed text-ink-600">{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Closing() {
  const entry = useEntry();
  return (
    <div className="p-2">
      <div className="rounded-xl bg-ink-900 text-white">
        <div className={cn(PANEL, 'py-20 sm:py-28')}>
          <h2 className="max-w-[18ch] text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance sm:text-5xl">
            Your next newsletter could start here
          </h2>
          <Link to={entry.to} className={cn(EMBER, 'mt-8')}>
            {entry.label}
          </Link>
        </div>
        <footer className="border-t border-ink-700">
          <div
            className={cn(
              PANEL,
              'flex flex-wrap items-center gap-x-8 gap-y-4 py-8 text-sm text-ink-300',
            )}
          >
            <Logo inverse />
            <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2 sm:ml-auto">
              <SectionLinks className="hover:text-white focus-visible:outline-white" />
              <a href={HELP_URL} className="hover:text-white focus-visible:outline-white">
                Help and guides
              </a>
              {entry.kind !== 'member' && (
                <Link to="/login" className="hover:text-white focus-visible:outline-white">
                  Sign in
                </Link>
              )}
            </nav>
          </div>
        </footer>
      </div>
    </div>
  );
}
