import type { Metadata } from "next";
import ContactForm from "@/components/contact/ContactForm";
import { OPENER_DOTS, PHONE_DOTS } from "@/components/range/dots";

export const metadata: Metadata = {
  title: "Contact",
  description:
    "Start a project with StudioSC: custom software development, QA auditing and technical consulting. We reply by email within 2 working days.",
};

const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

/** The dot field, at rest at its theme's --dots-opacity: the contact boards draw no load fade. */
const DOTS_STYLE = { opacity: "var(--dots-opacity)" } as const;

function Dots({
  d,
  width,
  height,
  className,
}: {
  d: string;
  width: number;
  height: number;
  className: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      className={`pointer-events-none absolute top-0 right-0 ${className}`}
      style={DOTS_STYLE}
    >
      <path
        d={d}
        style={{ stroke: "var(--accent)" }}
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * The note that sends recruiters to the profile pages. The desktop board puts
 * it under the lead and the phone board under the form, in that DOM order, so
 * the page holds one copy for each and shows one.
 */
function Hiring({ className }: { className: string }) {
  return (
    <div className={`border-t border-rule pt-5 ${className}`}>
      <h2 className="m-0 font-sans text-[1rem] leading-6 font-semibold">
        Hiring for a role?
      </h2>
      <p className="mt-1 mb-0 text-small">
        {"This form is for projects. For jobs, go straight to "}
        <a href="/seth" className={LINK}>
          Seth&apos;s page
        </a>
        {" or "}
        <a href="/christine" className={LINK}>
          Christine&apos;s page
        </a>
        {", where you'll find our CVs and email addresses."}
      </p>
    </div>
  );
}

/**
 * Contact, as pages-contact-desktop and pages-contact-phone draw it: the
 * title and lead, the form, and the note that sends recruiters to the profile
 * pages.
 */
export default function ContactPage() {
  return (
    <section
      aria-labelledby="contact-title"
      data-board-section="contact/form"
      className="relative px-4 pt-6 md:px-0 md:pt-0"
    >
      <Dots
        d={OPENER_DOTS}
        width={220}
        height={620}
        className="hidden md:block"
      />
      <Dots d={PHONE_DOTS} width={120} height={200} className="md:hidden" />
      <div className="relative md:mx-auto md:box-content md:grid md:max-w-page md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:grid-rows-[auto_1fr] md:items-start md:gap-x-16 md:px-10 md:pt-12 md:pb-24">
        <div data-page-header>
          <h1
            id="contact-title"
            className="m-0 text-display-phone font-semibold md:text-display"
          >
            Start a project
          </h1>
          <p className="mt-3 mb-0 text-[1.0625rem] leading-[1.625rem] md:mt-5 md:text-[1.25rem] md:leading-[1.875rem]">
            Tell us about the idea, even if it&apos;s half of one.
          </p>
        </div>
        <Hiring className="mt-10 hidden md:col-start-1 md:row-start-2 md:block md:self-start" />
        <div className="mt-6 md:col-start-2 md:row-span-2 md:row-start-1 md:mt-0">
          <ContactForm />
        </div>
        <Hiring className="mt-6 md:hidden" />
      </div>
    </section>
  );
}
