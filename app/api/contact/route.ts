import { NextResponse } from "next/server";
import { Resend } from "resend";
import { z } from "zod";
import { render } from "@react-email/render";
import ContactEmail from "@/lib/email";
import { isRateLimited } from "@/lib/rate-limit";
import { countContactSent } from "@/lib/outcomes";

const contactFormSchema = z.object({
  name: z.string().trim().min(2),
  email: z.email({ message: "Invalid email address" }),
  company: z.string().optional(),
  service: z.enum(["full-stack", "qa", "full-cycle"]).optional(),
  projectGoals: z.string().trim().min(10),
  estimatedBudget: z.string().optional(),
  referralSource: z.string().optional(),
  // Honeypot — real users never fill this in. Bots that auto-fill every
  // field will trip it.
  website: z.string().optional(),
});

/** What a native form post carried, kept only to put back in the retry form. */
interface Submitted {
  name: string;
  email: string;
  need: string;
  message: string;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const NEEDS = [
  ["full-stack", "Build something new"],
  ["qa", "Test something you already have"],
  ["full-cycle", "Both"],
] as const;

/** The form again, with what the visitor typed (escaped), posting to the same place. */
function retryForm(values: Submitted) {
  const radios = NEEDS.map(
    ([value, label]) =>
      `<p><label><input type="radio" name="need" value="${value}"${
        values.need === value ? " checked" : ""
      }> ${label}</label></p>`
  ).join("");
  return (
    '<form method="post" action="/api/contact">' +
    `<p><label>Your name<br><input type="text" name="name" value="${escapeHtml(values.name)}"></label></p>` +
    `<p><label>Email<br><input type="text" name="email" value="${escapeHtml(values.email)}"></label></p>` +
    `<fieldset><legend>What do you need?</legend>${radios}</fieldset>` +
    `<p><label>The project or idea<br><textarea name="message" rows="6">${escapeHtml(values.message)}</textarea></label></p>` +
    '<p><button type="submit">Send message</button></p></form>'
  );
}

/**
 * A form that is submitted before the page's script has attached (or with
 * script off) posts form-encoded fields. Those get a small plain page back,
 * never a redirect, and never the enquiry in a URL. A failure page carries
 * the form again with the visitor's own words in it.
 */
function plainPage(text: string, status: number, retry?: Submitted) {
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>StudioSC</title></head><body><main>" +
    `<p>${text}</p>` +
    (retry ? retryForm(retry) : "") +
    '<p><a href="/contact">Back to the contact page</a></p>' +
    "</main></body></html>";
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const formField = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  const isForm =
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data");
  let submitted: Submitted | undefined;
  let honeypot = "";
  const reply = (
    json: Record<string, unknown>,
    status: number,
    text: string
  ) =>
    isForm
      ? plainPage(text, status, status === 200 ? undefined : submitted)
      : NextResponse.json(json, { status });
  try {
    if (isForm) {
      const data = await request.formData();
      submitted = {
        name: formField(data, "name"),
        email: formField(data, "email"),
        need: formField(data, "need"),
        message: formField(data, "message"),
      };
      honeypot = formField(data, "website");
    }

    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim();
    if (await isRateLimited(ip ?? "unknown")) {
      return reply(
        { error: "Too many requests. Please try again later." },
        429,
        "Too many requests. Please try again later."
      );
    }

    let body: unknown;
    if (isForm && submitted) {
      const blank = (value: string) => (value === "" ? undefined : value);
      body = {
        name: blank(submitted.name),
        email: blank(submitted.email),
        service: blank(submitted.need),
        projectGoals: blank(submitted.message),
        website: blank(honeypot),
      };
    } else {
      body = await request.json();
    }
    const validatedData = contactFormSchema.parse(body);

    if (validatedData.website) {
      // Honeypot tripped — pretend success so bots don't adapt.
      return reply(
        { message: "Email sent successfully" },
        200,
        "Thanks. Your message is with us."
      );
    }

    if (!process.env.RESEND_API_KEY) {
      console.error("RESEND_API_KEY is not set");
      return reply(
        { error: "Email service is not configured" },
        500,
        "That didn't send. Go back and try again."
      );
    }

    const resend = new Resend(process.env.RESEND_API_KEY);

    const serviceLabels: Record<string, string> = {
      "full-stack": "Build something new",
      qa: "Test something you already have",
      "full-cycle": "Both",
    };

    const emailHtml = await render(
      ContactEmail({
        name: validatedData.name,
        email: validatedData.email,
        company: validatedData.company || "Not provided",
        service: validatedData.service
          ? serviceLabels[validatedData.service]
          : "Not specified",
        projectGoals: validatedData.projectGoals,
        estimatedBudget: validatedData.estimatedBudget || "Not provided",
        referralSource: validatedData.referralSource || "Not provided",
      })
    );

    const { data, error } = await resend.emails.send({
      from: "StudioSC <hello@studiosc.dev>",
      to: ["hello@studiosc.dev"],
      replyTo: [validatedData.email],
      subject: `New Contact Form Submission from ${validatedData.name}`,
      html: emailHtml,
    });

    if (error) {
      // Nothing the visitor sent goes in a log: the provider's message can echo it.
      console.error("Resend error:", error.name);
      return reply(
        { error: "Failed to send email" },
        500,
        "That didn't send. Go back and try again."
      );
    }

    await countContactSent();

    return reply(
      { message: "Email sent successfully", id: data?.id },
      200,
      "Thanks. Your message is with us."
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return reply(
        { error: "Invalid form data", details: error.issues },
        400,
        "Some details are missing or not valid. Go back and check your name, email and message."
      );
    }

    console.error(
      "Contact form error:",
      error instanceof Error ? error.name : typeof error
    );
    return reply(
      { error: "Internal server error" },
      500,
      "That didn't send. Go back and try again."
    );
  }
}
