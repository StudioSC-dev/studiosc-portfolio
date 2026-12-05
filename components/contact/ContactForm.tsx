"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import { z } from "zod";

const NAME_ERROR = "Enter your name";
const EMAIL_ERROR = "Enter an email address, like name@example.com";
const MESSAGE_ERROR = "Tell us a little about what you need";

const contactFormSchema = z.object({
  name: z.string().trim().min(2, NAME_ERROR),
  email: z.email({ message: EMAIL_ERROR }),
  service: z.enum(["full-stack", "qa", "full-cycle"]).optional(),
  projectGoals: z.string().trim().min(10, MESSAGE_ERROR),
  website: z.string().optional(),
});

type Field = "name" | "email" | "projectGoals";
type Errors = Partial<Record<Field, string>>;

/** The board's three choices, and the API value each one sends. */
const NEEDS = [
  { id: "need-build", label: "Build something new", service: "full-stack" },
  { id: "need-test", label: "Test something you already have", service: "qa" },
  { id: "need-both", label: "Both", service: "full-cycle" },
] as const;

/** Field order, so the first invalid one takes focus and the summary reads top to bottom. */
const FIELDS: { field: Field; id: string }[] = [
  { field: "name", id: "f-name" },
  { field: "email", id: "f-email" },
  { field: "projectGoals", id: "f-msg" },
];

const COUNTS = ["", "One thing needs", "Two things need", "Three things need"];

// No hover colour: the summary opens under the pointer that pressed Send, and
// the board's compare would read the hover colour as a drift.
const LINK = "text-ink underline decoration-1 underline-offset-[0.2em]";
const labelClass = "block text-small font-semibold";
const fieldClass =
  "mt-1.5 box-border block min-h-12 w-full rounded-control bg-plate px-3.5 py-2.5 text-copy leading-6 text-ink";
const errorClass =
  "mt-1.5 flex items-center gap-1.5 text-[0.875rem] leading-5 font-semibold text-error";
const buttonClass =
  "inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-control px-5 text-small font-semibold";
const plateClass =
  "box-border rounded-plate border border-ink bg-plate p-5 md:p-10";
const alertClass =
  "mt-4 rounded-control border-2 border-error px-[1.125rem] py-4";

function ErrorIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      className="flex-none"
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M10 6V10.5M10 13.5H10.01"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function ContactForm() {
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "failed">(
    "idle"
  );

  const failing = FIELDS.filter(({ field }) => errors[field]);
  const line = (field: Field) =>
    errors[field] ? "border-2 border-error" : "border border-muted";

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "");
    const need = NEEDS.find((n) => n.service === text("need"));
    const parsed = contactFormSchema.safeParse({
      name: text("name"),
      email: text("email"),
      service: need?.service,
      projectGoals: text("message"),
      website: text("website") || undefined,
    });

    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as Field;
        if (!next[field]) next[field] = issue.message;
      }
      setErrors(next);
      setStatus("idle");
      const first = FIELDS.find(({ field }) => next[field]);
      if (first) document.getElementById(first.id)?.focus();
      return;
    }

    setErrors({});
    setStatus("sending");
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (!response.ok) throw new Error("not sent");
      setStatus("sent");
    } catch {
      setStatus("failed");
    }
  }

  if (status === "sent") {
    return (
      <div className={plateClass}>
        <div role="status">
          <svg
            aria-hidden="true"
            width="40"
            height="40"
            viewBox="0 0 40 40"
            fill="none"
            className="block text-accent"
          >
            <circle
              cx="20"
              cy="20"
              r="18.25"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <path
              d="M12.5 20.5L17.5 25.5L27.5 14.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <h2 className="mt-4 mb-0 text-section-phone font-semibold tracking-[-0.015em] md:text-section">
            Thanks. Your message is with us.
          </h2>
          <p className="mt-2 mb-0">
            Seth and Christine both read it, and one of us will reply by email.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link
              href="/work"
              className={`${buttonClass} border border-ink text-ink no-underline`}
            >
              See what we&apos;ve built
            </Link>
            <button
              type="button"
              onClick={() => setStatus("idle")}
              className={`${buttonClass} border-0 bg-transparent text-ink underline underline-offset-[0.2em]`}
            >
              Send another message
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={plateClass}>
      <form
        aria-labelledby="form-title"
        noValidate
        method="post"
        action="/api/contact"
        onSubmit={onSubmit}
        className="m-0"
      >
        <h2 id="form-title" className="m-0 text-section-phone font-semibold">
          Tell us about it
        </h2>

        {failing.length > 0 && (
          <div role="alert" className={alertClass}>
            <p className="m-0 font-semibold text-error">
              {COUNTS[failing.length]} fixing before we can send this.
            </p>
            <ul className="mt-1.5 mb-0 list-disc pl-5 text-small">
              {failing.map(({ field, id }) => (
                <li key={field}>
                  <a href={`#${id}`} className={LINK}>
                    {errors[field]}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {status === "failed" && (
          <div role="alert" className={alertClass}>
            <p className="m-0 font-semibold text-error">
              That didn&apos;t send. Check your connection and press Send
              message again.
            </p>
          </div>
        )}

        {/* Honeypot: real visitors never see it; bots that fill every field trip it. */}
        <div hidden aria-hidden="true">
          <label htmlFor="website">Website</label>
          <input
            type="text"
            id="website"
            name="website"
            tabIndex={-1}
            autoComplete="off"
          />
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="f-name" className={labelClass}>
              Your name
            </label>
            <input
              id="f-name"
              name="name"
              type="text"
              autoComplete="name"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "f-name-err" : undefined}
              className={`${fieldClass} ${line("name")}`}
            />
            {errors.name && (
              <p id="f-name-err" className={errorClass}>
                <ErrorIcon />
                {errors.name}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="f-email" className={labelClass}>
              Email
            </label>
            <input
              id="f-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? "f-email-err" : undefined}
              className={`${fieldClass} ${line("email")}`}
            />
            {errors.email && (
              <p id="f-email-err" className={errorClass}>
                <ErrorIcon />
                {errors.email}
              </p>
            )}
          </div>
        </div>

        <fieldset className="m-0 mt-5 min-w-0 border-0 p-0">
          <legend className="block p-0 text-small font-semibold">
            {"What do you need? "}
            <span className="font-normal text-muted">Optional</span>
          </legend>
          <div className="mt-1 flex flex-wrap gap-x-6">
            {NEEDS.map((need) => (
              <label
                key={need.id}
                htmlFor={need.id}
                className="flex min-h-11 items-center gap-2.5 text-copy leading-6"
              >
                <input
                  type="radio"
                  id={need.id}
                  name="need"
                  value={need.service}
                  className="m-0 h-[1.125rem] w-[1.125rem] accent-accent text-black [font:revert]"
                />
                {need.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="mt-5">
          <label htmlFor="f-msg" className={labelClass}>
            The project or idea
          </label>
          <textarea
            id="f-msg"
            name="message"
            rows={6}
            aria-invalid={errors.projectGoals ? true : undefined}
            aria-describedby={
              errors.projectGoals ? "f-msg-hint f-msg-err" : "f-msg-hint"
            }
            className={`${fieldClass} ${line("projectGoals")} resize-y`}
          />
          <p
            id="f-msg-hint"
            className="mt-1.5 mb-0 text-[0.875rem] leading-5 text-muted"
          >
            Half an idea is fine. A link to what you have helps.
          </p>
          {errors.projectGoals && (
            <p id="f-msg-err" className={errorClass}>
              <ErrorIcon />
              {errors.projectGoals}
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={status === "sending"}
            className={`${buttonClass} border-0 bg-ink text-gallery disabled:cursor-wait`}
          >
            Send message
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 20 20"
              fill="none"
              className="flex-none"
            >
              <path
                d="M4 10H16M11 5L16 10L11 15"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <p className="m-0 text-[0.875rem] leading-5 text-muted">
            We reply by email within 2 working days.
          </p>
        </div>
      </form>
    </div>
  );
}
