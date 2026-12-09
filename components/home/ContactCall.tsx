const LINK =
  "text-ink underline decoration-1 underline-offset-[0.2em] hover:text-muted";

interface ContactCallProps {
  /** The `data-board-section` row: "home/contact" or "work/contact". */
  section: string;
  /** Where the two recruiter links go. */
  seth: string;
  christine: string;
}

/**
 * The contact call, drawn at 1440 only (the phone boards do not draw it): the
 * question, the offer, the two recruiter links and "Start a project".
 */
export function ContactCall({ section, seth, christine }: ContactCallProps) {
  return (
    <section
      aria-labelledby="contact-title"
      data-board-section={section}
      className="hidden md:mx-auto md:box-content md:block md:max-w-page md:px-10 md:py-24"
    >
      <div className="grid grid-cols-[minmax(0,7fr)_minmax(0,5fr)] items-end gap-16">
        <h2
          id="contact-title"
          className="text-[3rem] leading-[3.25rem] font-semibold tracking-[-0.025em]"
        >
          Got something you want built? Or broken?
        </h2>
        <div>
          <p>
            {
              "Tell us about the idea, even if it's half of one. If you're hiring for a role, email "
            }
            <a href={seth} className={LINK}>
              Seth
            </a>
            {" or "}
            <a href={christine} className={LINK}>
              Christine
            </a>
            {" directly."}
          </p>
          <a
            href="/contact"
            className="mt-5 inline-flex min-h-12 items-center rounded-control bg-ink px-[1.375rem] text-small font-semibold text-gallery no-underline"
          >
            Start a project
          </a>
        </div>
      </div>
    </section>
  );
}
